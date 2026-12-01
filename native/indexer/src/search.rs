//! Name search over every volume's index. Each space-separated word must appear in the name; a word with
//! a slash must appear in the full path instead (built only for entries the name words kept). Matches
//! are ranked: the name equal to the first word, then starting with it, then the rest; within each,
//! entries outside system folders first (places.rs), then shallower, then shorter names. The entries
//! are split across threads; only the best `limit` get their paths built.

use crate::index::{ascii_lower, VolumeIndex};
use crate::places::{depth, is_noisy, ORPHAN, UNKNOWN};
use memchr::memmem::Finder;
use std::thread;

pub const MAX_QUERY_CHARS: usize = 256;
pub const MAX_LIMIT: usize = 500;
// Past this many matches the best ones are picked before sorting
const SELECT_FACTOR: usize = 4;

pub struct Query {
    first: Vec<u8>,
    name_words: Vec<Finder<'static>>,
    path_words: Vec<Finder<'static>>,
    folders: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Hit {
    pub path: String,
    pub folder: bool,
}

#[derive(Debug, Default)]
pub struct Outcome {
    pub hits: Vec<Hit>,
    pub total: usize,
    pub truncated: bool,
}

impl Query {
    /// None when the text has no words or is too long. `folders` includes folders in the results.
    pub fn parse(text: &str, folders: bool) -> Option<Query> {
        if text.chars().count() > MAX_QUERY_CHARS {
            return None;
        }
        let mut name_words = Vec::new();
        let mut path_words = Vec::new();
        let mut first = None;
        for word in text.split_whitespace() {
            let lowered = ascii_lower(word.replace('/', "\\").as_bytes());
            if lowered.contains(&b'\\') {
                path_words.push(Finder::new(&lowered).into_owned());
            } else {
                first.get_or_insert_with(|| lowered.clone());
                name_words.push(Finder::new(&lowered).into_owned());
            }
        }
        if name_words.is_empty() && path_words.is_empty() {
            return None;
        }
        Some(Query { first: first.unwrap_or_default(), name_words, path_words, folders })
    }

