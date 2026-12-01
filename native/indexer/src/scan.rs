//! The `scan` command: index every NTFS drive once and report what it cost.

use crate::index::VolumeIndex;
use crate::search::{search, Query};
use crate::volume::{ntfs_fixed_drives, Volume};
use serde_json::{json, Value};
use std::io::Write;
use std::time::Instant;
use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
use windows::Win32::System::Threading::GetCurrentProcess;

const SEARCH_ROUNDS: usize = 5;

fn memory() -> (usize, usize) {
    let mut counters = PROCESS_MEMORY_COUNTERS { cb: size_of::<PROCESS_MEMORY_COUNTERS>() as u32, ..Default::default() };
    let read = unsafe { GetProcessMemoryInfo(GetCurrentProcess(), &mut counters, counters.cb) };
    if read.is_err() {
        return (0, 0);
    }
    (counters.WorkingSetSize, counters.PeakWorkingSetSize)
}

/// Progress lines written as they happen (`<out>.log`): an elevated run has no console to read
struct Progress(Option<std::fs::File>);

impl Progress {
    fn line(&mut self, text: &str) {
        if let Some(file) = self.0.as_mut() {
            let _ = writeln!(file, "{text}");
            let _ = file.flush();
        }
    }
}

const PROGRESS_EVERY: usize = 500_000;

fn index_drive(letter: char, progress: &mut Progress) -> (Option<VolumeIndex>, Value) {
    let started = Instant::now();
    progress.line(&format!("{letter}: open"));
    let volume = match Volume::open(letter) {
        Ok(volume) => volume,
        Err(error) => return (None, json!({ "root": format!("{letter}:\\"), "error": format!("open: {error}") })),
    };
    let journal = volume.journal();
    progress.line(&format!("{letter}: journal {journal:?}"));
    let high_usn = journal.as_ref().map(|journal| journal.next_usn).unwrap_or(i64::MAX);
    let mut index = VolumeIndex::new(&format!("{}:\\", volume.letter()));
    let mut records = 0usize;
    let walked = volume.walk(high_usn, |record| {
        records += 1;
        if records.is_multiple_of(PROGRESS_EVERY) {
            progress.line(&format!("{letter}: {records} records, {} ms, last frn {:#x}", started.elapsed().as_millis(), record.frn));
        }
        index.insert_with_attributes(record.frn, record.parent, &record.name, record.attributes);
    });
    progress.line(&format!("{letter}: done {records} records in {} ms, walk {walked:?}", started.elapsed().as_millis()));
    let placed = Instant::now();
    index.refresh_places();
    let places_ms = placed.elapsed().as_millis() as u64;
    index.shrink();
    let report = json!({
        "root": index.root(),
        "records": records,
        "entries": index.len(),
        "indexBytes": index.memory_bytes(),
        "ms": started.elapsed().as_millis() as u64,
        "placesMs": places_ms,
        "journal": journal.as_ref().map(|journal| json!({ "id": journal.id, "nextUsn": journal.next_usn })).unwrap_or(Value::Null),
        "journalError": journal.err().map(|error| error.to_string()),
        "error": walked.err().map(|error| format!("walk: {error}")),
    });
    (Some(index), report)
}

fn time_search(volumes: &[VolumeIndex], text: &str) -> Value {
    let Some(query) = Query::parse(text, true) else { return json!({ "query": text, "error": "empty or too long" }) };
    let mut times = Vec::with_capacity(SEARCH_ROUNDS);
    let mut outcome = None;
    for _ in 0..SEARCH_ROUNDS {
        let started = Instant::now();
        outcome = Some(search(volumes, &query, 200));
        times.push(started.elapsed().as_secs_f64() * 1000.0);
    }
    let outcome = outcome.expect("searched at least once");
    times.sort_by(f64::total_cmp);
    json!({
        "query": text,
        "minMs": times[0],
        "medianMs": times[times.len() / 2],
        "total": outcome.total,
        "top": outcome.hits.iter().take(5).map(|hit| hit.path.clone()).collect::<Vec<_>>(),
    })
}

pub fn run(args: &[String]) -> i32 {
    let mut queries = Vec::new();
    let mut out = None;
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        match arg.as_str() {
            "--query" => queries.extend(rest.next().cloned()),
            "--out" => out = rest.next().cloned(),
            other => {
                eprintln!("unknown argument: {other}");
                return 2;
            }
        }
    }
    let mut progress = Progress(out.as_ref().and_then(|path| std::fs::File::create(format!("{path}.log")).ok()));
    progress.line(&format!("started, drives {:?}", ntfs_fixed_drives()));
    let (_, before_peak) = memory();
    let started = Instant::now();
    let mut volumes = Vec::new();
    let mut drives = Vec::new();
    for letter in ntfs_fixed_drives() {
        let (index, report) = index_drive(letter, &mut progress);
        volumes.extend(index);
        drives.push(report);
    }
    let index_ms = started.elapsed().as_millis() as u64;
    let (working_set, peak) = memory();
    progress.line(&format!("indexed in {index_ms} ms, searching"));
    let searches: Vec<Value> = queries.iter().map(|text| time_search(&volumes, text)).collect();
    progress.line("searched");
    let report = json!({
        "version": env!("CARGO_PKG_VERSION"),
        "drives": drives,
        "totalEntries": volumes.iter().map(VolumeIndex::len).sum::<usize>(),
        "indexBytes": volumes.iter().map(VolumeIndex::memory_bytes).sum::<usize>(),
        "indexMs": index_ms,
        "workingSetBytes": working_set,
        "peakWorkingSetBytes": peak,
        "startPeakWorkingSetBytes": before_peak,
        "searches": searches,
    });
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
