//! First run: who owns golem's service, moving the app out of Downloads, installing the user service, and
//! cleaning up children a killed app left behind. The service itself is always installed by the tree's CLI.

// The menu hooks are called by the tray (25.5); until it lands nothing uses them.
#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::cli_link;

/// What the user picked on the first-run page, kept in the app's data folder.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Choice {
    /// Install the user service; the app moved first and will finish the install when it relaunches.
    PendingLogin,
    Login,
    /// Run golem only while the app is open.
    AppOnly,
}

impl Choice {
    fn word(self) -> &'static str {
        match self {
            Choice::PendingLogin => "pending-login",
            Choice::Login => "login",
            Choice::AppOnly => "app",
        }
    }

    fn parse(text: &str) -> Option<Choice> {
        match text.trim() {
            "pending-login" => Some(Choice::PendingLogin),
            "login" => Some(Choice::Login),
            "app" => Some(Choice::AppOnly),
            _ => None,
        }
    }
}

/// Who runs golem's service already, as far as the plists in `~/Library/LaunchAgents` tell.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Owner {
    Homebrew,
    App,
    Archive,
}

impl Owner {
    pub fn describe(self) -> &'static str {
        match self {
            Owner::Homebrew => {
                "golem's service is run by Homebrew. Use brew services to change it."
            }
            Owner::App => "golem's service is run by a copy of the Golem app.",
            Owner::Archive => {
                "golem's service was installed from the archive (golem daemon install)."
            }
        }
    }
}

/// The job files of a Mac and the units of a Linux user systemd. The ones this system has not are never there.
const PLISTS: [&str; 5] = [
    "dev.golem.daemon.plist",
    "dev.golem.web.plist",
    "homebrew.mxcl.golem.plist",
    "golem-daemon.service",
    "golem-web.service",
];

/// Reads the plist text and says who put it there, by the program path inside it.
pub fn classify(plist_text: &str) -> Owner {
    if plist_text.contains("/Cellar/") || plist_text.contains("homebrew") {
        Owner::Homebrew
    } else if plist_text.contains(".app/Contents/") || plist_text.contains(crate::linux::APP_ID) {
        Owner::App
    } else {
        Owner::Archive
    }
}

/// The owner named by the first golem plist in `launch_agents`. Read only.
pub fn owner_in(launch_agents: &Path) -> Option<Owner> {
    PLISTS.iter().find_map(|name| {
        let bytes = std::fs::read(launch_agents.join(name)).ok()?;
        Some(classify(&String::from_utf8_lossy(&bytes)))
    })
}

/// What one launchd job file says about the service it starts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Service {
    /// No job file: nothing to uninstall.
    Absent,
    /// The job points into this app's tree: the app may uninstall it.
    Ours,
    /// Another install owns the job (Homebrew, the archive, another copy of the app): leave it alone.
    Other(Owner),
}

/// Who owns the job file `plist` in `launch_agents`. `trees` are the paths this app's golem tree goes by
/// (as given and canonical); the job is ours only when its text names one of them.
pub fn service_state(launch_agents: &Path, plist: &str, trees: &[PathBuf]) -> Service {
    let Ok(bytes) = std::fs::read(launch_agents.join(plist)) else {
        return Service::Absent;
    };
    let text = String::from_utf8_lossy(&bytes);
    let ours = trees.iter().any(|t| {
        let t = t.to_string_lossy();
        // A match inside a longer path (`/Users/ann/Applications/...`) is another install.
        !t.is_empty()
            && text.match_indices(&*t).any(|(at, _)| {
                !text[..at]
                    .chars()
                    .next_back()
                    .is_some_and(|c| c.is_alphanumeric() || matches!(c, '/' | '.' | '_' | '-'))
            })
    });
    if ours {
        Service::Ours
    } else {
        Service::Other(classify(&text))
    }
}

