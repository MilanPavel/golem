//! The Linux side of the app (25.9): where the user's files go (XDG folders, no sudo), the `.desktop` entry, the
//! stable copy of the golem tree, and native dialogs through zenity or kdialog. Only std: everything here but the
//! `AppHandle` glue runs in tests on any Unix, so the Mac's `cargo test` checks it too.
//!
//! Why a copy of the tree: an AppImage mounts itself at a new `/tmp/.mount_...` path on every run, but the
//! systemd unit that `golem daemon install` writes stores the path of the daemon. So the app keeps a copy of
//! its tree in its own data folder, and the unit points there. An update replaces the copy.
#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::cli_link;

/// The bundle identifier, which names the app's folders too.
pub const APP_ID: &str = "dev.heygolem.desktop";
/// Written into the copied tree: the app version it came from.
const MARKER: &str = ".golem-app-version";
/// The line that marks a `.desktop` file as ours, so "Remove" never deletes someone else's.
const OURS: &str = "X-Golem-App=true";
/// The app icon, 256 px, written next to the `.desktop` entry.
const ICON: &[u8] = include_bytes!("../icons/128x128@2x.png");

fn absolute(value: Option<&str>) -> Option<PathBuf> {
    value
        .filter(|v| Path::new(v).is_absolute())
        .map(PathBuf::from)
}

/// The user's systemd unit folder: `$XDG_CONFIG_HOME/systemd/user`, else `~/.config/systemd/user`.
pub fn unit_dir(home: &Path, xdg_config: Option<&str>) -> PathBuf {
    absolute(xdg_config)
        .unwrap_or_else(|| home.join(".config"))
        .join("systemd/user")
}

/// The folders the app writes in, by the XDG rules.
#[derive(Clone, Debug)]
pub struct Dirs {
    pub home: PathBuf,
    data: Option<String>,
    cache: Option<String>,
}

impl Dirs {
    pub fn new(home: PathBuf, xdg_data: Option<String>, xdg_cache: Option<String>) -> Dirs {
        Dirs {
            home,
            data: xdg_data,
            cache: xdg_cache,
        }
    }

    pub fn current() -> Dirs {
        Dirs::new(
            crate::first_run::home(),
            std::env::var("XDG_DATA_HOME").ok(),
            std::env::var("XDG_CACHE_HOME").ok(),
        )
    }

    fn data_home(&self) -> PathBuf {
        absolute(self.data.as_deref()).unwrap_or_else(|| self.home.join(".local/share"))
    }

    fn cache_home(&self) -> PathBuf {
        absolute(self.cache.as_deref()).unwrap_or_else(|| self.home.join(".cache"))
    }

    /// `~/.local/share/dev.heygolem.desktop`: what Tauri calls the app data folder.
    pub fn app_data(&self) -> PathBuf {
        self.data_home().join(APP_ID)
    }

    pub fn app_cache(&self) -> PathBuf {
        self.cache_home().join(APP_ID)
    }

    /// The stable copy of the golem tree.
    pub fn tree_copy(&self) -> PathBuf {
        self.app_data().join("tree")
    }

    pub fn applications(&self) -> PathBuf {
        self.data_home().join("applications")
    }

    pub fn desktop_file(&self) -> PathBuf {
        self.applications().join("golem.desktop")
    }

    pub fn icon_file(&self) -> PathBuf {
        self.data_home()
            .join("icons/hicolor/256x256/apps/golem.png")
    }
}

// The `.desktop` entry.

/// A path as the `Exec` key wants it: in double quotes, `"`, backtick, `$` and `\` escaped, `%` doubled.
pub fn exec_quote(path: &str) -> String {
    let mut out = String::from("\"");
    for c in path.chars() {
        match c {
            '"' | '`' | '$' => {
                out.push('\\');
                out.push(c);
            }
            '\\' => out.push_str(r"\\\\"),
            '%' => out.push_str("%%"),
            _ => out.push(c),
        }
    }
    out.push('"');
    out
}

