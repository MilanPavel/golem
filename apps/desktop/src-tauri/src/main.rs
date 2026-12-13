// A window on golem's web page. Everything golem-specific goes through the `golem` CLI in the tree.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[allow(dead_code)]
mod about;
mod about_window;
mod add_key;
mod cli_link;
mod dictation;
mod file_drop;
mod first_run;
mod lifecycle;
mod linux;
#[cfg(target_os = "macos")]
mod remove;
mod remove_linux;
mod system;
mod system_panel;
#[cfg(target_os = "macos")]
mod system_view;
mod tray;
mod updater;

use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
#[cfg(target_os = "macos")]
use tauri::menu::{Menu, MenuItem};
use tauri::webview::NewWindowResponse;
use tauri::{
    AppHandle, Manager, RunEvent, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_opener::OpenerExt;

/// What the bundled start page shows.
#[derive(Clone, Serialize)]
struct Status {
    /// "starting" or "down".
    state: &'static str,
    message: String,
}

/// What `golem web --json` prints.
#[derive(Deserialize)]
struct WebLink {
    url: String,
}

#[derive(Default)]
struct Golem {
    /// The page's address, with the login token, once a gateway answered.
    url: Mutex<Option<Url>>,
    status: Mutex<Option<Status>>,
    /// `golem web --json`, when it started the gateway and has to keep it alive.
    web: Mutex<Option<Child>>,
    /// `golem-daemon serve`, started by "Start golem" and stopped on quit.
    daemon: Mutex<Option<Child>>,
}

/// The golem tree: `GOLEM_TREE` for development, else the resource folder inside the app. In an AppImage that
/// folder is a mount that moves on every run, so the tree the service points at is a copy in the app's data
/// folder (`linux::sync_tree`).
pub(crate) fn tree(app: &AppHandle) -> PathBuf {
    match std::env::var_os("GOLEM_TREE") {
        Some(path) => PathBuf::from(path),
        None if cfg!(target_os = "linux") && linux::in_appimage() => {
            linux::Dirs::current().tree_copy()
        }
        None => app.path().resource_dir().unwrap_or_default().join("golem"),
    }
}

/// Linux, before anything uses the tree: makes the copy an AppImage needs, follows the AppImage in the
/// `.desktop` entry, and when an update changed the tree, installs the service again so it runs the new one.
#[cfg(target_os = "linux")]
fn prepare_linux(app: &AppHandle) {
    linux::refresh_entry();
    if std::env::var_os("GOLEM_TREE").is_some() || !linux::in_appimage() {
        return;
    }
    let bundled = app.path().resource_dir().unwrap_or_default().join("golem");
    let version = app.package_info().version.to_string();
    match linux::sync_tree(&bundled, &tree(app), &version) {
        Ok(true) => {
            let handle = app.clone();
            std::thread::spawn(move || first_run::reinstall_services(&handle));
        }
        Ok(false) => {}
        Err(e) => set_status(app, "down", &e),
    }
}

pub(crate) fn set_status(app: &AppHandle, state: &'static str, message: &str) {
    *app.state::<Golem>().status.lock().unwrap() = Some(Status {
        state,
        message: message.to_string(),
    });
}

/// Runs `golem web --json`. It reuses a gateway that runs, or starts one and stays in the foreground, so a
/// child that is still alive is kept. Err is what it said when no daemon answered.
fn connect(app: &AppHandle) -> Result<Url, String> {
    let mut child = Command::new(tree(app).join("bin/golem"))
        .args(["web", "--json"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("cannot run golem: {e}"))?;
    let (line_tx, line_rx) = mpsc::channel();
    let stdout = child.stdout.take().expect("piped");
    // The reader stays until the child closes stdout, so a foreground gateway never meets a closed pipe.
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let _ = line_tx.send(line);
        }
    });
    let (err_tx, err_rx) = mpsc::channel();
    let mut stderr = child.stderr.take().expect("piped");
    std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stderr.read_to_string(&mut text);
        let _ = err_tx.send(text);
    });
    // Give the CLI time to print its line; it prints the line at once when a gateway runs.
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let exited = child.try_wait().ok().flatten().is_some();
        // Read after the exit check, so a line printed just before the exit is not missed.
        if let Ok(line) = line_rx.recv_timeout(Duration::from_millis(100)) {
            if let Ok(link) = serde_json::from_str::<WebLink>(&line) {
                let url = Url::parse(&link.url).map_err(|e| e.to_string())?;
                first_run::record_child(app, "web", child.id());
                *app.state::<Golem>().web.lock().unwrap() = Some(child);
                return Ok(url);
            }
        } else if exited || Instant::now() > deadline {
            let _ = child.kill();
            let said = err_rx
                .recv_timeout(Duration::from_secs(1))
                .unwrap_or_default();
            return Err(said.trim().to_string());
        }
    }
}

