//! Names the service must not hand to the user who turned it on. The service runs as SYSTEM and reads
//! every name in the MFT, including other accounts' profile folders. Per volume, a small tree of folder
//! paths says what to leave out: a `Block` folder and everything below it, or, below a `Guard` folder,
//! every child whose name is not on its allowed list (C:\Users keeps only the user's own folder and
//! Public; $Recycle.Bin keeps only the user's own SID). Entries left out get the ORPHAN place
//! (places.rs), which search never returns. Names are compared in ASCII lowercase and, when a non-ASCII
//! letter is involved, in Unicode lowercase (`same_name`).

use crate::index::{ascii_lower, VolumeIndex, NONE, ROOT_RECORD};
use std::collections::HashMap;

const MAX_RULE_DEPTH: usize = 32;

/// Names as NTFS compares them, closely enough: ASCII lowercase bytes first, then (only when either has a
/// non-ASCII letter) Unicode lowercase, so "Éric" in the profile list still names the folder "éric"
fn same_name(a: &[u8], b: &[u8]) -> bool {
    if a == b {
        return true;
    }
    if a.is_ascii() && b.is_ascii() {
        return false;
    }
    match (std::str::from_utf8(a), std::str::from_utf8(b)) {
        (Ok(a), Ok(b)) => a.to_lowercase() == b.to_lowercase(),
        _ => false,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Kind {
    /// Only a step on the way to deeper rules
    Pass,
    /// This folder and everything in it is left out
    Block,
    /// Children whose names are not listed are left out
    Guard(Vec<Vec<u8>>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Node {
    name: Vec<u8>,
    kind: Kind,
    children: Vec<Node>,
}

impl Node {
    fn new(name: Vec<u8>) -> Node {
        Node { name, kind: Kind::Pass, children: Vec::new() }
    }

    fn child(&self, name: &[u8]) -> Option<&Node> {
        self.children.iter().find(|child| same_name(&child.name, name))
    }

    fn walk_to(&mut self, parts: &[Vec<u8>]) -> &mut Node {
        let mut node = self;
        for part in parts {
            let position = match node.children.iter().position(|child| &child.name == part) {
                Some(position) => position,
                None => {
                    node.children.push(Node::new(part.clone()));
                    node.children.len() - 1
                }
            };
            node = &mut node.children[position];
        }
        node
    }
}

/// The rules for one volume
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rules {
    root: Node,
}

/// The accounts on this PC, from the registry's profile list
#[derive(Debug, Clone)]
pub struct Accounts {
    pub sid: String,
    /// The user's profile folder, e.g. `C:\Users\me`
    pub profile: String,
    /// Every other account's profile folder (other users, systemprofile, LocalService, ...)
    pub others: Vec<String>,
}

impl Accounts {
    /// `profiles` is every (SID, profile folder) pair; Err when `sid` is not one of them
    pub fn from_profiles(sid: &str, profiles: &[(String, String)]) -> Result<Accounts, String> {
        let own = profiles
            .iter()
            .find(|(each, _)| each.eq_ignore_ascii_case(sid))
            .ok_or_else(|| format!("no profile for {sid}"))?;
        let others = profiles.iter().filter(|(each, _)| !each.eq_ignore_ascii_case(sid)).map(|(_, path)| path.clone()).collect();
        Ok(Accounts { sid: sid.to_string(), profile: own.1.clone(), others })
    }
}

/// A person's account SID: a local or domain account (S-1-5-21-...) or a Microsoft Entra account
/// (S-1-12-1-...). Groups (Everyone S-1-1-0, Users S-1-5-32-545) and service accounts (S-1-5-18..20)
/// are refused: the pipe would open to every account they stand for.
pub fn valid_user_sid(sid: &str) -> bool {
    let Some(rest) = sid.strip_prefix("S-1-5-21-").or_else(|| sid.strip_prefix("S-1-12-1-")) else { return false };
    let parts: Vec<&str> = rest.split('-').collect();
    (2..=14).contains(&parts.len())
        && parts.iter().all(|part| !part.is_empty() && part.len() <= 10 && part.bytes().all(|byte| byte.is_ascii_digit()))
}

/// `X:\a\b` → ('X', ["a", "b"]) lowercased; None for anything that is not a drive path
fn split_path(path: &str) -> Option<(char, Vec<Vec<u8>>)> {
    let bytes = path.as_bytes();
    if bytes.len() < 2 || !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' {
        return None;
    }
    let letter = bytes[0].to_ascii_uppercase() as char;
    let parts: Vec<Vec<u8>> = path[2..]
        .split(['\\', '/'])
        .filter(|part| !part.is_empty() && *part != ".")
        .map(|part| ascii_lower(part.as_bytes()))
        .collect();
    if parts.iter().any(|part| part == b"..") {
        return None;
    }
    Some((letter, parts))
}

impl Rules {
    fn empty() -> Rules {
        Rules { root: Node::new(Vec::new()) }
    }

    fn block(&mut self, parts: &[Vec<u8>]) {
        if !parts.is_empty() {
            let node = self.root.walk_to(parts);
            node.kind = Kind::Block;
            node.children.clear();
        }
    }

    fn guard(&mut self, parts: &[Vec<u8>], allowed: &[Vec<u8>]) {
        let node = self.root.walk_to(parts);
        match &mut node.kind {
            Kind::Block => {}
            Kind::Guard(list) => list.extend(allowed.iter().cloned()),
            kind @ Kind::Pass => *kind = Kind::Guard(allowed.to_vec()),
        }
    }

    /// The rules for the volume `letter`
    pub fn for_volume(letter: char, accounts: &Accounts) -> Rules {
        let letter = letter.to_ascii_uppercase();
        let mut rules = Rules::empty();
        rules.block(&[b"system volume information".to_vec()]);
        rules.guard(&[b"$recycle.bin".to_vec()], &[ascii_lower(accounts.sid.as_bytes())]);
        for other in &accounts.others {
            if let Some((on, mut parts)) = split_path(other)
                && on == letter
            {
                rules.block(&parts);
                // SYSTEM's profile in system32 has a 32-bit twin under SysWOW64 that is not listed
                if parts.len() > 2 && parts[1] == b"system32" {
                    parts[1] = b"syswow64".to_vec();
                    rules.block(&parts);
                }
            }
        }
        if let Some((on, parts)) = split_path(&accounts.profile)
            && on == letter
            && parts.len() >= 2
        {
            let (own, parent) = parts.split_last().expect("two parts");
            rules.guard(parent, &[own.clone(), b"public".to_vec()]);
        }
        rules
    }
}

/// What the rules leave out of one index right now
pub(crate) struct Resolved {
    /// Entries (indices) left out with everything below them
    pub(crate) blocked: Vec<usize>,
    /// Folder records the rules look into: a new or moved entry directly in one of them may change
    /// what is left out, so the index settles its places again
    pub(crate) watched: Vec<u32>,
}

impl VolumeIndex {
    /// Finds the entries the rules name, one MFT-sized pass per level of the rule tree
    pub(crate) fn resolve(&self, rules: &Rules) -> Resolved {
        let mut blocked = Vec::new();
        let mut watched = vec![ROOT_RECORD];
        let mut frontier: HashMap<u32, &Node> = HashMap::from([(ROOT_RECORD, &rules.root)]);
        for _ in 0..MAX_RULE_DEPTH {
            if frontier.values().all(|node| node.children.is_empty() && !matches!(node.kind, Kind::Guard(_))) {
                break;
            }
            let mut next: HashMap<u32, &Node> = HashMap::new();
            for (record, &index) in self.slots.iter().enumerate() {
                if index == NONE {
                    continue;
                }
                let entry = &self.entries[index as usize];
                let Some(node) = frontier.get(&entry.parent) else { continue };
                let name = self.lower_name(entry);
                if let Kind::Guard(allowed) = &node.kind
                    && !allowed.iter().any(|each| same_name(each, name))
                {
                    blocked.push(index as usize);
                    continue;
                }
                let Some(child) = node.child(name) else { continue };
                if child.kind == Kind::Block {
                    blocked.push(index as usize);
                } else if entry.is_dir() {
                    next.insert(record as u32, child);
                    watched.push(record as u32);
                }
            }
            if next.is_empty() {
                break;
            }
            frontier = next;
        }
        blocked.sort_unstable();
        watched.sort_unstable();
        Resolved { blocked, watched }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::journal::apply_all;
    use crate::search::{search, Query};
    use crate::usn::{UsnRecord, FILE_ATTRIBUTE_DIRECTORY, REASON_FILE_CREATE, REASON_RENAME_NEW_NAME};

    const ME: &str = "S-1-5-21-1-2-3-1001";
    const OTHER: &str = "S-1-5-21-1-2-3-1002";

    fn accounts() -> Accounts {
        let profiles = [
            (ME.to_string(), "C:\\Users\\me".to_string()),
            (OTHER.to_string(), "C:\\Users\\kim".to_string()),
            ("S-1-5-18".to_string(), "C:\\Windows\\system32\\config\\systemprofile".to_string()),
            ("S-1-5-21-1-2-3-1003".to_string(), "D:\\Profiles\\lee".to_string()),
        ];
        Accounts::from_profiles(ME, &profiles).unwrap()
    }

    fn record(frn: u64, parent: u64, reason: u32, name: &str, dir: bool) -> UsnRecord {
        UsnRecord { frn, parent, usn: 0, timestamp: 0, reason, attributes: if dir { FILE_ATTRIBUTE_DIRECTORY } else { 0 }, name: name.to_string() }
    }

    /// C: with two users, the recycle bin, System Volume Information and the system profile
    fn drive_c() -> VolumeIndex {
        let mut c = VolumeIndex::with_rules("C:\\", Rules::for_volume('C', &accounts()));
        c.insert(0x20, 5, "Users", true);
        c.insert(0x21, 0x20, "me", true);
        c.insert(0x22, 0x21, "secret-me.txt", false);
        c.insert(0x23, 0x20, "Kim", true);
        c.insert(0x24, 0x23, "Documents", true);
        c.insert(0x25, 0x24, "secret-kim.txt", false);
        c.insert(0x26, 0x20, "Public", true);
        c.insert(0x27, 0x26, "secret-public.txt", false);
        c.insert(0x28, 0x20, "Default", true);
        c.insert(0x29, 0x28, "secret-default.txt", false);
        c.insert(0x30, 5, "$Recycle.Bin", true);
        c.insert(0x31, 0x30, ME, true);
        c.insert(0x32, 0x31, "secret-bin-me.txt", false);
        c.insert(0x33, 0x30, OTHER, true);
        c.insert(0x34, 0x33, "secret-bin-kim.txt", false);
        c.insert(0x40, 5, "System Volume Information", true);
        c.insert(0x41, 0x40, "secret-svi.txt", false);
        c.insert(0x50, 5, "Windows", true);
        c.insert(0x51, 0x50, "System32", true);
        c.insert(0x52, 0x51, "config", true);
        c.insert(0x53, 0x52, "systemprofile", true);
        c.insert(0x54, 0x53, "secret-system.txt", false);
        c.insert(0x55, 0x51, "secret-system32.txt", false);
        c.refresh_places();
        c
    }

    fn found(index: &VolumeIndex, text: &str) -> Vec<String> {
        search(std::slice::from_ref(index), &Query::parse(text, true).unwrap(), 50).hits.into_iter().map(|hit| hit.path).collect()
    }

    #[test]
    fn other_users_folders_are_left_out_and_the_users_own_and_public_stay() {
        let c = drive_c();
        let mut names: Vec<String> = found(&c, "secret").into_iter().collect();
        names.sort();
        assert_eq!(
            names,
            [
                "C:\\$Recycle.Bin\\S-1-5-21-1-2-3-1001\\secret-bin-me.txt",
                "C:\\Users\\Public\\secret-public.txt",
                "C:\\Users\\me\\secret-me.txt",
                "C:\\Windows\\System32\\secret-system32.txt",
            ]
        );
        // Nor the folders themselves
        assert!(found(&c, "kim").is_empty());
        assert!(found(&c, OTHER).is_empty());
        assert!(found(&c, "default").is_empty());
        assert!(found(&c, "system volume").is_empty());
        assert!(found(&c, "systemprofile").is_empty());
        assert_eq!(found(&c, "users"), ["C:\\Users"]);
    }

    #[test]
    fn a_profile_on_another_drive_is_left_out_there() {
        let mut d = VolumeIndex::with_rules("D:\\", Rules::for_volume('D', &accounts()));
        d.insert(0x20, 5, "Profiles", true);
        d.insert(0x21, 0x20, "lee", true);
        d.insert(0x22, 0x21, "secret-lee.txt", false);
        d.insert(0x23, 0x20, "shared.txt", false);
        // D:\Users is not where profiles live: nothing to guard
        d.insert(0x30, 5, "Users", true);
        d.insert(0x31, 0x30, "anyone.txt", false);
        d.refresh_places();
        assert!(found(&d, "secret-lee").is_empty());
        assert_eq!(found(&d, "shared"), ["D:\\Profiles\\shared.txt"]);
        assert_eq!(found(&d, "anyone"), ["D:\\Users\\anyone.txt"]);
    }

    #[test]
    fn a_folder_created_later_under_users_is_left_out_at_once() {
        let mut c = drive_c();
        apply_all(&mut c, &[record(0x60, 0x20, REASON_FILE_CREATE, "newguy", true), record(0x61, 0x60, REASON_FILE_CREATE, "secret-new.txt", false)]);
        assert!(found(&c, "newguy").is_empty());
        assert!(found(&c, "secret-new").is_empty());
        // A file the other user writes later
        apply_all(&mut c, &[record(0x62, 0x24, REASON_FILE_CREATE, "secret-kim-2.txt", false)]);
        assert!(found(&c, "secret-kim-2").is_empty());
    }

    #[test]
    fn moving_a_folder_into_another_users_folder_hides_it_and_out_shows_it() {
        let mut c = drive_c();
        apply_all(&mut c, &[record(0x70, 0x21, REASON_FILE_CREATE, "work", true), record(0x71, 0x70, REASON_FILE_CREATE, "plan.md", false)]);
        assert_eq!(found(&c, "plan.md"), ["C:\\Users\\me\\work\\plan.md"]);
        apply_all(&mut c, &[record(0x70, 0x24, REASON_RENAME_NEW_NAME, "work", true)]);
        assert!(found(&c, "plan.md").is_empty());
        apply_all(&mut c, &[record(0x70, 0x21, REASON_RENAME_NEW_NAME, "work", true)]);
        assert_eq!(found(&c, "plan.md"), ["C:\\Users\\me\\work\\plan.md"]);
    }

    #[test]
    fn a_users_folder_made_after_the_walk_is_guarded() {
        let mut c = VolumeIndex::with_rules("C:\\", Rules::for_volume('C', &accounts()));
        c.refresh_places();
        apply_all(
            &mut c,
            &[
                record(0x20, 5, REASON_FILE_CREATE, "Users", true),
                record(0x21, 0x20, REASON_FILE_CREATE, "kim", true),
                record(0x22, 0x21, REASON_FILE_CREATE, "secret-kim.txt", false),
            ],
        );
        assert!(found(&c, "secret-kim").is_empty());
        // Renamed to the user's own name, it is the user's folder now
        apply_all(&mut c, &[record(0x21, 0x20, REASON_RENAME_NEW_NAME, "me", true)]);
        assert_eq!(found(&c, "secret-kim"), ["C:\\Users\\me\\secret-kim.txt"]);
    }

    #[test]
    fn names_are_matched_without_ascii_case() {
        let mut c = VolumeIndex::with_rules("C:\\", Rules::for_volume('C', &accounts()));
        c.insert(0x20, 5, "USERS", true);
        c.insert(0x21, 0x20, "ME", true);
        c.insert(0x22, 0x21, "mine.txt", false);
        c.insert(0x23, 0x20, "KIM", true);
        c.insert(0x24, 0x23, "theirs.txt", false);
        c.refresh_places();
        assert_eq!(found(&c, "mine"), ["C:\\USERS\\ME\\mine.txt"]);
        assert!(found(&c, "theirs").is_empty());
    }

    #[test]
    fn the_32_bit_twin_of_a_system32_profile_is_left_out_too() {
        let mut c = VolumeIndex::with_rules("C:\\", Rules::for_volume('C', &accounts()));
        c.insert(0x50, 5, "Windows", true);
        c.insert(0x51, 0x50, "SysWOW64", true);
        c.insert(0x52, 0x51, "config", true);
        c.insert(0x53, 0x52, "systemprofile", true);
        c.insert(0x54, 0x53, "secret-wow.txt", false);
        c.insert(0x55, 0x52, "other.txt", false);
        c.refresh_places();
        assert!(found(&c, "systemprofile").is_empty());
        assert!(found(&c, "secret-wow").is_empty());
        assert_eq!(found(&c, "other.txt"), ["C:\\Windows\\SysWOW64\\config\\other.txt"]);
    }

    #[test]
    fn non_ascii_case_differences_do_not_unblock_a_profile_or_hide_ones_own() {
        let profiles = [
            (ME.to_string(), "C:\\Users\\Ärger".to_string()),
            (OTHER.to_string(), "D:\\Profiles\\Éric".to_string()),
        ];
        let accounts = Accounts::from_profiles(ME, &profiles).unwrap();
        let mut d = VolumeIndex::with_rules("D:\\", Rules::for_volume('D', &accounts));
        d.insert(0x20, 5, "Profiles", true);
        d.insert(0x21, 0x20, "éric", true);
        d.insert(0x22, 0x21, "secret-eric.txt", false);
        d.refresh_places();
        assert!(found(&d, "secret-eric").is_empty());
        let mut c = VolumeIndex::with_rules("C:\\", Rules::for_volume('C', &accounts));
        c.insert(0x20, 5, "Users", true);
        c.insert(0x21, 0x20, "ärger", true);
        c.insert(0x22, 0x21, "mine.txt", false);
        c.refresh_places();
        assert_eq!(found(&c, "mine"), ["C:\\Users\\ärger\\mine.txt"]);
    }

    #[test]
    fn rules_can_be_replaced_while_running() {
        let mut d = VolumeIndex::with_rules("D:\\", Rules::for_volume('D', &accounts()));
        d.insert(0x20, 5, "Profiles", true);
        d.insert(0x21, 0x20, "park", true);
        d.insert(0x22, 0x21, "secret-park.txt", false);
        d.refresh_places();
        assert_eq!(found(&d, "secret-park"), ["D:\\Profiles\\park\\secret-park.txt"]);
        // An account made after the service started
        let mut later = accounts();
        later.others.push("D:\\Profiles\\park".into());
        d.set_rules(Rules::for_volume('D', &later));
        assert!(found(&d, "secret-park").is_empty());
    }

    #[test]
    fn the_users_sid_must_have_a_profile() {
        assert!(Accounts::from_profiles("S-1-5-21-9", &[(ME.into(), "C:\\Users\\me".into())]).is_err());
        let accounts = Accounts::from_profiles(&ME.to_lowercase(), &[(ME.into(), "C:\\Users\\me".into())]).unwrap();
        assert_eq!(accounts.profile, "C:\\Users\\me");
        assert!(accounts.others.is_empty());
    }

    #[test]
    fn only_personal_account_sids_are_accepted() {
        assert!(valid_user_sid(ME));
        assert!(valid_user_sid("S-1-12-1-1234567890-1234567890-1234567890-1234567890"));
        for refused in ["S-1-1-0", "S-1-5-11", "S-1-5-32-545", "S-1-5-18", "S-1-5-21-", "S-1-5-21-1", "S-1-5-21-1-2-3-x", "s-1-5-21-1-2-3-4", "S-1-5-21-1-2;(A;;GA;;;WD)", "S-1-5-21-12345678901-1"] {
            assert!(!valid_user_sid(refused), "{refused}");
        }
    }

    #[test]
    fn paths_that_are_not_drive_paths_add_no_rule() {
        assert_eq!(split_path("\\\\server\\share\\x"), None);
        assert_eq!(split_path("C:\\Users\\..\\x"), None);
        assert_eq!(split_path("c:/Users/Me/"), Some(('C', vec![b"users".to_vec(), b"me".to_vec()])));
    }
}
