//! The small "About Golem" window (26.3): a bundled local page (`ui/about.html`), no golem page and no
//! daemon needed. The page asks three commands for everything: the texts, a check for updates, and "open
//! this link" by name (never by URL).

use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

const LABEL: &str = "about";
const SITE: &str = "https://heygolem.dev";
const COPYRIGHT: &str = "© 2026 Milan Pavel";

/// "Version 0.27.1".
pub fn version_line(version: &str) -> String {
    format!("Version {}", version.trim_start_matches('v'))
}

/// A memory size in whole GB when it is whole ("36 GB"), else with one decimal.
pub fn memory_size(bytes: u64) -> String {
    let gb = bytes as f64 / (1024.0 * 1024.0 * 1024.0);
    if (gb - gb.round()).abs() < 0.05 {
        format!("{} GB", gb.round() as u64)
    } else {
        format!("{gb:.1} GB")
    }
}

/// "macOS 26.1 · Apple M4 Max · 36 GB". Parts that are unknown are left out; None when all are.
pub fn computer_line(computer: Option<&str>, memory: Option<u64>) -> Option<String> {
    let parts: Vec<String> = computer
        .map(str::trim)
        .filter(|c| !c.is_empty())
        .map(String::from)
        .into_iter()
        .chain(memory.filter(|m| *m > 0).map(memory_size))
        .collect();
    (!parts.is_empty()).then(|| parts.join(" · "))
}

/// Where a link name goes. None for a name we do not know, so the page cannot open anything else.
pub fn link_url(name: &str, repo: &str, version: &str) -> Option<String> {
    let version = version.trim_start_matches('v');
    match name {
        "site" => Some(SITE.into()),
        "license" => Some(format!("https://github.com/{repo}")),
        "whats_new" => Some(format!("https://github.com/{repo}/releases/tag/v{version}")),
        _ => None,
    }
}

/// The texts the page shows.
#[derive(Serialize, Debug, PartialEq)]
pub struct AboutInfo {
    pub version: String,
    pub update: String,
    pub computer: Option<String>,
    pub copyright: &'static str,
}

fn version(app: &AppHandle) -> String {
    app.package_info().version.to_string()
}

#[cfg(target_os = "macos")]
fn memory_bytes() -> Option<u64> {
    let out = std::process::Command::new("sysctl")
        .args(["-n", "hw.memsize"])
        .output()
        .ok()?;
    String::from_utf8_lossy(&out.stdout).trim().parse().ok()
}

#[cfg(not(target_os = "macos"))]
fn memory_bytes() -> Option<u64> {
    None
}

#[tauri::command]
pub fn about_info(app: AppHandle) -> AboutInfo {
    AboutInfo {
        version: version_line(&version(&app)),
        update: crate::updater::state_text(),
        computer: computer_line(crate::about::computer().as_deref(), memory_bytes()),
        copyright: COPYRIGHT,
    }
}

#[tauri::command]
pub fn about_check(app: AppHandle) {
    crate::updater::on_menu(&app, "check_updates");
}

#[tauri::command]
pub fn about_open(app: AppHandle, name: String) {
    if name == "settings" {
        crate::tray::open_path(&app, crate::about::ABOUT_PATH);
    } else if let Some(url) = link_url(&name, crate::updater::REPO, &version(&app)) {
        let _ = app.opener().open_url(url, None::<&str>);
    }
}

/// Opens the window, or focuses it when it is open.
pub fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.unminimize();
        let _ = window.set_focus();
        return;
    }
    let built = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("about.html".into()))
        .title("About Golem")
        .inner_size(300.0, 380.0)
        .resizable(false)
        .maximizable(false)
        .center()
        .build();
    if let Ok(window) = built {
        let _ = window.set_focus();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_version_line() {
        assert_eq!(version_line("0.27.1"), "Version 0.27.1");
        assert_eq!(version_line("v0.27.1"), "Version 0.27.1");
    }

    #[test]
    fn memory_sizes() {
        assert_eq!(memory_size(36 * 1024 * 1024 * 1024), "36 GB");
        assert_eq!(memory_size(17_179_869_184 + 1_073_741_824 / 2), "16.5 GB");
    }

    #[test]
    fn the_computer_line() {
        let gb36 = 36u64 * 1024 * 1024 * 1024;
        assert_eq!(
            computer_line(Some("macOS 26.1 · Apple M4 Max"), Some(gb36)).as_deref(),
            Some("macOS 26.1 · Apple M4 Max · 36 GB")
        );
        assert_eq!(computer_line(None, Some(gb36)).as_deref(), Some("36 GB"));
        assert_eq!(
            computer_line(Some("Ubuntu"), None).as_deref(),
            Some("Ubuntu")
        );
        assert_eq!(computer_line(Some(" "), Some(0)), None);
        assert_eq!(computer_line(None, None), None);
    }

    #[test]
    fn links_by_name_only() {
        assert_eq!(
            link_url("site", "a/b", "1").as_deref(),
            Some("https://heygolem.dev")
        );
        assert_eq!(
            link_url("whats_new", "a/b", "v0.27.1").as_deref(),
            Some("https://github.com/a/b/releases/tag/v0.27.1")
        );
        assert_eq!(
            link_url("license", "a/b", "1").as_deref(),
            Some("https://github.com/a/b")
        );
        assert_eq!(link_url("https://evil.example", "a/b", "1"), None);
    }
}
