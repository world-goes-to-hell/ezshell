//! ezshell-indexer: names of every file on this PC's NTFS drives, for ezShell's search panel
//! (docs/plan/2026-12-01-disk-index-service.md).
//!
//! Service (docs/plan, step 4): `install --user SID` / `uninstall` (elevated), `service` (started by
//! the service manager), `bridge` (ezShell's side, as the user), `console --user SID` (the service in
//! an administrator terminal, for development).
//!
//! `scan [--query TEXT]... [--out FILE]` reads every NTFS drive once and reports entry counts, time,
//! memory and search times as JSON. `selftest --dir DIR [--out FILE]` times how fast file changes in DIR
//! reach search. Both need administrator rights and are used before the service exists.

mod index;
mod journal;
mod places;
mod privacy;
mod protocol;
mod recent;
mod search;
mod usn;

#[cfg(windows)]
mod live;
#[cfg(windows)]
mod pipe;
#[cfg(windows)]
mod registry;
#[cfg(windows)]
mod server;
#[cfg(windows)]
mod service;
#[cfg(windows)]
mod scan;
#[cfg(windows)]
mod selftest;
#[cfg(windows)]
mod volume;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let code = match args.first().map(String::as_str) {
        #[cfg(windows)]
        Some("scan") => scan::run(&args[1..]),
        #[cfg(windows)]
        Some("selftest") => selftest::run(&args[1..]),
        Some("version") => {
            println!("{}", protocol::VERSION);
            0
        }
        #[cfg(windows)]
        Some("install") => service::install_command(&args[1..]),
        #[cfg(windows)]
        Some("uninstall") => service::uninstall_command(),
        #[cfg(windows)]
        Some("service") => service::service_command(),
        #[cfg(windows)]
        Some("bridge") => service::bridge_command(),
        #[cfg(windows)]
        Some("console") => server::console(&args[1..]),
        _ => {
            eprintln!(
                "usage: ezshell-indexer version | install --user SID | uninstall | bridge | console --user SID | scan [--query TEXT]... [--out FILE] | selftest --dir DIR [--out FILE]"
            );
            2
        }
    };
    std::process::exit(code);
}
