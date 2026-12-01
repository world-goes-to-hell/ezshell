//! USN_RECORD_V2 parsing: the records FSCTL_ENUM_USN_DATA (MFT walk) and FSCTL_READ_USN_JOURNAL
//! (changes) write after their leading 8-byte value. The buffer comes from the kernel but is still read
//! defensively: a record that does not fit ends the walk, a malformed name skips that record.

pub const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x10;
pub const RECENT_HIDDEN_ATTRIBUTES: u32 = 0x2 | 0x4 | 0x100;

pub const REASON_DATA: u32 = 0x0000_0001 | 0x0000_0002 | 0x0000_0004;
pub const REASON_FILE_CREATE: u32 = 0x0000_0100;
pub const REASON_FILE_DELETE: u32 = 0x0000_0200;
pub const REASON_RENAME_OLD_NAME: u32 = 0x0000_1000;
pub const REASON_RENAME_NEW_NAME: u32 = 0x0000_2000;
pub const REASON_BASIC_INFO_CHANGE: u32 = 0x0000_8000;
pub const REASON_CLOSE: u32 = 0x8000_0000;

const V2_HEADER: usize = 60;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UsnRecord {
    pub frn: u64,
    pub parent: u64,
    pub usn: i64,
    pub timestamp: i64,
    pub reason: u32,
    pub attributes: u32,
    pub name: String,
}

impl UsnRecord {
    #[cfg(test)]
    pub fn is_dir(&self) -> bool {
        self.attributes & FILE_ATTRIBUTE_DIRECTORY != 0
    }
}

fn u16_at(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([bytes[at], bytes[at + 1]])
}

fn u32_at(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(bytes[at..at + 4].try_into().expect("4 bytes"))
}

fn u64_at(bytes: &[u8], at: usize) -> u64 {
    u64::from_le_bytes(bytes[at..at + 8].try_into().expect("8 bytes"))
}

/// The records in `bytes` (the ioctl output without its leading 8 bytes), in order.
pub struct RecordIter<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> RecordIter<'a> {
    pub fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, pos: 0 }
    }
}

impl Iterator for RecordIter<'_> {
    type Item = UsnRecord;

    fn next(&mut self) -> Option<UsnRecord> {
        loop {
            let rest = self.bytes.len().checked_sub(self.pos)?;
            if rest < 8 {
                return None;
            }
            let length = u32_at(self.bytes, self.pos) as usize;
            if length < 8 || length > rest {
                return None;
            }
            let record = &self.bytes[self.pos..self.pos + length];
            self.pos += length;
            if let Some(parsed) = parse_v2(record) {
                return Some(parsed);
            }
        }
    }
}

fn parse_v2(record: &[u8]) -> Option<UsnRecord> {
    if record.len() < V2_HEADER || u16_at(record, 4) != 2 {
        return None;
    }
    let name_length = u16_at(record, 56) as usize;
    let name_offset = u16_at(record, 58) as usize;
    if name_length == 0 || !name_length.is_multiple_of(2) || name_offset < V2_HEADER || name_offset + name_length > record.len() {
        return None;
    }
    let (pairs, _) = record[name_offset..name_offset + name_length].as_chunks::<2>();
    let units: Vec<u16> = pairs.iter().map(|pair| u16::from_le_bytes(*pair)).collect();
    Some(UsnRecord {
        frn: u64_at(record, 8),
        parent: u64_at(record, 16),
        usn: u64_at(record, 24) as i64,
        timestamp: u64_at(record, 32) as i64,
        reason: u32_at(record, 40),
        attributes: u32_at(record, 52),
        name: String::from_utf16_lossy(&units),
    })
}