pub fn desktop_entry(exec: &Path) -> String {
    format!(
        "[Desktop Entry]\nType=Application\nVersion=1.0\nName=Golem\n\
         Comment=Your assistant, on your computer\nExec={} %U\nIcon=golem\nTerminal=false\n\
         Categories=Development;Utility;\nMimeType=x-scheme-handler/golem;\n{OURS}\n",
        exec_quote(&exec.to_string_lossy())
    )
}

pub fn is_ours_entry(text: &str) -> bool {
    text.lines().any(|l| l.trim() == OURS)
}

/// The AppImage file when this runs from one, else the program itself (a tar.gz).
pub fn exec_path() -> PathBuf {
    std::env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| std::env::current_exe().ok())
        .unwrap_or_default()
}

/// True when this process runs from an AppImage.
pub fn in_appimage() -> bool {
    std::env::var_os("APPIMAGE").is_some()
}

/// Writes the entry and the icon. A file that already says the same is left alone.
pub fn write_entry(dirs: &Dirs, exec: &Path) -> Result<(), String> {
    let write = |path: PathBuf, bytes: &[u8]| -> Result<(), String> {
        if std::fs::read(&path).is_ok_and(|have| have == bytes) {
            return Ok(());
        }
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)
                .map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
        }
        std::fs::write(&path, bytes).map_err(|e| format!("cannot write {}: {e}", path.display()))
    };
    write(dirs.icon_file(), ICON)?;
    let entry = desktop_entry(exec);
    let changed = std::fs::read_to_string(dirs.desktop_file()).ok().as_deref() != Some(&entry);
    write(dirs.desktop_file(), entry.as_bytes())?;
    if changed {
        // Lets the desktop know the golem:// scheme. Not every desktop has the tool.
        let _ = Command::new("update-desktop-database")
            .arg(dirs.applications())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    Ok(())
}

/// True when the entry exists and is ours.
pub fn entry_is_ours(dirs: &Dirs) -> bool {
    std::fs::read_to_string(dirs.desktop_file()).is_ok_and(|t| is_ours_entry(&t))
}

/// Removes our entry and its icon. Returns whether there was one; another program's file is left alone.
pub fn remove_entry(dirs: &Dirs) -> Result<bool, String> {
    if !entry_is_ours(dirs) {
        return Ok(false);
    }
    std::fs::remove_file(dirs.desktop_file())
        .map_err(|e| format!("cannot remove {}: {e}", dirs.desktop_file().display()))?;
    let _ = std::fs::remove_file(dirs.icon_file());
    Ok(true)
}

/// The first run's files: the `.desktop` entry and the `golem` command. Failures are not fatal.
pub fn first_run_files(tree: &Path) {
    let dirs = Dirs::current();
    let _ = write_entry(&dirs, &exec_path());
    let _ = cli_link::install(&dirs.home, tree);
}

/// Every launch: an entry we wrote follows the AppImage when the user moved it.
pub fn refresh_entry() {
    let dirs = Dirs::current();
    if entry_is_ours(&dirs) {
        let _ = write_entry(&dirs, &exec_path());
    }
}

// The copy of the tree.

/// Copies a folder with its symlinks and file modes.
pub fn copy_tree(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let (from, to) = (entry.path(), dst.join(entry.file_name()));
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            #[cfg(unix)]
            std::os::unix::fs::symlink(std::fs::read_link(&from)?, &to)?;
        } else if kind.is_dir() {
            copy_tree(&from, &to)?;
        } else {
            std::fs::copy(&from, &to)?;
        }
    }
    std::fs::set_permissions(dst, std::fs::metadata(src)?.permissions())
}

