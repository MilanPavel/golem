//! Updates inside the app (25.7). The Tauri updater plugin checks a signed `latest.json` feed once a day and
//! on "Check for updates…", downloads the new `Golem.app`, and swaps it in. The daemon and the gateway are
//! restarted only when no turn runs: the CLI in the tree says so (`golem status --json`), and we ask again
//! until it is quiet. Then the tray offers "Update ready: restart Golem".
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Manager, Url};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::UpdaterExt;

use crate::tray::{parse_line, WatchLine};

/// The public half of the updater key pair, put in by the release (`GOLEM_UPDATER_PUBKEY`, see
/// docs/ops/release.md). A build without it has the updater switched off.
pub const PUBKEY: Option<&str> = option_env!("GOLEM_UPDATER_PUBKEY");
/// `owner/name` of the repository that publishes the releases.
const REPO: &str = match option_env!("GOLEM_UPDATE_REPO") {
    Some(repo) => repo,
    None => "MilanPavel/golem",
};
const DAY: u64 = 24 * 60 * 60;
/// How often a finished install asks the daemon whether it is quiet.
const RETRY: Duration = Duration::from_secs(30);

#[derive(Clone, Debug, PartialEq)]
pub enum Phase {
    /// No public key in this build.
    Off,
    Idle,
    Checking,
    /// The last check found nothing new: when it ended (unix seconds), and the local clock time then,
    /// if the system could tell.
    UpToDate(u64, Option<String>),
    /// A check the user asked for did not work: a short reason.
    Failed(String),
    /// The version, and the per cent when the size is known.
    Downloading(String, Option<u8>),
    /// Installed on disk; a turn is still running, so the daemon waits.
    Waiting(String),
    Ready(String),
}

static PHASE: LazyLock<Mutex<Phase>> = LazyLock::new(|| Mutex::new(Phase::Idle));

