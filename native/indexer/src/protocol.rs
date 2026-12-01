//! The pipe protocol: one JSON object per line each way (docs/plan/2026-12-01-disk-index-service.md).
//!
//!   → {"id":1,"op":"status"}
//!   ← {"id":1,"version":"0.1.0","ready":true,"volumes":[{"root":"C:\\","entries":123,"ready":true}]}
//!   → {"id":2,"op":"search","query":"main.js","limit":200,"folders":false}
//!   ← {"id":2,"results":[{"path":"D:\\...\\main.js","folder":false}],"total":312,"truncated":true,"ms":12}
//!
//! A recent request returns file paths with their last recorded close time and kind.
//! The service never opens, reads or runs anything a client names.
//! Anything else (bad JSON, an unknown op, a field out of range, a line past MAX_LINE) gets an error
//! answer and the connection stays usable.

use crate::recent::{Hit as RecentHit, Kind};
use crate::search::{Outcome, Query, MAX_LIMIT};
use serde_json::{json, Map, Value};
use std::io::{self, BufRead};
use std::time::Instant;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
pub const MAX_LINE: usize = 4096;
pub const DEFAULT_LIMIT: usize = 200;

/// What the protocol needs from the service
pub trait Backend {
    /// `{"ready":bool,"volumes":[...]}`, without id and version
    fn status(&self) -> Value;
    fn search(&self, query: &Query, limit: usize) -> Outcome;
    fn recent(&self, query: &str, limit: usize) -> Vec<RecentHit>;
}

#[derive(Debug, PartialEq, Eq)]
pub enum Request {
    Status,
    Search { query: String, limit: usize, folders: bool },
    Recent { query: String, limit: usize },
}

pub enum Line {
    Text(Vec<u8>),
    /// More than MAX_LINE bytes before a newline; the rest of that line was skipped
    TooLong,
}

/// Reads newline-ended lines of at most MAX_LINE bytes, without holding more than that in memory
pub fn read_line(reader: &mut impl BufRead) -> io::Result<Option<Line>> {
    let mut line = Vec::new();
    let mut too_long = false;
    loop {
        let buffer = reader.fill_buf()?;
        if buffer.is_empty() {
            // The other end closed; a last line without a newline still counts
            return Ok(match (too_long, line.is_empty()) {
                (true, _) => Some(Line::TooLong),
                (false, true) => None,
                (false, false) => Some(Line::Text(line)),
            });
        }
        let (used, ended) = match memchr::memchr(b'\n', buffer) {
            Some(at) => (at + 1, true),
            None => (buffer.len(), false),
        };
        let part = &buffer[..if ended { used - 1 } else { used }];
        if !too_long {
            if line.len() + part.len() > MAX_LINE {
                too_long = true;
                line = Vec::new();
            } else {
                line.extend_from_slice(part);
            }
        }
        reader.consume(used);
        if ended {
            if too_long {
                return Ok(Some(Line::TooLong));
            }
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            return Ok(Some(Line::Text(line)));
        }
    }
}

fn field<'a>(object: &'a Map<String, Value>, name: &str) -> Option<&'a Value> {
    object.get(name).filter(|value| !value.is_null())
}

/// The request's id (a whole number, or null when missing) and the request, or why it was refused
pub fn parse(line: &[u8]) -> (Value, Result<Request, String>) {
    let Ok(Value::Object(object)) = serde_json::from_slice::<Value>(line) else {
        return (Value::Null, Err("not a JSON object".into()));
    };
    let id = match field(&object, "id") {
        None => Value::Null,
        Some(Value::Number(number)) if number.is_u64() => Value::Number(number.clone()),
        Some(_) => return (Value::Null, Err("id must be a whole number".into())),
    };
    let request = match field(&object, "op").and_then(Value::as_str) {
        Some("status") => Ok(Request::Status),
        Some("search") => parse_search(&object),
        Some("recent") => parse_recent(&object),
        Some(_) => Err("unknown op".into()),
        None => Err("op is missing".into()),
    };
    (id, request)
}

