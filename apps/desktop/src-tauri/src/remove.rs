//! "Remove Golem…": one menu item that takes the app off this Mac. It removes only what the app put there:
//! the service jobs that point into this app's tree, the `golem` command link when it points here, the
//! app's own folders, and the app itself (to the Trash). `~/.golem` and Keychain items stay.

use std::path::{Path, PathBuf};
use std::process::Command;

use tauri::AppHandle;

use crate::first_run::{self, Owner, Service};

/// The bundle id the app's own folders are named after.
const BUNDLE_ID: &str = "dev.heygolem.desktop";

/// What the link `~/.local/bin/golem` is, as far as this app can tell.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Link {
    Absent,
    /// A symlink into this app's tree: removed.
    Ours,
    /// A real file, or a link that points somewhere else (Homebrew, an archive): left alone.
    Other,
}

/// Everything the removal will do, decided before anything is touched.
#[derive(Debug, PartialEq, Eq)]
pub struct Plan {
    pub daemon: Service,
    pub web: Service,
    pub link: Link,
    /// The app's own folders that exist.
    pub dirs: Vec<PathBuf>,
    /// The `.app` bundle to move to the Trash; None when the app runs from a build tree.
    pub bundle: Option<PathBuf>,
}

/// `~/Library/{Application Support,Caches,WebKit}/dev.heygolem.desktop`.
pub fn app_dirs(home: &Path) -> Vec<PathBuf> {
    ["Application Support", "Caches", "WebKit"]
        .iter()
        .map(|d| home.join("Library").join(d).join(BUNDLE_ID))
        .collect()
}

/// True only for a symlink whose target lies inside one of `trees`.
pub fn link_state(link: &Path, trees: &[PathBuf]) -> Link {
    let Ok(meta) = std::fs::symlink_metadata(link) else {
        return Link::Absent;
    };
    if !meta.file_type().is_symlink() {
        return Link::Other;
    }
    match std::fs::read_link(link) {
        Ok(target) if trees.iter().any(|t| target.starts_with(t)) => Link::Ours,
        _ => Link::Other,
    }
}

pub fn plan(home: &Path, trees: &[PathBuf], bundle: Option<PathBuf>) -> Plan {
    let agents = home.join("Library/LaunchAgents");
    Plan {
        daemon: first_run::service_state(&agents, first_run::DAEMON_PLIST, trees),
        web: first_run::service_state(&agents, first_run::WEB_PLIST, trees),
        link: link_state(&crate::cli_link::link_path(home), trees),
        dirs: app_dirs(home).into_iter().filter(|d| d.exists()).collect(),
        bundle: bundle.filter(|b| b.exists()),
    }
}

impl Plan {
    /// The owners of the services this removal leaves alone.
    fn others(&self) -> Vec<Owner> {
        let mut owners: Vec<Owner> = [self.daemon, self.web]
            .into_iter()
            .filter_map(|s| match s {
                Service::Other(o) => Some(o),
                _ => None,
            })
            .collect();
        owners.dedup();
        owners
    }

    /// The confirm text: what goes, what stays.
    pub fn describe(&self) -> String {
        let mut goes = Vec::new();
        if self.daemon == Service::Ours || self.web == Service::Ours {
            goes.push("the background service this app installed");
        }
        if self.link == Link::Ours {
            goes.push("the golem command link (~/.local/bin/golem)");
        }
        goes.push("the app's own data");
        goes.push(if self.bundle.is_some() {
            "the app (moved to the Trash)"
        } else {
            "the app (not in an app bundle here, so it stays)"
        });
        let mut text = format!("This removes: {}.", goes.join(", "));
        text.push_str(
            "\n\nThis stays: your chats and settings in ~/.golem, and the Keychain items golem saved.",
        );
        for owner in self.others() {
            text.push_str(&format!("\n\nNot touched: {}", owner.describe()));
        }
        if self.link == Link::Other {
            text.push_str("\n\nNot touched: the golem command belongs to another install.");
        }
        text
    }
}

/// The Trash name for `name`: `Golem.app`, or `Golem 2.app` when that is taken. `taken` says if a name exists.
pub fn trash_name(name: &str, taken: impl Fn(&str) -> bool) -> String {
    if !taken(name) {
        return name.to_string();
    }
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) => (s, format!(".{e}")),
        None => (name, String::new()),
    };
    (2..)
        .map(|n| format!("{stem} {n}{ext}"))
        .find(|c| !taken(c))
        .expect("an endless range")
}

