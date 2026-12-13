//! "About Golem": the version in the menus, and the bridge that tells the golem page it runs inside the app.
//! The page reads `window.__GOLEM_APP__` (set before the page loads) to show the app version and the computer.

use tauri::AppHandle;

/// The menu id of "About Golem".
pub const ABOUT_ID: &str = "about";
/// The page About opens: Settings › Info.
pub const ABOUT_PATH: &str = "/settings/info";

/// "Golem 0.27.1". The tray no longer shows it; the About window (26.3) will.
#[cfg(test)]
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

/// "Ubuntu 24.04.1 LTS · aarch64", from `PRETTY_NAME` in /etc/os-release and `uname -m`.
pub fn linux_computer_text(os_release: &str, arch: &str) -> Option<String> {
    let name = os_release
        .lines()
        .find_map(|l| l.strip_prefix("PRETTY_NAME="))
        .map(|v| v.trim().trim_matches('"').to_string())
        .filter(|v| !v.is_empty());
    let arch = arch.trim();
    match (name, arch.is_empty()) {
        (Some(name), false) => Some(format!("{name} · {arch}")),
        (Some(name), true) => Some(name),
        (None, false) => Some(format!("Linux · {arch}")),
        (None, true) => None,
    }
}

/// The computer this runs on. Read once; both commands are quick and read only.
pub fn computer() -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        let text = std::fs::read_to_string("/etc/os-release").unwrap_or_default();
        let arch = std::process::Command::new("uname")
            .arg("-m")
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
            .unwrap_or_default();
        linux_computer_text(&text, &arch)
    }
    #[cfg(target_os = "macos")]
    {
        computer_text(
            &run("sw_vers", &["-productVersion"]),
            &run("sysctl", &["-n", "machdep.cpu.brand_string"]),
        )
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        None
    }
}

/// The script that sets the bridge object. Data only: no calls into the app. `dictation` says the page may show a microphone button (macOS; it asks by `golem-app://dictation?action=start|stop`). `dropPaths` says a file dropped on the window comes as a `golem-app-drop` event with paths. `addKey` says the app can take
/// a key in a native dialog when the page navigates to `golem-app://add-key?provider=<id>` (macOS, and Linux with zenity
/// or kdialog).
pub fn init_script(version: &str, computer: Option<&str>) -> String {
    let json = serde_json::json!({
        "version": version,
        "computer": computer,
        "addKey": crate::add_key::available(),
        "dictation": crate::dictation::available(),
        "dropPaths": true,
    });
    format!("window.__GOLEM_APP__ = Object.freeze({json});")
}

/// "About Golem": its own small window (no golem page needed).
pub fn show(app: &AppHandle) {
    crate::about_window::show(app);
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
    fn the_linux_computer() {
        let os = "NAME=\"Ubuntu\"\nPRETTY_NAME=\"Ubuntu 24.04.1 LTS\"\n";
        assert_eq!(
            linux_computer_text(os, "aarch64\n").as_deref(),
            Some("Ubuntu 24.04.1 LTS · aarch64")
        );
        assert_eq!(
            linux_computer_text(os, "").as_deref(),
            Some("Ubuntu 24.04.1 LTS")
        );
        assert_eq!(
            linux_computer_text("", "x86_64").as_deref(),
            Some("Linux · x86_64")
        );
        assert_eq!(linux_computer_text("", ""), None);
    }

    #[test]
    fn the_bridge_script() {
        assert_eq!(
            init_script("0.26.0", Some("macOS 15.1 · Apple M2")),
            format!(
                r#"window.__GOLEM_APP__ = Object.freeze({{"addKey":{},"computer":"macOS 15.1 · Apple M2","dictation":{},"dropPaths":true,"version":"0.26.0"}});"#,
                crate::add_key::available(),
                crate::dictation::available()
            )
        );
        assert!(init_script("1", None).contains(r#""computer":null"#));
        assert_eq!(ABOUT_PATH, "/settings/info");
    }
}