fn parse_search(object: &Map<String, Value>) -> Result<Request, String> {
    let query = field(object, "query").and_then(Value::as_str).ok_or("query must be text")?;
    let chars = query.chars().count();
    if chars == 0 || chars > crate::search::MAX_QUERY_CHARS {
        return Err(format!("query must be 1 to {} characters", crate::search::MAX_QUERY_CHARS));
    }
    let limit = parse_limit(object)?;
    let folders = match field(object, "folders") {
        None => false,
        Some(value) => value.as_bool().ok_or("folders must be true or false")?,
    };
    Ok(Request::Search { query: query.to_string(), limit, folders })
}

fn parse_recent(object: &Map<String, Value>) -> Result<Request, String> {
    let query = match object.get("query") {
        None => "",
        Some(value) => value.as_str().ok_or("query must be text")?,
    };
    if query.chars().count() > crate::search::MAX_QUERY_CHARS || query.contains('\0') {
        return Err(format!("query must be at most {} characters", crate::search::MAX_QUERY_CHARS));
    }
    Ok(Request::Recent { query: query.trim().into(), limit: parse_limit(object)? })
}

fn parse_limit(object: &Map<String, Value>) -> Result<usize, String> {
    match field(object, "limit") {
        None => Ok(DEFAULT_LIMIT),
        Some(value) => value.as_u64().filter(|&limit| (1..=MAX_LIMIT as u64).contains(&limit))
            .map(|limit| limit as usize).ok_or_else(|| format!("limit must be 1 to {MAX_LIMIT}")),
    }
}

fn error(id: Value, message: &str) -> String {
    json!({ "id": id, "error": message }).to_string()
}

/// Serialized JSON with every non-ASCII character written as \uXXXX (a surrogate pair past U+FFFF).
/// Outside strings JSON is ASCII already, so this only touches string contents. The answer then reads
/// the same whatever code page the reader assumes (PowerShell reads child output as CP949 here).
pub fn ascii_only(json: &str) -> String {
    use std::fmt::Write as _;
    let mut out = String::with_capacity(json.len());
    for character in json.chars() {
        if character.is_ascii() {
            out.push(character);
        } else {
            let mut units = [0u16; 2];
            for unit in character.encode_utf16(&mut units) {
                let _ = write!(out, "\\u{unit:04x}");
            }
        }
    }
    out
}

/// The answer line (without its newline, ASCII only) to one request line
pub fn answer(line: &Line, backend: &impl Backend) -> String {
    ascii_only(&answer_text(line, backend))
}

