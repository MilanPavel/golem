// The tray: golem is useful with the window closed. One long-running `golem status --watch --json` child
// feeds the menu and the notifications; answers and every other action go through the `golem` CLI, so the
// shell never speaks golem's protocol. No polling: the CLI prints a line when something changes.
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use serde::Deserialize;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tauri_plugin_notification::{Action, ActionType, NotificationExt};

use crate::Golem;

const TRAY_ID: &str = "golem";
const ACTION_TYPE: &str = "approval";

/// One item that needs the user: a line of `golem status --watch --json`.
#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct Need {
    /// `<session>:<call>`, what `golem approve` takes.
    pub id: String,
    pub session_id: String,
    pub summary: String,
    /// True when `golem approve <id> allow|deny` answers it.
    pub answerable: bool,
}

/// One line of `golem status --watch --json`. Fields this app does not know are ignored.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct WatchLine {
    /// "up" or "down".
    pub daemon: String,
    #[serde(default)]
    pub running: u32,
    #[serde(default)]
    pub needs: Vec<Need>,
    /// Up to 5 sessions with a run open, newest first. Missing from an older golem.
    #[serde(default)]
    pub working: Vec<Working>,
    /// What the routines list says. Missing from an older golem, or while the daemon does not answer.
    #[serde(default)]
    pub routines: Option<RoutinesFact>,
    /// The models held in memory. Missing from an older golem, or while the daemon does not say.
    #[serde(default)]
    pub models: Option<Vec<Loaded>>,
    /// The model a new session gets, `provider/name`.
    #[serde(default)]
    pub default_model: Option<String>,
}

/// One model an engine holds in memory.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct Loaded {
    /// What `golem models unload` takes.
    #[serde(rename = "ref")]
    pub model: String,
    /// "omlx" or "ollama". Only oMLX models can be unloaded by golem.
    #[serde(default)]
    pub engine: String,
    #[serde(default)]
    pub bytes: u64,
}

impl Loaded {
    fn can_unload(&self) -> bool {
        self.engine == "omlx"
    }
}

/// What `golem models unload` takes for row `i`: the full ref (`<provider>/<id>`, as `model.unload`
/// reads it), only for an oMLX model. Pure.
fn unload_name(line: &WatchLine, i: usize) -> Option<String> {
    let m = line.models.as_ref()?.get(i)?;
    m.can_unload().then(|| m.model.clone())
}

/// One session with a run open.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct Working {
    pub session_id: String,
    #[serde(default)]
    pub title: String,
    /// True when a routine started the session. (`since` is not read: it is the creation time.)
    #[serde(default)]
    pub routine: bool,
}

/// The routines as the watch line says them.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct RoutinesFact {
    /// All routines that can run are paused.
    #[serde(default)]
    pub paused: bool,
    /// The next runs, soonest first: name and an ISO time.
    #[serde(default)]
    pub next: Vec<NextRun>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct NextRun {
    pub name: String,
    pub at: String,
}

/// How to turn a UTC time into this computer's clock: its offset from UTC and what time it is now.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Clock {
    pub offset_minutes: i64,
    pub now_unix: i64,
}

impl Clock {
    /// The offset comes from `date +%z` (no time crate in this app). None where there is no such command.
    fn system() -> Option<Clock> {
        let out = std::process::Command::new("date")
            .arg("+%z")
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .output()
            .ok()?;
        let text = String::from_utf8(out.stdout).ok()?;
        let offset_minutes = parse_offset(text.trim())?;
        let now_unix = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .ok()?
            .as_secs() as i64;
        out.status.success().then_some(Clock {
            offset_minutes,
            now_unix,
        })
    }
}

/// `+0100` / `-0530` / `+01:00` / `Z` as minutes east of UTC.
fn parse_offset(text: &str) -> Option<i64> {
    if text == "Z" {
        return Some(0);
    }
    let sign = match text.chars().next()? {
        '+' => 1,
        '-' => -1,
        _ => return None,
    };
    let digits: String = text[1..].chars().filter(|c| *c != ':').collect();
    if digits.len() != 4 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let hours: i64 = digits[..2].parse().ok()?;
    let minutes: i64 = digits[2..].parse().ok()?;
    Some(sign * (hours * 60 + minutes))
}

/// Days since 1970-01-01 of a civil date.
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

/// Civil date of a day count since 1970-01-01.
fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// Unix seconds of `2026-11-18T07:00:00.000Z` (or with a `+01:00` offset). None for anything else.
fn parse_iso(at: &str) -> Option<i64> {
    let (date, rest) = at.split_once('T')?;
    let mut d = date.split('-');
    let (y, m, day): (i64, i64, i64) = (
        d.next()?.parse().ok()?,
        d.next()?.parse().ok()?,
        d.next()?.parse().ok()?,
    );
    let at_zone = rest.find(['Z', '+', '-']).unwrap_or(rest.len());
    let (time, zone) = rest.split_at(at_zone);
    let mut t = time.split(':');
    let (h, mi): (i64, i64) = (t.next()?.parse().ok()?, t.next()?.parse().ok()?);
    let secs: i64 = t
        .next()
        .and_then(|s| s.split('.').next()?.parse().ok())
        .unwrap_or(0);
    let offset = if zone.is_empty() {
        0
    } else {
        parse_offset(zone)?
    };
    if !(1..=12).contains(&m) || !(1..=31).contains(&day) || h > 23 || mi > 59 {
        return None;
    }
    Some(days_from_civil(y, m, day) * 86400 + h * 3600 + mi * 60 + secs - offset * 60)
}

/// "07:00" for a time today, "tomorrow 07:00", "Fri 07:00" within the week, else "12 Dec 07:00".
/// None when the time cannot be read.
pub fn when_text(at: &str, clock: &Clock) -> Option<String> {
    let local = parse_iso(at)? + clock.offset_minutes * 60;
    let now = clock.now_unix + clock.offset_minutes * 60;
    let (day, now_day) = (local.div_euclid(86400), now.div_euclid(86400));
    let secs = local.rem_euclid(86400);
    let hhmm = format!("{:02}:{:02}", secs / 3600, secs % 3600 / 60);
    Some(match day - now_day {
        i64::MIN..=0 => hhmm,
        1 => format!("tomorrow {hhmm}"),
        2..=6 => {
            // 1970-01-01 was a Thursday.
            let names = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"];
            format!("{} {hhmm}", names[day.rem_euclid(7) as usize])
        }
        _ => {
            let (_, m, d) = civil_from_days(day);
            let months = [
                "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
            ];
            format!("{d} {} {hhmm}", months[(m - 1) as usize])
        }
    })
}

