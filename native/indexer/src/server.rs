//! What the service runs: one thread per NTFS volume reads its MFT and then follows its USN journal,
//! and the pipe answers searches over whatever is indexed so far. Also `console --user SID`, the same
//! without the service (run in an administrator terminal while developing).

use crate::index::VolumeIndex;
use crate::journal::apply_all;
use crate::live::{open_indexed, Changes};
use crate::pipe::Server;
use crate::privacy::{valid_user_sid, Accounts, Rules};
use crate::protocol::Backend;
use crate::registry::profiles;
use crate::search::{search_in, Outcome, Query};
use crate::volume::ntfs_fixed_drives;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

// Well inside the 1 s goal, and few enough wake-ups for a process that runs all day
const FOLLOW_EVERY: Duration = Duration::from_millis(200);
const RETRY_EVERY: Duration = Duration::from_secs(60);
// An account added after the service started gets its folder left out by the next look at the profile list
const PROFILES_EVERY: Duration = Duration::from_secs(300);

struct Slot {
    root: String,
    index: RwLock<Option<VolumeIndex>>,
    error: RwLock<Option<String>>,
    rules: RwLock<Rules>,
}

pub struct State {
    slots: Vec<Slot>,
    /// One search at a time: a query that matches nearly everything holds memory and every core for a moment
    searching: Mutex<()>,
}

impl Backend for State {
    fn status(&self) -> Value {
        let volumes: Vec<Value> = self
            .slots
            .iter()
            .map(|slot| {
                let index = slot.index.read().unwrap_or_else(|poisoned| poisoned.into_inner());
                let mut volume = json!({ "root": slot.root, "ready": index.is_some(), "entries": index.as_ref().map_or(0, VolumeIndex::len) });
                if let Some(error) = slot.error.read().unwrap_or_else(|poisoned| poisoned.into_inner()).as_ref() {
                    volume["error"] = error.clone().into();
                }
                volume
            })
            .collect();
        let ready = volumes.iter().all(|volume| volume["ready"] == true);
        json!({ "ready": ready, "volumes": volumes })
    }

    fn search(&self, query: &Query, limit: usize) -> Outcome {
        let _one = self.searching.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let guards: Vec<_> = self.slots.iter().map(|slot| slot.index.read().unwrap_or_else(|poisoned| poisoned.into_inner())).collect();
        let indexes: Vec<&VolumeIndex> = guards.iter().filter_map(|guard| guard.as_ref()).collect();
        search_in(&indexes, query, limit)
    }
}

fn set<T>(lock: &RwLock<T>, value: T) {
    *lock.write().unwrap_or_else(|poisoned| poisoned.into_inner()) = value;
}

fn rules_of(slot: &Slot) -> Rules {
    slot.rules.read().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
}

/// Reads the profile list again every few minutes and applies changed rules to each volume
fn watch_profiles(state: Arc<State>, sid: String, letters: Vec<char>) {
    loop {
        std::thread::sleep(PROFILES_EVERY);
        let Ok(accounts) = profiles().and_then(|list| Accounts::from_profiles(&sid, &list)) else { continue };
        for (slot, &letter) in state.slots.iter().zip(&letters) {
            let rules = Rules::for_volume(letter, &accounts);
            if rules == rules_of(slot) {
                continue;
            }
            set(&slot.rules, rules.clone());
            if let Some(index) = slot.index.write().unwrap_or_else(|poisoned| poisoned.into_inner()).as_mut() {
                index.set_rules(rules);
            }
        }
    }
}

/// Indexes one volume, then keeps it current; on a failure waits and starts over
fn follow(state: Arc<State>, number: usize, letter: char) {
    let slot = &state.slots[number];
    loop {
        let (mut live, index) = match open_indexed(letter, Some(rules_of(slot))) {
            Ok(opened) => opened,
            Err(error) => {
                set(&slot.error, Some(error.to_string()));
                std::thread::sleep(RETRY_EVERY);
                continue;
            }
        };
        set(&slot.index, Some(index));
        set(&slot.error, None);
        loop {
            std::thread::sleep(FOLLOW_EVERY);
            match live.changes() {
                Ok(Changes::Records(records)) if records.is_empty() => {}
                Ok(Changes::Records(records)) => {
                    let mut index = slot.index.write().unwrap_or_else(|poisoned| poisoned.into_inner());
                    if let Some(index) = index.as_mut() {
                        apply_all(index, &records);
                    }
                }
                Ok(Changes::Rebuilt(mut index)) => {
                    // Walked with the rules of when the volume was opened: use the current ones
                    index.set_rules(rules_of(slot));
                    set(&slot.index, Some(*index));
                }
                Err(error) => {
                    set(&slot.error, Some(error.to_string()));
                    break;
                }
            }
        }
        std::thread::sleep(RETRY_EVERY);
    }
}

/// The pipe is bound and the volumes are being indexed; `run` answers clients
pub struct Prepared {
    server: Server,
    state: Arc<State>,
}

impl Prepared {
    /// Answers clients until the process ends
    pub fn run(self) -> Result<(), String> {
        self.server.run(self.state)
    }
}

/// Binds the pipe for `sid` and starts indexing every NTFS volume. Err before anything starts when
/// the SID is not a user with a profile or another program has the pipe name.
pub fn prepare(sid: &str) -> Result<Prepared, String> {
    if !valid_user_sid(sid) {
        return Err(format!("not a user account SID: {sid}"));
    }
    let accounts = Accounts::from_profiles(sid, &profiles()?)?;
    let server = Server::bind(sid)?;
    let letters = ntfs_fixed_drives();
    let state = Arc::new(State {
        slots: letters
            .iter()
            .map(|&letter| Slot {
                root: format!("{letter}:\\"),
                index: RwLock::new(None),
                error: RwLock::new(None),
                rules: RwLock::new(Rules::for_volume(letter, &accounts)),
            })
            .collect(),
        searching: Mutex::new(()),
    });
    for (number, &letter) in letters.iter().enumerate() {
        let state = Arc::clone(&state);
        std::thread::spawn(move || follow(state, number, letter));
    }
    let (watched, sid) = (Arc::clone(&state), sid.to_string());
    std::thread::spawn(move || watch_profiles(watched, sid, letters));
    Ok(Prepared { server, state })
}

/// `console --user SID`
pub fn console(args: &[String]) -> i32 {
    let sid = match args {
        [flag, sid] if flag == "--user" => sid,
        _ => {
            eprintln!("usage: ezshell-indexer console --user <SID>");
            return 2;
        }
    };
    match prepare(sid).and_then(Prepared::run) {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("{error}");
            1
        }
    }
}
