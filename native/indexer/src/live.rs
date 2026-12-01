//! A volume kept current: walk the MFT once, then read the USN journal from where the walk stopped.
//! Reading (slow, no lock needed) and applying (fast, needs the index) are separate so the service can
//! hold its write lock only while applying.

use crate::index::VolumeIndex;
use crate::journal::{INDEX_REASONS, WATCHED_REASONS};
use crate::privacy::Rules;
use crate::recent::{Recent, RECENT_REASONS};
use crate::usn::{UsnRecord, REASON_CLOSE};
use crate::volume::{Journal, JournalError, Volume};
use windows::core::Error;

const RECENT_HISTORY_BYTES: i64 = 128 << 20;
const USN_BLOCK: i64 = 4096;

pub struct Live {
    volume: Volume,
    journal: Journal,
    next_usn: i64,
    rules: Option<Rules>,
}

/// Reads `letter`'s MFT into a new index (places settled, `rules` applied) and returns it with its
/// journal reader
pub fn open_indexed(letter: char, rules: Option<Rules>) -> Result<(Live, VolumeIndex), Error> {
    let volume = Volume::open(letter)?;
    let (journal, index) = walk(&volume, rules.clone())?;
    Ok((Live { volume, journal, next_usn: journal.next_usn, rules }, index))
}

fn walk(volume: &Volume, rules: Option<Rules>) -> Result<(Journal, VolumeIndex), Error> {
    let journal = volume.journal()?;
    let root = format!("{}:\\", volume.letter());
    let mut index = match rules {
        Some(rules) => VolumeIndex::with_rules(&root, rules),
        None => VolumeIndex::new(&root),
    };
    volume.walk(journal.next_usn, |record| {
        index.insert_with_attributes(record.frn, record.parent, &record.name, record.attributes);
    })?;
    index.refresh_places();
    index.shrink();
    Ok((journal, index))
}

pub enum Changes {
    Records(Vec<UsnRecord>),
    /// The journal could not be followed: this index replaces the old one
    Rebuilt(Box<VolumeIndex>),
}

impl Live {
    pub fn letter(&self) -> char {
        self.volume.letter()
    }

    pub fn recent_history(&self) -> Recent {
        let end = self.journal.next_usn;
        // Round forward to a journal block so the first read starts within the byte budget.
        let lower = end.saturating_sub(RECENT_HISTORY_BYTES);
        let start = lower.saturating_add(USN_BLOCK - 1) / USN_BLOCK * USN_BLOCK;
        let start = start.max(self.journal.first_usn);
        let mut recent = Recent::default();
        let _ = self.volume.read_changes(&self.journal, start, RECENT_REASONS, Some(end), |record| recent.record(&record));
        recent
    }

    /// The name, attribute and close records written since the last call
    pub fn changes(&mut self) -> Result<Changes, Error> {
        let mut records = Vec::new();
        match self.volume.read_changes(&self.journal, self.next_usn, WATCHED_REASONS, None, |record| {
            if record.reason & (INDEX_REASONS | REASON_CLOSE) != 0 {
                records.push(record);
            }
        }) {
            Ok(next) => {
                self.next_usn = next;
                Ok(Changes::Records(records))
            }
            Err(JournalError::Lost(_)) => {
                let (journal, index) = walk(&self.volume, self.rules.clone())?;
                self.journal = journal;
                self.next_usn = journal.next_usn;
                Ok(Changes::Rebuilt(Box::new(index)))
            }
            Err(JournalError::Failed(error)) => Err(error),
        }
    }
}