/// How many working sessions get a row of their own.
const WORKING_ROWS: usize = 3;

/// The rows under the status line: a row per working session, then "and N more".
fn working_entries(line: &WatchLine) -> Vec<Entry> {
    if !line.up() || line.working.is_empty() {
        return Vec::new();
    }
    let mut rows: Vec<Entry> = line
        .working
        .iter()
        .take(WORKING_ROWS)
        .enumerate()
        .map(|(i, w)| {
            let title = if w.title.trim().is_empty() {
                "Untitled"
            } else {
                w.title.trim()
            };
            let mut text: String = title.chars().take(60).collect();
            if w.routine {
                text.push_str("  ·  routine");
            }
            Entry::item(&format!("work_{i}"), format!("    {text}"), true)
        })
        .collect();
    let total = (line.running as usize).max(line.working.len());
    if total > WORKING_ROWS {
        rows.push(Entry::item(
            "work_more",
            format!("    and {} more", total - WORKING_ROWS),
            false,
        ));
    }
    rows
}

/// How many loaded models get rows of their own.
const MODEL_ROWS: usize = 5;

/// Memory use above this share, with a model loaded, gets the "almost full" line.
const MEMORY_FULL: f64 = 0.9;

/// The Models submenu: what is in memory, an Unload under each, the default, a way to the page.
fn models_entry(line: &WatchLine) -> Entry {
    let loaded = line.models.as_deref();
    let summary = match loaded {
        None => String::new(),
        Some([]) => "    none loaded".to_string(),
        Some(models) => format!("    {} loaded", models.len()),
    };
    let mut items = Vec::new();
    match loaded {
        Some([]) => items.push(Entry::item("models_none", "No model is loaded", false)),
        Some(models) => {
            for (i, m) in models.iter().take(MODEL_ROWS).enumerate() {
                let name: String = m.model.chars().take(50).collect();
                items.push(Entry::item(
                    &format!("model_{i}"),
                    format!("{name} · {}", crate::system::gb(m.bytes)),
                    false,
                ));
                if m.can_unload() {
                    items.push(Entry::item(&format!("unload_{i}"), "    Unload", true));
                }
            }
            if models.len() > MODEL_ROWS {
                items.push(Entry::item(
                    "models_more",
                    format!("and {} more", models.len() - MODEL_ROWS),
                    false,
                ));
            }
        }
        None => {}
    }
    if let Some(default) = line.default_model.as_deref().filter(|d| !d.is_empty()) {
        if !items.is_empty() {
            items.push(Entry::Separator);
        }
        items.push(Entry::item(
            "models_default",
            format!("Default: {default}"),
            false,
        ));
    }
    if !items.is_empty() {
        items.push(Entry::Separator);
    }
    items.push(Entry::item("open_models", "Open models", true));
    Entry::Submenu {
        id: "models".into(),
        text: format!("Models{summary}"),
        items,
    }
}

/// The Routines submenu. `paused_guess` is the app's own guess, used until the line says.
fn routines_entry(line: &WatchLine, paused_guess: bool, clock: Option<&Clock>) -> Entry {
    let paused = line.routines.as_ref().map_or(paused_guess, |r| r.paused);
    let next: Vec<(&str, Option<String>)> = line
        .routines
        .iter()
        .flat_map(|r| r.next.iter())
        .map(|n| (n.name.as_str(), clock.and_then(|c| when_text(&n.at, c))))
        .collect();
    let describe = |(name, when): &(&str, Option<String>)| match when {
        Some(when) => format!("{name}, {when}"),
        None => (*name).to_string(),
    };
    let summary = match next.first() {
        _ if paused => "paused".to_string(),
        None => "none".to_string(),
        Some((_, Some(when))) => format!("next {when}"),
        Some((name, None)) => format!("next {name}"),
    };
    let mut items = Vec::new();
    if !paused {
        for (i, run) in next.iter().take(2).enumerate() {
            let label = if i == 0 { "Next" } else { "Then" };
            items.push(Entry::item(
                &format!("next_{i}"),
                format!("{label}: {}", describe(run)),
                false,
            ));
        }
    }
    if items.is_empty() {
        let text = if paused {
            "Routines are paused"
        } else {
            "No routines scheduled"
        };
        items.push(Entry::item("next_none", text, false));
    }
    items.push(Entry::Separator);
    let pause = if paused {
        "Resume routines"
    } else {
        "Pause routines"
    };
    items.push(Entry::item("pause", pause, line.up()));
    items.push(Entry::item("open_routines", "Open routines", true));
    Entry::Submenu {
        id: "routines".into(),
        text: format!("Routines    {summary}"),
        items,
    }
}

impl WatchLine {
    fn up(&self) -> bool {
        self.daemon == "up"
    }
}

pub fn parse_line(line: &str) -> Option<WatchLine> {
    serde_json::from_str(line.trim()).ok()
}

/// The first line of the menu.
pub fn status_text(line: &WatchLine) -> String {
    match (line.up(), line.running) {
        (false, _) => "○ Golem is not running".into(),
        (true, 0) => "● Golem is running".into(),
        (true, n) => format!("● Golem is running, {n} working"),
    }
}

/// "1 needs you" / "3 need you".
pub fn needs_text(count: usize) -> String {
    if count == 1 {
        "1 needs you".into()
    } else {
        format!("{count} need you")
    }
}

/// The items not told about yet. `seen` keeps the ids still in the list, so an item that went away and
/// comes back is told again, and it never grows beyond what waits now.
pub fn unseen(seen: &mut HashSet<String>, line: &WatchLine) -> Vec<Need> {
    let now: HashSet<String> = line.needs.iter().map(|n| n.id.clone()).collect();
    seen.retain(|id| now.contains(id));
    line.needs
        .iter()
        .filter(|n| seen.insert(n.id.clone()))
        .cloned()
        .collect()
}

/// The page path a `golem://` link opens. `golem://session/<id>` is the session; `golem://approval/<id>`
/// (an id is `<session>:<call>`) is the page of the session that asks. Anything else is None.
pub fn link_path(link: &str) -> Option<String> {
    let url = Url::parse(link).ok()?;
    if url.scheme() != "golem" {
        return None;
    }
    let id = url.path().trim_matches('/');
    let ok = |s: &str| {
        !s.is_empty()
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | ':'))
    };
    if !ok(id) {
        return None;
    }
    match url.host_str()? {
        "session" if !id.contains(':') => Some(format!("/s/{id}")),
        "approval" => Some(format!("/s/{}", id.split(':').next().unwrap_or(id))),
        _ => None,
    }
}

