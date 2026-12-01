//! One NTFS volume's names in memory. The MFT record number (the low 48 bits of a file reference) is
//! used directly as a slot number, so a parent is found without a hash map, and a child may arrive
//! before its parent (the MFT walk is in record order, not tree order). Names are kept in two byte
//! buffers: as written (shown) and ASCII-lowercased (searched; the same length, so one offset serves both).
//! Each entry also has a place byte (places.rs) used for ranking.

use crate::places::{UNKNOWN, ORPHAN};
use crate::privacy::Rules;
use crate::usn::{FILE_ATTRIBUTE_DIRECTORY, RECENT_HIDDEN_ATTRIBUTES};

pub const ROOT_RECORD: u32 = 5;
// Records 0..16 are NTFS's own files ($MFT, $LogFile, ...); 5 is the root folder
const FIRST_USER_RECORD: u32 = 16;
pub(crate) const NONE: u32 = u32::MAX;
// 268M records (a 1GB slot table): far past any real MFT; a larger number is treated as corrupt
const MAX_RECORD: u32 = 1 << 28;
const MAX_DEPTH: usize = 256;
// Below this many bytes of dropped names, compacting is not worth a pass
const COMPACT_MIN_GARBAGE: usize = 4 << 20;

#[derive(Clone, Copy, Debug)]
pub(crate) struct Entry {
    /// The parent's record number, or NONE when this entry was removed
    pub(crate) parent: u32,
    pub(crate) name_offset: u32,
    pub(crate) name_length: u16,
    sequence: u16,
    attributes: u16,
}

impl Entry {
    pub(crate) fn live(&self) -> bool {
        self.parent != NONE
    }

    pub(crate) fn is_dir(&self) -> bool {
        self.attributes as u32 & FILE_ATTRIBUTE_DIRECTORY != 0
    }

    pub(crate) fn hidden_from_recent(&self) -> bool {
        self.attributes as u32 & RECENT_HIDDEN_ATTRIBUTES != 0
    }
}

pub struct VolumeIndex {
    root: String,
    pub(crate) slots: Vec<u32>,
    pub(crate) entries: Vec<Entry>,
    names: Vec<u8>,
    lower: Vec<u8>,
    pub(crate) places: Vec<u8>,
    /// Some places are UNKNOWN or out of date (a folder moved): refresh_places before searching
    pub(crate) stale: bool,
    /// What to leave out (other accounts' folders), and the folder records those rules look into
    pub(crate) rules: Option<Rules>,
    pub(crate) watched: Vec<u32>,
    live: usize,
    garbage: usize,
}

/// The record number of a file reference, or None past what a slot can hold
pub fn record_of(reference: u64) -> Option<u32> {
    let record = reference & 0x0000_FFFF_FFFF_FFFF;
    u32::try_from(record).ok().filter(|&value| value < MAX_RECORD)
}

pub fn ascii_lower(bytes: &[u8]) -> Vec<u8> {
    bytes.iter().map(u8::to_ascii_lowercase).collect()
}

impl VolumeIndex {
    /// `root` is the volume's folder as shown, e.g. `C:\`
    pub fn new(root: &str) -> Self {
        Self {
            root: root.to_string(),
            slots: Vec::new(),
            entries: Vec::new(),
            names: Vec::new(),
            lower: Vec::new(),
            places: Vec::new(),
            stale: false,
            rules: None,
            watched: Vec::new(),
            live: 0,
            garbage: 0,
        }
    }

    /// An index that leaves out what `rules` names (privacy.rs)
    pub fn with_rules(root: &str, rules: Rules) -> Self {
        Self { rules: Some(rules), ..Self::new(root) }
    }

    /// Replaces the privacy rules (an account was added or removed) and settles every place again
    pub fn set_rules(&mut self, rules: Rules) {
        self.rules = Some(rules);
        self.refresh_places();
    }

    pub fn root(&self) -> &str {
        &self.root
    }