/// Moves the bundle into `~/.Trash`. A rename needs no permission prompt (Finder's "delete" asks to
/// control Finder the first time), but it cannot cross volumes or write into a folder this user does not own.
fn trash_by_rename(bundle: &Path, trash: &Path) -> Result<(), String> {
    let name = bundle.file_name().ok_or("the app has no name")?;
    let name = trash_name(&name.to_string_lossy(), |n| trash.join(n).exists());
    std::fs::create_dir_all(trash).map_err(|e| e.to_string())?;
    std::fs::rename(bundle, trash.join(name)).map_err(|e| e.to_string())
}

/// The fallback: Finder moves it (asks for a password in /Applications when needed).
fn trash_by_finder(bundle: &Path) -> Result<(), String> {
    let path = bundle
        .to_string_lossy()
        .replace('\\', "\\\\")
        .replace('"', "\\\"");
    let script = format!("tell application \"Finder\" to delete POSIX file \"{path}\"");
    match Command::new("osascript").args(["-e", &script]).output() {
        Ok(out) if out.status.success() => Ok(()),
        Ok(out) => Err(String::from_utf8_lossy(&out.stderr).trim().to_string()),
        Err(e) => Err(e.to_string()),
    }
}

fn confirm(text: &str) -> bool {
    let text = text
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n");
    let script = format!(
        "display dialog \"{text}\" with title \"Remove Golem?\" buttons {{\"Cancel\", \"Remove Golem\"}} default button \"Cancel\" with icon caution"
    );
    Command::new("osascript")
        .args(["-e", &script])
        .output()
        .is_ok_and(|o| o.status.success())
}

