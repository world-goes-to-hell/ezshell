//! Recent files from USN close records. Resolve names through today's index on every read so a
//! deleted or moved file follows the same visibility rules as a search result.

use crate::index::VolumeIndex;
use crate::places::{is_noisy, ORPHAN, UNKNOWN};
use crate::usn::{
    UsnRecord, FILE_ATTRIBUTE_DIRECTORY, REASON_CLOSE, REASON_DATA, REASON_FILE_CREATE,
    REASON_FILE_DELETE, REASON_RENAME_NEW_NAME, RECENT_HIDDEN_ATTRIBUTES,
};
use std::collections::{HashSet, VecDeque};

pub const RECENT_REASONS: u32 = REASON_DATA | REASON_FILE_CREATE | REASON_RENAME_NEW_NAME;
const CAPACITY: usize = 5000;
const UNIX_EPOCH: i64 = 116_444_736_000_000_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Added,
    Changed,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Hit {
    pub path: String,
    pub time: i64,
    pub kind: Kind,
}

struct Event {
    reference: u64,
    time: i64,
    kind: Kind,
}

#[derive(Default)]
pub struct Recent {
    events: VecDeque<Event>,
}

fn temporary_name(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    name.starts_with("~$")
        || [".tmp", ".crdownload", ".part"].iter().any(|suffix| name.ends_with(suffix))
        || matches!(name.as_str(), "desktop.ini" | "thumbs.db")
}

fn hidden_folder(path: &str) -> bool {
    let mut folders = path.rsplit_once('\\').map(|(folders, _)| folders).unwrap_or("").split('\\').skip(1);
    folders.next().is_some_and(|root| {
        root.eq_ignore_ascii_case("Program Files") || root.eq_ignore_ascii_case("Program Files (x86)") || root.eq_ignore_ascii_case("AppData")
    }) || folders.any(|folder| folder.eq_ignore_ascii_case("AppData"))
}

impl Recent {
    pub fn record(&mut self, record: &UsnRecord) {
        if record.reason & REASON_CLOSE == 0
            || record.reason & RECENT_REASONS == 0
            || record.reason & REASON_FILE_DELETE != 0
            || record.attributes & (FILE_ATTRIBUTE_DIRECTORY | RECENT_HIDDEN_ATTRIBUTES) != 0
            || temporary_name(&record.name)
        {
            return;
        }
        let Some(time) = record.timestamp.checked_sub(UNIX_EPOCH).map(|ticks| ticks / 10_000).filter(|&time| time > 0) else {
            return;
        };
        let kind = if record.reason & (REASON_FILE_CREATE | REASON_RENAME_NEW_NAME) != 0 { Kind::Added } else { Kind::Changed };
        if self.events.len() == CAPACITY {
            self.events.pop_front();
        }
        self.events.push_back(Event { reference: record.frn, time, kind });
    }

    pub fn search(&self, index: &VolumeIndex, query: &str, limit: usize) -> Vec<Hit> {
        let query = query.to_lowercase();
        let words: Vec<&str> = query.split_whitespace().collect();
        let mut seen = HashSet::new();
        let mut results = Vec::new();
        for event in self.events.iter().rev() {
            if !seen.insert(event.reference) {
                continue;
            }
            let Some(slot) = index.slot_for_reference(event.reference) else { continue };
            let entry = index.entry(slot);
            let place = index.place(slot);
            let name = index.name(slot);
            if entry.is_dir() || entry.hidden_from_recent() || place == ORPHAN || place == UNKNOWN || is_noisy(place)
                || temporary_name(name) || (!words.is_empty() && {
                    let lower = name.to_lowercase();
                    !words.iter().all(|word| lower.contains(word))
                })
            {
                continue;
            }
            if let Some(path) = index.path(slot).filter(|path| !hidden_folder(path)) {
                results.push(Hit { path, time: event.time, kind: event.kind });
            }
        }
        newest(&mut results, limit);
        results
    }
}