#[cfg(test)]
pub(crate) fn encode_v2(frn: u64, parent: u64, usn: i64, reason: u32, attributes: u32, name: &str) -> Vec<u8> {
    let units: Vec<u16> = name.encode_utf16().collect();
    let unpadded = V2_HEADER + units.len() * 2;
    let length = unpadded.div_ceil(8) * 8;
    let mut out = vec![0u8; length];
    out[0..4].copy_from_slice(&(length as u32).to_le_bytes());
    out[4..6].copy_from_slice(&2u16.to_le_bytes());
    out[8..16].copy_from_slice(&frn.to_le_bytes());
    out[16..24].copy_from_slice(&parent.to_le_bytes());
    out[24..32].copy_from_slice(&usn.to_le_bytes());
    out[40..44].copy_from_slice(&reason.to_le_bytes());
    out[52..56].copy_from_slice(&attributes.to_le_bytes());
    out[56..58].copy_from_slice(&((units.len() * 2) as u16).to_le_bytes());
    out[58..60].copy_from_slice(&(V2_HEADER as u16).to_le_bytes());
    for (i, unit) in units.iter().enumerate() {
        out[V2_HEADER + i * 2..V2_HEADER + i * 2 + 2].copy_from_slice(&unit.to_le_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_consecutive_records_with_korean_names() {
        let mut bytes = encode_v2(0x0001_0000_0000_0040, 5, 10, REASON_FILE_CREATE, 0, "main.js");
        bytes.extend(encode_v2(0x41, 0x40, 11, 0, FILE_ATTRIBUTE_DIRECTORY, "문서"));
        let records: Vec<_> = RecordIter::new(&bytes).collect();
        assert_eq!(records.len(), 2);
        assert_eq!(records[0].frn, 0x0001_0000_0000_0040);
        assert_eq!(records[0].parent, 5);
        assert_eq!(records[0].name, "main.js");
        assert!(!records[0].is_dir());
        assert_eq!(records[1].name, "문서");
        assert!(records[1].is_dir());
        assert_eq!(records[1].usn, 11);
    }

    #[test]
    fn reads_the_filetime_from_the_usn_record() {
        let mut bytes = encode_v2(0x40, 5, 10, REASON_FILE_CREATE | REASON_CLOSE, 0, "new.txt");
        let time = 133_444_736_000_000_000i64;
        bytes[32..40].copy_from_slice(&time.to_le_bytes());
        assert_eq!(RecordIter::new(&bytes).next().unwrap().timestamp, time);
    }

    #[test]
    fn stops_at_a_record_longer_than_the_buffer() {
        let mut bytes = encode_v2(0x40, 5, 1, 0, 0, "a.txt");
        let mut cut = encode_v2(0x41, 5, 2, 0, 0, "b.txt");
        cut.truncate(cut.len() - 8);
        bytes.extend(cut);
        let names: Vec<_> = RecordIter::new(&bytes).map(|record| record.name).collect();
        assert_eq!(names, ["a.txt"]);
    }

    #[test]
    fn stops_at_a_zero_length_record() {
        let mut bytes = encode_v2(0x40, 5, 1, 0, 0, "a.txt");
        bytes.extend([0u8; 16]);
        assert_eq!(RecordIter::new(&bytes).count(), 1);
    }

    #[test]
    fn skips_a_record_whose_name_points_outside_it() {
        let mut bad = encode_v2(0x40, 5, 1, 0, 0, "a.txt");
        bad[58..60].copy_from_slice(&200u16.to_le_bytes());
        bad.extend(encode_v2(0x41, 5, 2, 0, 0, "b.txt"));
        let names: Vec<_> = RecordIter::new(&bad).map(|record| record.name).collect();
        assert_eq!(names, ["b.txt"]);
    }

    #[test]
    fn skips_other_major_versions() {
        let mut v3 = encode_v2(0x40, 5, 1, 0, 0, "a.txt");
        v3[4..6].copy_from_slice(&3u16.to_le_bytes());
        v3.extend(encode_v2(0x41, 5, 2, 0, 0, "b.txt"));
        let names: Vec<_> = RecordIter::new(&v3).map(|record| record.name).collect();
        assert_eq!(names, ["b.txt"]);
    }

    #[test]
    fn empty_and_short_buffers_have_no_records() {
        assert_eq!(RecordIter::new(&[]).count(), 0);
        assert_eq!(RecordIter::new(&[1, 2, 3]).count(), 0);
    }
}