/// The launchd job files `golem daemon install` and `golem web install` write.
pub const DAEMON_PLIST: &str = "dev.golem.daemon.plist";
pub const WEB_PLIST: &str = "dev.golem.web.plist";
/// The systemd user units they write on Linux.
pub const DAEMON_UNIT: &str = "golem-daemon.service";
pub const WEB_UNIT: &str = "golem-web.service";

/// The two job files of this system: `(daemon, web)`.
pub fn job_files() -> (&'static str, &'static str) {
    if cfg!(target_os = "linux") {
        (DAEMON_UNIT, WEB_UNIT)
    } else {
        (DAEMON_PLIST, WEB_PLIST)
    }
}

/// The folder those job files are in: `~/Library/LaunchAgents`, or the user's systemd unit folder.
pub fn agents_dir() -> PathBuf {
    if cfg!(target_os = "linux") {
        crate::linux::unit_dir(&home(), std::env::var("XDG_CONFIG_HOME").ok().as_deref())
    } else {
        home().join("Library/LaunchAgents")
    }
}

/// The paths this app's golem tree goes by.
pub fn tree_paths(tree: &Path) -> Vec<PathBuf> {
    let mut paths = vec![tree.to_path_buf()];
    if let Ok(real) = tree.canonicalize() {
        if real != tree {
            paths.push(real);
        }
    }
    paths
}

pub fn home() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_default()
}

/// "golem's service is run by ..." for the About text, or None when nothing is installed.
pub fn owner_note() -> Option<String> {
    owner_in(&agents_dir()).map(|o| o.describe().to_string())
}

/// The `.app` folder that holds `exe`, if there is one.
pub fn app_bundle(exe: &Path) -> Option<PathBuf> {
    exe.ancestors()
        .find(|p| p.extension().is_some_and(|e| e == "app"))
        .map(Path::to_path_buf)
}

/// True for a place the job must not point at: App Translocation, Downloads, a mounted disk image, a temp folder.
pub fn is_temporary(bundle: &Path, home: &Path) -> bool {
    bundle
        .components()
        .any(|c| c.as_os_str() == "AppTranslocation")
        || bundle.starts_with(home.join("Downloads"))
        || bundle.starts_with("/Volumes")
        || bundle.starts_with("/private/tmp")
        || bundle.starts_with("/tmp")
        || bundle.starts_with("/private/var/folders")
}

/// Where the app moves to: `/Applications` when this user can write there, else `~/Applications`.
pub fn move_target(home: &Path, applications_writable: bool) -> PathBuf {
    if applications_writable {
        PathBuf::from("/Applications")
    } else {
        home.join("Applications")
    }
}

/// The folder to move to, when `bundle` has to move. None when it is already in a stable place.
pub fn plan_move(bundle: &Path, home: &Path, applications_writable: bool) -> Option<PathBuf> {
    is_temporary(bundle, home).then(|| move_target(home, applications_writable))
}

fn dir_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".golem-write-test-{}", std::process::id()));
    let ok = std::fs::write(&probe, b"").is_ok();
    let _ = std::fs::remove_file(&probe);
    ok
}

fn current_plan() -> Option<(PathBuf, PathBuf)> {
    let bundle = app_bundle(&std::env::current_exe().ok()?)?;
    let target = plan_move(&bundle, &home(), dir_writable(Path::new("/Applications")))?;
    Some((bundle, target))
}

/// The first-run page is for a Mac where nothing owns golem yet and the user did not choose "only while open".
pub fn needs_page(owner: Option<Owner>, choice: Option<Choice>) -> bool {
    owner.is_none() && choice != Some(Choice::AppOnly)
}

/// The CLI's "run: golem daemon install" line is advice for a terminal; the page has its own button.
pub fn friendly(message: &str) -> String {
    message
        .lines()
        .filter(|l| !l.trim_start().starts_with("run:"))
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string()
}

// The user's choice and the children the app started, in the app's data folder.