/// "Remove Golem…": confirm, undo what the app did, trash the app, quit. Runs on its own thread.
pub fn run(app: &AppHandle) {
    let home = first_run::home();
    let trees = first_run::tree_paths(&crate::tree(app));
    let exe = std::env::current_exe().ok();
    let plan = plan(
        &home,
        &trees,
        exe.as_deref().and_then(first_run::app_bundle),
    );
    if !confirm(&plan.describe()) {
        return;
    }
    crate::stop_children(app);
    // A job left behind would point at a program that is gone, so any failure here stops the removal.
    for (service, args) in [
        (plan.daemon, ["daemon", "uninstall"]),
        (plan.web, ["web", "uninstall"]),
    ] {
        if service == Service::Ours {
            if let Err(e) = first_run::run_cli(app, &args) {
                return first_run::notify(&format!("Golem was not removed. {e}"));
            }
        }
    }
    if plan.link == Link::Ours {
        if let Err(e) = crate::cli_link::uninstall(&home) {
            return first_run::notify(&format!("Golem was not removed. {e}"));
        }
    }
    if let Some(bundle) = &plan.bundle {
        let trashed =
            trash_by_rename(bundle, &home.join(".Trash")).or_else(|_| trash_by_finder(bundle));
        if let Err(e) = trashed {
            return first_run::notify(&format!(
                "The service is removed, but Golem could not move itself to the Trash: {e}"
            ));
        }
    }
    for dir in &plan.dirs {
        let _ = std::fs::remove_dir_all(dir);
    }
    // The web view writes into its folders while the app quits, so clear them again once it is gone.
    let _ = Command::new("sh")
        .args([
            "-c",
            "while kill -0 \"$0\" 2>/dev/null; do sleep 0.5; done; rm -rf -- \"$@\"",
        ])
        .arg(std::process::id().to_string())
        .args(app_dirs(&home))
        .spawn();
    app.exit(0);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("golem-remove-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_app_folders() {
        let dirs = app_dirs(Path::new("/Users/ann"));
        assert_eq!(
            dirs,
            vec![
                PathBuf::from("/Users/ann/Library/Application Support/dev.heygolem.desktop"),
                PathBuf::from("/Users/ann/Library/Caches/dev.heygolem.desktop"),
                PathBuf::from("/Users/ann/Library/WebKit/dev.heygolem.desktop"),
            ]
        );
    }

    #[cfg(unix)]
    #[test]
    fn link_ownership() {
        let dir = scratch("link");
        let tree = dir.join("Golem.app/Contents/Resources/golem");
        std::fs::create_dir_all(tree.join("bin")).unwrap();
        std::fs::write(tree.join("bin/golem"), "").unwrap();
        let other = dir.join("brew/bin");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(other.join("golem"), "").unwrap();
        let trees = vec![tree.clone()];
        let link = dir.join("link");
        assert_eq!(link_state(&link, &trees), Link::Absent);
        std::os::unix::fs::symlink(tree.join("bin/golem"), &link).unwrap();
        assert_eq!(link_state(&link, &trees), Link::Ours);
        std::fs::remove_file(&link).unwrap();
        std::os::unix::fs::symlink(other.join("golem"), &link).unwrap();
        assert_eq!(link_state(&link, &trees), Link::Other);
        std::fs::remove_file(&link).unwrap();
        std::fs::write(&link, "").unwrap();
        assert_eq!(link_state(&link, &trees), Link::Other);
    }

    #[cfg(unix)]
    #[test]
    fn plan_for_an_app_install() {
        let home = scratch("plan");
        let bundle = home.join("Applications/Golem.app");
        let tree = bundle.join("Contents/Resources/golem");
        std::fs::create_dir_all(tree.join("bin")).unwrap();
        std::fs::write(tree.join("bin/golem"), "").unwrap();
        let agents = home.join("Library/LaunchAgents");
        std::fs::create_dir_all(&agents).unwrap();
        let ours = format!("<string>{}/bin/golem</string>", tree.display());
        std::fs::write(agents.join(first_run::DAEMON_PLIST), &ours).unwrap();
        std::fs::write(
            agents.join(first_run::WEB_PLIST),
            "<string>/opt/homebrew/Cellar/golem/0.23/bin/golem</string>",
        )
        .unwrap();
        let link = crate::cli_link::link_path(&home);
        std::fs::create_dir_all(link.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(tree.join("bin/golem"), &link).unwrap();
        let dirs = app_dirs(&home);
        std::fs::create_dir_all(&dirs[0]).unwrap();
        std::fs::create_dir_all(&dirs[2]).unwrap();

        let p = plan(&home, &[tree], Some(bundle.clone()));
        assert_eq!(p.daemon, Service::Ours);
        assert_eq!(p.web, Service::Other(Owner::Homebrew));
        assert_eq!(p.link, Link::Ours);
        assert_eq!(p.dirs, vec![dirs[0].clone(), dirs[2].clone()]);
        assert_eq!(p.bundle, Some(bundle));
        let text = p.describe();
        assert!(text.contains("background service this app installed"));
        assert!(text.contains("~/.golem"));
        assert!(text.contains("Keychain"));
        assert!(text.contains("Homebrew"));
    }

    #[test]
    fn plan_for_a_build_tree() {
        let home = scratch("tree");
        let p = plan(&home, &[home.join("dist/golem")], None);
        assert_eq!(p.daemon, Service::Absent);
        assert_eq!(p.link, Link::Absent);
        assert!(p.dirs.is_empty());
        assert_eq!(p.bundle, None);
        assert!(p.describe().contains("stays"));
        // a bundle path that is not there is dropped
        let gone = plan(&home, &[], Some(home.join("Golem.app")));
        assert_eq!(gone.bundle, None);
    }

    #[test]
    fn trash_names() {
        assert_eq!(trash_name("Golem.app", |_| false), "Golem.app");
        assert_eq!(trash_name("Golem.app", |n| n == "Golem.app"), "Golem 2.app");
        assert_eq!(
            trash_name("Golem.app", |n| n == "Golem.app" || n == "Golem 2.app"),
            "Golem 3.app"
        );
    }

    #[test]
    fn rename_into_a_trash() {
        let dir = scratch("trash");
        let trash = dir.join(".Trash");
        for _ in 0..2 {
            let bundle = dir.join("Golem.app");
            std::fs::create_dir_all(bundle.join("Contents")).unwrap();
            trash_by_rename(&bundle, &trash).unwrap();
            assert!(!bundle.exists());
        }
        assert!(trash.join("Golem.app/Contents").exists());
        assert!(trash.join("Golem 2.app/Contents").exists());
    }
}