#[derive(Default)]
struct State {
    line: WatchLine,
    seen: HashSet<String>,
    /// Notification id to approval id, for the action buttons.
    notified: HashMap<i32, String>,
    next_notification: i32,
    /// What "Pause routines" does next: true when routines are paused now.
    paused: bool,
    stopping: bool,
    child: Option<Child>,
}

/// The one tray of the app.
static STATE: LazyLock<Mutex<State>> = LazyLock::new(Mutex::default);

/// The black golem silhouette; macOS tints a template image for light, dark and coloured menu bars.
#[cfg(any(target_os = "macos", test))]
const TRAY_TEMPLATE: &[u8] = include_bytes!("../icons/tray-template@2x.png");

/// The menu bar icon: the template silhouette on macOS, the colour app icon elsewhere.
fn tray_icon(app: &AppHandle) -> Option<tauri::image::Image<'static>> {
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        tauri::image::Image::from_bytes(TRAY_TEMPLATE).ok()
    }
    #[cfg(not(target_os = "macos"))]
    {
        app.default_window_icon()
            .map(|icon| icon.clone().to_owned())
    }
}

/// Builds the tray and starts the watch. Call once from `setup`, .
pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&build_menu(app, &WatchLine::default(), false)?)
        .tooltip("Golem")
        .on_menu_event(|app, event| on_menu(app, event.id.as_ref()))
        .on_tray_icon_event(|tray, event| {
            // The click comes just before the menu opens: the System numbers are read then, never while it is closed.
            if let TrayIconEvent::Click {
                button_state: MouseButtonState::Down,
                ..
            } = event
            {
                crate::system::refresh(tray.app_handle());
            }
        });
    if let Some(icon) = tray_icon(app) {
        tray = if cfg!(target_os = "macos") {
            tray.icon_templated(icon)
        } else {
            tray.icon(icon)
        };
    }
    tray.build(app)?;

    let notifications = app.notification();
    let _ = notifications.register_action_types(vec![ActionType::builder(ACTION_TYPE)
        .actions(vec![
            Action::builder("allow", "Allow").build(),
            Action::builder("deny", "Deny").destructive(true).build(),
        ])
        .build()]);
    let handle = app.clone();
    let _ = notifications.on_action(move |performed| {
        let id = performed
            .notification()
            .and_then(|n| app_state(&handle).notified.get(&n.id()).cloned())
            .or_else(|| first_answerable(&handle).map(|n| n.id));
        let (Some(id), action) = (id, performed.action_id()) else {
            return;
        };
        match action {
            "allow" | "deny" => approve(&handle, &id, action),
            _ => open_session(&handle, id.split(':').next().unwrap_or(&id)),
        }
    });

    let handle = app.clone();
    std::thread::spawn(move || watch(&handle));
    Ok(())
}

/// Ends the watch child. Call when the app exits.
pub fn shutdown(app: &AppHandle) {
    let child = {
        let mut state = app_state(app);
        state.stopping = true;
        state.child.take()
    };
    if let Some(child) = child {
        crate::stop(child);
    }
}

fn app_state(_app: &AppHandle) -> std::sync::MutexGuard<'static, State> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

fn first_answerable(app: &AppHandle) -> Option<Need> {
    app_state(app)
        .line
        .needs
        .iter()
        .find(|n| n.answerable)
        .cloned()
}

fn golem_command(app: &AppHandle) -> Command {
    Command::new(crate::tree(app).join("bin/golem"))
}

/// Runs the CLI with a short argument list and waits; the result is whether it exited 0.
fn run_cli(app: &AppHandle, args: &[&str]) -> bool {
    golem_command(app)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// `golem approve <id> allow|deny` off the main thread.
fn approve(app: &AppHandle, id: &str, decision: &str) {
    let (app, id, decision) = (app.clone(), id.to_string(), decision.to_string());
    std::thread::spawn(move || {
        run_cli(&app, &["approve", &id, &decision]);
    });
}

/// The long-running child: restarts when it ends, waiting a little longer each time it fails to start.
fn watch(app: &AppHandle) {
    let mut wait = 1;
    loop {
        let spawned = golem_command(app)
            .args(["status", "--watch", "--json"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn();
        if let Ok(mut child) = spawned {
            let stdout = child.stdout.take().expect("piped");
            app_state(app).child = Some(child);
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Some(line) = parse_line(&line) {
                    wait = 1;
                    apply(app, line);
                }
            }
        }
        if app_state(app).stopping {
            return;
        }
        apply(app, WatchLine::default());
        std::thread::sleep(Duration::from_secs(wait));
        wait = (wait * 2).min(30);
    }
}

/// Takes a new line: remembers it, tells about new items, and rebuilds the menu on the main thread.
fn apply(app: &AppHandle, line: WatchLine) {
    if crate::lifecycle::exiting() {
        return;
    }
    let (fresh, paused) = {
        let mut state = app_state(app);
        let fresh = unseen(&mut state.seen, &line);
        state.line = line.clone();
        (fresh, state.paused)
    };
    for need in &fresh {
        notify(app, need);
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        // A rebuild queued before Quit must not touch a tray that is going away.
        if crate::lifecycle::exiting() {
            return;
        }
        if let (Some(tray), Ok(menu)) = (
            handle.tray_by_id(TRAY_ID),
            build_menu(&handle, &line, paused),
        ) {
            let _ = tray.set_menu(Some(menu));
            let _ = tray.set_tooltip(Some(status_text(&line)));
            #[cfg(target_os = "macos")]
            let _ = tray.set_title((!line.needs.is_empty()).then(|| line.needs.len().to_string()));
        }
    });
}

fn notify(app: &AppHandle, need: &Need) {
    let id = {
        let mut state = app_state(app);
        state.next_notification += 1;
        let id = state.next_notification;
        state.notified.insert(id, need.id.clone());
        id
    };
    let mut builder = app
        .notification()
        .builder()
        .id(id)
        .title("Golem needs you")
        .body(&need.summary);
    if need.answerable {
        builder = builder.action_type_id(ACTION_TYPE);
    }
    let _ = builder.show();
}

/// One entry of the tray menu, before it is turned into Tauri items.
#[derive(Clone, Debug, PartialEq)]
pub enum Entry {
    Item {
        id: String,
        text: String,
        enabled: bool,
    },
    Check {
        id: String,
        text: String,
        checked: bool,
    },
    Separator,
    Submenu {
        id: String,
        text: String,
        items: Vec<Entry>,
    },
    /// The System submenu: `system` builds it, with the readings it keeps.
    System,
}

impl Entry {
    fn item(id: &str, text: impl Into<String>, enabled: bool) -> Entry {
        Entry::Item {
            id: id.into(),
            text: text.into(),
            enabled,
        }
    }
}

/// What the shape of the menu depends on.
pub struct MenuInput<'a> {
    pub line: &'a WatchLine,
    pub paused: bool,
    /// The computer's clock for the times of the routines; None where it cannot be read.
    pub clock: Option<Clock>,
    /// The share of memory in use (0 to 1); None where it cannot be read.
    pub memory_used: Option<f64>,
    /// The update row: id, text, enabled (from `updater::menu_items`). The id `update_restart` means ready.
    pub update: Vec<(String, String, bool)>,
    /// The rare actions under Maintenance: id, text (from `first_run::menu_items`).
    pub maintenance: Vec<(String, String)>,
    /// Whether the app starts at login now.
    pub open_at_login: bool,
    /// Whether this system can be read, so the System submenu is there.
    pub system: bool,
    pub windows: bool,
    pub linux: bool,
    pub macos: bool,
}

