// The tray: golem is useful with the window closed. One long-running `golem status --watch --json` child
// feeds the menu and the notifications; answers and every other action go through the `golem` CLI, so the
// shell never speaks golem's protocol. No polling: the CLI prints a line when something changes.
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use serde::Deserialize;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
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

fn build_menu(app: &AppHandle, line: &WatchLine, paused: bool) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    let label = |id: &str, text: String, enabled: bool| {
        MenuItem::with_id(app, id, text, enabled, None::<&str>)
    };
    if crate::updater::ready() {
        for (id, text, enabled) in crate::updater::menu_items() {
            menu.append(&label(id, text, enabled)?)?;
        }
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    let version = app.package_info().version.to_string();
    menu.append(&label(
        "version",
        crate::about::version_label(&version),
        false,
    )?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&label("status", status_text(line), false)?)?;
    if !line.needs.is_empty() {
        menu.append(&label("needs", needs_text(line.needs.len()), false)?)?;
        if let Some(first) = line.needs.first() {
            let summary: String = first.summary.chars().take(60).collect();
            if first.answerable && !cfg!(target_os = "linux") {
                // Some Linux indicators show only plain items, so Linux opens the approval instead.
                menu.append(&label("first", summary, false)?)?;
                menu.append(&label("allow", "    Allow".into(), true)?)?;
                menu.append(&label("deny", "    Deny".into(), true)?)?;
            } else {
                menu.append(&label("open_approval", format!("Open: {summary}"), true)?)?;
            }
        }
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    let (ask, open) = if cfg!(target_os = "macos") {
        ("Ask golem…    ⌥Space", "Open Golem")
    } else {
        ("Ask golem…    Ctrl+Alt+G", "Open Golem")
    };
    menu.append(&label("ask", ask.into(), true)?)?;
    menu.append(&label("open", open.into(), true)?)?;
    menu.append(&label("pair", "Pair an iPhone…".into(), true)?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    crate::system::append_menu(app, &menu)?;
    let pause = if paused {
        "Resume routines"
    } else {
        "Pause routines"
    };
    menu.append(&label("pause", pause.into(), line.up())?)?;
    for (id, text) in crate::first_run::menu_items() {
        menu.append(&label(id, text.into(), true)?)?;
    }
    if !crate::updater::ready() {
        for (id, text, enabled) in crate::updater::menu_items() {
            menu.append(&label(id, text, enabled)?)?;
        }
    }
    let quit = if cfg!(target_os = "windows") {
        "Exit"
    } else {
        "Quit"
    };
    menu.append(&label("quit", quit.into(), true)?)?;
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
        "open" => crate::show_window(app),
        "pair" => open_path(app, "/settings/devices"),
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
                needs: vec![]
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
}