fn phase() -> Phase {
    PHASE.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

fn set_phase(app: &AppHandle, next: Phase) {
    *PHASE.lock().unwrap_or_else(|e| e.into_inner()) = next;
    crate::tray::refresh_menu(app);
}

fn enabled() -> bool {
    PUBKEY.is_some_and(|key| !key.trim().is_empty())
}

// Pure parts, tested below.

/// The feed address: the one from `GOLEM_UPDATE_URL` (to test against a prerelease's own `latest.json`),
/// else the repository's latest stable release. GitHub's "latest" never names a prerelease.
pub fn feed_url(repo: &str, override_url: Option<&str>) -> Result<Url, String> {
    let text = match override_url.map(str::trim).filter(|u| !u.is_empty()) {
        Some(url) => url.to_string(),
        None => format!("https://github.com/{repo}/releases/latest/download/latest.json"),
    };
    let url = Url::parse(&text).map_err(|e| format!("bad update address {text}: {e}"))?;
    if url.scheme() != "https" {
        return Err(format!("the update address must be https: {text}"));
    }
    Ok(url)
}

/// True when the last check is at least a day old (or there was none, or the clock went back).
pub fn due(last: Option<u64>, now: u64) -> bool {
    match last {
        Some(last) if last <= now => now - last >= DAY,
        _ => true,
    }
}

/// Whether the remote version is an update for this one. It must be newer; a prerelease is only offered to
/// someone who already runs one, or who named a feed on purpose.
pub fn accept(current: &semver::Version, remote: &semver::Version, allow_pre: bool) -> bool {
    remote > current && (allow_pre || remote.pre.is_empty() || !current.pre.is_empty())
}

/// True when the restart cannot cut off anything: the daemon is down, or nothing runs or waits for the user.
pub fn quiet(line: &WatchLine) -> bool {
    line.daemon != "up" || (line.running == 0 && line.needs.is_empty())
}

/// Plain words for why a check failed: the common cases by name, else the first 60 characters.
pub fn short_reason(error: &str) -> String {
    let low = error.to_lowercase();
    if low.contains("signature") || low.contains("minisign") {
        "the update's signature is wrong".into()
    } else if [
        "error sending request",
        "dns",
        "connect",
        "offline",
        "network",
    ]
    .iter()
    .any(|word| low.contains(word))
    {
        "no connection".into()
    } else if ["status", "404", "500", "502", "503", "valid release json"]
        .iter()
        .any(|word| low.contains(word))
    {
        "the server did not answer".into()
    } else {
        error.trim().chars().take(60).collect()
    }
}

/// When the last check ended: "just now" for a minute, then the clock time, else minutes or hours ago.
fn checked_text(at: u64, clock: Option<&str>, now: u64) -> String {
    let age = now.saturating_sub(at);
    match clock {
        _ if age < 60 => "checked just now".into(),
        Some(clock) => format!("checked {clock}"),
        None if age < 3600 => format!("checked {} min ago", age / 60),
        None => format!("checked {} h ago", age / 3600),
    }
}

/// True when a click on the row may start a check.
fn can_check(phase: &Phase) -> bool {
    matches!(phase, Phase::Idle | Phase::UpToDate(..) | Phase::Failed(_))
}

/// The tray's update entry: id, text, enabled. `now` is unix seconds.
fn row(phase: &Phase, now: u64) -> (&'static str, String, bool) {
    match phase {
        Phase::Off => (
            "check_updates",
            "Updates are off in this build".into(),
            false,
        ),
        Phase::Idle => ("check_updates", "Check for updates…".into(), true),
        Phase::Checking => ("check_updates", "Checking for updates…".into(), false),
        Phase::UpToDate(at, clock) => (
            "check_updates",
            format!("Up to date · {}", checked_text(*at, clock.as_deref(), now)),
            true,
        ),
        Phase::Failed(reason) => ("check_updates", format!("Could not check: {reason}"), true),
        Phase::Downloading(v, Some(percent)) => (
            "check_updates",
            format!("Downloading Golem {v}… {percent}%"),
            false,
        ),
        Phase::Downloading(v, None) => ("check_updates", format!("Downloading Golem {v}…"), false),
        Phase::Waiting(v) => (
            "update_waiting",
            format!("{v} is ready: waits for the answer"),
            false,
        ),
        Phase::Ready(v) => ("update_restart", format!("Restart to update to {v}"), true),
    }
}

/// The tray's update entry: id, text, enabled.
pub fn menu_item(phase: &Phase) -> (&'static str, String, bool) {
    row(phase, now())
}

/// The state in words, for other places (About, in 26.3).
#[allow(dead_code)]
pub fn state_text() -> String {
    menu_item(&current()).1
}

/// True when an update is ready: the tray puts its row first.
pub fn ready() -> bool {
    enabled() && matches!(phase(), Phase::Ready(_))
}

fn current() -> Phase {
    if enabled() {
        phase()
    } else {
        Phase::Off
    }
}

/// For the tray menu.
pub fn menu_items() -> Vec<(&'static str, String, bool)> {
    vec![menu_item(&current())]
}

/// The tray's menu events for this module. True when the id was ours.
pub fn on_menu(app: &AppHandle, id: &str) -> bool {
    match id {
        "check_updates" => check_now(app),
        "update_restart" => restart(app),
        _ => return false,
    }
    true
}

// Effects.

fn stamp_file(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_default()
        .join("last-update-check")
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// The local wall-clock time as `HH:MM`, from `date` (no time crate in this app). None where there is no
/// such command; the row then counts minutes instead.
fn local_clock() -> Option<String> {
    let out = Command::new("date")
        .arg("+%H:%M")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let text = String::from_utf8(out.stdout).ok()?.trim().to_string();
    let ok = text.len() == 5 && text.as_bytes()[2] == b':';
    (out.status.success() && ok).then_some(text)
}

fn tell(app: &AppHandle, text: &str) {
    let _ = app
        .notification()
        .builder()
        .title("Golem")
        .body(text)
        .show();
}

/// Called once from `setup`: checks a minute after start, then whenever a day has passed.
pub fn start(app: &AppHandle) {
    if !enabled() {
        set_phase(app, Phase::Off);
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(60));
        loop {
            let stamp = stamp_file(&app);
            let last = std::fs::read_to_string(&stamp)
                .ok()
                .and_then(|t| t.trim().parse().ok());
            if due(last, now()) && can_check(&phase()) {
                if let Some(dir) = stamp.parent() {
                    let _ = std::fs::create_dir_all(dir);
                }
                let _ = std::fs::write(&stamp, now().to_string());
                run_check(&app, false);
            }
            std::thread::sleep(Duration::from_secs(3600));
        }
    });
}

/// "Check for updates…": the answer is written in the menu row, and also told in a notification.
fn check_now(app: &AppHandle) {
    if !enabled() || !can_check(&phase()) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || run_check(&app, true));
}