/// Puts a copy of `src` at `dest` when `dest` is not the copy of this `version` yet. True when it copied.
/// The new copy is made beside the old one and swapped in by renames, so a crash leaves a whole tree.
pub fn sync_tree(src: &Path, dest: &Path, version: &str) -> Result<bool, String> {
    let have = std::fs::read_to_string(dest.join(MARKER)).unwrap_or_default();
    if have.trim() == version && dest.join("bin/golem").exists() {
        return Ok(false);
    }
    if !src.join("bin/golem").exists() {
        return Err(format!("{} holds no golem", src.display()));
    }
    let (new, old) = (dest.with_extension("new"), dest.with_extension("old"));
    let fail = |what: &str, e: std::io::Error| format!("{what}: {e}");
    for dir in [&new, &old] {
        let _ = std::fs::remove_dir_all(dir);
    }
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| fail("cannot create the app folder", e))?;
    }
    copy_tree(src, &new).map_err(|e| fail("cannot copy the golem tree", e))?;
    std::fs::write(new.join(MARKER), version).map_err(|e| fail("cannot mark the copy", e))?;
    if dest.exists() {
        std::fs::rename(dest, &old).map_err(|e| fail("cannot move the old copy away", e))?;
    }
    std::fs::rename(&new, dest).map_err(|e| fail("cannot put the new copy in place", e))?;
    let _ = std::fs::remove_dir_all(&old);
    Ok(true)
}

// Dialogs: zenity (GNOME and most others) or kdialog (KDE).

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tool {
    Zenity,
    Kdialog,
}

impl Tool {
    fn program(self) -> &'static str {
        match self {
            Tool::Zenity => "zenity",
            Tool::Kdialog => "kdialog",
        }
    }
}

/// Zenity first, then kdialog, by what `has` finds.
pub fn find_tool(has: impl Fn(&str) -> bool) -> Option<Tool> {
    [Tool::Zenity, Tool::Kdialog]
        .into_iter()
        .find(|t| has(t.program()))
}

fn on_path(program: &str) -> bool {
    std::env::var_os("PATH")
        .is_some_and(|path| std::env::split_paths(&path).any(|dir| dir.join(program).is_file()))
}

/// The dialog program this computer has, if any.
pub fn tool() -> Option<Tool> {
    find_tool(on_path)
}

/// A program and its arguments.
pub type Call = (&'static str, Vec<String>);

fn strings(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| (*s).to_string()).collect()
}

/// A dialog with one hidden text field. It prints the text.
pub fn entry_call(tool: Tool, title: &str, text: &str) -> Call {
    match tool {
        Tool::Zenity => (
            "zenity",
            [
                strings(&["--entry", "--hide-text", "--no-markup", "--title"]),
                strings(&[title, "--text", text]),
            ]
            .concat(),
        ),
        Tool::Kdialog => ("kdialog", strings(&["--password", text, "--title", title])),
    }
}

/// A message with one OK button.
pub fn info_call(tool: Tool, title: &str, text: &str) -> Call {
    match tool {
        Tool::Zenity => (
            "zenity",
            strings(&["--info", "--no-markup", "--title", title, "--text", text]),
        ),
        Tool::Kdialog => ("kdialog", strings(&["--msgbox", text, "--title", title])),
    }
}

/// A question with two buttons: exit status 0 is `ok`.
pub fn confirm_call(tool: Tool, title: &str, text: &str, ok: &str) -> Call {
    match tool {
        Tool::Zenity => (
            "zenity",
            strings(&[
                "--question",
                "--no-markup",
                "--title",
                title,
                "--text",
                text,
                "--ok-label",
                ok,
                "--cancel-label",
                "Cancel",
            ]),
        ),
        Tool::Kdialog => (
            "kdialog",
            strings(&[
                "--yesno",
                text,
                "--title",
                title,
                "--yes-label",
                ok,
                "--no-label",
                "Cancel",
            ]),
        ),
    }
}

/// What a three-button dialog answered.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Three {
    Cancel,
    First,
    Second,
}

