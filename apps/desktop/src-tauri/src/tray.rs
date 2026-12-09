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
    // Later tickets add their submenus here, one after another: Models (26.7), System, Routines (26.8).
    if input.system {
        tree.push(Entry::System);
    }
    let pause = if input.paused {
        "Resume routines"
    } else {
        "Pause routines"
    };
    tree.push(Entry::Separator);
    tree.push(Entry::item("pause", pause, line.up()));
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
        update: crate::updater::menu_items()
            .into_iter()
            .map(|(id, text, enabled)| (id.to_string(), text, enabled))
            .collect(),
        maintenance: crate::first_run::menu_items()
            .into_iter()
            .map(|(id, text)| (id.to_string(), text.to_string()))
            .collect(),
        open_at_login: open_at_login(app),
        system: cfg!(target_os = "macos"),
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
            format!("status,-,ask,open,-,pause,{TAIL},check_updates,quit")
        );
        assert_eq!(
            text_of(&tree, "status").as_deref(),
            Some("○ Golem is not running")
        );
        assert!(matches!(&tree[5], Entry::Item { id, enabled: false, .. } if id == "pause"));
        assert_eq!(text_of(&tree, "quit").as_deref(), Some("Quit Golem"));
        assert_eq!(text_of(&tree, "settings").as_deref(), Some("Settings…"));
    }

    #[test]
    fn menu_when_golem_is_up_with_a_need() {
        let line = WatchLine {
            daemon: "up".into(),
            running: 1,
            needs: vec![need("a:1")],
        };
        let tree = menu_tree(&input(&line));
        assert_eq!(
            ids(&tree).join(","),
            format!("status,needs,first,allow,deny,-,ask,open,-,pause,{TAIL},check_updates,quit")
        );
        let mut linux = input(&line);
        linux.linux = true;
        assert_eq!(
            ids(&menu_tree(&linux)).join(","),
            format!("status,needs,open_approval,-,ask,open,-,pause,{TAIL},check_updates,quit")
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
        assert_eq!(text_of(&tree, "pause").as_deref(), Some("Resume routines"));
        assert!(matches!(&tree[5], Entry::Item { enabled: true, .. }));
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
            format!("update_restart,-,status,-,ask,open,-,pause,{TAIL},quit")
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
    #[test]
    fn the_system_submenu_sits_under_open_golem() {
        let line = WatchLine::default();
        let on = MenuInput {
            system: true,
            ..input(&line)
        };
        let all = ids(&menu_tree(&on)).join(",");
        assert!(all.contains("ask,open,system,-,pause"), "{all}");
    }
}