fn answer_text(line: &Line, backend: &impl Backend) -> String {
    let Line::Text(text) = line else { return error(Value::Null, "line too long") };
    let (id, request) = parse(text);
    match request {
        Err(message) => error(id, &message),
        Ok(Request::Status) => {
            let mut status = backend.status();
            if let Value::Object(object) = &mut status {
                object.insert("id".into(), id);
                object.insert("version".into(), VERSION.into());
            }
            status.to_string()
        }
        Ok(Request::Search { query, limit, folders }) => {
            let Some(query) = Query::parse(&query, folders) else { return error(id, "query has no words") };
            let started = Instant::now();
            let outcome = backend.search(&query, limit);
            let results: Vec<Value> = outcome.hits.iter().map(|hit| json!({ "path": hit.path, "folder": hit.folder })).collect();
            json!({
                "id": id,
                "results": results,
                "total": outcome.total,
                "truncated": outcome.truncated,
                "ms": started.elapsed().as_millis() as u64,
            })
            .to_string()
        }
        Ok(Request::Recent { query, limit }) => {
            let results: Vec<Value> = backend.recent(&query, limit).into_iter().map(|hit| {
                let kind = match hit.kind { Kind::Added => "added", Kind::Changed => "changed" };
                json!({ "path": hit.path, "time": hit.time, "kind": kind })
            }).collect();
            json!({ "id": id, "results": results }).to_string()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::search::Hit;
    use std::io::{BufReader, Cursor};

    struct Fake;

    impl Backend for Fake {
        fn status(&self) -> Value {
            json!({ "ready": true, "volumes": [{ "root": "C:\\", "entries": 3, "ready": true }] })
        }
        fn search(&self, _query: &Query, limit: usize) -> Outcome {
            let hits: Vec<Hit> = (0..limit.min(2)).map(|n| Hit { path: format!("C:\\a\\{n}.txt"), folder: false }).collect();
            Outcome { truncated: limit < 2, total: 2, hits }
        }
        fn recent(&self, query: &str, _limit: usize) -> Vec<RecentHit> {
            vec![RecentHit { path: format!("C:\\Downloads\\{query}자료.txt"), time: 1700000000000, kind: Kind::Changed }]
        }
    }

    fn reply(line: &str) -> Value {
        serde_json::from_str(&answer(&Line::Text(line.as_bytes().to_vec()), &Fake)).unwrap()
    }

    fn refused(line: &str) -> String {
        reply(line)["error"].as_str().unwrap_or_else(|| panic!("{line} was not refused")).to_string()
    }

    #[test]
    fn status_carries_the_id_and_version() {
        let status = reply(r#"{"id":1,"op":"status"}"#);
        assert_eq!(status["id"], 1);
        assert_eq!(status["version"], VERSION);
        assert_eq!(status["volumes"][0]["entries"], 3);
    }

    #[test]
    fn search_returns_paths_total_and_truncated() {
        let found = reply(r#"{"id":2,"op":"search","query":"txt","limit":1}"#);
        assert_eq!(found["id"], 2);
        assert_eq!(found["results"], json!([{ "path": "C:\\a\\0.txt", "folder": false }]));
        assert_eq!(found["total"], 2);
        assert_eq!(found["truncated"], true);
        assert!(found["ms"].is_u64());
        // limit and folders may be left out
        assert_eq!(reply(r#"{"id":3,"op":"search","query":"txt"}"#)["results"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn unknown_ops_and_bad_fields_are_refused_with_the_id() {
        assert_eq!(refused(r#"{"id":4,"op":"open","path":"C:\\x"}"#), "unknown op");
        assert_eq!(reply(r#"{"id":4,"op":"open"}"#)["id"], 4);
        assert_eq!(refused(r#"{"id":5}"#), "op is missing");
        assert!(refused(r#"{"id":6,"op":"search"}"#).starts_with("query"));
        assert!(refused(r#"{"id":6,"op":"search","query":""}"#).starts_with("query"));
        assert!(refused(&format!(r#"{{"id":6,"op":"search","query":"{}"}}"#, "a".repeat(257))).starts_with("query"));
        assert_eq!(refused(r#"{"id":6,"op":"search","query":"   "}"#), "query has no words");
        assert!(refused(r#"{"id":7,"op":"search","query":"a","limit":0}"#).starts_with("limit"));
        assert!(refused(r#"{"id":7,"op":"search","query":"a","limit":501}"#).starts_with("limit"));
        assert!(refused(r#"{"id":7,"op":"search","query":"a","limit":2.5}"#).starts_with("limit"));
        assert!(refused(r#"{"id":7,"op":"search","query":"a","folders":"yes"}"#).starts_with("folders"));
    }

    #[test]
    fn recent_accepts_an_empty_query_and_validates_fields() {
        let result = reply(r#"{"id":8,"op":"recent","query":"회의","limit":2}"#);
        assert_eq!(result["id"], 8);
        assert_eq!(result["results"], json!([{ "path": "C:\\Downloads\\회의자료.txt", "time": 1700000000000i64, "kind": "changed" }]));
        assert!(reply(r#"{"op":"recent"}"#)["results"].is_array());
        assert_eq!(refused(r#"{"op":"recent","query":3}"#), "query must be text");
        assert!(refused(r#"{"op":"recent","query":"\u0000"}"#).starts_with("query"));
        assert!(refused(r#"{"op":"recent","limit":501}"#).starts_with("limit"));
    }

    #[test]
    fn broken_json_and_odd_ids_are_refused_without_an_id() {
        assert_eq!(refused("{not json"), "not a JSON object");
        assert_eq!(refused("[1,2]"), "not a JSON object");
        assert_eq!(reply("{not json")["id"], Value::Null);
        assert_eq!(refused(r#"{"id":"x","op":"status"}"#), "id must be a whole number");
        assert_eq!(refused(r#"{"id":-1,"op":"status"}"#), "id must be a whole number");
    }

    #[test]
    fn a_line_too_long_is_answered_and_the_next_line_still_read() {
        let input = format!("{}\n{{\"id\":9,\"op\":\"status\"}}\r\n{{\"id\":10,\"op\":\"status\"}}", "x".repeat(MAX_LINE + 1));
        // A small buffer so the long line arrives in many pieces
        let mut reader = BufReader::with_capacity(64, Cursor::new(input.into_bytes()));
        let first = read_line(&mut reader).unwrap().unwrap();
        assert!(matches!(first, Line::TooLong));
        let answered: Value = serde_json::from_str(&answer(&first, &Fake)).unwrap();
        assert_eq!(answered["error"], "line too long");
        let second = read_line(&mut reader).unwrap().unwrap();
        assert_eq!(serde_json::from_str::<Value>(&answer(&second, &Fake)).unwrap()["id"], 9);
        // The last line has no newline: still read, then the end
        let third = read_line(&mut reader).unwrap().unwrap();
        assert_eq!(serde_json::from_str::<Value>(&answer(&third, &Fake)).unwrap()["id"], 10);
        assert!(read_line(&mut reader).unwrap().is_none());
    }

    #[test]
    fn answers_are_ascii_so_any_code_page_reads_them() {
        struct Korean;
        impl Backend for Korean {
            fn status(&self) -> Value {
                json!({ "ready": false, "volumes": [{ "root": "C:\\", "error": "액세스가 거부되었습니다." }] })
            }
            fn search(&self, _query: &Query, _limit: usize) -> Outcome {
                Outcome { hits: vec![Hit { path: "C:\\Users\\me\\사진\\😀 \"인용\".txt".into(), folder: false }], total: 1, truncated: false }
            }
            fn recent(&self, _query: &str, _limit: usize) -> Vec<RecentHit> { vec![] }
        }
        for line in [r#"{"id":1,"op":"search","query":"사진"}"#, r#"{"id":2,"op":"status"}"#] {
            let text = answer(&Line::Text(line.as_bytes().to_vec()), &Korean);
            assert!(text.is_ascii(), "{text}");
            assert!(!text.contains('\n'));
        }
        let found: Value = serde_json::from_str(&answer(&Line::Text(br#"{"id":1,"op":"search","query":"x"}"#.to_vec()), &Korean)).unwrap();
        assert_eq!(found["results"][0]["path"], "C:\\Users\\me\\사진\\😀 \"인용\".txt");
        assert_eq!(ascii_only(r#"{"a":"é가😀"}"#), r#"{"a":"\u00e9\uac00\ud83d\ude00"}"#);
    }

    #[test]
    fn a_line_of_exactly_max_line_bytes_is_read() {
        let input = format!("{}\n", "y".repeat(MAX_LINE));
        let mut reader = BufReader::with_capacity(100, Cursor::new(input.into_bytes()));
        assert!(matches!(read_line(&mut reader).unwrap(), Some(Line::Text(text)) if text.len() == MAX_LINE));
    }
}
