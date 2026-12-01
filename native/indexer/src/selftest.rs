//! `selftest --dir DIR [--out FILE]`: index DIR's volume, then create, rename and delete a file and a
//! folder inside DIR, timing how long each change takes to show in search (run as administrator).

use crate::index::VolumeIndex;
use crate::journal::apply_all;
use crate::live::{open_indexed, Changes, Live};
use crate::search::{search, Query};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const WAIT_LIMIT: Duration = Duration::from_secs(5);
const POLL: Duration = Duration::from_millis(20);

struct Run {
    live: Live,
    index: VolumeIndex,
}

impl Run {
    /// Follows the journal until `done` holds; the milliseconds it took, or None past the limit
    fn wait(&mut self, done: impl Fn(&VolumeIndex) -> bool) -> Result<Option<u64>, String> {
        let started = Instant::now();
        while started.elapsed() < WAIT_LIMIT {
            match self.live.changes().map_err(|error| error.to_string())? {
                Changes::Records(records) => {
                    apply_all(&mut self.index, &records);
                }
                Changes::Rebuilt(index) => self.index = *index,
            }
            if done(&self.index) {
                return Ok(Some(started.elapsed().as_millis() as u64));
            }
            std::thread::sleep(POLL);
        }
        Ok(None)
    }
}

/// Whether a search for `word` finds a path ending in `tail`
fn finds(index: &VolumeIndex, word: &str, tail: &str) -> bool {
    let Some(query) = Query::parse(word, true) else { return false };
    let tail = format!("\\{tail}").to_ascii_lowercase();
    search(std::slice::from_ref(index), &query, 50).hits.iter().any(|hit| hit.path.to_ascii_lowercase().ends_with(&tail))
}

fn step(name: &str, outcome: Result<Option<u64>, String>) -> Value {
    match outcome {
        Ok(Some(ms)) => json!({ "step": name, "ms": ms }),
        Ok(None) => json!({ "step": name, "error": "not seen within 5 s" }),
        Err(error) => json!({ "step": name, "error": error }),
    }
}

fn io_step(name: &str, result: std::io::Result<()>) -> Option<Value> {
    result.err().map(|error| json!({ "step": name, "error": error.to_string() }))
}

fn steps(run: &mut Run, dir: &Path, id: &str) -> Vec<Value> {
    let file = format!("ezsh-selftest-{id}.txt");
    let renamed = format!("ezsh-selftest-{id}-renamed.txt");
    let folder = format!("ezsh-selftest-dir-{id}");
    let moved = format!("ezsh-selftest-moved-{id}");
    let inner = format!("inner-{id}.txt");
    let mut out = Vec::new();

    if let Some(failed) = io_step("create file", std::fs::write(dir.join(&file), b"x")) {
        return vec![failed];
    }
    out.push(step("create file", run.wait(|index| finds(index, &file, &file))));

    if let Some(failed) = io_step("rename file", std::fs::rename(dir.join(&file), dir.join(&renamed))) {
        out.push(failed);
        return out;
    }
    out.push(step("rename file", run.wait(|index| finds(index, &renamed, &renamed) && !finds(index, &file, &file))));

    let made = std::fs::create_dir(dir.join(&folder)).and_then(|()| std::fs::write(dir.join(&folder).join(&inner), b"x"));
    if let Some(failed) = io_step("create folder", made) {
        out.push(failed);
        return out;
    }
    let in_folder = format!("{folder}\\{inner}");
    out.push(step("create folder with file", run.wait(|index| finds(index, &inner, &in_folder))));

    if let Some(failed) = io_step("rename folder", std::fs::rename(dir.join(&folder), dir.join(&moved))) {
        out.push(failed);
        return out;
    }
    let in_moved = format!("{moved}\\{inner}");
    out.push(step("rename folder (file path follows)", run.wait(|index| finds(index, &inner, &in_moved) && !finds(index, &inner, &in_folder))));

    if let Some(failed) = io_step("delete file", std::fs::remove_file(dir.join(&renamed))) {
        out.push(failed);
        return out;
    }
    out.push(step("delete file", run.wait(|index| !finds(index, &renamed, &renamed))));

    if let Some(failed) = io_step("delete folder", std::fs::remove_dir_all(dir.join(&moved))) {
        out.push(failed);
        return out;
    }
    out.push(step("delete folder", run.wait(|index| !finds(index, &inner, &in_moved))));
    out
}

pub fn run(args: &[String]) -> i32 {
    let mut dir = None;
    let mut out = None;
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        match arg.as_str() {
            "--dir" => dir = rest.next().map(PathBuf::from),
            "--out" => out = rest.next().cloned(),
            other => {
                eprintln!("unknown argument: {other}");
                return 2;
            }
        }
    }
    let Some(dir) = dir.filter(|dir| dir.is_dir()) else {
        eprintln!("--dir must be an existing folder");
        return 2;
    };
    let text = dir.to_string_lossy().to_string();
    let letter = match text.as_bytes() {
        [letter, b':', ..] if letter.is_ascii_alphabetic() => letter.to_ascii_uppercase() as char,
        _ => {
            eprintln!("--dir must start with a drive letter");
            return 2;
        }
    };
    let started = Instant::now();
    let report = match open_indexed(letter, None) {
        Err(error) => json!({ "error": format!("index {letter}: {error}") }),
        Ok((live, index)) => {
            let index_ms = started.elapsed().as_millis() as u64;
            let entries = index.len();
            let mut run = Run { live, index };
            let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|time| time.as_nanos()).unwrap_or(0);
            let id = format!("{}-{nanos}", std::process::id());
            json!({ "volume": format!("{}:\\", run.live.letter()), "entries": entries, "indexMs": index_ms, "steps": steps(&mut run, &dir, &id) })
        }
    };
    let text = serde_json::to_string_pretty(&report).unwrap_or_default();
    match out {
        Some(path) => {
            if let Err(error) = std::fs::write(&path, text) {
                eprintln!("could not write {path}: {error}");
                return 1;
            }
        }
        None => println!("{text}"),
    }
    0
}