/// Remembers the page's address and shows it in the window, when there is one.
fn load(app: &AppHandle, url: Url) {
    *app.state::<Golem>().url.lock().unwrap() = Some(url.clone());
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.navigate(url);
    }
}

/// Connects and loads the page in the window. On failure the start page offers "Start golem".
pub(crate) fn open_page(app: &AppHandle) {
    match connect(app) {
        Ok(url) => load(app, url),
        Err(message) => first_run::on_down(app, &message),
    }
}

#[tauri::command]
fn status(golem: State<Golem>) -> Option<Status> {
    golem.status.lock().unwrap().clone()
}

/// Asks launchd to start the installed launch agent. True once the daemon answers.
/// False when there is no plist, launchd refuses, or nothing answers in 10 seconds.
#[cfg(target_os = "macos")]
fn kickstart_agent(app: &AppHandle) -> bool {
    let Some(home) = std::env::var_os("HOME") else {
        return false;
    };
    let plist = PathBuf::from(home).join("Library/LaunchAgents/dev.golem.daemon.plist");
    // SAFETY: getuid has no arguments and cannot fail.
    let target = format!("gui/{}/dev.golem.daemon", unsafe { libc::getuid() });
    let started = plist.is_file()
        && Command::new("launchctl")
            .args(["kickstart", &target])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success());
    if !started {
        return false;
    }
    for _ in 0..20 {
        std::thread::sleep(Duration::from_millis(500));
        if let Ok(url) = connect(app) {
            load(app, url);
            return true;
        }
    }
    false
}

/// "Start golem": the launch agent when it is installed, else `golem-daemon serve` as a child,
/// only while the app is open. Then the page again.
#[tauri::command]
fn start_golem(app: AppHandle) {
    std::thread::spawn(move || {
        set_status(&app, "starting", "");
        // A second daemon next to the agent's would only fight it for the lock.
        #[cfg(target_os = "macos")]
        if kickstart_agent(&app) {
            return;
        }
        let daemon = Command::new(tree(&app).join("libexec/golem-daemon/golem-daemon"))
            .arg("serve")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
        match daemon {
            Ok(child) => {
                first_run::record_child(&app, "daemon", child.id());
                *app.state::<Golem>().daemon.lock().unwrap() = Some(child);
            }
            Err(e) => return set_status(&app, "down", &format!("cannot run golem-daemon: {e}")),
        }
        // The daemon needs a moment before its socket answers.
        for _ in 0..40 {
            std::thread::sleep(Duration::from_millis(500));
            if let Ok(url) = connect(&app) {
                return load(&app, url);
            }
        }
        set_status(
            &app,
            "down",
            "golem did not answer. Try golem doctor in a terminal.",
        );
    });
}

/// True for the bundled page and for the gateway's own origin; anything else goes to the browser.
fn is_ours(app: &AppHandle, url: &Url) -> bool {
    if matches!(url.scheme(), "tauri" | "about") || url.host_str() == Some("tauri.localhost") {
        return true;
    }
    match &*app.state::<Golem>().url.lock().unwrap() {
        Some(ours) => {
            url.scheme() == ours.scheme()
                && url.host_str() == ours.host_str()
                && url.port() == ours.port()
        }
        None => false,
    }
}

/// The window, made again after it was closed (closing frees the web view). Focuses it when it exists.
pub(crate) fn show_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
        return;
    }
    let start = app.state::<Golem>().url.lock().unwrap().clone();
    if start.is_none() {
        // No gateway yet (started hidden, or ended when the last window closed): connect, then navigate.
        set_status(app, "starting", "");
        lifecycle::ensure_page(app);
    }
    let target = start.map_or(WebviewUrl::App("index.html".into()), WebviewUrl::External);
    let (nav, new) = (app.clone(), app.clone());
    let built: Result<WebviewWindow, _> = WebviewWindowBuilder::new(app, "main", target)
        .title("Golem")
        .initialization_script(about::init_script(
            &app.package_info().version.to_string(),
            about::computer().as_deref(),
        ))
        .inner_size(1200.0, 800.0)
        .on_navigation(move |url| {
            // "Add key…" on the page: a native dialog, not the page, takes the key.
            if let Some(provider) = add_key::request(url) {
                add_key::start(&nav, provider);
                return false;
            }
            // The microphone button on the page: Apple's speech recognition on this Mac.
            if let Some(action) = dictation::request(url) {
                dictation::run(&nav, action);
                return false;
            }
            let ours = is_ours(&nav, url);
            if !ours {
                let _ = nav.opener().open_url(url.as_str(), None::<&str>);
            }
            ours
        })
        .on_new_window(move |url, _| {
            let _ = new.opener().open_url(url.as_str(), None::<&str>);
            NewWindowResponse::Deny
        })
        .build();
    if let Ok(window) = built {
        file_drop::watch(&window);
        let _ = window.set_focus();
    }
}