fn data_dir(app: &AppHandle) -> PathBuf {
    app.path().app_data_dir().unwrap_or_default()
}

fn read_choice(dir: &Path) -> Option<Choice> {
    Choice::parse(&std::fs::read_to_string(dir.join("first-run")).ok()?)
}

fn write_choice(dir: &Path, choice: Option<Choice>) {
    let _ = std::fs::create_dir_all(dir);
    match choice {
        Some(c) => {
            let _ = std::fs::write(dir.join("first-run"), c.word());
        }
        None => {
            let _ = std::fs::remove_file(dir.join("first-run"));
        }
    }
}

/// One line per child: `<pid> <name>`.
fn parse_children(text: &str) -> Vec<(u32, String)> {
    text.lines()
        .filter_map(|l| {
            let (pid, name) = l.split_once(' ')?;
            Some((pid.parse().ok()?, name.trim().to_string()))
        })
        .collect()
}

/// True when a process command line is one golem starts, so a reused pid is never killed.
pub fn is_golem_command(command: &str) -> bool {
    command.contains("golem-daemon") || command.contains("bin/golem") || command.contains("/golem ")
}

/// Remembers a child the app started, so the next launch can end it if the app is killed.
pub fn record_child(app: &AppHandle, name: &str, pid: u32) {
    let dir = data_dir(app);
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("children");
    let mut text = std::fs::read_to_string(&path).unwrap_or_default();
    text.push_str(&format!("{pid} {name}\n"));
    let _ = std::fs::write(path, text);
}

/// The app ended its children itself.
pub fn forget_children(app: &AppHandle) {
    let _ = std::fs::remove_file(data_dir(app).join("children"));
}

fn command_of(pid: u32) -> Option<String> {
    let out = Command::new("ps")
        .args(["-p", &pid.to_string(), "-o", "command="])
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (!text.is_empty()).then_some(text)
}

/// Ends children a killed app left behind: "Only while this app is open" must not outlive the app.
pub fn reap_orphans(app: &AppHandle) {
    let path = data_dir(app).join("children");
    let Ok(text) = std::fs::read_to_string(&path) else {
        return;
    };
    let mut ended = Vec::new();
    for (pid, _) in parse_children(&text) {
        if command_of(pid).is_some_and(|c| is_golem_command(&c)) {
            let _ = Command::new("kill").arg(pid.to_string()).status();
            ended.push(pid);
        }
    }
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline && ended.iter().any(|p| command_of(*p).is_some()) {
        std::thread::sleep(Duration::from_millis(100));
    }
    let _ = std::fs::remove_file(path);
}

// What the start page asks.

#[derive(Serialize)]
pub struct Info {
    /// The folder the app will move to, when it has to move.
    move_to: Option<String>,
    /// True when golem items already sit in the login Keychain (saved by the old signer).
    keychain_items: bool,
}

#[tauri::command]
pub fn first_run_info() -> Info {
    Info {
        move_to: current_plan().map(|(_, target)| target.display().to_string()),
        keychain_items: keychain_has_golem_items(),
    }
}