pub fn newest(results: &mut Vec<Hit>, limit: usize) {
    results.sort_by(|left, right| right.time.cmp(&left.time).then_with(|| left.path.cmp(&right.path)));
    results.truncate(limit);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::privacy::{Accounts, Rules};

    fn change(frn: u64, millis: i64, reason: u32, name: &str) -> UsnRecord {
        UsnRecord { frn, parent: 5, usn: millis, timestamp: UNIX_EPOCH + millis * 10_000, reason, attributes: 0, name: name.into() }
    }

    #[test]
    fn latest_closed_change_wins_and_the_limit_is_newest_first() {
        let mut index = VolumeIndex::new("C:\\");
        index.insert(20, 5, "회의 Note.txt", false);
        index.insert(21, 5, "later.pdf", false);
        let mut recent = Recent::default();
        for (frn, time, reason, name) in [
            (20, 1, REASON_FILE_CREATE | REASON_CLOSE, "회의 Note.txt"),
            (20, 2, REASON_DATA | REASON_CLOSE, "회의 Note.txt"),
            (20, 9, REASON_DATA, "회의 Note.txt"),
            (21, 3, REASON_RENAME_NEW_NAME | REASON_CLOSE, "later.pdf"),
        ] {
            recent.record(&change(frn, time, reason, name));
        }
        assert_eq!(recent.search(&index, "", 1)[0].path, "C:\\later.pdf");
        assert_eq!(recent.search(&index, "noTE 회의", 500), [Hit { path: "C:\\회의 Note.txt".into(), time: 2, kind: Kind::Changed }]);
        assert_eq!(recent.search(&index, "", 2)[0].kind, Kind::Added);
    }

    #[test]
    fn deleted_entries_and_reused_record_slots_disappear() {
        let mut index = VolumeIndex::new("C:\\");
        let mut recent = Recent::default();
        let old = (1 << 48) | 20;
        index.insert(old, 5, "old.txt", false);
        recent.record(&change(old, 1, REASON_DATA | REASON_CLOSE, "old.txt"));
        assert!(index.remove(old));
        assert!(recent.search(&index, "", 10).is_empty());
        index.insert((2 << 48) | 20, 5, "new.txt", false);
        assert!(recent.search(&index, "", 10).is_empty());
    }

    #[test]
    fn excludes_other_profiles_hidden_and_temporary_files_and_unwanted_folders() {
        let accounts = Accounts { sid: "S-1-5-21-1-2-3-1001".into(), profile: "C:\\Users\\me".into(), others: vec![] };
        let mut index = VolumeIndex::with_rules("C:\\", Rules::for_volume('C', &accounts));
        for (frn, parent, name) in [
            (20, 5, "Users"), (21, 20, "me"), (22, 20, "other"), (23, 21, "AppData"),
            (24, 21, ".git"), (25, 5, "Program Files"), (26, 5, "Windows"), (27, 21, "node_modules"),
        ] {
            index.insert(frn, parent, name, true);
        }
        let mut recent = Recent::default();
        for (frn, parent, name) in [
            (40, 21, "keep.txt"), (41, 22, "private.txt"), (42, 23, "cache.txt"), (43, 24, "config"),
            (44, 25, "program.log"), (45, 26, "windows.log"), (46, 27, "library.js"),
            (47, 21, "download.CRDOWNLOAD"), (48, 21, "~$doc.docx"), (49, 21, "hidden.txt"),
            (50, 21, "Thumbs.db"), (51, 21, "file.tmp"), (52, 21, "desktop.ini"), (53, 21, "download.part"),
        ] {
            index.insert(frn, parent, name, false);
            recent.record(&change(frn, frn as i64, REASON_FILE_CREATE | REASON_CLOSE, name));
        }
        index.update_attributes(49, 0x2);
        index.refresh_places();
        assert_eq!(recent.search(&index, "", 500).into_iter().map(|hit| hit.path).collect::<Vec<_>>(), ["C:\\Users\\me\\keep.txt"]);
    }

    #[test]
    fn the_ring_only_keeps_the_latest_5000_records() {
        let mut recent = Recent::default();
        for n in 1..=CAPACITY + 1 {
            recent.record(&change(n as u64, n as i64, REASON_DATA | REASON_CLOSE, "file.txt"));
        }
        assert_eq!(recent.events.len(), CAPACITY);
        assert_eq!(recent.events.front().unwrap().time, 2);
        assert_eq!(recent.events.back().unwrap().time, CAPACITY as i64 + 1);
    }
}
