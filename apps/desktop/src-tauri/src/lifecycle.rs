// When the window and the gateway live: the app starts hidden (tray only), makes the web view when the user
// opens the window, and ends its own gateway child when the last window closes.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use tauri::{AppHandle, Manager, RunEvent, WindowEvent};

use crate::Golem;

static EXITING: AtomicBool = AtomicBool::new(false);
static CONNECTING: AtomicBool = AtomicBool::new(false);
static REAPED: AtomicBool = AtomicBool::new(false);
/// A page path asked for while no gateway was connected (a tray click or a golem:// link).
static PENDING_PATH: Mutex<Option<String>> = Mutex::new(None);

/// True when the arguments ask for a tray-only start. A login item or a script passes `--hidden`.
pub fn is_hidden(args: &[String]) -> bool {
    args.iter().any(|a| a == "--hidden")
}

/// A mutex a panicking thread left poisoned still holds good data; the exit path must not panic on it.
pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// True once the app was asked to exit: nothing may touch the tray or start a child after that.
pub fn exiting() -> bool {
    EXITING.load(Ordering::SeqCst)
}

/// Whether the gateway the app started can go: no window is left, the app is not exiting (the exit stops
/// everything anyway), and the app owns a child (a gateway kept by the web job is not ours to stop).
pub fn should_stop_gateway(windows_left: usize, exiting: bool, owns_child: bool) -> bool {
    windows_left == 0 && !exiting && owns_child
}

/// A second launch: show the window, unless it was a hidden one (the login item firing again).
pub fn second_launch(app: &AppHandle, args: &[String]) {
    if !is_hidden(args) {
        crate::show_window(app);
    }
}

/// Setup calls this when the orphan sweep is done, so a page connection never ends its own child.
pub fn reaped() {
    REAPED.store(true, Ordering::SeqCst);
}

/// Remembers a page path to open once the gateway answers.
pub fn set_pending(path: &str) {
    *lock(&PENDING_PATH) = Some(path.to_string());
}

/// Connects to the gateway (starting it if needed) in the background; one attempt at a time.
pub fn ensure_page(app: &AppHandle) {
    if exiting() || CONNECTING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        for _ in 0..100 {
            if REAPED.load(Ordering::SeqCst) {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        crate::open_page(&app);
        let path = lock(&PENDING_PATH).take();
        let base = lock(&app.state::<Golem>().url).clone();
        if let (Some(path), Some(mut url)) = (path, base) {
            url.set_path(&path);
            crate::load(&app, url);
        }
        CONNECTING.store(false, Ordering::SeqCst);
    });
}

/// Run events the lifecycle cares about. Call first in the run callback.
pub fn on_run_event(app: &AppHandle, event: &RunEvent) {
    match event {
        RunEvent::ExitRequested { code: Some(_), .. } => EXITING.store(true, Ordering::SeqCst),
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::Destroyed,
            ..
        } => window_gone(app, label),
        _ => {}
    }
}

fn window_gone(app: &AppHandle, label: &str) {
    let left = app
        .webview_windows()
        .keys()
        .filter(|l| l.as_str() != label)
        .count();
    let golem = app.state::<Golem>();
    let owns = lock(&golem.web).is_some();
    if !should_stop_gateway(left, exiting(), owns) {
        return;
    }
    let child = lock(&golem.web).take();
    // The next window opens on the bundled page and connects again.
    *lock(&golem.url) = None;
    if let Some(child) = child {
        // Off the loop thread: stopping waits for the child to end.
        std::thread::spawn(move || crate::stop(child));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hidden_flag() {
        assert!(is_hidden(&["golem".into(), "--hidden".into()]));
        assert!(!is_hidden(&["golem".into(), "golem://x".into()]));
    }

    #[test]
    fn gateway_stops_only_with_no_window_left() {
        assert!(should_stop_gateway(0, false, true));
        assert!(!should_stop_gateway(1, false, true));
        assert!(!should_stop_gateway(0, true, true));
        assert!(!should_stop_gateway(0, false, false));
    }

    #[test]
    fn poisoned_lock_still_opens() {
        let m = std::sync::Arc::new(Mutex::new(5));
        let m2 = m.clone();
        let _ = std::thread::spawn(move || {
            let _g = m2.lock().unwrap();
            panic!("poison");
        })
        .join();
        assert_eq!(*lock(&m), 5);
    }
}