/// True when `security find-generic-password -s golem` printed an item for service "golem".
/// The output is attributes only (no -w/-g), so reading it never shows the Keychain prompt.
pub fn has_golem_items(output: &str) -> bool {
    output
        .lines()
        .any(|line| line.trim().replace(' ', "") == r#""svce"<blob>="golem""#)
}

#[cfg(target_os = "macos")]
fn keychain_has_golem_items() -> bool {
    match Command::new("security")
        .args(["find-generic-password", "-s", "golem"])
        .stdin(std::process::Stdio::null())
        .output()
    {
        Ok(out) => out.status.success() && has_golem_items(&String::from_utf8_lossy(&out.stdout)),
        Err(_) => false,
    }
}

#[cfg(not(target_os = "macos"))]
fn keychain_has_golem_items() -> bool {
    false
}

#[tauri::command]
pub fn owner() -> Option<String> {
    owner_note()
}

/// Called when no daemon answered: the first-run page, or the plain "not running" page.
pub fn on_down(app: &AppHandle, message: &str) {
    let choice = read_choice(&data_dir(app));
    if choice == Some(Choice::PendingLogin) && current_plan().is_none() {
        // The app moved and relaunched; finish what the user chose.
        return finish_login(app);
    }
    let owner = owner_in(&agents_dir());
    if needs_page(owner, choice) {
        crate::set_status(app, "firstrun", "");
    } else {
        crate::set_status(app, "down", &friendly(message));
    }
}

/// "Start now and when I log in", "Only while this app is open", or Quit.
#[tauri::command]
pub fn first_run_choose(app: AppHandle, choice: String) {
    std::thread::spawn(move || match choice.as_str() {
        "login" => match current_plan() {
            Some((bundle, target)) => {
                write_choice(&data_dir(&app), Some(Choice::PendingLogin));
                if let Err(e) = move_and_relaunch(&app, &bundle, &target) {
                    write_choice(&data_dir(&app), None);
                    crate::set_status(&app, "down", &e);
                }
            }
            None => finish_login(&app),
        },
        "app" => {
            write_choice(&data_dir(&app), Some(Choice::AppOnly));
            integrate(&app);
            crate::start_golem(app.clone());
        }
        _ => app.exit(0),
    });
}

/// After an update replaced the copy of the tree: the units this app installed are written again, which
/// restarts them on the new tree. Services of other installs are not touched.
pub fn reinstall_services(app: &AppHandle) {
    let trees = tree_paths(&crate::tree(app));
    let (daemon_job, web_job) = job_files();
    for (job, args) in [
        (daemon_job, ["daemon", "install"]),
        (web_job, ["web", "install"]),
    ] {
        if service_state(&agents_dir(), job, &trees) == Service::Ours {
            let _ = run_cli(app, &args);
        }
    }
}

/// On Linux the first run also gives the app its `.desktop` entry and the `golem` command. A Mac asks for the
/// command from the menu instead.
fn integrate(app: &AppHandle) {
    #[cfg(target_os = "linux")]
    crate::linux::first_run_files(&crate::tree(app));
    #[cfg(not(target_os = "linux"))]
    let _ = app;
}

pub(crate) fn run_cli(app: &AppHandle, args: &[&str]) -> Result<(), String> {
    let out = Command::new(crate::tree(app).join("bin/golem"))
        .args(args)
        .output()
        .map_err(|e| format!("cannot run golem: {e}"))?;
    if out.status.success() {
        return Ok(());
    }
    let said = String::from_utf8_lossy(&out.stderr).trim().to_string();
    let said = if said.is_empty() {
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    } else {
        said
    };
    Err(format!("golem {} failed: {said}", args.join(" ")))
}

/// Installs the user service through the CLI, then shows the page.
fn finish_login(app: &AppHandle) {
    crate::set_status(
        app,
        "starting",
        "Setting up golem to start when you log in…",
    );
    // A daemon or gateway this app started would hold the socket the service needs.
    crate::stop_children(app);
    let done = run_cli(app, &["daemon", "install"]).and_then(|_| run_cli(app, &["web", "install"]));
    match done {
        Ok(()) => {
            write_choice(&data_dir(app), Some(Choice::Login));
            integrate(app);
            crate::open_page(app);
        }
        Err(e) => {
            write_choice(&data_dir(app), None);
            crate::set_status(app, "down", &e);
        }
    }
}

/// Copies the app to `target_dir`, then starts the copy and quits. The job stores the path, so it
/// has to be the copy.
fn move_and_relaunch(app: &AppHandle, bundle: &Path, target_dir: &Path) -> Result<(), String> {
    crate::set_status(
        app,
        "starting",
        &format!("Moving Golem to {}…", target_dir.display()),
    );
    let dest = target_dir.join(bundle.file_name().ok_or("the app has no name")?);
    std::fs::create_dir_all(target_dir)
        .map_err(|e| format!("cannot create {}: {e}", target_dir.display()))?;
    if dest.exists() {
        std::fs::remove_dir_all(&dest)
            .map_err(|e| format!("cannot replace {}: {e}", dest.display()))?;
    }
    let copied = Command::new("ditto").arg(bundle).arg(&dest).status();
    if !copied.is_ok_and(|s| s.success()) {
        return Err(format!("cannot copy Golem to {}", dest.display()));
    }
    // The copy is the app the user already opened; without this macOS translocates it again.
    let _ = Command::new("xattr")
        .args(["-dr", "com.apple.quarantine"])
        .arg(&dest)
        .status();
    // The single-instance plugin would hand a second launch to this process, so start it after we quit.
    Command::new("sh")
        .args(["-c", "sleep 1; open \"$0\"", &dest.to_string_lossy()])
        .spawn()
        .map_err(|e| format!("cannot start the copy: {e}"))?;
    app.exit(0);
    Ok(())
}

// For the tray and the menu bar.

/// "Stop Golem": after a confirm, uninstalls the user service and ends what the app started.
pub fn stop_golem(app: &AppHandle) {
    if !confirm(
        "Stop Golem?",
        "golem stops running in the background and no longer starts when you log in.",
    ) {
        return;
    }
    crate::stop_children(app);
    let agents = agents_dir();
    let trees = tree_paths(&crate::tree(app));
    let mut left = Vec::new();
    let (daemon_job, web_job) = job_files();
    for (plist, args) in [
        (daemon_job, ["daemon", "uninstall"]),
        (web_job, ["web", "uninstall"]),
    ] {
        match service_state(&agents, plist, &trees) {
            Service::Ours => {
                let _ = run_cli(app, &args);
            }
            Service::Other(owner) => left.push(owner.describe()),
            Service::Absent => {}
        }
    }
    write_choice(&data_dir(app), None);
    crate::forget_page(app);
    on_down(app, "");
    crate::show_window(app);
    if let Some(first) = left.first() {
        notify(&format!(
            "The app stopped what it started. {first} That service was left running."
        ));
    }
}

#[cfg(target_os = "macos")]
fn confirm(title: &str, text: &str) -> bool {
    let script = format!(
        "display dialog \"{text}\" with title \"{title}\" buttons {{\"Cancel\", \"Stop Golem\"}} default button \"Cancel\""
    );
    Command::new("osascript")
        .args(["-e", &script])
        .output()
        .is_ok_and(|o| o.status.success())
}

/// Without zenity or kdialog there is nobody to ask: the menu click was the answer.
#[cfg(not(target_os = "macos"))]
fn confirm(title: &str, text: &str) -> bool {
    crate::linux::tool().is_none() || crate::linux::confirm(title, text, "Stop Golem")
}

/// "Install the golem command" or "Remove the golem command", and what happened.
pub fn toggle_cli_link(app: &AppHandle) -> String {
    let home = home();
    if cli_link::is_installed(&home) {
        match cli_link::uninstall(&home) {
            Ok(_) => "The golem command is removed.".into(),
            Err(e) => e,
        }
    } else {
        match cli_link::install(&home, &crate::tree(app)) {
            Ok(done) => done.message(),
            Err(e) => e,
        }
    }
}

/// The label for the menu item that toggles the link.
pub fn cli_link_label() -> &'static str {
    if cli_link::is_installed(&home()) {
        "Remove the golem command"
    } else {
        "Install the golem command"
    }
}