/// The shape of the menu, in order. Pure: `build_menu` turns it into Tauri items.
pub fn menu_tree(input: &MenuInput) -> Vec<Entry> {
    let line = input.line;
    let mut tree = Vec::new();
    // A ready update is the first row, so it is seen.
    let ready = input.update.iter().any(|(id, _, _)| id == "update_restart");
    let update_rows = || {
        input
            .update
            .iter()
            .map(|(id, text, enabled)| Entry::item(id, text.as_str(), *enabled))
    };
    if ready {
        tree.extend(update_rows());
        tree.push(Entry::Separator);
    }
    tree.push(Entry::item("status", status_text(line), false));
    tree.extend(working_entries(line));
    let loaded = line.models.as_ref().is_some_and(|m| !m.is_empty());
    if line.up() && loaded && input.memory_used.is_some_and(|used| used > MEMORY_FULL) {
        // Only told, never acted on: golem does not unload by itself.
        tree.push(Entry::item("memory_full", "Memory is almost full", false));
    }
    if !line.needs.is_empty() {
        tree.push(Entry::item("needs", needs_text(line.needs.len()), false));
        if let Some(first) = line.needs.first() {
            let summary: String = first.summary.chars().take(60).collect();
            if first.answerable && !input.linux {
                // Some Linux indicators show only plain items, so Linux opens the approval instead.
                tree.push(Entry::item("first", summary, false));
                tree.push(Entry::item("allow", "    Allow", true));
                tree.push(Entry::item("deny", "    Deny", true));
            } else {
                tree.push(Entry::item(
                    "open_approval",
                    format!("Open: {summary}"),
                    true,
                ));
            }
        }
    }
    tree.push(Entry::Separator);
    let ask = if input.macos {
        "Ask golem…    ⌥Space"
    } else {
        "Ask golem…    Ctrl+Alt+G"
    };
    tree.push(Entry::item("ask", ask, true));
    tree.push(Entry::item("open", "Open Golem", true));
    // Later tickets add their submenus here, one after another: Models, System; Routines comes last.
    if line.up() {
        tree.push(models_entry(line));
    }
    if input.system {
        tree.push(Entry::System);
    }
    tree.push(routines_entry(line, input.paused, input.clock.as_ref()));
    tree.push(Entry::Separator);
    tree.push(Entry::item("pair", "Pair an iPhone…", true));
    tree.push(Entry::item("settings", "Settings…", true));
    let mut items = vec![
        Entry::Check {
            id: "open_at_login".into(),
            text: "Open at login".into(),
            checked: input.open_at_login,
        },
        Entry::Separator,
    ];
    items.extend(
        input
            .maintenance
            .iter()
            .map(|(id, text)| Entry::item(id, text.as_str(), true)),
    );
    tree.push(Entry::Submenu {
        id: "maintenance".into(),
        text: "Maintenance".into(),
        items,
    });
    tree.push(Entry::Separator);
    tree.push(Entry::item(crate::about::ABOUT_ID, "About Golem", true));
    if !ready {
        tree.extend(update_rows());
    }
    tree.push(Entry::item(
        "quit",
        if input.windows { "Exit" } else { "Quit Golem" },
        true,
    ));
    tree
}

/// Whether the app starts at login for this user. A failed answer counts as off.
fn open_at_login(app: &AppHandle) -> bool {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().unwrap_or(false)
}

/// Switches "Open at login" on or off, then rebuilds the menu so the check mark shows the real state.
fn toggle_open_at_login(app: &AppHandle) {
    use tauri_plugin_autostart::ManagerExt;
    let manager = app.autolaunch();
    let _ = if manager.is_enabled().unwrap_or(false) {
        manager.disable()
    } else {
        manager.enable()
    };
    refresh_menu(app);
}

/// Turns entries into Tauri items; `add` puts one into the parent menu.
fn append_entries(
    app: &AppHandle,
    entries: &[Entry],
    add: &mut dyn FnMut(&dyn tauri::menu::IsMenuItem<tauri::Wry>) -> tauri::Result<()>,
) -> tauri::Result<()> {
    for entry in entries {
        match entry {
            Entry::Item { id, text, enabled } => {
                add(&MenuItem::with_id(app, id, text, *enabled, None::<&str>)?)?
            }
            Entry::Check { id, text, checked } => add(&CheckMenuItem::with_id(
                app,
                id,
                text,
                true,
                *checked,
                None::<&str>,
            )?)?,
            Entry::Separator => add(&PredefinedMenuItem::separator(app)?)?,
            Entry::Submenu { id, text, items } => {
                let sub = Submenu::with_id(app, id, text, true)?;
                append_entries(app, items, &mut |item| sub.append(item))?;
                add(&sub)?
            }
            // `build_menu` puts it in: it is not a plain item.
            Entry::System => {}
        }
    }
    Ok(())
}

fn build_menu(app: &AppHandle, line: &WatchLine, paused: bool) -> tauri::Result<Menu<tauri::Wry>> {
    let input = MenuInput {
        line,
        paused,
        memory_used: crate::system::last()
            .filter(|s| s.mem_total > 0)
            .map(|s| s.mem_used() as f64 / s.mem_total as f64),
        // Reading the clock starts a process, so only when there is a time to show.
        clock: line
            .routines
            .as_ref()
            .is_some_and(|r| !r.next.is_empty())
            .then(Clock::system)
            .flatten(),
        update: crate::updater::menu_items()
            .into_iter()
            .map(|(id, text, enabled)| (id.to_string(), text, enabled))
            .collect(),
        maintenance: crate::first_run::menu_items()
            .into_iter()
            .map(|(id, text)| (id.to_string(), text.to_string()))
            .collect(),
        open_at_login: open_at_login(app),
        system: crate::system::READABLE,
        windows: cfg!(target_os = "windows"),
        linux: cfg!(target_os = "linux"),
        macos: cfg!(target_os = "macos"),
    };
    let menu = Menu::new(app)?;
    let tree = menu_tree(&input);
    // The System submenu sits where its mark is; the entries around it are plain.
    let at = tree.iter().position(|e| *e == Entry::System);
    let (before, after) = tree.split_at(at.unwrap_or(tree.len()));
    append_entries(app, before, &mut |item| menu.append(item))?;
    if at.is_some() {
        crate::system::append_menu(app, &menu)?;
    }
    append_entries(app, after, &mut |item| menu.append(item))?;
    Ok(menu)
}

fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "allow" | "deny" => {
            if let Some(need) = first_answerable(app) {
                approve(app, &need.id, id);
            }
        }
        "open_approval" => {
            let first = app_state(app).line.needs.first().cloned();
            if let Some(need) = first {
                open_session(app, &need.session_id);
            }
        }
        "ask" => show_ask(app),
        "open_models" => open_path(app, "/settings/models"),
        unload if unload.starts_with("unload_") => {
            let row: Option<usize> = unload["unload_".len()..].parse().ok();
            let model = row.and_then(|i| unload_name(&app_state(app).line, i));
            if let Some(model) = model {
                // The next watch line (within 10 seconds) shows the model gone.
                let app = app.clone();
                std::thread::spawn(move || {
                    run_cli(&app, &["models", "unload", &model]);
                });
            }
        }
        "open_routines" => open_path(app, "/routines"),
        work if work.starts_with("work_") => {
            let row: Option<usize> = work["work_".len()..].parse().ok();
            let session = row.and_then(|i| app_state(app).line.working.get(i).cloned());
            if let Some(w) = session {
                open_session(app, &w.session_id);
            }
        }
        "open" => crate::show_window(app),
        "pair" => open_path(app, "/settings/devices"),
        "settings" => open_path(app, "/settings"),
        crate::about::ABOUT_ID => crate::about::show(app),
        "open_at_login" => toggle_open_at_login(app),
        "pause" => {
            let paused = {
                let mut state = app_state(app);
                state.paused = !state.paused;
                state.paused
            };
            let app = app.clone();
            std::thread::spawn(move || {
                let verb = if paused { "pause" } else { "resume" };
                if !run_cli(&app, &["routines", verb, "--all"]) {
                    app_state(&app).paused = !paused;
                }
                let line = app_state(&app).line.clone();
                apply_menu_only(&app, line);
            });
        }
        "quit" => app.exit(0),
        other => {
            if crate::updater::on_menu(app, other) {
                return;
            }
            crate::first_run::on_menu_event(app, other);
        }
    }
}

/// The global shortcut that opens "Ask golem…": ⌥Space on macOS, Ctrl+Alt+G elsewhere.
fn shortcut() -> Shortcut {
    if cfg!(target_os = "macos") {
        Shortcut::new(Some(Modifiers::ALT), Code::Space)
    } else {
        Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyG)
    }
}

/// The plugin, with the handler that opens the Ask window.
pub fn hotkey_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                show_ask(app);
            }
        })
        .build()
}

/// Registers the shortcut. Another app may own it already; then the menu item still works.
pub fn register_hotkey(app: &AppHandle) {
    let _ = app.global_shortcut().register(shortcut());
}

/// Rebuilds the menu from the line we have, without telling about anything.
fn apply_menu_only(app: &AppHandle, line: WatchLine) {
    let paused = app_state(app).paused;
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        // A rebuild queued before Quit must not touch a tray that is going away.
        if crate::lifecycle::exiting() {
            return;
        }
        if let (Some(tray), Ok(menu)) = (
            handle.tray_by_id(TRAY_ID),
            build_menu(&handle, &line, paused),
        ) {
            let _ = tray.set_menu(Some(menu));
        }
    });
}

/// Rebuilds the menu from the line we have, for state that lives outside the watch (updates).
pub fn refresh_menu(app: &AppHandle) {
    let line = app_state(app).line.clone();
    apply_menu_only(app, line);
}

/// Opens the window at `path` of the golem page (the base address carries the sign-in token).
pub fn open_path(app: &AppHandle, path: &str) {
    let base = app.state::<Golem>().url.lock().unwrap().clone();
    if let Some(mut url) = base {
        url.set_path(path);
        crate::load(app, url);
    } else {
        crate::lifecycle::set_pending(path);
    }
    crate::show_window(app);
}

fn open_session(app: &AppHandle, session_id: &str) {
    open_path(app, &format!("/s/{session_id}"));
}

/// A `golem://` link, from the system or a second launch.
pub fn open_link(app: &AppHandle, link: &str) {
    if let Some(path) = link_path(link) {
        open_path(app, &path);
    }
}

