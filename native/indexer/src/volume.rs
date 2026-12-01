//! Reading an NTFS volume directly: the list of fixed NTFS drives, the USN journal's state, and the
//! MFT walk (FSCTL_ENUM_USN_DATA). Opening `\\.\C:` needs administrator rights.

use crate::usn::{RecordIter, UsnRecord, REASON_CLOSE};
use std::ffi::c_void;
use windows::core::{Error, PCWSTR};
use windows::Win32::Foundation::{
    CloseHandle, ERROR_HANDLE_EOF, ERROR_INVALID_PARAMETER, ERROR_JOURNAL_DELETE_IN_PROGRESS, ERROR_JOURNAL_ENTRY_DELETED,
    ERROR_JOURNAL_NOT_ACTIVE, GENERIC_READ, HANDLE,
};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW, FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_READ,
    FILE_SHARE_WRITE, OPEN_EXISTING,
};
use windows::Win32::System::IO::DeviceIoControl;
use windows::Win32::System::Ioctl::{
    FSCTL_ENUM_USN_DATA, FSCTL_QUERY_USN_JOURNAL, FSCTL_READ_USN_JOURNAL, MFT_ENUM_DATA_V0, READ_USN_JOURNAL_DATA_V0,
    USN_JOURNAL_DATA_V0,
};

const DRIVE_FIXED: u32 = 3;
// 1MB per call: enough for thousands of records, small enough to stay in cache
const BUFFER_WORDS: usize = (1 << 20) / 8;

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Drive letters of fixed drives formatted NTFS (not ReFS, FAT, removable or network drives)
pub fn ntfs_fixed_drives() -> Vec<char> {
    let mask = unsafe { GetLogicalDrives() };
    (0..26u8)
        .filter(|bit| mask & (1 << bit) != 0)
        .map(|bit| (b'A' + bit) as char)
        .filter(|letter| {
            let root = wide(&format!("{letter}:\\"));
            if unsafe { GetDriveTypeW(PCWSTR(root.as_ptr())) } != DRIVE_FIXED {
                return false;
            }
            let mut system = [0u16; 32];
            let read = unsafe { GetVolumeInformationW(PCWSTR(root.as_ptr()), None, None, None, None, Some(&mut system)) };
            let length = system.iter().position(|&unit| unit == 0).unwrap_or(system.len());
            read.is_ok() && String::from_utf16_lossy(&system[..length]) == "NTFS"
        })
        .collect()
}

pub struct Volume {
    handle: HANDLE,
    letter: char,
}

impl Drop for Volume {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.handle);
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Journal {
    pub id: u64,
    pub first_usn: i64,
    pub next_usn: i64,
}

impl Volume {
    pub fn open(letter: char) -> Result<Volume, Error> {
        let path = wide(&format!("\\\\.\\{letter}:"));
        let handle = unsafe {
            CreateFileW(
                PCWSTR(path.as_ptr()),
                GENERIC_READ.0,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                None,
                OPEN_EXISTING,
                FILE_FLAGS_AND_ATTRIBUTES(0),
                None,
            )?
        };
        Ok(Volume { handle, letter })
    }

    pub fn letter(&self) -> char {
        self.letter
    }

    pub fn journal(&self) -> Result<Journal, Error> {
        let mut data = USN_JOURNAL_DATA_V0::default();
        let mut returned = 0u32;
        unsafe {
            DeviceIoControl(
                self.handle,
                FSCTL_QUERY_USN_JOURNAL,
                None,
                0,
                Some(&mut data as *mut _ as *mut c_void),
                size_of::<USN_JOURNAL_DATA_V0>() as u32,
                Some(&mut returned),
                None,
            )?;
        }
        Ok(Journal { id: data.UsnJournalID, first_usn: data.FirstUsn.max(data.LowestValidUsn), next_usn: data.NextUsn })
    }

