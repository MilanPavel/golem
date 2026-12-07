//! "About Golem": the version in the menus, and the bridge that tells the golem page it runs inside the app.
//! The page reads `window.__GOLEM_APP__` (set before the page loads) to show the app version and the computer.

use tauri::AppHandle;

/// The menu id of "About Golem".
pub const ABOUT_ID: &str = "about";
/// The page About opens: Settings › Info.
pub const ABOUT_PATH: &str = "/settings/info";

/// The disabled first line of the tray menu.
pub fn version_label(version: &str) -> String {
    format!("Golem {}", version.trim_start_matches('v'))
}

/// "macOS 15.1 · Apple M2", from `sw_vers -productVersion` and the CPU brand string. None when neither is known.
pub fn computer_text(os_version: &str, chip: &str) -> Option<String> {
    let (os, chip) = (os_version.trim(), chip.trim());
    match (os.is_empty(), chip.is_empty()) {
        (true, true) => None,
        (false, true) => Some(format!("macOS {os}")),
        (true, false) => Some(chip.to_string()),
        (false, false) => Some(format!("macOS {os} · {chip}")),
    }
}

#[cfg(target_os = "macos")]
fn run(program: &str, args: &[&str]) -> String {
    std::process::Command::new(program)
        .args(args)
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default()
}

/// The computer this runs on. Read once; both commands are quick and read only.
pub fn computer() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        computer_text(
            &run("sw_vers", &["-productVersion"]),
            &run("sysctl", &["-n", "machdep.cpu.brand_string"]),
        )
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

/// The script that sets the bridge object. Data only: no calls into the app. `addKey` says the app can take
/// a key in a native dialog when the page navigates to `golem-app://add-key?provider=<id>` (macOS only).
pub fn init_script(version: &str, computer: Option<&str>) -> String {
    let json = serde_json::json!({
        "version": version,
        "computer": computer,
        "addKey": cfg!(target_os = "macos"),
    });
    format!("window.__GOLEM_APP__ = Object.freeze({json});")
}

/// "About Golem": the window, at Settings › Info.
pub fn show(app: &AppHandle) {
    crate::tray::open_path(app, ABOUT_PATH);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_labels() {
        assert_eq!(version_label("0.26.0"), "Golem 0.26.0");
        assert_eq!(version_label("v0.26.0"), "Golem 0.26.0");
    }

    #[test]
    fn the_computer() {
        assert_eq!(
            computer_text("15.1\n", "Apple M2 ").as_deref(),
            Some("macOS 15.1 · Apple M2")
        );
        assert_eq!(computer_text("15.1", "").as_deref(), Some("macOS 15.1"));
        assert_eq!(computer_text("", "Apple M2").as_deref(), Some("Apple M2"));
        assert_eq!(computer_text("", ""), None);
    }

    #[test]
    fn the_bridge_script() {
        assert_eq!(
            init_script("0.26.0", Some("macOS 15.1 · Apple M2")),
            format!(
                r#"window.__GOLEM_APP__ = Object.freeze({{"addKey":{},"computer":"macOS 15.1 · Apple M2","version":"0.26.0"}});"#,
                cfg!(target_os = "macos")
            )
        );
        assert!(init_script("1", None).contains(r#""computer":null"#));
        assert_eq!(ABOUT_PATH, "/settings/info");
    }
}
