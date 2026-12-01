//! Where an entry sits, for ranking: its depth below the volume root and whether it is inside a folder
//! that is mostly noise to someone looking for their own files (Windows, WindowsApps, a Temp folder,
//! node_modules, .git). One byte per entry: bit 7 noisy, bits 0..7 depth (ORPHAN: does not reach the root).

use crate::index::{VolumeIndex, ROOT_RECORD};

pub const UNKNOWN: u8 = 0xFF;
pub const ORPHAN: u8 = 0x7F;
pub const ROOT_PLACE: u8 = 0;
const NOISY: u8 = 0x80;
const MAX_DEPTH: u8 = 0x7E;
const MAX_WALK: usize = 256;

/// Folders directly in a volume's root that hold the system's files, not the user's
const TOP_LEVEL_NOISE: &[&[u8]] = &[
    b"windows",
    b"$recycle.bin",
    b"programdata",
    b"system volume information",
    b"recovery",
    b"$windows.~bt",
    b"$windows.~ws",
    b"$winreagent",
    b"config.msi",
    b"perflogs",
    b"msocache",
];
/// Folders that are noise wherever they are
const NOISE_ANYWHERE: &[&[u8]] = &[b"windowsapps", b"node_modules", b".git", b"__pycache__"];

pub fn depth(place: u8) -> u8 {
    place & 0x7F
}

pub fn is_noisy(place: u8) -> bool {
    place != UNKNOWN && place & NOISY != 0
}

/// Is `name` (lowercase) noise, given its parent's lowercase name (None when the parent is the root)
pub fn noisy_name(name: &[u8], parent: Option<&[u8]>) -> bool {
    if NOISE_ANYWHERE.contains(&name) {
        return true;
    }
    match parent {
        None => TOP_LEVEL_NOISE.contains(&name),
        // %LOCALAPPDATA%\Temp
        Some(parent) => name == b"temp" && parent == b"local",
    }
}

/// The place of an entry under a folder whose place is `parent`
pub fn child(parent: u8, noisy: bool) -> u8 {
    if parent == ORPHAN || parent == UNKNOWN {
        return parent;
    }
    let depth = (depth(parent) + 1).min(MAX_DEPTH);
    depth | if noisy || parent & NOISY != 0 { NOISY } else { 0 }
}

impl VolumeIndex {
    /// The place of a new entry under the folder record `parent`, or UNKNOWN when that folder is not
    /// listed yet or its own place is not known (refresh_places settles it)
    pub(crate) fn place_under(&self, parent: u32, lower_name: &[u8]) -> u8 {
        if parent == ROOT_RECORD {
            return child(ROOT_PLACE, noisy_name(lower_name, None));
        }
        let Some(folder) = self.slot(parent) else { return UNKNOWN };
        let place = self.places[folder];
        if place == UNKNOWN || self.stale {
            return UNKNOWN;
        }
        child(place, noisy_name(lower_name, Some(self.lower_name(&self.entries[folder]))))
    }