    fn rank(&self, name: &[u8]) -> u64 {
        if self.first.is_empty() || name == self.first.as_slice() {
            0
        } else if name.starts_with(&self.first) {
            1
        } else {
            2
        }
    }
}

/// rank (4 bits) | noisy (4) | depth (8) | name length (8, capped) | volume (8) | entry (32):
/// sorting the keys sorts the matches
fn key(rank: u64, place: u8, length: u16, volume: usize, entry: usize) -> u64 {
    (rank << 60)
        | ((is_noisy(place) as u64) << 56)
        | ((depth(place) as u64) << 48)
        | ((length.min(255) as u64) << 40)
        | ((volume as u64) << 32)
        | entry as u64
}

fn scan(volume: &VolumeIndex, number: usize, query: &Query, start: usize, end: usize) -> Vec<u64> {
    let mut found = Vec::new();
    for (offset, entry) in volume.entries()[start..end].iter().enumerate() {
        if !entry.live() || (entry.is_dir() && !query.folders) {
            continue;
        }
        let name = volume.lower_name(entry);
        if !query.name_words.iter().all(|word| word.find(name).is_some()) {
            continue;
        }
        let index = start + offset;
        let place = volume.place(index);
        // Below a folder NTFS keeps for itself ($Extend), a missing one or one the privacy rules leave
        // out: never a result. Nor a place not settled yet (refresh_places runs before searching).
        if place == ORPHAN || place == UNKNOWN {
            continue;
        }
        if !query.path_words.is_empty() {
            let Some(path) = volume.path(index) else { continue };
            let lowered = ascii_lower(path.as_bytes());
            if !query.path_words.iter().all(|word| word.find(&lowered).is_some()) {
                continue;
            }
        }
        found.push(key(query.rank(name), place, entry.name_length, number, index));
    }
    found
}

fn matches(volumes: &[&VolumeIndex], query: &Query) -> Vec<u64> {
    let threads = thread::available_parallelism().map(|n| n.get()).unwrap_or(4).min(8);
    let mut all = Vec::new();
    for (number, &volume) in volumes.iter().enumerate() {
        let count = volume.entry_count();
        let chunk = count.div_ceil(threads).max(1);
        let parts: Vec<Vec<u64>> = thread::scope(|scope| {
            let handles: Vec<_> = (0..count)
                .step_by(chunk)
                .map(|start| scope.spawn(move || scan(volume, number, query, start, (start + chunk).min(count))))
                .collect();
            handles.into_iter().map(|handle| handle.join().unwrap_or_default()).collect()
        });
        all.extend(parts.into_iter().flatten());
    }
    all
}

pub fn search(volumes: &[VolumeIndex], query: &Query, limit: usize) -> Outcome {
    let refs: Vec<&VolumeIndex> = volumes.iter().collect();
    search_in(&refs, query, limit)
}

/// `search` over indexes held elsewhere (each behind its own lock in the service)
pub fn search_in(volumes: &[&VolumeIndex], query: &Query, limit: usize) -> Outcome {
    let limit = limit.clamp(1, MAX_LIMIT);
    let mut keys = matches(volumes, query);
    let total = keys.len();
    let keep = limit * SELECT_FACTOR;
    if keys.len() > keep {
        keys.select_nth_unstable(keep);
        keys.truncate(keep);
    }
    keys.sort_unstable();
    let mut hits = Vec::with_capacity(limit);
    for key in keys {
        if hits.len() == limit {
            break;
        }
        let volume = volumes[((key >> 32) & 0xff) as usize];
        let index = (key & 0xffff_ffff) as usize;
        // An entry that does not reach the root ($Extend's files) is not a result
        if let Some(path) = volume.path(index) {
            hits.push(Hit { path, folder: volume.entry(index).is_dir() });
        }
    }
    Outcome { truncated: total > hits.len(), total, hits }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn volumes() -> Vec<VolumeIndex> {
        let mut c = VolumeIndex::new("C:\\");
        c.insert(0x20, 5, "Projects", true);
        c.insert(0x21, 0x20, "ezshell", true);
        c.insert(0x22, 0x21, "main.js", false);
        c.insert(0x23, 0x21, "main.js.map", false);
        c.insert(0x24, 0x21, "Domain.JS", false);
        c.insert(0x25, 0x20, "회의록 main.txt", false);
        c.insert(0x26, 11, "orphan main.js", false);
        let mut d = VolumeIndex::new("D:\\");
        d.insert(0x30, 5, "backup", true);
        d.insert(0x31, 0x30, "main.js", false);
        c.refresh_places();
        d.refresh_places();
        vec![c, d]
    }

    fn paths(outcome: &Outcome) -> Vec<&str> {
        outcome.hits.iter().map(|hit| hit.path.as_str()).collect()
    }

    #[test]
    fn exact_names_come_first_then_prefixes_then_the_rest() {
        let found = search(&volumes(), &Query::parse("main", false).unwrap(), 10);
        // Within a rank: shallower first, then shorter names
        assert_eq!(
            paths(&found),
            ["D:\\backup\\main.js", "C:\\Projects\\ezshell\\main.js", "C:\\Projects\\ezshell\\main.js.map", "C:\\Projects\\회의록 main.txt", "C:\\Projects\\ezshell\\Domain.JS"]
        );
        // The orphan is not counted
        assert_eq!(found.total, 5);
    }

    #[test]
    fn files_in_system_folders_come_after_the_users_own() {
        let mut c = VolumeIndex::new("C:\\");
        c.insert(0x20, 5, "Windows", true);
        c.insert(0x21, 0x20, "main.js", false);
        c.insert(0x30, 5, "Users", true);
        c.insert(0x31, 0x30, "me", true);
        c.insert(0x32, 0x31, "work", true);
        c.insert(0x33, 0x32, "app", true);
        c.insert(0x34, 0x33, "main.js", false);
        c.insert(0x35, 0x33, "node_modules", true);
        c.insert(0x36, 0x35, "main.js", false);
        let found = search(&[c], &Query::parse("main.js", false).unwrap(), 10);
        assert_eq!(paths(&found), ["C:\\Users\\me\\work\\app\\main.js", "C:\\Windows\\main.js", "C:\\Users\\me\\work\\app\\node_modules\\main.js"]);
    }

    #[test]
    fn every_word_must_match_and_case_is_ignored() {
        let found = search(&volumes(), &Query::parse("DOMAIN .js", false).unwrap(), 10);
        assert_eq!(paths(&found), ["C:\\Projects\\ezshell\\Domain.JS"]);
    }

    #[test]
    fn korean_words_match() {
        let found = search(&volumes(), &Query::parse("회의록", false).unwrap(), 10);
        assert_eq!(paths(&found), ["C:\\Projects\\회의록 main.txt"]);
    }

    #[test]
    fn words_with_a_slash_match_the_path() {
        let found = search(&volumes(), &Query::parse("main.js backup/", false).unwrap(), 10);
        assert_eq!(paths(&found), ["D:\\backup\\main.js"]);
        let found = search(&volumes(), &Query::parse("ezshell\\main", false).unwrap(), 10);
        assert_eq!(found.hits.len(), 2);
    }

    #[test]
    fn folders_only_when_asked() {
        assert!(search(&volumes(), &Query::parse("projects", false).unwrap(), 10).hits.is_empty());
        let found = search(&volumes(), &Query::parse("projects", true).unwrap(), 10);
        assert_eq!(found.hits, [Hit { path: "C:\\Projects".into(), folder: true }]);
    }

    #[test]
    fn limit_cuts_the_results_and_says_so() {
        let found = search(&volumes(), &Query::parse("main", false).unwrap(), 1);
        assert_eq!(paths(&found), ["D:\\backup\\main.js"]);
        assert!(found.truncated);
    }

    #[test]
    fn empty_and_too_long_queries_are_refused() {
        assert!(Query::parse("   ", false).is_none());
        assert!(Query::parse(&"a".repeat(MAX_QUERY_CHARS + 1), false).is_none());
        assert!(Query::parse(&"가".repeat(MAX_QUERY_CHARS), false).is_some());
    }
}