fn run_check(app: &AppHandle, manual: bool) {
    set_phase(app, Phase::Checking);
    match tauri::async_runtime::block_on(check_and_install(app)) {
        Ok(None) => {
            set_phase(app, Phase::UpToDate(now(), local_clock()));
            if manual {
                tell(app, "Golem is up to date.");
            }
        }
        Ok(Some(version)) => finish_install(app, &version),
        Err(message) => {
            // A failure of the daily check stays quiet; only a click shows it.
            let reason = short_reason(&message);
            set_phase(
                app,
                if manual {
                    Phase::Failed(reason.clone())
                } else {
                    Phase::Idle
                },
            );
            if manual {
                tell(app, &format!("Could not check for updates: {reason}"));
            }
        }
    }
}

/// Asks the feed and, when there is a newer release, downloads and installs it. Returns its version.
async fn check_and_install(app: &AppHandle) -> Result<Option<String>, String> {
    let override_url = std::env::var("GOLEM_UPDATE_URL").ok();
    let url = feed_url(REPO, override_url.as_deref())?;
    let allow_pre = override_url.is_some();
    let updater = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|e| e.to_string())?
        .version_comparator(move |current, release| accept(&current, &release.version, allow_pre))
        .build()
        .map_err(|e| e.to_string())?;
    let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let version = update.version.clone();
    set_phase(app, Phase::Downloading(version.clone(), None));
    let (mut got, mut shown) = (0u64, None);
    update
        .download_and_install(
            |chunk, total| {
                got += chunk as u64;
                let percent = total
                    .filter(|t| *t > 0)
                    .map(|t| (got * 100 / t).min(100) as u8);
                if percent != shown {
                    shown = percent;
                    set_phase(app, Phase::Downloading(version.clone(), percent));
                }
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;
    Ok(Some(version))
}

/// The CLI of the tree says whether a turn runs. None when it cannot be asked.
fn ask_status(app: &AppHandle) -> Option<WatchLine> {
    let out = Command::new(crate::tree(app).join("bin/golem"))
        .args(["status", "--json"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    parse_line(String::from_utf8_lossy(&out.stdout).lines().next()?)
}

/// Waits until no turn runs. A CLI that does not answer counts as "not quiet": never cut off an answer.
fn wait_quiet(app: &AppHandle, version: &str) {
    loop {
        if ask_status(app).is_some_and(|line| quiet(&line)) {
            return;
        }
        set_phase(app, Phase::Waiting(version.to_string()));
        std::thread::sleep(RETRY);
    }
}

/// After the install: replace the daemon once nothing runs, then offer the restart of the app.
fn finish_install(app: &AppHandle, version: &str) {
    wait_quiet(app, version);
    // The new CLI replaces the daemon of the user service. An app-owned daemon ends with the app's restart.
    let _ = Command::new(crate::tree(app).join("bin/golem"))
        .args(["daemon", "restart"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    set_phase(app, Phase::Ready(version.to_string()));
    tell(
        app,
        &format!("Golem {version} is ready. Restart it from the tray."),
    );
}

/// "Update ready: restart Golem": again only when no turn runs, then the app starts anew.
fn restart(app: &AppHandle) {
    let Phase::Ready(version) = phase() else {
        return;
    };
    let app = app.clone();
    std::thread::spawn(move || {
        wait_quiet(&app, &version);
        crate::tray::shutdown(&app);
        crate::stop_children(&app);
        app.restart();
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(text: &str) -> semver::Version {
        semver::Version::parse(text).unwrap()
    }

    fn line(text: &str) -> WatchLine {
        parse_line(text).unwrap()
    }

    #[test]
    fn the_feed_is_the_latest_stable_release() {
        let url = feed_url("a/b", None).unwrap();
        assert_eq!(
            url.as_str(),
            "https://github.com/a/b/releases/latest/download/latest.json"
        );
        assert_eq!(feed_url("a/b", Some("  ")).unwrap(), url);
    }

    #[test]
    fn a_feed_override_must_be_https() {
        let own = "https://github.com/a/b/releases/download/v1.0.0-rc.1/latest.json";
        assert_eq!(feed_url("a/b", Some(own)).unwrap().as_str(), own);
        assert!(feed_url("a/b", Some("http://example.com/latest.json")).is_err());
        assert!(feed_url("a/b", Some("not a url")).is_err());
    }

    #[test]
    fn checks_once_a_day() {
        assert!(due(None, 1000));
        assert!(!due(Some(1000), 1000 + DAY - 1));
        assert!(due(Some(1000), 1000 + DAY));
        assert!(due(Some(5000), 1000));
    }

    #[test]
    fn prereleases_stay_off_the_stable_channel() {
        assert!(accept(&v("0.23.0"), &v("0.24.0"), false));
        assert!(!accept(&v("0.23.0"), &v("0.23.0"), false));
        assert!(!accept(&v("0.24.0"), &v("0.23.0"), false));
        assert!(!accept(&v("0.23.0"), &v("0.24.0-rc.1"), false));
        assert!(accept(&v("0.24.0-rc.1"), &v("0.24.0-rc.2"), false));
        assert!(accept(&v("0.23.0"), &v("0.24.0-rc.1"), true));
    }

    #[test]
    fn restarts_only_when_nothing_runs() {
        assert!(quiet(&line(r#"{"daemon":"down","running":0,"needs":[]}"#)));
        assert!(quiet(&line(r#"{"daemon":"up","running":0,"needs":[]}"#)));
        assert!(!quiet(&line(r#"{"daemon":"up","running":1,"needs":[]}"#)));
        let need = r#"{"id":"s:c","session_id":"s","summary":"x","answerable":true}"#;
        let waiting = format!(r#"{{"daemon":"up","running":0,"needs":[{need}]}}"#);
        assert!(!quiet(&line(&waiting)));
    }

    #[test]
    fn the_tray_says_where_the_update_is() {
        let text = |p: &Phase| row(p, 10_000);
        assert_eq!(
            text(&Phase::Idle),
            ("check_updates", "Check for updates…".into(), true)
        );
        assert!(!text(&Phase::Off).2);
        assert!(!text(&Phase::Checking).2);
        assert_eq!(
            text(&Phase::Downloading("0.28.0".into(), Some(42))).1,
            "Downloading Golem 0.28.0… 42%"
        );
        assert_eq!(
            text(&Phase::Downloading("0.28.0".into(), None)).1,
            "Downloading Golem 0.28.0…"
        );
        assert_eq!(
            text(&Phase::Waiting("0.28.0".into())),
            (
                "update_waiting",
                "0.28.0 is ready: waits for the answer".into(),
                false
            )
        );
        assert_eq!(
            text(&Phase::Ready("0.28.0".into())),
            ("update_restart", "Restart to update to 0.28.0".into(), true)
        );
    }

    #[test]
    fn the_row_answers_a_check() {
        let now = 10_000;
        let fresh = Phase::UpToDate(now - 5, Some("09:12".into()));
        assert_eq!(
            row(&fresh, now),
            (
                "check_updates",
                "Up to date · checked just now".into(),
                true
            )
        );
        let older = Phase::UpToDate(now - 120, Some("09:12".into()));
        assert_eq!(row(&older, now).1, "Up to date · checked 09:12");
        let no_clock = Phase::UpToDate(now - 120, None);
        assert_eq!(row(&no_clock, now).1, "Up to date · checked 2 min ago");
        let hours = Phase::UpToDate(now - 7300, None);
        assert_eq!(row(&hours, now).1, "Up to date · checked 2 h ago");
        let failed = Phase::Failed("no connection".into());
        assert_eq!(
            row(&failed, now),
            (
                "check_updates",
                "Could not check: no connection".into(),
                true
            )
        );
    }

    #[test]
    fn a_click_checks_again_from_the_quiet_states() {
        assert!(can_check(&Phase::Idle));
        assert!(can_check(&Phase::UpToDate(1, None)));
        assert!(can_check(&Phase::Failed("x".into())));
        assert!(!can_check(&Phase::Checking));
        assert!(!can_check(&Phase::Downloading("1.0.0".into(), None)));
        assert!(!can_check(&Phase::Waiting("1.0.0".into())));
        assert!(!can_check(&Phase::Ready("1.0.0".into())));
        assert!(!can_check(&Phase::Off));
    }

    #[test]
    fn failures_are_told_in_plain_words() {
        assert_eq!(
            short_reason("error sending request for url (https://x)"),
            "no connection"
        );
        assert_eq!(
            short_reason("Download request failed with status: 404"),
            "the server did not answer"
        );
        assert_eq!(
            short_reason("The signature could not be verified"),
            "the update's signature is wrong"
        );
        let long = "q".repeat(100);
        assert_eq!(short_reason(&long), "q".repeat(60));
    }
}