/// Menu items this module adds: `(id, label)`. The tray puts them in its menu.
pub fn menu_items() -> Vec<(&'static str, &'static str)> {
    vec![
        ("install_cli", cli_link_label()),
        ("stop_golem", "Stop Golem"),
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        ("remove_golem", "Remove Golem…"),
    ]
}

/// The tray calls this for every menu id it does not know. True when the id was ours.
pub fn on_menu_event(app: &AppHandle, id: &str) -> bool {
    let app = app.clone();
    match id {
        "install_cli" => {
            std::thread::spawn(move || notify(&toggle_cli_link(&app)));
            true
        }
        "stop_golem" => {
            std::thread::spawn(move || stop_golem(&app));
            true
        }
        #[cfg(target_os = "macos")]
        "remove_golem" => {
            std::thread::spawn(move || crate::remove::run(&app));
            true
        }
        #[cfg(target_os = "linux")]
        "remove_golem" => {
            std::thread::spawn(move || crate::remove_linux::run(&app));
            true
        }
        _ => false,
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn notify(text: &str) {
    let script = format!(
        "display dialog \"{}\" with title \"Golem\" buttons {{\"OK\"}} default button \"OK\"",
        text.replace('\\', "\\\\").replace('"', "\\\"")
    );
    let _ = Command::new("osascript").args(["-e", &script]).output();
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn notify(text: &str) {
    crate::linux::tell("Golem", text);
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOME: &str = "/Users/ann";

    fn temp(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("golem-first-run-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn finds_the_bundle() {
        let exe = Path::new("/Applications/Golem.app/Contents/MacOS/golem-desktop");
        assert_eq!(
            app_bundle(exe),
            Some(PathBuf::from("/Applications/Golem.app"))
        );
        assert_eq!(
            app_bundle(Path::new("/repo/target/release/golem-desktop")),
            None
        );
    }

    #[test]
    fn temporary_places() {
        let home = Path::new(HOME);
        for p in [
            "/private/var/folders/ab/T/AppTranslocation/1234/d/Golem.app",
            "/Users/ann/Downloads/Golem.app",
            "/Users/ann/Downloads/x/Golem.app",
            "/Volumes/Golem/Golem.app",
        ] {
            assert!(is_temporary(Path::new(p), home), "{p}");
        }
        for p in [
            "/Applications/Golem.app",
            "/Users/ann/Applications/Golem.app",
            "/Users/ann/Desktop/Golem.app",
        ] {
            assert!(!is_temporary(Path::new(p), home), "{p}");
        }
    }

    #[test]
    fn target_folder() {
        let home = Path::new(HOME);
        assert_eq!(move_target(home, true), PathBuf::from("/Applications"));
        assert_eq!(
            move_target(home, false),
            PathBuf::from("/Users/ann/Applications")
        );
        let downloads = Path::new("/Users/ann/Downloads/Golem.app");
        assert_eq!(
            plan_move(downloads, home, false),
            Some(PathBuf::from("/Users/ann/Applications"))
        );
        assert_eq!(
            plan_move(Path::new("/Applications/Golem.app"), home, false),
            None
        );
    }

    #[test]
    fn writable_check() {
        let dir = temp("writable");
        assert!(dir_writable(&dir));
        assert!(!dir_writable(&dir.join("missing")));
    }

    #[test]
    fn owners() {
        assert_eq!(
            classify("<string>/opt/homebrew/Cellar/golem/0.23/bin/golem</string>"),
            Owner::Homebrew
        );
        assert_eq!(
            classify("<string>/Applications/Golem.app/Contents/Resources/golem/bin/golem</string>"),
            Owner::App
        );
        assert_eq!(
            classify("<string>/Users/ann/golem-0.23/bin/golem</string>"),
            Owner::Archive
        );
        let dir = temp("owners");
        assert_eq!(owner_in(&dir), None);
        std::fs::write(
            dir.join("dev.golem.daemon.plist"),
            "/Users/ann/golem/bin/golem",
        )
        .unwrap();
        std::fs::write(dir.join("com.other.plist"), "x").unwrap();
        assert_eq!(owner_in(&dir), Some(Owner::Archive));
    }

    #[test]
    fn service_ownership() {
        let dir = temp("service");
        let tree = PathBuf::from("/Applications/Golem.app/Contents/Resources/golem");
        let trees = vec![tree];
        assert_eq!(service_state(&dir, DAEMON_PLIST, &trees), Service::Absent);
        let plist = |name: &str, text: &str| std::fs::write(dir.join(name), text).unwrap();
        plist(
            DAEMON_PLIST,
            "<string>/Applications/Golem.app/Contents/Resources/golem/bin/golem</string>",
        );
        assert_eq!(service_state(&dir, DAEMON_PLIST, &trees), Service::Ours);
        // installed by Homebrew
        plist(
            WEB_PLIST,
            "<string>/opt/homebrew/Cellar/golem/0.23/bin/golem</string>",
        );
        assert_eq!(
            service_state(&dir, WEB_PLIST, &trees),
            Service::Other(Owner::Homebrew)
        );
        // another copy of the app is not this one
        plist(
            WEB_PLIST,
            "<string>/Users/ann/Applications/Golem.app/Contents/Resources/golem/bin/golem</string>",
        );
        assert_eq!(
            service_state(&dir, WEB_PLIST, &trees),
            Service::Other(Owner::App)
        );
        plist(WEB_PLIST, "/Users/ann/golem-0.23/bin/golem");
        assert_eq!(
            service_state(&dir, WEB_PLIST, &trees),
            Service::Other(Owner::Archive)
        );
        assert_eq!(
            service_state(&dir, WEB_PLIST, &[PathBuf::new()]),
            Service::Other(Owner::Archive)
        );
    }

    #[test]
    fn page_only_when_nothing_owns_golem() {
        assert!(needs_page(None, None));
        assert!(needs_page(None, Some(Choice::Login)));
        assert!(!needs_page(Some(Owner::Homebrew), None));
        assert!(!needs_page(None, Some(Choice::AppOnly)));
    }

    #[test]
    fn choice_round_trips() {
        let dir = temp("choice");
        assert_eq!(read_choice(&dir), None);
        for c in [Choice::PendingLogin, Choice::Login, Choice::AppOnly] {
            write_choice(&dir, Some(c));
            assert_eq!(read_choice(&dir), Some(c));
        }
        write_choice(&dir, None);
        assert_eq!(read_choice(&dir), None);
    }

    #[test]
    fn drops_the_cli_advice() {
        let said = "daemon is not running (connect ENOENT /x.sock)\nrun: golem daemon install";
        assert_eq!(
            friendly(said),
            "daemon is not running (connect ENOENT /x.sock)"
        );
        let kept = "golem can't start: too new\nnext: brew upgrade golem";
        assert_eq!(friendly(kept), kept);
    }

    #[test]
    fn keychain_items_are_found_without_a_prompt() {
        let found = "keychain: \"/Users/x/Library/Keychains/login.keychain-db\"\nclass: \"genp\"\nattributes:\n    \"acct\"<blob>=\"n\"\n    \"svce\"<blob>=\"golem\"\n";
        assert!(has_golem_items(found));
        let other = "attributes:\n    \"svce\"<blob>=\"golem-other\"\n";
        assert!(!has_golem_items(other));
        assert!(!has_golem_items(
            "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain."
        ));
        assert!(!has_golem_items(""));
    }

    #[test]
    fn orphan_records() {
        assert_eq!(
            parse_children("12 daemon\nbad\n34 web\n"),
            vec![(12, "daemon".into()), (34, "web".into())]
        );
        assert!(is_golem_command(
            "/Applications/Golem.app/Contents/Resources/golem/libexec/golem-daemon/golem-daemon serve"
        ));
        assert!(is_golem_command("/x/golem/bin/golem web --json"));
        assert!(!is_golem_command("/usr/bin/vim notes.txt"));
    }
}
