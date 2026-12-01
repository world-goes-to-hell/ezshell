//! The few HKLM values the indexer reads or writes. Every key here can only be written by
//! administrators, which is why the service's settings (the user's SID) live here.

use std::ffi::c_void;
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{ERROR_SUCCESS, WIN32_ERROR};
use windows::Win32::System::Registry::{
    RegCloseKey, RegEnumKeyExW, RegGetValueW, RegOpenKeyExW, RegSetKeyValueW, HKEY, HKEY_LOCAL_MACHINE, KEY_ENUMERATE_SUB_KEYS,
    REG_SZ, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
};

const PROFILE_LIST: &str = "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList";
const CURRENT_VERSION: &str = "SOFTWARE\\Microsoft\\Windows\\CurrentVersion";

pub fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

fn check(code: WIN32_ERROR) -> Result<(), String> {
    if code == ERROR_SUCCESS { Ok(()) } else { Err(windows::core::Error::from(code.to_hresult()).to_string()) }
}

/// A REG_SZ or REG_EXPAND_SZ value under HKLM (environment variables expanded)
pub fn read_string(subkey: &str, value: &str) -> Result<String, String> {
    let (subkey, value) = (wide(subkey), wide(value));
    let flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ;
    let mut size = 0u32;
    unsafe {
        check(RegGetValueW(HKEY_LOCAL_MACHINE, PCWSTR(subkey.as_ptr()), PCWSTR(value.as_ptr()), flags, None, None, Some(&mut size)))?;
    }
    let mut buffer = vec![0u16; (size as usize).div_ceil(2) + 1];
    let mut size = (buffer.len() * 2) as u32;
    unsafe {
        check(RegGetValueW(
            HKEY_LOCAL_MACHINE,
            PCWSTR(subkey.as_ptr()),
            PCWSTR(value.as_ptr()),
            flags,
            None,
            Some(buffer.as_mut_ptr() as *mut c_void),
            Some(&mut size),
        ))?;
    }
    let length = buffer.iter().position(|&unit| unit == 0).unwrap_or(buffer.len());
    Ok(String::from_utf16_lossy(&buffer[..length]))
}

pub fn write_string(subkey: &str, value: &str, data: &str) -> Result<(), String> {
    let (subkey, value, data) = (wide(subkey), wide(value), wide(data));
    unsafe {
        check(RegSetKeyValueW(
            HKEY_LOCAL_MACHINE,
            PCWSTR(subkey.as_ptr()),
            PCWSTR(value.as_ptr()),
            REG_SZ.0,
            Some(data.as_ptr() as *const c_void),
            (data.len() * 2) as u32,
        ))
    }
}

fn subkeys(subkey: &str) -> Result<Vec<String>, String> {
    let subkey = wide(subkey);
    let mut key = HKEY::default();
    unsafe {
        check(RegOpenKeyExW(HKEY_LOCAL_MACHINE, PCWSTR(subkey.as_ptr()), None, KEY_ENUMERATE_SUB_KEYS, &mut key))?;
    }
    let mut names = Vec::new();
    for index in 0.. {
        let mut name = [0u16; 256];
        let mut length = name.len() as u32;
        let code = unsafe { RegEnumKeyExW(key, index, Some(PWSTR(name.as_mut_ptr())), &mut length, None, None, None, None) };
        if code != ERROR_SUCCESS {
            break;
        }
        names.push(String::from_utf16_lossy(&name[..length as usize]));
    }
    unsafe {
        let _ = RegCloseKey(key);
    }
    Ok(names)
}

/// Every account's (SID, profile folder) from the profile list
pub fn profiles() -> Result<Vec<(String, String)>, String> {
    let mut found = Vec::new();
    for sid in subkeys(PROFILE_LIST)? {
        if let Ok(path) = read_string(&format!("{PROFILE_LIST}\\{sid}"), "ProfileImagePath") {
            found.push((sid, path));
        }
    }
    Ok(found)
}

/// `C:\Program Files`, from HKLM rather than the environment (which the caller of an elevated
/// process controls)
pub fn program_files() -> Result<String, String> {
    read_string(CURRENT_VERSION, "ProgramFilesDir")
}
