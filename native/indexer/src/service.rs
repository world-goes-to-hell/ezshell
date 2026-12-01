//! The Windows service: `install --user SID` and `uninstall` (run elevated, once, from ezShell's
//! "turn on" button), `service` (what the service manager starts) and `bridge` (run by ezShell as
//! the user: checks the pipe is served by the registered service, then relays lines on stdin/stdout).
//!
//! `install` copies this executable to %ProgramFiles%\ezShell Indexer\ and registers that copy:
//! ezShell itself lives in a folder the user can write to, and a SYSTEM service started from there
//! would let any program that swaps the file run as SYSTEM.

use crate::pipe::{connect, ConnectError};
use crate::privacy::{valid_user_sid, Accounts};
use crate::protocol::{ascii_only, read_line, Line};
use crate::registry::{profiles, program_files, read_string, wide, write_string};
use crate::server::prepare;
use std::ffi::c_void;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::mpsc::{sync_channel, SyncSender};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use windows::core::{PCWSTR, PWSTR};
use windows::Win32::Foundation::{ERROR_SERVICE_DOES_NOT_EXIST, ERROR_SERVICE_MARKED_FOR_DELETE, ERROR_SERVICE_NOT_ACTIVE};
use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_DELAY_UNTIL_REBOOT};
use windows::Win32::System::Services::{
    ChangeServiceConfig2W, CloseServiceHandle, ControlService, CreateServiceW, DeleteService, OpenSCManagerW, OpenServiceW,
    QueryServiceStatusEx, RegisterServiceCtrlHandlerExW, SetServiceStatus, StartServiceCtrlDispatcherW, StartServiceW, SC_HANDLE,
    SC_MANAGER_ALL_ACCESS, SC_MANAGER_CONNECT, SC_STATUS_PROCESS_INFO, SERVICE_ACCEPT_SHUTDOWN, SERVICE_ACCEPT_STOP, SERVICE_ALL_ACCESS,
    SERVICE_AUTO_START, SERVICE_CONFIG_DESCRIPTION, SERVICE_CONTROL_INTERROGATE, SERVICE_CONTROL_SHUTDOWN, SERVICE_CONTROL_STOP,
    SERVICE_DESCRIPTIONW, SERVICE_ERROR_NORMAL, SERVICE_QUERY_STATUS, SERVICE_RUNNING, SERVICE_START_PENDING, SERVICE_STATUS,
    SERVICE_STATUS_CURRENT_STATE, SERVICE_STATUS_HANDLE, SERVICE_STATUS_PROCESS, SERVICE_STOPPED, SERVICE_STOP_PENDING,
    SERVICE_TABLE_ENTRYW, SERVICE_WIN32_OWN_PROCESS,
};

pub const SERVICE_NAME: &str = "ezshell-indexer";
const DISPLAY_NAME: &str = "ezShell Indexer";
const DESCRIPTION: &str = "Keeps the names of files on this PC's NTFS drives for ezShell's search panel. Reads names only.";
const FOLDER: &str = "ezShell Indexer";
const EXE: &str = "ezshell-indexer.exe";
const WAIT: Duration = Duration::from_secs(15);
const ERROR_CALL_NOT_IMPLEMENTED: u32 = 120;
const ERROR_SERVICE_SPECIFIC: u32 = 1066;
const PREPARE_RETRY: Duration = Duration::from_secs(30);

fn parameters_key() -> String {
    format!("SYSTEM\\CurrentControlSet\\Services\\{SERVICE_NAME}\\Parameters")
}

struct Handle(SC_HANDLE);

impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseServiceHandle(self.0);
        }
    }
}

fn manager(access: u32) -> Result<Handle, String> {
    unsafe { OpenSCManagerW(PCWSTR::null(), PCWSTR::null(), access) }.map(Handle).map_err(|error| format!("service manager: {error}"))
}

/// The service, or Ok(None) when it is not registered
fn open_service(manager: &Handle, access: u32) -> Result<Option<Handle>, String> {
    let name = wide(SERVICE_NAME);
    match unsafe { OpenServiceW(manager.0, PCWSTR(name.as_ptr()), access) } {
        Ok(handle) => Ok(Some(Handle(handle))),
        Err(error) if error.code() == ERROR_SERVICE_DOES_NOT_EXIST.to_hresult() => Ok(None),
        Err(error) => Err(format!("open service: {error}")),
    }
}