/// A question with three buttons: `first`, `second` and Cancel.
pub fn pick_call(tool: Tool, title: &str, text: &str, first: &str, second: &str) -> Call {
    match tool {
        Tool::Zenity => (
            "zenity",
            strings(&[
                "--question",
                "--no-markup",
                "--title",
                title,
                "--text",
                text,
                "--ok-label",
                first,
                "--extra-button",
                second,
                "--cancel-label",
                "Cancel",
            ]),
        ),
        Tool::Kdialog => (
            "kdialog",
            strings(&[
                "--yesnocancel",
                text,
                "--title",
                title,
                "--yes-label",
                first,
                "--no-label",
                second,
                "--cancel-label",
                "Cancel",
            ]),
        ),
    }
}

/// Reads the answer of a `pick_call`. Zenity prints an extra button's label and exits 1; kdialog exits 0, 1, 2.
pub fn parse_pick(tool: Tool, code: Option<i32>, stdout: &str, second: &str) -> Three {
    match tool {
        Tool::Zenity if code == Some(0) => Three::First,
        Tool::Zenity if stdout.trim() == second => Three::Second,
        Tool::Zenity => Three::Cancel,
        Tool::Kdialog => match code {
            Some(0) => Three::First,
            Some(1) => Three::Second,
            _ => Three::Cancel,
        },
    }
}

/// What a finished dialog said.
pub struct Said {
    pub code: Option<i32>,
    pub stdout: String,
}

fn run(call: &Call) -> Result<Said, String> {
    let out = Command::new(call.0)
        .args(&call.1)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("cannot show the dialog: {e}"))?;
    Ok(Said {
        code: out.status.code(),
        stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
    })
}

/// A hidden text field. None when the person cancelled or left it empty.
pub fn ask_secret(title: &str, text: &str) -> Result<Option<String>, String> {
    let tool = tool().ok_or("this computer has no zenity or kdialog to ask with")?;
    let said = run(&entry_call(tool, title, text))?;
    if said.code != Some(0) {
        return Ok(None);
    }
    let answer = said.stdout.trim_end_matches(['\n', '\r']).to_string();
    Ok((!answer.is_empty()).then_some(answer))
}

/// A question. True on the OK button; false on Cancel and when there is no dialog tool.
pub fn confirm(title: &str, text: &str, ok: &str) -> bool {
    tool()
        .and_then(|t| run(&confirm_call(t, title, text, ok)).ok())
        .is_some_and(|s| s.code == Some(0))
}

/// A three-way question. None when no dialog tool exists.
pub fn pick(title: &str, text: &str, first: &str, second: &str) -> Option<Three> {
    let tool = tool()?;
    let said = run(&pick_call(tool, title, text, first, second)).ok()?;
    Some(parse_pick(tool, said.code, &said.stdout, second))
}

/// Tells the person something: a dialog, else a desktop notification, else stderr.
pub fn tell(title: &str, text: &str) {
    if let Some(tool) = tool() {
        let _ = run(&info_call(tool, title, text));
    } else if on_path("notify-send") {
        let _ = Command::new("notify-send").args([title, text]).status();
    } else {
        eprintln!("{title}: {text}");
    }
}

// The secret store.

/// What deleting golem's saved keys came to.
#[derive(Debug, PartialEq, Eq)]
pub enum Cleared {
    Done,
    /// `secret-tool` is not installed: the keys stay in the keyring.
    NoTool,
    Failed(String),
}

/// Deletes golem's items from the Secret Service (GNOME Keyring, KWallet's bridge): the daemon's `keyring`
/// stores each with the attributes `service=golem` and `username=<account>`.
pub fn clear_secrets() -> Cleared {
    if !on_path("secret-tool") {
        return Cleared::NoTool;
    }
    let out = Command::new("secret-tool")
        .args(["clear", "service", "golem"])
        .stdin(Stdio::null())
        .output();
    match out {
        Ok(o) => cleared(o.status.success(), &String::from_utf8_lossy(&o.stderr)),
        Err(e) => Cleared::Failed(e.to_string()),
    }
}

