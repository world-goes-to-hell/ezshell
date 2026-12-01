//! The named pipe between the service (server, SYSTEM) and ezShell (client, the user).
//!
//! - Only SYSTEM and the user who turned the service on may open it (the DACL names that one SID),
//!   and only from this PC (PIPE_REJECT_REMOTE_CLIENTS).
//! - The first instance is created with FILE_FLAG_FIRST_PIPE_INSTANCE: if any other program already
//!   owns the name, the service refuses to start instead of sharing it. Afterwards the next instance
//!   is always created before a connected one is handed off, so the name never lapses.
//! - A client with write access can still add instances (GENERIC_WRITE includes
//!   FILE_CREATE_PIPE_INSTANCE, and Node opens pipes with it), so a program running as that same user
//!   could answer some connections. The client therefore checks that the server process is the
//!   registered service (`connect_to_service`).

use crate::privacy::valid_user_sid;
use crate::protocol::{answer, read_line, Backend};
use crate::registry::wide;
use std::io::{self, BufReader, Read, Write};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use windows::core::{Error, PCWSTR};
use windows::Win32::Foundation::{
    CloseHandle, LocalFree, ERROR_BROKEN_PIPE, ERROR_NO_DATA, ERROR_PIPE_CONNECTED, ERROR_PIPE_NOT_CONNECTED, GENERIC_READ,
    GENERIC_WRITE, HANDLE, HLOCAL,
};
use windows::Win32::Security::Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1};
use windows::Win32::Security::{PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, FlushFileBuffers, ReadFile, WriteFile, FILE_FLAGS_AND_ATTRIBUTES, FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_SHARE_NONE,
    OPEN_EXISTING, PIPE_ACCESS_DUPLEX, SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT,
};
use windows::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, GetNamedPipeServerProcessId, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS,
    PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
};

pub const PIPE_NAME: &str = "\\\\.\\pipe\\ezshell-indexer";
const BUFFER: u32 = 64 * 1024;
// ezShell keeps one connection (one bridge); past this new ones are closed at once
const MAX_CONNECTIONS: usize = 4;

/// A pipe handle closed when dropped
pub struct PipeHandle(HANDLE);

// One thread uses a handle at a time
unsafe impl Send for PipeHandle {}

impl Drop for PipeHandle {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

impl Read for PipeHandle {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let mut read = 0u32;
        match unsafe { ReadFile(self.0, Some(buffer), Some(&mut read), None) } {
            Ok(()) => Ok(read as usize),
            // The other end closed
            Err(error) if [ERROR_BROKEN_PIPE, ERROR_PIPE_NOT_CONNECTED, ERROR_NO_DATA].iter().any(|code| code.to_hresult() == error.code()) => Ok(0),
            Err(error) => Err(io::Error::other(error)),
        }
    }
}

impl Write for PipeHandle {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        let mut written = 0u32;
        unsafe { WriteFile(self.0, Some(buffer), Some(&mut written), None) }.map_err(io::Error::other)?;
        Ok(written as usize)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// D:P — protected (inherits nothing); SYSTEM full access, the user read and write
pub fn pipe_sddl(sid: &str) -> Result<String, String> {
    if !valid_user_sid(sid) {
        return Err(format!("not a user account SID: {sid}"));
    }
    Ok(format!("D:P(A;;GA;;;SY)(A;;GRGW;;;{sid})"))
}

struct Descriptor(PSECURITY_DESCRIPTOR);

// LocalAlloc'd memory, read only by the thread that owns the Server
unsafe impl Send for Descriptor {}

impl Drop for Descriptor {
    fn drop(&mut self) {
        unsafe {
            LocalFree(Some(HLOCAL(self.0.0)));
        }
    }
}

fn descriptor(sid: &str) -> Result<Descriptor, String> {
    let sddl = wide(&pipe_sddl(sid)?);
    let mut descriptor = PSECURITY_DESCRIPTOR::default();
    unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(PCWSTR(sddl.as_ptr()), SDDL_REVISION_1, &mut descriptor, None) }
        .map_err(|error| format!("security descriptor: {error}"))?;
    Ok(Descriptor(descriptor))
}

fn create_instance(descriptor: &Descriptor, first: bool) -> Result<PipeHandle, Error> {
    let name = wide(PIPE_NAME);
    let attributes = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: descriptor.0.0,
        bInheritHandle: false.into(),
    };
    let mode = if first { PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE } else { PIPE_ACCESS_DUPLEX };
    let handle = unsafe {
        CreateNamedPipeW(
            PCWSTR(name.as_ptr()),
            mode,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            PIPE_UNLIMITED_INSTANCES,
            BUFFER,
            BUFFER,
            0,
            Some(&attributes),
        )
    };
    if handle.is_invalid() {
        return Err(Error::from_thread());
    }
    Ok(PipeHandle(handle))
}