/// Asks a child to end, so it removes its own files, and kills it when it does not within two seconds.
fn stop(mut child: Child) {
    #[cfg(unix)]
    let _ = Command::new("kill").arg(child.id().to_string()).status();
    let deadline = Instant::now() + Duration::from_secs(2);
    while Instant::now() < deadline {
        if child.try_wait().ok().flatten().is_some() {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = child.kill();
}

/// Ends the gateway and the daemon this app started, and forgets them for the next launch.
pub(crate) fn stop_children(app: &AppHandle) {
    let golem = app.state::<Golem>();
    for child in [&golem.web, &golem.daemon] {
        if let Some(child) = lifecycle::lock(child).take() {
            stop(child);
        }
    }
    first_run::forget_children(app);
}

/// Forgets the page's address and closes the window, so the next window opens on the bundled page.
fn forget_page(app: &AppHandle) {
    *app.state::<Golem>().url.lock().unwrap() = None;
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.destroy();
    }
}

/// The macOS menu bar. Quit is our own item: the built-in one asks the app to exit without a code, which
/// the tray's keep-alive below cannot tell from a closed window.
#[cfg(target_os = "macos")]
fn menu_bar(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    use tauri::menu::{PredefinedMenuItem, Submenu};
    let quit = MenuItem::with_id(app, "quit", "Quit Golem", true, Some("CmdOrCtrl+Q"))?;
    let about = MenuItem::with_id(app, about::ABOUT_ID, "About Golem", true, None::<&str>)?;
    let golem = Submenu::with_items(
        app,
        "Golem",
        true,
        &[
            &about,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;
    // Copy and paste only work in the web view through these items.
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&golem, &edit, &window])
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tray::hotkey_plugin())
        // "Open at login": a per-user LaunchAgent on macOS, a desktop entry on Linux, the Run key on Windows.
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(
            tauri_plugin_updater::Builder::new()
                .pubkey(updater::PUBKEY.unwrap_or_default())
                .build(),
        )
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            lifecycle::second_launch(app, &args)
        }))
        .manage(Golem::default())
        .on_menu_event(|app, event| {
            if event.id() == "quit" {
                app.exit(0);
            } else if event.id() == about::ABOUT_ID {
                about::show(app);
            }
        })
        .invoke_handler(tauri::generate_handler![
            about_window::about_info,
            about_window::about_check,
            about_window::about_open,
            status,
            start_golem,
            first_run::first_run_info,
            first_run::first_run_choose,
            first_run::owner
        ])
        .setup(|app| {
            #[cfg(target_os = "linux")]
            prepare_linux(app.handle());
            tray::setup(app.handle())?;
            tray::register_hotkey(app.handle());
            updater::start(app.handle());
            let links = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                for url in event.urls() {
                    tray::open_link(&links, url.as_str());
                }
            });
            #[cfg(target_os = "macos")]
            app.set_menu(menu_bar(app.handle())?)?;
            set_status(app.handle(), "starting", "");
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                // A daemon left by a killed app must not outlive it.
                first_run::reap_orphans(&handle);
                lifecycle::reaped();
            });
            // Hidden: tray only, no web view and no gateway until the user opens the window.
            if !lifecycle::is_hidden(&std::env::args().collect::<Vec<_>>()) {
                show_window(app.handle());
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("cannot build the app");

    app.run(|app, event| {
        lifecycle::on_run_event(app, &event);
        match event {
            // Closing the last window leaves the app in the tray.
            RunEvent::ExitRequested {
                api, code: None, ..
            } => api.prevent_exit(),
            RunEvent::Exit => {
                tray::shutdown(app);
                stop_children(app);
            }
            _ => {}
        }
    });
}