    pub fn len(&self) -> usize {
        self.live
    }

    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        self.live == 0
    }

    pub fn is_stale(&self) -> bool {
        self.stale
    }

    pub(crate) fn slot(&self, record: u32) -> Option<usize> {
        self.slots.get(record as usize).filter(|&&index| index != NONE).map(|&index| index as usize)
    }

    pub(crate) fn slot_for_reference(&self, reference: u64) -> Option<usize> {
        let slot = self.slot(record_of(reference)?)?;
        (self.entries[slot].sequence == (reference >> 48) as u16).then_some(slot)
    }

    pub(crate) fn update_attributes(&mut self, reference: u64, attributes: u32) {
        if let Some(slot) = self.slot_for_reference(reference) {
            self.entries[slot].attributes = attributes as u16;
        }
    }

    /// Adds the entry for `reference`, or replaces it when its name, folder or kind changed.
    /// NTFS's own files and the root itself are not listed. Returns whether anything changed.
    #[cfg(test)]
    pub fn insert(&mut self, reference: u64, parent: u64, name: &str, dir: bool) -> bool {
        self.insert_with_attributes(reference, parent, name, if dir { FILE_ATTRIBUTE_DIRECTORY } else { 0 })
    }

    pub fn insert_with_attributes(&mut self, reference: u64, parent: u64, name: &str, attributes: u32) -> bool {
        let sequence = (reference >> 48) as u16;
        let attributes = attributes as u16;
        let (Some(record), Some(parent)) = (record_of(reference), record_of(parent)) else { return false };
        if record < FIRST_USER_RECORD || name.is_empty() || name.len() > u16::MAX as usize {
            return false;
        }
        if let Some(existing) = self.slot(record) {
            let entry = self.entries[existing];
            if entry.parent == parent && entry.sequence == sequence && self.name(existing) == name {
                self.entries[existing].attributes = attributes;
                return false;
            }
            // A folder that moved or was renamed changes its children's places
            if entry.is_dir() {
                self.stale = true;
            }
        }
        let (Ok(name_offset), Ok(index)) = (u32::try_from(self.names.len()), u32::try_from(self.entries.len())) else { return false };
        if index == NONE {
            return false;
        }
        self.remove_record(record);
        // Directly in a folder the privacy rules look into: what is left out may change
        if self.watched.binary_search(&parent).is_ok() {
            self.stale = true;
        }
        self.names.extend_from_slice(name.as_bytes());
        self.lower.extend(name.as_bytes().iter().map(u8::to_ascii_lowercase));
        let entry = Entry { parent, name_offset, name_length: name.len() as u16, sequence, attributes };
        let place = self.place_under(parent, self.lower_name(&entry));
        if place == UNKNOWN {
            self.stale = true;
        }
        self.entries.push(entry);
        self.places.push(place);
        let slot = record as usize;
        if slot >= self.slots.len() {
            self.slots.resize(slot + 1, NONE);
        }
        self.slots[slot] = index;
        self.live += 1;
        true
    }

    /// Removes the entry for `reference`; returns whether there was one
    pub fn remove(&mut self, reference: u64) -> bool {
        let removed = record_of(reference).is_some_and(|record| self.remove_record(record));
        self.compact_if_wasteful();
        removed
    }

    fn remove_record(&mut self, record: u32) -> bool {
        let Some(index) = self.slot(record) else { return false };
        let entry = &mut self.entries[index];
        self.garbage += entry.name_length as usize;
        // The children of a removed folder no longer reach the root
        if entry.is_dir() {
            self.stale = true;
        }
        entry.parent = NONE;
        self.places[index] = ORPHAN;
        self.slots[record as usize] = NONE;
        self.live -= 1;
        true
    }

    pub fn entry_count(&self) -> usize {
        self.entries.len()
    }

    pub(crate) fn entry(&self, index: usize) -> Entry {
        self.entries[index]
    }

    pub(crate) fn entries(&self) -> &[Entry] {
        &self.entries
    }

    pub(crate) fn place(&self, index: usize) -> u8 {
        self.places[index]
    }

    pub(crate) fn lower_name(&self, entry: &Entry) -> &[u8] {
        let start = entry.name_offset as usize;
        &self.lower[start..start + entry.name_length as usize]
    }

    pub fn name(&self, index: usize) -> &str {
        let entry = &self.entries[index];
        let start = entry.name_offset as usize;
        std::str::from_utf8(&self.names[start..start + entry.name_length as usize]).unwrap_or("")
    }

    /// The full path of a live entry, or None when it is removed or does not reach the root (a folder
    /// NTFS keeps for itself, like $Extend, or a parent that is missing or loops)
    pub fn path(&self, index: usize) -> Option<String> {
        let mut parts: Vec<&str> = Vec::new();
        let mut current = index;
        for _ in 0..MAX_DEPTH {
            let entry = self.entries.get(current)?;
            if !entry.live() {
                return None;
            }
            parts.push(self.name(current));
            if entry.parent == ROOT_RECORD {
                let mut path = self.root.clone();
                for (position, part) in parts.iter().rev().enumerate() {
                    if position > 0 {
                        path.push('\\');
                    }
                    path.push_str(part);
                }
                return Some(path);
            }
            current = self.slot(entry.parent)?;
        }
        None
    }

    /// Bytes this index holds (what it allocated, not only what it uses)
    pub fn memory_bytes(&self) -> usize {
        self.slots.capacity() * 4
            + self.entries.capacity() * size_of::<Entry>()
            + self.names.capacity()
            + self.lower.capacity()
            + self.places.capacity()
    }

    /// Drops removed entries once their names take more than half of the buffer (many renames)
    fn compact_if_wasteful(&mut self) {
        if self.garbage < COMPACT_MIN_GARBAGE || self.garbage * 2 < self.names.len() {
            return;
        }
        self.compact();
    }

    pub fn compact(&mut self) {
        let mut entries = Vec::with_capacity(self.live);
        let mut places = Vec::with_capacity(self.live);
        let mut names = Vec::with_capacity(self.names.len() - self.garbage);
        let mut lower = Vec::with_capacity(self.names.len() - self.garbage);
        for slot in self.slots.iter_mut() {
            if *slot == NONE {
                continue;
            }
            let entry = self.entries[*slot as usize];
            let start = entry.name_offset as usize;
            let end = start + entry.name_length as usize;
            let name_offset = names.len() as u32;
            names.extend_from_slice(&self.names[start..end]);
            lower.extend_from_slice(&self.lower[start..end]);
            places.push(self.places[*slot as usize]);
            *slot = entries.len() as u32;
            entries.push(Entry { name_offset, ..entry });
        }
        self.entries = entries;
        self.places = places;
        self.names = names;
        self.lower = lower;
        self.garbage = 0;
    }

    /// Releases the spare room the vectors grew into while the MFT was read
    pub fn shrink(&mut self) {
        self.slots.shrink_to_fit();
        self.entries.shrink_to_fit();
        self.places.shrink_to_fit();
        self.names.shrink_to_fit();
        self.lower.shrink_to_fit();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> VolumeIndex {
        let mut index = VolumeIndex::new("C:\\");
        // A child before its parent, as the MFT walk can give them
        index.insert(0x0002_0000_0000_0030, 0x0001_0000_0000_0020, "main.js", false);
        index.insert(0x0001_0000_0000_0020, 5, "Projects", true);
        index.insert(0x21, 0x20, "문서.txt", false);
        index
    }

    fn path_of(index: &VolumeIndex, name: &str) -> Option<String> {
        (0..index.entry_count()).find(|&i| index.entry(i).live() && index.name(i) == name).and_then(|i| index.path(i))
    }

    #[test]
    fn builds_paths_from_parents_given_in_any_order() {
        let index = sample();
        assert_eq!(index.len(), 3);
        assert_eq!(path_of(&index, "main.js").as_deref(), Some("C:\\Projects\\main.js"));
        assert_eq!(path_of(&index, "문서.txt").as_deref(), Some("C:\\Projects\\문서.txt"));
        assert_eq!(path_of(&index, "Projects").as_deref(), Some("C:\\Projects"));
    }

    #[test]
    fn leaves_out_ntfs_files_and_the_root() {
        let mut index = VolumeIndex::new("C:\\");
        index.insert(0, 5, "$MFT", false);
        index.insert(5, 5, ".", true);
        index.insert(11, 5, "$Extend", true);
        assert!(index.is_empty());
    }

    #[test]
    fn an_entry_below_a_missing_folder_has_no_path() {
        let mut index = VolumeIndex::new("C:\\");
        // Its parent (11, $Extend) is never listed
        index.insert(0x40, 11, "$ObjId", false);
        assert_eq!(index.len(), 1);
        assert_eq!(index.path(0), None);
    }

    #[test]
    fn a_parent_loop_ends_without_a_path() {
        let mut index = VolumeIndex::new("C:\\");
        index.insert(0x40, 0x41, "a", true);
        index.insert(0x41, 0x40, "b", true);
        assert_eq!(index.path(0), None);
    }

    #[test]
    fn rename_and_delete_update_paths() {
        let mut index = sample();
        // A rename arrives as the new name for the same reference (the old one is replaced)
        assert!(index.insert(0x0002_0000_0000_0030, 0x0001_0000_0000_0020, "index.js", false));
        assert_eq!(index.len(), 3);
        assert_eq!(path_of(&index, "main.js"), None);
        assert_eq!(path_of(&index, "index.js").as_deref(), Some("C:\\Projects\\index.js"));
        // Renaming the folder changes its children's paths
        index.insert(0x0001_0000_0000_0020, 5, "Work", true);
        assert_eq!(path_of(&index, "index.js").as_deref(), Some("C:\\Work\\index.js"));
        assert!(index.remove(0x21));
        assert!(!index.remove(0x21));
        assert_eq!(index.len(), 2);
        assert_eq!(path_of(&index, "문서.txt"), None);
        // Deleting the folder leaves its children without a path
        index.remove(0x0001_0000_0000_0020);
        assert_eq!(path_of(&index, "index.js"), None);
    }

    #[test]
    fn the_same_name_again_changes_nothing() {
        let mut index = sample();
        let before = index.entry_count();
        assert!(!index.insert(0x21, 0x20, "문서.txt", false));
        assert_eq!(index.entry_count(), before);
    }

    #[test]
    fn compact_keeps_live_entries_and_paths() {
        let mut index = sample();
        index.insert(0x0002_0000_0000_0030, 0x0001_0000_0000_0020, "index.js", false);
        index.remove(0x21);
        index.compact();
        assert_eq!(index.entry_count(), 2);
        assert_eq!(index.places.len(), 2);
        assert_eq!(path_of(&index, "index.js").as_deref(), Some("C:\\Projects\\index.js"));
        assert_eq!(index.lower_name(&index.entry(0)), b"projects");
    }

    #[test]
    fn record_numbers_drop_the_sequence_number() {
        assert_eq!(record_of(0x0005_0000_0000_1234), Some(0x1234));
        assert_eq!(record_of(0x0000_0001_0000_0000), None);
        assert_eq!(record_of(MAX_RECORD as u64), None);
        assert_eq!(record_of(MAX_RECORD as u64 - 1), Some(MAX_RECORD - 1));
    }
}