fn serve_connection(pipe: PipeHandle, backend: &impl Backend) {
    let mut reader = BufReader::with_capacity(8 * 1024, pipe);
    while let Ok(Some(line)) = read_line(&mut reader) {
        let mut reply = answer(&line, backend);
        reply.push('\n');
        if reader.get_mut().write_all(reply.as_bytes()).is_err() {
            break;
        }
    }
    let pipe = reader.into_inner();
    unsafe {
        let _ = FlushFileBuffers(pipe.0);
        let _ = DisconnectNamedPipe(pipe.0);
    }
}

/// Owns the pipe name: Err when another program has it already, or the SID is not a user's
pub struct Server {
    descriptor: Descriptor,
    listening: PipeHandle,
}

impl Server {
    pub fn bind(sid: &str) -> Result<Server, String> {
        let descriptor = descriptor(sid)?;
        let listening = create_instance(&descriptor, true).map_err(|error| format!("{PIPE_NAME} is already in use or cannot be created: {error}"))?;
        Ok(Server { descriptor, listening })
    }

    /// Answers clients until the process ends, each connection on its own thread
    pub fn run<B: Backend + Send + Sync + 'static>(self, backend: Arc<B>) -> Result<(), String> {
        let Server { descriptor, mut listening } = self;
        let open = Arc::new(AtomicUsize::new(0));
        loop {
            match unsafe { ConnectNamedPipe(listening.0, None) } {
                Ok(()) => {}
                Err(error) if error.code() == ERROR_PIPE_CONNECTED.to_hresult() => {}
                Err(_) => {
                    // The client gave up before we answered: wait again on the same instance (not in a tight
                    // loop if the failure repeats)
                    unsafe {
                        let _ = DisconnectNamedPipe(listening.0);
                    }
                    std::thread::sleep(std::time::Duration::from_millis(100));
                    continue;
                }
            }
            // The next instance exists before this one is handed off, so the name never lapses
            let next = create_instance(&descriptor, false).map_err(|error| format!("next pipe instance: {error}"))?;
            let connected = std::mem::replace(&mut listening, next);
            if open.load(Ordering::SeqCst) >= MAX_CONNECTIONS {
                drop(connected);
                continue;
            }
            open.fetch_add(1, Ordering::SeqCst);
            let (backend, open) = (Arc::clone(&backend), Arc::clone(&open));
            std::thread::spawn(move || {
                serve_connection(connected, backend.as_ref());
                open.fetch_sub(1, Ordering::SeqCst);
            });
        }
    }
}

pub enum ConnectError {
    /// The pipe could not be opened (no server yet, or every instance busy)
    Missing(String),
    /// A process other than the service answers on the pipe
    NotTheService(String),
}

/// Opens the pipe as a client and returns it only when its server process is `service_pid`.
/// The server may only identify the client, not act as it (SECURITY_IDENTIFICATION).
pub fn connect(service_pid: u32) -> Result<PipeHandle, ConnectError> {
    let name = wide(PIPE_NAME);
    let handle = unsafe {
        CreateFileW(
            PCWSTR(name.as_ptr()),
            (GENERIC_READ | GENERIC_WRITE).0,
            FILE_SHARE_NONE,
            None,
            OPEN_EXISTING,
            FILE_FLAGS_AND_ATTRIBUTES(SECURITY_SQOS_PRESENT.0 | SECURITY_IDENTIFICATION.0),
            None,
        )
    }
    .map_err(|error| ConnectError::Missing(format!("open {PIPE_NAME}: {error}")))?;
    let pipe = PipeHandle(handle);
    let mut server = 0u32;
    unsafe { GetNamedPipeServerProcessId(pipe.0, &mut server) }
        .map_err(|error| ConnectError::NotTheService(format!("pipe server process: {error}")))?;
    if server == 0 || server != service_pid {
        return Err(ConnectError::NotTheService(format!("the pipe is served by process {server}, not the indexer service ({service_pid})")));
    }
    Ok(pipe)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_pipe_opens_only_to_system_and_one_user() {
        assert_eq!(pipe_sddl("S-1-5-21-1-2-3-1001").unwrap(), "D:P(A;;GA;;;SY)(A;;GRGW;;;S-1-5-21-1-2-3-1001)");
        // Nothing can be smuggled into the descriptor, and groups are refused
        assert!(pipe_sddl("S-1-5-21-1-2)(A;;GA;;;WD").is_err());
        assert!(pipe_sddl("S-1-1-0").is_err());
        assert!(pipe_sddl("S-1-5-32-545").is_err());
    }
}