/// The small "Ask golem…" window: the web UI's new chat, on top, centered.
pub fn show_ask(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("ask") {
        let _ = window.set_focus();
        return;
    }
    let Some(mut url) = app.state::<Golem>().url.lock().unwrap().clone() else {
        return crate::show_window(app);
    };
    url.set_path("/");
    let nav = app.clone();
    let built = WebviewWindowBuilder::new(app, "ask", WebviewUrl::External(url))
        .title("Ask golem")
        .inner_size(620.0, 460.0)
        .center()
        .always_on_top(true)
        .on_navigation(move |url| crate::is_ours(&nav, url))
        .build();
    if let Ok(window) = built {
        let _ = window.set_focus();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_template_decodes_with_alpha() {
        let image = tauri::image::Image::from_bytes(TRAY_TEMPLATE).expect("decodes");
        assert_eq!((image.width(), image.height()), (44, 44));
        let rgba = image.rgba();
        assert!(rgba.chunks(4).any(|p| p[3] == 255 && p[..3] == [0, 0, 0]));
        assert!(rgba.chunks(4).any(|p| p[3] == 0));
    }

    fn input(line: &WatchLine) -> MenuInput<'_> {
        MenuInput {
            line,
            paused: false,
            clock: None,
            memory_used: None,
            update: vec![("check_updates".into(), "Check for updates…".into(), true)],
            maintenance: vec![
                ("install_cli".into(), "Install the golem command".into()),
                ("stop_golem".into(), "Stop Golem".into()),
                ("remove_golem".into(), "Remove Golem…".into()),
            ],
            open_at_login: false,
            system: false,
            windows: false,
            linux: false,
            macos: true,
        }
    }

    /// The ids in order; a separator is "-", a submenu is `id[...]` with its own ids.
    fn ids(tree: &[Entry]) -> Vec<String> {
        tree.iter()
            .map(|e| match e {
                Entry::Item { id, .. } | Entry::Check { id, .. } => id.clone(),
                Entry::Separator => "-".into(),
                Entry::System => "system".into(),
                Entry::Submenu { id, items, .. } => format!("{id}[{}]", ids(items).join(",")),
            })
            .collect()
    }

    fn text_of(tree: &[Entry], want: &str) -> Option<String> {
        tree.iter().find_map(|e| match e {
            Entry::Item { id, text, .. } if id == want => Some(text.clone()),
            _ => None,
        })
    }

    const TAIL: &str =
        "-,pair,settings,maintenance[open_at_login,-,install_cli,stop_golem,remove_golem],-,about";

    #[test]
    fn menu_when_golem_is_down() {
        let line = WatchLine::default();
        let tree = menu_tree(&input(&line));
        assert_eq!(
            ids(&tree).join(","),
            format!("status,-,ask,open,routines[next_none,-,pause,open_routines],{TAIL},check_updates,quit")
        );
        assert_eq!(
            text_of(&tree, "status").as_deref(),
            Some("○ Golem is not running")
        );
        let (_, items) = submenu(&tree, "routines");
        assert!(matches!(&items[2], Entry::Item { id, enabled: false, .. } if id == "pause"));
        assert_eq!(text_of(&tree, "quit").as_deref(), Some("Quit Golem"));
        assert_eq!(text_of(&tree, "settings").as_deref(), Some("Settings…"));
    }

    #[test]
    fn menu_when_golem_is_up_with_a_need() {
        let line = WatchLine {
            daemon: "up".into(),
            running: 1,
            needs: vec![need("a:1")],
            ..Default::default()
        };
        let tree = menu_tree(&input(&line));
        assert_eq!(
            ids(&tree).join(","),
            format!("status,needs,first,allow,deny,-,ask,open,models[open_models],routines[next_none,-,pause,open_routines],{TAIL},check_updates,quit")
        );
        let mut linux = input(&line);
        linux.linux = true;
        assert_eq!(
            ids(&menu_tree(&linux)).join(","),
            format!("status,needs,open_approval,-,ask,open,models[open_models],routines[next_none,-,pause,open_routines],{TAIL},check_updates,quit")
        );
    }

    #[test]
    fn menu_when_paused() {
        let line = WatchLine {
            daemon: "up".into(),
            ..Default::default()
        };
        let mut paused = input(&line);
        paused.paused = true;
        let tree = menu_tree(&paused);
        let (_, items) = submenu(&tree, "routines");
        assert_eq!(text_of(items, "pause").as_deref(), Some("Resume routines"));
        assert!(matches!(&items[2], Entry::Item { enabled: true, .. }));
    }

    #[test]
    fn a_ready_update_is_the_first_row() {
        let line = WatchLine::default();
        let mut ready = input(&line);
        ready.update = vec![(
            "update_restart".into(),
            "Update ready: restart Golem".into(),
            true,
        )];
        let tree = menu_tree(&ready);
        assert_eq!(
            ids(&tree).join(","),
            format!("update_restart,-,status,-,ask,open,routines[next_none,-,pause,open_routines],{TAIL},quit")
        );
    }

    #[test]
    fn open_at_login_shows_the_real_state_and_windows_says_exit() {
        let line = WatchLine::default();
        let mut on = input(&line);
        on.open_at_login = true;
        on.windows = true;
        let tree = menu_tree(&on);
        let Some(Entry::Submenu { items, .. }) = tree
            .iter()
            .find(|e| matches!(e, Entry::Submenu { id, .. } if id == "maintenance"))
        else {
            panic!("no Maintenance submenu");
        };
        assert!(matches!(&items[0], Entry::Check { checked: true, .. }));
        assert_eq!(text_of(&tree, "quit").as_deref(), Some("Exit"));
    }

    fn need(id: &str) -> Need {
        Need {
            id: id.into(),
            session_id: id.split(':').next().unwrap().into(),
            summary: "Run git push".into(),
            answerable: true,
        }
    }

    #[test]
    fn parses_the_cli_line() {
        let line = parse_line(
            r#"{"daemon":"up","state":"running","running":2,"needs":[{"id":"s_a:call_1","session_id":"s_a","kind":"approval","summary":"Run git push","answerable":true}]}"#,
        )
        .unwrap();
        assert!(line.up());
        assert_eq!(line.running, 2);
        assert_eq!(line.needs, vec![need("s_a:call_1")]);
        assert_eq!(parse_line("not json"), None);
        assert_eq!(
            parse_line(r#"{"daemon":"down","state":"","running":0,"needs":[]}"#).unwrap(),
            WatchLine {
                daemon: "down".into(),
                running: 0,
                needs: vec![],
                ..Default::default()
            }
        );
    }

    #[test]
    fn says_the_state() {
        let mut line = WatchLine {
            daemon: "down".into(),
            ..Default::default()
        };
        assert_eq!(status_text(&line), "○ Golem is not running");
        line.daemon = "up".into();
        assert_eq!(status_text(&line), "● Golem is running");
        line.running = 3;
        assert_eq!(status_text(&line), "● Golem is running, 3 working");
        assert_eq!(needs_text(1), "1 needs you");
        assert_eq!(needs_text(2), "2 need you");
    }

    #[test]
    fn tells_about_an_item_once() {
        let mut seen = HashSet::new();
        let mut line = WatchLine {
            daemon: "up".into(),
            needs: vec![need("a:1")],
            ..Default::default()
        };
        assert_eq!(unseen(&mut seen, &line).len(), 1);
        assert_eq!(unseen(&mut seen, &line).len(), 0);
        line.needs.push(need("b:2"));
        assert_eq!(unseen(&mut seen, &line), vec![need("b:2")]);
        line.needs = vec![need("b:2")];
        assert_eq!(unseen(&mut seen, &line).len(), 0);
        // a:1 went away, so it is told again if it returns
        line.needs.push(need("a:1"));
        assert_eq!(unseen(&mut seen, &line), vec![need("a:1")]);
    }

    #[test]
    fn maps_links_to_pages() {
        assert_eq!(
            link_path("golem://session/s_abc123"),
            Some("/s/s_abc123".into())
        );
        assert_eq!(
            link_path("golem://approval/s_abc:call_1"),
            Some("/s/s_abc".into())
        );
        assert_eq!(link_path("golem://session/"), None);
        assert_eq!(link_path("golem://session/a/b"), None);
        assert_eq!(link_path("golem://session/s:1"), None);
        assert_eq!(link_path("golem://settings/x"), None);
        assert_eq!(link_path("https://session/abc"), None);
        assert_eq!(link_path("golem://session/..%2Fx"), None);
    }
    #[test]
    fn the_system_submenu_sits_under_open_golem() {
        let line = WatchLine::default();
        let on = MenuInput {
            system: true,
            ..input(&line)
        };
        let all = ids(&menu_tree(&on)).join(",");
        assert!(all.contains("ask,open,system,routines["), "{all}");
    }

    fn working(n: usize) -> Vec<Working> {
        (0..n)
            .map(|i| Working {
                session_id: format!("s{i}"),
                title: format!("Task {i}"),
                routine: i == 1,
            })
            .collect()
    }

    fn up_with(n: usize) -> WatchLine {
        WatchLine {
            daemon: "up".into(),
            running: n as u32,
            working: working(n.min(5)),
            ..Default::default()
        }
    }

    fn head(tree: &[Entry]) -> String {
        ids(tree)
            .into_iter()
            .take_while(|id| id != "-")
            .collect::<Vec<_>>()
            .join(",")
    }

    #[test]
    fn working_rows_none_one_three_five() {
        assert_eq!(head(&menu_tree(&input(&up_with(0)))), "status");
        assert_eq!(head(&menu_tree(&input(&up_with(1)))), "status,work_0");
        assert_eq!(
            head(&menu_tree(&input(&up_with(3)))),
            "status,work_0,work_1,work_2"
        );
        let five = menu_tree(&input(&up_with(5)));
        assert_eq!(head(&five), "status,work_0,work_1,work_2,work_more");
        assert_eq!(
            text_of(&five, "work_more").as_deref(),
            Some("    and 2 more")
        );
        assert!(matches!(&five[4], Entry::Item { enabled: false, .. }));
        assert_eq!(
            text_of(&five, "work_1").as_deref(),
            Some("    Task 1  ·  routine")
        );
    }

    #[test]
    fn more_than_five_running_counts_the_rest() {
        let mut line = up_with(5);
        line.running = 8;
        let tree = menu_tree(&input(&line));
        assert_eq!(
            text_of(&tree, "work_more").as_deref(),
            Some("    and 5 more")
        );
    }

    #[test]
    fn a_long_title_is_cut_and_an_empty_one_named() {
        let mut line = up_with(2);
        line.working[0].title = "x".repeat(100);
        line.working[1].title = "  ".into();
        line.working[1].routine = false;
        let tree = menu_tree(&input(&line));
        assert_eq!(text_of(&tree, "work_0").unwrap().chars().count(), 64);
        assert_eq!(text_of(&tree, "work_1").as_deref(), Some("    Untitled"));
    }

    #[test]
    fn a_down_golem_shows_no_working_rows() {
        let mut line = up_with(2);
        line.daemon = "down".into();
        assert_eq!(head(&menu_tree(&input(&line))), "status");
    }

    fn clock() -> Clock {
        // 2026-12-09 12:00 UTC, one hour east.
        Clock {
            offset_minutes: 60,
            now_unix: parse_iso("2026-12-09T12:00:00Z").unwrap(),
        }
    }

    #[test]
    fn times_are_local_and_worded() {
        let c = clock();
        assert_eq!(when_text("2026-12-09T14:30:00.000Z", &c).unwrap(), "15:30");
        assert_eq!(
            when_text("2026-12-10T06:00:00.000Z", &c).unwrap(),
            "tomorrow 07:00"
        );
        // 23:30 UTC is 00:30 the next day here.
        assert_eq!(
            when_text("2026-12-09T23:30:00Z", &c).unwrap(),
            "tomorrow 00:30"
        );
        assert_eq!(
            when_text("2026-12-11T08:00:00+01:00", &c).unwrap(),
            "Fri 08:00"
        );
        assert_eq!(
            when_text("2026-12-25T08:00:00Z", &c).unwrap(),
            "25 Dec 09:00"
        );
        assert_eq!(when_text("not a time", &c), None);
        assert_eq!(parse_offset("-0530"), Some(-330));
        assert_eq!(parse_offset("+01:00"), Some(60));
        assert_eq!(parse_offset("x"), None);
    }

    fn routines_line(paused: bool, next: &[(&str, &str)]) -> WatchLine {
        WatchLine {
            daemon: "up".into(),
            routines: Some(RoutinesFact {
                paused,
                next: next
                    .iter()
                    .map(|(name, at)| NextRun {
                        name: (*name).into(),
                        at: (*at).into(),
                    })
                    .collect(),
            }),
            ..Default::default()
        }
    }

    fn submenu<'a>(tree: &'a [Entry], want: &str) -> (&'a str, &'a [Entry]) {
        tree.iter()
            .find_map(|e| match e {
                Entry::Submenu { id, text, items } if id == want => {
                    Some((text.as_str(), items.as_slice()))
                }
                _ => None,
            })
            .expect("submenu")
    }

    #[test]
    fn the_routines_submenu_lists_the_next_runs() {
        let line = routines_line(
            false,
            &[
                ("brief", "2026-12-10T06:00:00Z"),
                ("tidy", "2026-12-09T13:30:00Z"),
            ],
        );
        let mut inp = input(&line);
        inp.clock = Some(clock());
        let tree = menu_tree(&inp);
        let (text, items) = submenu(&tree, "routines");
        assert_eq!(text, "Routines    next tomorrow 07:00");
        assert_eq!(ids(items).join(","), "next_0,next_1,-,pause,open_routines");
        assert_eq!(
            text_of(items, "next_0").as_deref(),
            Some("Next: brief, tomorrow 07:00")
        );
        assert_eq!(
            text_of(items, "next_1").as_deref(),
            Some("Then: tidy, 14:30")
        );
        assert_eq!(text_of(items, "pause").as_deref(), Some("Pause routines"));
    }

    #[test]
    fn the_line_decides_paused_over_the_guess() {
        let line = routines_line(true, &[]);
        let tree = menu_tree(&input(&line));
        let (text, items) = submenu(&tree, "routines");
        assert_eq!(text, "Routines    paused");
        assert_eq!(text_of(items, "pause").as_deref(), Some("Resume routines"));
        // The line says "not paused", the guess says paused: the line wins.
        let line = routines_line(false, &[]);
        let mut guess = input(&line);
        guess.paused = true;
        let tree = menu_tree(&guess);
        let (text, items) = submenu(&tree, "routines");
        assert_eq!(text, "Routines    none");
        assert_eq!(text_of(items, "pause").as_deref(), Some("Pause routines"));
        assert_eq!(
            text_of(items, "next_none").as_deref(),
            Some("No routines scheduled")
        );
    }

    #[test]
    fn without_a_clock_the_name_stands_alone() {
        let line = routines_line(false, &[("brief", "2026-12-10T06:00:00Z")]);
        let tree = menu_tree(&input(&line));
        let (text, items) = submenu(&tree, "routines");
        assert_eq!(text, "Routines    next brief");
        assert_eq!(text_of(items, "next_0").as_deref(), Some("Next: brief"));
    }

    #[test]
    fn an_older_line_still_parses() {
        let line = parse_line(r#"{"daemon":"up","running":1,"needs":[]}"#).unwrap();
        assert!(line.working.is_empty() && line.routines.is_none());
        let line = parse_line(
            r#"{"daemon":"up","state":"running","running":1,"needs":[],"working":[{"session_id":"s1","title":"T","since":"2026-12-09T10:00:00Z","routine":true}],"default_model":"a/b","routines":{"paused":false,"next":[{"name":"n","at":"2026-12-10T06:00:00.000Z"}]}}"#,
        )
        .unwrap();
        assert_eq!(line.working[0].session_id, "s1");
        assert!(line.working[0].routine);
        assert_eq!(line.routines.unwrap().next[0].name, "n");
    }

    fn loaded(n: usize) -> WatchLine {
        WatchLine {
            models: Some(
                (0..n)
                    .map(|i| Loaded {
                        model: format!("omlx/m{i}"),
                        engine: "omlx".into(),
                        bytes: 5_583_457_485,
                    })
                    .collect(),
            ),
            default_model: Some("omlx/qwen".into()),
            ..up_with(0)
        }
    }

    fn models_items(tree: &[Entry]) -> Vec<Entry> {
        tree.iter()
            .find_map(|e| match e {
                Entry::Submenu { id, items, .. } if id == "models" => Some(items.clone()),
                _ => None,
            })
            .expect("models submenu")
    }

    #[test]
    fn the_models_submenu_sits_before_system() {
        let line = loaded(1);
        let on = MenuInput {
            system: true,
            ..input(&line)
        };
        let all = ids(&menu_tree(&on)).join(",");
        assert!(all.contains("ask,open,models["), "{all}");
        assert!(all.contains("],system,routines["), "{all}");
        assert!(!ids(&menu_tree(&input(&WatchLine::default())))
            .join(",")
            .contains("models"));
    }

    #[test]
    fn models_none_one_and_many() {
        let none = loaded(0);
        let tree = menu_tree(&input(&none));
        assert_eq!(
            ids(&models_items(&tree)).join(","),
            "models_none,-,models_default,-,open_models"
        );
        assert!(matches!(
            tree.iter().find(|e| matches!(e, Entry::Submenu { id, .. } if id == "models")),
            Some(Entry::Submenu { text, .. }) if text == "Models    none loaded"
        ));

        let one = loaded(1);
        let tree = menu_tree(&input(&one));
        let items = models_items(&tree);
        assert_eq!(
            ids(&items).join(","),
            "model_0,unload_0,-,models_default,-,open_models"
        );
        assert_eq!(text_of(&items, "model_0").unwrap(), "omlx/m0 · 5.2 GB");
        assert_eq!(text_of(&items, "unload_0").unwrap(), "    Unload");
        assert_eq!(
            text_of(&items, "models_default").unwrap(),
            "Default: omlx/qwen"
        );
        assert!(matches!(
            tree.iter().find(|e| matches!(e, Entry::Submenu { id, .. } if id == "models")),
            Some(Entry::Submenu { text, .. }) if text == "Models    1 loaded"
        ));

        let seven = loaded(7);
        let items = models_items(&menu_tree(&input(&seven)));
        let all = ids(&items).join(",");
        assert!(all.contains("unload_4,models_more"), "{all}");
        assert!(!all.contains("unload_5"), "{all}");
        assert_eq!(text_of(&items, "models_more").unwrap(), "and 2 more");
    }

    #[test]
    fn an_old_line_has_no_list_but_still_the_page() {
        let line = parse_line(r#"{"daemon":"up","running":0,"needs":[]}"#).unwrap();
        assert_eq!(line.models, None);
        let items = models_items(&menu_tree(&input(&line)));
        assert_eq!(ids(&items).join(","), "open_models");
    }

    #[test]
    fn parses_models_and_default_from_the_line() {
        let line = parse_line(
            r#"{"daemon":"up","running":0,"needs":[],"default_model":"omlx/q","models":[{"ref":"omlx/q","engine":"omlx","bytes":42}]}"#,
        )
        .unwrap();
        assert_eq!(line.default_model.as_deref(), Some("omlx/q"));
        assert_eq!(
            line.models,
            Some(vec![Loaded {
                model: "omlx/q".into(),
                engine: "omlx".into(),
                bytes: 42
            }])
        );
    }

    #[test]
    fn memory_almost_full_needs_a_model_and_over_ninety_percent() {
        let with = |line: &WatchLine, used: Option<f64>| {
            ids(&menu_tree(&MenuInput {
                memory_used: used,
                ..input(line)
            }))
        };
        let line = loaded(1);
        assert_eq!(
            head(&menu_tree(&MenuInput {
                memory_used: Some(0.95),
                ..input(&line)
            })),
            "status,memory_full"
        );
        assert!(!with(&line, Some(0.9)).contains(&"memory_full".to_string()));
        assert!(!with(&line, Some(0.5)).contains(&"memory_full".to_string()));
        assert!(!with(&line, None).contains(&"memory_full".to_string()));
        assert!(!with(&loaded(0), Some(0.99)).contains(&"memory_full".to_string()));
        assert!(!with(&up_with(0), Some(0.99)).contains(&"memory_full".to_string()));
        let tree = menu_tree(&MenuInput {
            memory_used: Some(0.95),
            ..input(&line)
        });
        assert_eq!(
            text_of(&tree, "memory_full").unwrap(),
            "Memory is almost full"
        );
        assert!(matches!(&tree[1], Entry::Item { enabled: false, .. }));
    }

    #[test]
    fn only_an_omlx_model_gets_unload_and_the_index_stays_the_model_row() {
        let mut line = loaded(3);
        line.models.as_mut().unwrap()[0].engine = "ollama".into();
        let tree = menu_tree(&input(&line));
        let items = models_items(&tree);
        assert_eq!(
            ids(&items).join(","),
            "model_0,model_1,unload_1,model_2,unload_2,-,models_default,-,open_models"
        );
        assert_eq!(unload_name(&line, 0), None);
        assert_eq!(unload_name(&line, 1).as_deref(), Some("omlx/m1"));
        assert_eq!(unload_name(&line, 2).as_deref(), Some("omlx/m2"));
        assert_eq!(unload_name(&line, 3), None);
    }
}