fn query(service: &Handle) -> Result<SERVICE_STATUS_PROCESS, String> {
    let mut status = SERVICE_STATUS_PROCESS::default();
    let mut needed = 0u32;
    let bytes = unsafe { std::slice::from_raw_parts_mut(&mut status as *mut _ as *mut u8, size_of::<SERVICE_STATUS_PROCESS>()) };
    unsafe { QueryServiceStatusEx(service.0, SC_STATUS_PROCESS_INFO, Some(bytes), &mut needed) }.map_err(|error| format!("service status: {error}"))?;
    Ok(status)
}

fn wait_for(service: &Handle, state: SERVICE_STATUS_CURRENT_STATE) -> Result<(), String> {
    let started = Instant::now();
    while query(service)?.dwCurrentState != state {
        if started.elapsed() > WAIT {
            return Err(format!("the service did not reach state {} in time", state.0));
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    Ok(())
}

/// Stops and deletes the service when it is registered, and waits until it is gone
fn remove_service(manager: &Handle) -> Result<(), String> {
    let Some(service) = open_service(manager, SERVICE_ALL_ACCESS)? else { return Ok(()) };
    let mut status = SERVICE_STATUS::default();
    match unsafe { ControlService(service.0, SERVICE_CONTROL_STOP, &mut status) } {
        Ok(()) => wait_for(&service, SERVICE_STOPPED)?,
        Err(error) if error.code() == ERROR_SERVICE_NOT_ACTIVE.to_hresult() => {}
        Err(error) => return Err(format!("stop service: {error}")),
    }
    match unsafe { DeleteService(service.0) } {
        Ok(()) => {}
        Err(error) if error.code() == ERROR_SERVICE_MARKED_FOR_DELETE.to_hresult() => {}
        Err(error) => return Err(format!("delete service: {error}")),
    }
    drop(service);
    // The entry goes once every handle to it is closed
    let started = Instant::now();
    while open_service(manager, SERVICE_QUERY_STATUS)?.is_some() {
        if started.elapsed() > WAIT {
            return Err("the old service is still marked for deletion (close the Services window and try again)".into());
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    Ok(())
}

fn install_folder() -> Result<PathBuf, String> {
    Ok(Path::new(&program_files()?).join(FOLDER))
}

/// Retries while the old service process lets go of its executable
fn with_retries<T>(what: &str, mut action: impl FnMut() -> std::io::Result<T>) -> Result<T, String> {
    let started = Instant::now();
    loop {
        match action() {
            Ok(value) => return Ok(value),
            Err(error) if started.elapsed() > WAIT => return Err(format!("{what}: {error}")),
            Err(_) => std::thread::sleep(Duration::from_millis(300)),
        }
    }
}

fn same_file(a: &Path, b: &Path) -> bool {
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

fn install(sid: &str) -> Result<(), String> {
    if !valid_user_sid(sid) {
        return Err(format!("not a user account SID: {sid}"));
    }
    Accounts::from_profiles(sid, &profiles()?)?;
    let manager = manager(SC_MANAGER_ALL_ACCESS)?;
    remove_service(&manager)?;

    let folder = install_folder()?;
    let target = folder.join(EXE);
    let source = std::env::current_exe().map_err(|error| format!("this executable: {error}"))?;
    if !same_file(&source, &target) {
        with_retries("create the install folder", || std::fs::create_dir_all(&folder))?;
        with_retries("copy the indexer", || std::fs::copy(&source, &target))?;
    }

    let name = wide(SERVICE_NAME);
    let display = wide(DISPLAY_NAME);
    let command = wide(&format!("\"{}\" service", target.display()));
    let service = unsafe {
        CreateServiceW(
            manager.0,
            PCWSTR(name.as_ptr()),
            PCWSTR(display.as_ptr()),
            SERVICE_ALL_ACCESS,
            SERVICE_WIN32_OWN_PROCESS,
            SERVICE_AUTO_START,
            SERVICE_ERROR_NORMAL,
            PCWSTR(command.as_ptr()),
            PCWSTR::null(),
            None,
            PCWSTR::null(),
            // LocalSystem
            PCWSTR::null(),
            PCWSTR::null(),
        )
    }
    .map(Handle)
    .map_err(|error| format!("create service: {error}"))?;
    let mut description = wide(DESCRIPTION);
    let info = SERVICE_DESCRIPTIONW { lpDescription: PWSTR(description.as_mut_ptr()) };
    unsafe {
        let _ = ChangeServiceConfig2W(service.0, SERVICE_CONFIG_DESCRIPTION, Some(&info as *const _ as *const c_void));
    }
    write_string(&parameters_key(), "User", sid)?;
    unsafe { StartServiceW(service.0, None) }.map_err(|error| format!("start service: {error}"))?;
    wait_for(&service, SERVICE_RUNNING)
}

fn uninstall() -> Result<(), String> {
    let manager = manager(SC_MANAGER_ALL_ACCESS)?;
    remove_service(&manager)?;
    let folder = install_folder()?;
    let target = folder.join(EXE);
    let running_from_it = std::env::current_exe().is_ok_and(|exe| same_file(&exe, &target));
    if running_from_it {
        // This process is the installed copy: it goes at the next restart
        for path in [&target, &folder] {
            let path = wide(&path.to_string_lossy());
            unsafe {
                let _ = MoveFileExW(PCWSTR(path.as_ptr()), PCWSTR::null(), MOVEFILE_DELAY_UNTIL_REBOOT);
            }
        }
        return Ok(());
    }
    if folder.exists() {
        with_retries("remove the install folder", || std::fs::remove_dir_all(&folder))?;
    }
    Ok(())
}

fn report(code: Result<(), String>) -> i32 {
    match code {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("{error}");
            1
        }
    }
}

/// `install --user SID`
pub fn install_command(args: &[String]) -> i32 {
    match args {
        [flag, sid] if flag == "--user" => report(install(sid)),
        _ => {
            eprintln!("usage: ezshell-indexer install --user <SID>");
            2
        }
    }
}

pub fn uninstall_command() -> i32 {
    report(uninstall())
}

// ---- running as the service ----

static STATUS_HANDLE: AtomicIsize = AtomicIsize::new(0);
static STOP: OnceLock<SyncSender<()>> = OnceLock::new();

fn set_status(state: SERVICE_STATUS_CURRENT_STATE, exit_code: u32) {
    let handle = SERVICE_STATUS_HANDLE(STATUS_HANDLE.load(Ordering::SeqCst) as *mut c_void);
    let accepted = if state == SERVICE_RUNNING { SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN } else { 0 };
    let status = SERVICE_STATUS {
        dwServiceType: SERVICE_WIN32_OWN_PROCESS,
        dwCurrentState: state,
        dwControlsAccepted: accepted,
        dwWin32ExitCode: if exit_code == 0 { 0 } else { ERROR_SERVICE_SPECIFIC },
        dwServiceSpecificExitCode: exit_code,
        dwCheckPoint: 0,
        dwWaitHint: if state == SERVICE_START_PENDING || state == SERVICE_STOP_PENDING { 10_000 } else { 0 },
    };
    unsafe {
        let _ = SetServiceStatus(handle, &status);
    }
}

unsafe extern "system" fn control(code: u32, _event: u32, _data: *mut c_void, _context: *mut c_void) -> u32 {
    match code {
        SERVICE_CONTROL_STOP | SERVICE_CONTROL_SHUTDOWN => {
            set_status(SERVICE_STOP_PENDING, 0);
            if let Some(stop) = STOP.get() {
                let _ = stop.try_send(());
            }
            0
        }
        SERVICE_CONTROL_INTERROGATE => 0,
        _ => ERROR_CALL_NOT_IMPLEMENTED,
    }
}

unsafe extern "system" fn service_main(_argc: u32, _argv: *mut PWSTR) {
    let (stop, stopped) = sync_channel::<()>(1);
    let _ = STOP.set(stop);
    let name = wide(SERVICE_NAME);
    let Ok(handle) = (unsafe { RegisterServiceCtrlHandlerExW(PCWSTR(name.as_ptr()), Some(control), None) }) else { return };
    STATUS_HANDLE.store(handle.0 as isize, Ordering::SeqCst);
    set_status(SERVICE_START_PENDING, 0);
    let sid = match read_string(&parameters_key(), "User") {
        Ok(sid) => sid,
        Err(_) => {
            set_status(SERVICE_STOPPED, 1);
            return;
        }
    };
    // Bound before RUNNING is reported, so a client never finds a running service without its pipe
    let first = prepare(&sid);
    std::thread::spawn(move || {
        // The pipe name may still be held (the old service ending) or the profile list unreadable at boot:
        // try again instead of staying stopped
        let prepared = match first {
            Ok(prepared) => prepared,
            Err(_) => loop {
                std::thread::sleep(PREPARE_RETRY);
                if let Ok(prepared) = prepare(&sid) {
                    break prepared;
                }
            },
        };
        let _ = prepared.run();
        // The pipe stopped working: end so the service manager shows it stopped
        if let Some(stop) = STOP.get() {
            let _ = stop.try_send(());
        }
    });
    set_status(SERVICE_RUNNING, 0);
    let _ = stopped.recv();
    set_status(SERVICE_STOPPED, 0);
    // Nothing is kept on disk; the indexing and pipe threads end with the process
    std::process::exit(0);
}

/// `service`: only the service manager starts this
pub fn service_command() -> i32 {
    let mut name = wide(SERVICE_NAME);
    let table = [
        SERVICE_TABLE_ENTRYW { lpServiceName: PWSTR(name.as_mut_ptr()), lpServiceProc: Some(service_main) },
        SERVICE_TABLE_ENTRYW::default(),
    ];
    match unsafe { StartServiceCtrlDispatcherW(table.as_ptr()) } {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("run by the service manager only: {error}");
            1
        }
    }
}

// ---- the user's side ----

const BRIDGE_NOT_INSTALLED: i32 = 3;
const BRIDGE_NOT_RUNNING: i32 = 4;
const BRIDGE_REFUSED: i32 = 5;
const BRIDGE_LOST: i32 = 6;

fn bridge_fail(code: i32, message: &str) -> i32 {
    println!("{}", ascii_only(&serde_json::json!({ "id": null, "error": message, "bridge": code }).to_string()));
    code
}

/// `bridge`: exits 3 when the service is not installed, 4 when it is not running, 5 when the pipe is
/// not served by it, 6 when the service goes away; 0 when stdin ends
pub fn bridge_command() -> i32 {
    let pid = match manager(SC_MANAGER_CONNECT).and_then(|manager| open_service(&manager, SERVICE_QUERY_STATUS).map(|service| (manager, service))) {
        Err(error) => return bridge_fail(BRIDGE_NOT_RUNNING, &error),
        Ok((_, None)) => return bridge_fail(BRIDGE_NOT_INSTALLED, "not installed"),
        Ok((_manager, Some(service))) => match query(&service) {
            Ok(status) if status.dwCurrentState == SERVICE_RUNNING && status.dwProcessId != 0 => status.dwProcessId,
            Ok(status) => return bridge_fail(BRIDGE_NOT_RUNNING, &format!("not running (state {})", status.dwCurrentState.0)),
            Err(error) => return bridge_fail(BRIDGE_NOT_RUNNING, &error),
        },
    };
    let pipe = match connect(pid) {
        Ok(pipe) => pipe,
        // Running, but its pipe is not there yet (starting, or retrying after a failed start)
        Err(ConnectError::Missing(error)) => return bridge_fail(BRIDGE_NOT_RUNNING, &error),
        Err(ConnectError::NotTheService(error)) => return bridge_fail(BRIDGE_REFUSED, &error),
    };
    let mut from_service = BufReader::new(pipe);
    let stdin = std::io::stdin();
    let mut input = stdin.lock();
    let mut output = std::io::stdout().lock();
    let mut reply = Vec::new();
    loop {
        let line = match read_line(&mut input) {
            Ok(Some(line)) => line,
            _ => return 0,
        };
        // A synchronous pipe handle cannot read and write at once: one request, one answer
        match line {
            Line::TooLong => reply = br#"{"id":null,"error":"line too long"}"#.to_vec(),
            Line::Text(mut text) => {
                text.push(b'\n');
                if from_service.get_mut().write_all(&text).is_err() {
                    return bridge_fail(BRIDGE_LOST, "the service closed the pipe");
                }
                reply.clear();
                if from_service.read_until(b'\n', &mut reply).map_or(true, |read| read == 0) {
                    return bridge_fail(BRIDGE_LOST, "the service closed the pipe");
                }
                if reply.last() == Some(&b'\n') {
                    reply.pop();
                }
            }
        }
        reply.push(b'\n');
        if output.write_all(&reply).and_then(|()| output.flush()).is_err() {
            return 0;
        }
    }
}
