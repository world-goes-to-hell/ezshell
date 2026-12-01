//! Applying USN journal records to an index. Reasons accumulate on one file's records until it is
//! closed, so the same create can be seen several times: inserting is idempotent (index.rs).
//! A rename gives an old-name record (ignored) and a new-name record (the new name and folder).

use crate::index::VolumeIndex;
use crate::recent::RECENT_REASONS;
use crate::usn::{UsnRecord, REASON_BASIC_INFO_CHANGE, REASON_FILE_CREATE, REASON_FILE_DELETE, REASON_RENAME_NEW_NAME, REASON_RENAME_OLD_NAME};

pub const INDEX_REASONS: u32 = REASON_FILE_CREATE | REASON_FILE_DELETE | REASON_RENAME_OLD_NAME | REASON_RENAME_NEW_NAME | REASON_BASIC_INFO_CHANGE;
pub const WATCHED_REASONS: u32 = INDEX_REASONS | RECENT_REASONS;

/// Applies one record; returns whether the index changed
pub fn apply(index: &mut VolumeIndex, record: &UsnRecord) -> bool {
    if record.reason & REASON_FILE_DELETE != 0 {
        return index.remove(record.frn);
    }
    if record.reason & (REASON_FILE_CREATE | REASON_RENAME_NEW_NAME) != 0 {
        return index.insert_with_attributes(record.frn, record.parent, &record.name, record.attributes);
    }
    if record.reason & REASON_BASIC_INFO_CHANGE != 0 {
        index.update_attributes(record.frn, record.attributes);
    }
    false
}

/// Applies a batch and settles the places a moved folder left out of date; returns how many changed
pub fn apply_all(index: &mut VolumeIndex, records: &[UsnRecord]) -> usize {
    let changed = records.iter().filter(|record| apply(index, record)).count();
    if index.is_stale() {
        index.refresh_places();
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::search::{search, Query};
    use crate::usn::{FILE_ATTRIBUTE_DIRECTORY, REASON_CLOSE};

    fn record(frn: u64, parent: u64, reason: u32, name: &str, dir: bool) -> UsnRecord {
        UsnRecord { frn, parent, usn: 0, timestamp: 0, reason, attributes: if dir { FILE_ATTRIBUTE_DIRECTORY } else { 0 }, name: name.to_string() }
    }

    fn found(index: &VolumeIndex, text: &str) -> Vec<String> {
        search(std::slice::from_ref(index), &Query::parse(text, true).unwrap(), 10).hits.into_iter().map(|hit| hit.path).collect()
    }

    fn base() -> VolumeIndex {
        let mut index = VolumeIndex::new("C:\\");
        index.insert(0x20, 5, "work", true);
        index.refresh_places();
        index
    }

    #[test]
    fn create_then_close_records_add_the_file_once() {
        let mut index = base();
        let changed = apply_all(
            &mut index,
            &[record(0x30, 0x20, REASON_FILE_CREATE, "new.txt", false), record(0x30, 0x20, REASON_FILE_CREATE | REASON_CLOSE, "new.txt", false)],
        );
        assert_eq!(changed, 1);
        assert_eq!(found(&index, "new.txt"), ["C:\\work\\new.txt"]);
    }

    #[test]
    fn rename_keeps_only_the_new_name() {
        let mut index = base();
        apply_all(&mut index, &[record(0x30, 0x20, REASON_FILE_CREATE | REASON_CLOSE, "draft.txt", false)]);
        apply_all(
            &mut index,
            &[record(0x30, 0x20, REASON_RENAME_OLD_NAME, "draft.txt", false), record(0x30, 0x20, REASON_RENAME_NEW_NAME, "final.txt", false)],
        );
        assert!(found(&index, "draft").is_empty());
        assert_eq!(found(&index, "final"), ["C:\\work\\final.txt"]);
    }

    #[test]
    fn delete_removes_even_a_file_created_in_the_same_batch() {
        let mut index = base();
        apply_all(&mut index, &[record(0x30, 0x20, REASON_FILE_CREATE, "tmp.txt", false), record(0x30, 0x20, REASON_FILE_CREATE | REASON_FILE_DELETE | REASON_CLOSE, "tmp.txt", false)]);
        assert!(found(&index, "tmp.txt").is_empty());
        assert_eq!(index.len(), 1);
    }

    #[test]
    fn renaming_a_folder_moves_its_files_and_settles_their_places() {
        let mut index = base();
        apply_all(&mut index, &[record(0x40, 0x20, REASON_FILE_CREATE, "node_modules", true), record(0x41, 0x40, REASON_FILE_CREATE, "lib.js", false)]);
        apply_all(&mut index, &[record(0x40, 0x20, REASON_RENAME_NEW_NAME, "vendor", true)]);
        assert!(!index.is_stale());
        assert_eq!(found(&index, "lib.js"), ["C:\\work\\vendor\\lib.js"]);
    }

    #[test]
    fn writes_without_a_name_change_do_nothing() {
        let mut index = base();
        apply_all(&mut index, &[record(0x30, 0x20, REASON_FILE_CREATE | REASON_CLOSE, "a.txt", false)]);
        let data_extend = 0x0000_0002;
        assert_eq!(apply_all(&mut index, &[record(0x30, 0x20, data_extend, "a.txt", false)]), 0);
    }
}