    /// Every file and folder record in the MFT, in record order. `high_usn` is the journal's next USN
    /// (records changed after it are left to the journal reader).
    pub fn walk(&self, high_usn: i64, mut each: impl FnMut(UsnRecord)) -> Result<(), Error> {
        let mut buffer = vec![0u64; BUFFER_WORDS];
        let mut request = MFT_ENUM_DATA_V0 { StartFileReferenceNumber: 0, LowUsn: 0, HighUsn: high_usn };
        loop {
            let mut returned = 0u32;
            let called = unsafe {
                DeviceIoControl(
                    self.handle,
                    FSCTL_ENUM_USN_DATA,
                    Some(&request as *const _ as *const c_void),
                    size_of::<MFT_ENUM_DATA_V0>() as u32,
                    Some(buffer.as_mut_ptr() as *mut c_void),
                    (buffer.len() * 8) as u32,
                    Some(&mut returned),
                    None,
                )
            };
            if let Err(error) = called {
                if error.code() == ERROR_HANDLE_EOF.to_hresult() {
                    return Ok(());
                }
                return Err(error);
            }
            let returned = (returned as usize).min(buffer.len() * 8);
            if returned <= 8 {
                return Ok(());
            }
            let bytes = unsafe { std::slice::from_raw_parts(buffer.as_ptr() as *const u8, returned) };
            request.StartFileReferenceNumber = u64::from_le_bytes(bytes[..8].try_into().expect("8 bytes"));
            RecordIter::new(&bytes[8..]).for_each(&mut each);
        }
    }

    /// Journal records from `start` that have one of `reasons`, without waiting. Returns the USN to
    /// read from next time (the same as `start` when nothing new was written).
    pub fn read_changes(&self, journal: &Journal, start: i64, reasons: u32, history_end: Option<i64>, mut each: impl FnMut(UsnRecord)) -> Result<i64, JournalError> {
        let mut buffer = vec![0u64; BUFFER_WORDS];
        let mut next = start;
        let close_only = history_end.is_some();
        let reason_mask = if close_only { reasons | REASON_CLOSE } else { reasons };
        while history_end.is_none_or(|end| next < end) {
            let request = READ_USN_JOURNAL_DATA_V0 {
                StartUsn: next,
                ReasonMask: reason_mask,
                ReturnOnlyOnClose: u32::from(close_only),
                Timeout: 0,
                BytesToWaitFor: 0,
                UsnJournalID: journal.id,
            };
            let mut returned = 0u32;
            let called = unsafe {
                DeviceIoControl(
                    self.handle,
                    FSCTL_READ_USN_JOURNAL,
                    Some(&request as *const _ as *const c_void),
                    size_of::<READ_USN_JOURNAL_DATA_V0>() as u32,
                    Some(buffer.as_mut_ptr() as *mut c_void),
                    (buffer.len() * 8) as u32,
                    Some(&mut returned),
                    None,
                )
            };
            if let Err(error) = called {
                return Err(JournalError::from(error));
            }
            let returned = (returned as usize).min(buffer.len() * 8);
            if returned < 8 {
                return Ok(next);
            }
            let bytes = unsafe { std::slice::from_raw_parts(buffer.as_ptr() as *const u8, returned) };
            let after = u64::from_le_bytes(bytes[..8].try_into().expect("8 bytes")) as i64;
            for record in RecordIter::new(&bytes[8..]) {
                if history_end.is_some_and(|end| record.usn >= end) {
                    break;
                }
                each(record);
            }
            // Nothing more written since `next`: caught up
            if returned == 8 || after <= next {
                return Ok(after.max(next));
            }
            next = after;
        }
        Ok(next)
    }
}

// The handle is only used by the thread that owns the Volume at a time
unsafe impl Send for Volume {}

#[derive(Debug)]
pub enum JournalError {
    /// The journal was deleted, recreated or overwrote what was not read yet: walk the MFT again
    Lost(Error),
    Failed(Error),
}

impl From<Error> for JournalError {
    fn from(error: Error) -> Self {
        let code = error.code();
        let lost = [ERROR_JOURNAL_ENTRY_DELETED, ERROR_JOURNAL_DELETE_IN_PROGRESS, ERROR_JOURNAL_NOT_ACTIVE, ERROR_INVALID_PARAMETER]
            .iter()
            .any(|known| known.to_hresult() == code);
        if lost { JournalError::Lost(error) } else { JournalError::Failed(error) }
    }
}

impl std::fmt::Display for JournalError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            JournalError::Lost(error) => write!(formatter, "journal lost: {error}"),
            JournalError::Failed(error) => write!(formatter, "journal read failed: {error}"),
        }
    }
}
