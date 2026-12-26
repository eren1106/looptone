//! Show a song's file in the file manager of the computer that runs Looptone, with the file picked
//! out where the system can do that.

use std::ffi::OsStr;
use std::path::Path;
use std::process::Stdio;

/// The command that opens the file manager at `path`.
fn command<'a>(path: &'a Path, system: &str) -> (&'static str, Vec<&'a OsStr>) {
    match system {
        // "/select," and the path go as two arguments, so a path with a space gets its own quotes.
        "windows" => ("explorer.exe", vec!["/select,".as_ref(), path.as_os_str()]),
        "macos" => ("open", vec!["-R".as_ref(), path.as_os_str()]),
        // Linux has no common way to pick out a file: open its folder.
        _ => ("xdg-open", vec![path.parent().unwrap_or(path).as_os_str()]),
    }
}

/// Open the file manager at `path`. Explorer ends badly even when it worked, so nobody waits for it.
pub fn reveal(path: &Path) {
    let (program, args) = command(path, std::env::consts::OS);
    let mut command = tokio::process::Command::new(program);
    command.args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    if let Err(e) = command.spawn() {
        eprintln!("reveal {}: {e}", path.display());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_system_opens_its_own_file_manager() {
        let path = Path::new("/mock music/song.webm");
        assert_eq!(
            command(path, "windows"),
            ("explorer.exe", vec!["/select,".as_ref(), path.as_os_str()])
        );
        assert_eq!(command(path, "macos"), ("open", vec!["-R".as_ref(), path.as_os_str()]));
        assert_eq!(command(path, "linux"), ("xdg-open", vec![OsStr::new("/mock music")]));
    }
}