    /// Works out every entry's place again, each folder once (after the MFT walk, or after a folder moved)
    /// and leaves out (ORPHAN) what the privacy rules name, with everything below it
    pub fn refresh_places(&mut self) {
        let resolved = self.rules.as_ref().map(|rules| self.resolve(rules));
        let blocked: &[usize] = resolved.as_ref().map_or(&[], |resolved| &resolved.blocked);
        let mut places = vec![UNKNOWN; self.entries.len()];
        let mut chain = Vec::new();
        for start in 0..self.entries.len() {
            if places[start] != UNKNOWN {
                continue;
            }
            chain.clear();
            let mut current = start;
            // Walk up to the root or to a folder whose place is already known
            let base = loop {
                if chain.len() >= MAX_WALK {
                    break ORPHAN;
                }
                let entry = self.entries[current];
                if !entry.live() {
                    break ORPHAN;
                }
                chain.push(current);
                if entry.parent == ROOT_RECORD {
                    break ROOT_PLACE;
                }
                let Some(folder) = self.slot(entry.parent) else { break ORPHAN };
                if places[folder] != UNKNOWN {
                    break places[folder];
                }
                current = folder;
            };
            if chain.is_empty() {
                places[start] = ORPHAN;
                continue;
            }
            // Then down again: each entry's parent is the next one up in the chain
            let mut parent_place = base;
            for &index in chain.iter().rev() {
                let entry = self.entries[index];
                let parent_name = if entry.parent == ROOT_RECORD {
                    None
                } else {
                    self.slot(entry.parent).map(|folder| self.lower_name(&self.entries[folder]))
                };
                let place = if !blocked.is_empty() && blocked.binary_search(&index).is_ok() {
                    ORPHAN
                } else {
                    child(parent_place, noisy_name(self.lower_name(&entry), parent_name))
                };
                places[index] = place;
                parent_place = place;
            }
        }
        self.places = places;
        self.watched = resolved.map(|resolved| resolved.watched).unwrap_or_default();
        self.stale = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place_of(index: &VolumeIndex, name: &str) -> u8 {
        let found = (0..index.entry_count()).find(|&i| index.entry(i).live() && index.name(i) == name).expect("listed");
        index.place(found)
    }

    #[test]
    fn depth_and_noise_follow_the_folders() {
        let mut index = VolumeIndex::new("C:\\");
        // Children first, as the MFT walk can give them
        index.insert(0x23, 0x22, "main.js", false);
        index.insert(0x22, 0x21, "System32", true);
        index.insert(0x21, 5, "Windows", true);
        index.insert(0x33, 0x32, "app.js", false);
        index.insert(0x32, 0x31, "src", true);
        index.insert(0x31, 5, "work", true);
        index.insert(0x40, 0x41, "orphan.txt", false);
        assert!(index.is_stale());
        index.refresh_places();
        assert!(!index.is_stale());
        assert_eq!(depth(place_of(&index, "main.js")), 3);
        assert!(is_noisy(place_of(&index, "main.js")));
        assert!(is_noisy(place_of(&index, "Windows")));
        assert_eq!(depth(place_of(&index, "app.js")), 3);
        assert!(!is_noisy(place_of(&index, "app.js")));
        assert_eq!(place_of(&index, "orphan.txt"), ORPHAN);
    }

    #[test]
    fn a_new_entry_under_a_known_folder_gets_its_place_at_once() {
        let mut index = VolumeIndex::new("D:\\");
        index.insert(0x20, 5, "repo", true);
        index.insert(0x21, 0x20, "node_modules", true);
        index.insert(0x22, 0x21, "package.json", false);
        assert!(!index.is_stale());
        assert_eq!(depth(place_of(&index, "package.json")), 3);
        assert!(is_noisy(place_of(&index, "package.json")));
        assert!(!is_noisy(place_of(&index, "repo")));
    }

    #[test]
    fn moving_a_folder_out_of_a_noisy_one_clears_the_noise_after_refresh() {
        let mut index = VolumeIndex::new("C:\\");
        index.insert(0x20, 5, "Users", true);
        index.insert(0x21, 0x20, "me", true);
        index.insert(0x22, 0x21, "AppData", true);
        index.insert(0x23, 0x22, "Local", true);
        index.insert(0x24, 0x23, "Temp", true);
        index.insert(0x25, 0x24, "draft", true);
        index.insert(0x26, 0x25, "notes.md", false);
        assert!(is_noisy(place_of(&index, "notes.md")));
        // draft moves to C:\Users\me\draft
        index.insert(0x25, 0x21, "draft", true);
        assert!(index.is_stale());
        index.refresh_places();
        assert!(!is_noisy(place_of(&index, "notes.md")));
        assert_eq!(depth(place_of(&index, "notes.md")), 4);
    }

    #[test]
    fn only_local_temp_and_top_level_system_folders_are_noise() {
        assert!(noisy_name(b"temp", Some(b"local")));
        assert!(!noisy_name(b"temp", Some(b"project")));
        assert!(noisy_name(b"windows", None));
        assert!(!noisy_name(b"windows", Some(b"docs")));
        assert!(noisy_name(b".git", Some(b"repo")));
    }
}