/// `secret-tool clear` exits 1 without a word when nothing matched, which is a fine result.
pub fn cleared(success: bool, stderr: &str) -> Cleared {
    if success || stderr.trim().is_empty() {
        Cleared::Done
    } else {
        Cleared::Failed(stderr.trim().to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("golem-linux-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn xdg_folders() {
        let home = Path::new("/home/ann");
        assert_eq!(
            unit_dir(home, None),
            PathBuf::from("/home/ann/.config/systemd/user")
        );
        assert_eq!(
            unit_dir(home, Some("/x/cfg")),
            PathBuf::from("/x/cfg/systemd/user")
        );
        // a relative XDG value is ignored, as the spec says
        assert_eq!(
            unit_dir(home, Some("cfg")),
            PathBuf::from("/home/ann/.config/systemd/user")
        );
        let dirs = Dirs::new(home.into(), None, None);
        assert_eq!(
            dirs.app_data(),
            PathBuf::from("/home/ann/.local/share/dev.heygolem.desktop")
        );
        assert_eq!(
            dirs.app_cache(),
            PathBuf::from("/home/ann/.cache/dev.heygolem.desktop")
        );
        assert_eq!(
            dirs.desktop_file(),
            PathBuf::from("/home/ann/.local/share/applications/golem.desktop")
        );
        let moved = Dirs::new(home.into(), Some("/d".into()), Some("/c".into()));
        assert_eq!(
            moved.tree_copy(),
            PathBuf::from("/d/dev.heygolem.desktop/tree")
        );
        assert_eq!(moved.app_cache(), PathBuf::from("/c/dev.heygolem.desktop"));
    }

    #[test]
    fn the_exec_key_is_quoted() {
        assert_eq!(
            exec_quote("/home/ann/Golem.AppImage"),
            "\"/home/ann/Golem.AppImage\""
        );
        assert_eq!(exec_quote("/h/a b/$x\"y%"), "\"/h/a b/\\$x\\\"y%%\"");
        assert_eq!(exec_quote(r"/h/a\b"), r#""/h/a\\\\b""#);
    }

    #[test]
    fn the_entry_is_ours_and_names_the_scheme() {
        let text = desktop_entry(Path::new("/home/ann/Golem.AppImage"));
        assert!(text.starts_with("[Desktop Entry]\n"));
        assert!(text.contains("Exec=\"/home/ann/Golem.AppImage\" %U\n"));
        assert!(text.contains("MimeType=x-scheme-handler/golem;"));
        assert!(is_ours_entry(&text));
        assert!(!is_ours_entry("[Desktop Entry]\nName=Other\n"));
    }

    #[test]
    fn writes_follows_and_removes_the_entry() {
        let home = scratch("entry");
        let dirs = Dirs::new(home.clone(), None, None);
        assert!(!entry_is_ours(&dirs));
        assert_eq!(remove_entry(&dirs), Ok(false));
        write_entry(&dirs, Path::new("/a/Golem.AppImage")).unwrap();
        assert!(entry_is_ours(&dirs));
        assert!(dirs.icon_file().exists());
        write_entry(&dirs, Path::new("/b/Golem.AppImage")).unwrap();
        let text = std::fs::read_to_string(dirs.desktop_file()).unwrap();
        assert!(text.contains("\"/b/Golem.AppImage\""));
        assert_eq!(remove_entry(&dirs), Ok(true));
        assert!(!dirs.desktop_file().exists());
        assert!(!dirs.icon_file().exists());
        // somebody else's file with that name stays
        std::fs::write(dirs.desktop_file(), "[Desktop Entry]\nName=Mine\n").unwrap();
        assert_eq!(remove_entry(&dirs), Ok(false));
        assert!(dirs.desktop_file().exists());
    }

    fn fake_tree(dir: &Path, text: &str) {
        std::fs::create_dir_all(dir.join("bin")).unwrap();
        std::fs::create_dir_all(dir.join("libexec/lib")).unwrap();
        std::fs::write(dir.join("bin/golem"), text).unwrap();
        std::fs::write(dir.join("libexec/lib/x.so"), text).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(
                dir.join("bin/golem"),
                std::fs::Permissions::from_mode(0o755),
            )
            .unwrap();
            let _ = std::os::unix::fs::symlink("x.so", dir.join("libexec/lib/x.so.1"));
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_tree_copy_keeps_modes_and_links_and_follows_the_version() {
        use std::os::unix::fs::PermissionsExt;
        let dir = scratch("tree");
        let (src, dest) = (dir.join("src"), dir.join("data/tree"));
        fake_tree(&src, "one");
        assert_eq!(sync_tree(&src, &dest, "1.0.0"), Ok(true));
        let mode = std::fs::metadata(dest.join("bin/golem"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o111, 0o111);
        assert_eq!(
            std::fs::read_link(dest.join("libexec/lib/x.so.1")).unwrap(),
            PathBuf::from("x.so")
        );
        // the same version is not copied again
        std::fs::write(src.join("bin/golem"), "two").unwrap();
        assert_eq!(sync_tree(&src, &dest, "1.0.0"), Ok(false));
        assert_eq!(
            std::fs::read_to_string(dest.join("bin/golem")).unwrap(),
            "one"
        );
        // a new version replaces it, and leaves no side folders
        assert_eq!(sync_tree(&src, &dest, "1.1.0"), Ok(true));
        assert_eq!(
            std::fs::read_to_string(dest.join("bin/golem")).unwrap(),
            "two"
        );
        assert!(!dest.with_extension("new").exists());
        assert!(!dest.with_extension("old").exists());
        assert!(sync_tree(&dir.join("nope"), &dir.join("other"), "1").is_err());
    }

    #[test]
    fn picks_the_dialog_tool() {
        assert_eq!(
            find_tool(|p| p == "zenity" || p == "kdialog"),
            Some(Tool::Zenity)
        );
        assert_eq!(find_tool(|p| p == "kdialog"), Some(Tool::Kdialog));
        assert_eq!(find_tool(|_| false), None);
    }

    #[test]
    fn the_key_entry_is_hidden_and_the_text_is_not_markup() {
        let (program, args) = entry_call(Tool::Zenity, "Add your Anthropic key", "Paste it.");
        assert_eq!(program, "zenity");
        assert!(args.contains(&"--hide-text".to_string()));
        assert!(args.contains(&"--no-markup".to_string()));
        assert!(args.contains(&"Paste it.".to_string()));
        let (program, args) = entry_call(Tool::Kdialog, "T", "Paste it.");
        assert_eq!(program, "kdialog");
        assert_eq!(args[0], "--password");
    }

    #[test]
    fn reads_the_three_buttons() {
        let second = "Remove Golem and my data";
        assert_eq!(parse_pick(Tool::Zenity, Some(0), "", second), Three::First);
        assert_eq!(
            parse_pick(Tool::Zenity, Some(1), &format!("{second}\n"), second),
            Three::Second
        );
        assert_eq!(parse_pick(Tool::Zenity, Some(1), "", second), Three::Cancel);
        assert_eq!(parse_pick(Tool::Kdialog, Some(0), "", second), Three::First);
        assert_eq!(
            parse_pick(Tool::Kdialog, Some(1), "", second),
            Three::Second
        );
        assert_eq!(
            parse_pick(Tool::Kdialog, Some(2), "", second),
            Three::Cancel
        );
        assert_eq!(parse_pick(Tool::Zenity, None, "", second), Three::Cancel);
    }

    #[test]
    fn secret_tool_results() {
        assert_eq!(cleared(true, ""), Cleared::Done);
        assert_eq!(cleared(false, "  \n"), Cleared::Done);
        assert_eq!(
            cleared(
                false,
                "secret-tool: Cannot create an item in a locked collection\n"
            ),
            Cleared::Failed("secret-tool: Cannot create an item in a locked collection".into())
        );
    }
}
