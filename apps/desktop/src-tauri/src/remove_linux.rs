//! "Remove Golem…" on Linux: takes the app off this computer. It removes only what the app put there: the
//! systemd units that point into this app's tree, the `golem` command link when it points here, the `.desktop`
//! entry, the app's own folders, and the AppImage (to the trash). `~/.golem` and the saved keys stay, unless the
//! user picks "Remove Golem and my data": then the data folder goes to the trash and golem's items in the
//! Secret Service keyring go. Same plan as the Mac's `remove.rs`, with zenity or kdialog for the questions.
#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

use std::path::{Path, PathBuf};
use std::process::Command;

use tauri::AppHandle;

use crate::first_run::{self, Owner, Service};
use crate::linux::{self, Cleared, Dirs, Three};

const BTN_REMOVE: &str = "Remove Golem";
const BTN_DATA: &str = "Remove Golem and my data";

/// What the link `~/.local/bin/golem` is, as far as this app can tell.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Link {
    Absent,
    /// A symlink into this app's tree: removed.
    Ours,
    /// A real file, or a link that points somewhere else (an archive install): left alone.
    Other,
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

/// Everything the removal will do, decided before anything is touched.
#[derive(Debug, PartialEq, Eq)]
pub struct Plan {
    pub daemon: Service,
    pub web: Service,
    pub link: Link,
    pub entry: bool,
    /// The app's own folders that exist.
    pub dirs: Vec<PathBuf>,
    /// The AppImage file; None when the app runs from a tar.gz or a build tree.
    pub appimage: Option<PathBuf>,
}

/// The data folder: `GOLEM_HOME` when set and not empty, else `~/.golem`.
pub fn data_dir(home: &Path, golem_home: Option<&str>) -> PathBuf {
    match golem_home {
        Some(h) if !h.trim().is_empty() => PathBuf::from(h),
        _ => home.join(".golem"),
    }
}

/// The app's own folders: its data (with the copy of the tree) and its cache.
pub fn app_dirs(dirs: &Dirs) -> Vec<PathBuf> {
    vec![dirs.app_data(), dirs.app_cache()]
}

pub fn plan(
    dirs: &Dirs,
    units: &Path,
    jobs: (&str, &str),
    trees: &[PathBuf],
    appimage: Option<PathBuf>,
) -> Plan {
    let (daemon_unit, web_unit) = jobs;
    Plan {
        daemon: first_run::service_state(units, daemon_unit, trees),
        web: first_run::service_state(units, web_unit, trees),
        link: link_state(&crate::cli_link::link_path(&dirs.home), trees),
        entry: linux::entry_is_ours(dirs),
        dirs: app_dirs(dirs).into_iter().filter(|d| d.exists()).collect(),
        appimage: appimage.filter(|a| a.is_file()),
    }
}

impl Plan {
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
        if self.entry {
            goes.push("the Golem entry in your applications menu");
        }
        goes.push("the app's own data");
        goes.push(if self.appimage.is_some() {
            "the app file (moved to the trash)"
        } else {
            "the app (not an AppImage here, so the files stay where you put them)"
        });
        let mut text = format!("Remove Golem removes: {}.", goes.join(", "));
        text.push_str(
            "\n\nIt keeps your chats and settings in ~/.golem, and the keys golem saved in your keyring.",
        );
        text.push_str(
            "\n\nRemove Golem and my data does the same, and also moves ~/.golem to the trash and deletes the keys golem saved.",
        );
        text.push_str("\n\nNeither touches Ollama and its models, or Claude Code's ~/.claude.");
        for owner in self.others() {
            text.push_str(&format!("\n\nNot touched: {}", owner.describe()));
        }
        if !self.others().is_empty() {
            text.push_str(
                "\n\nAnother install on this computer uses the same ~/.golem. Removing your data takes its chats too.",
            );
        }
        if self.link == Link::Other {
            text.push_str("\n\nNot touched: the golem command belongs to another install.");
        }
        text
    }
}

/// The second question, before anything of the data is touched.
pub fn data_warning(dir: &Path) -> String {
    format!(
        "This deletes your chats, settings and saved keys. It cannot be undone from golem.\n\nThe folder {} goes to the trash, so you can still take it back from there. The saved keys in your keyring are deleted for good.",
        dir.display()
    )
}

/// A name for the data folder next to the home folder that nothing else has: `Golem data`, `Golem data 2`, ...
pub fn kept_name(taken: impl Fn(&str) -> bool) -> String {
    let first = "Golem data".to_string();
    if !taken(&first) {
        return first;
    }
    (2..)
        .map(|n| format!("Golem data {n}"))
        .find(|c| !taken(c))
        .expect("an endless range")
}

/// Moves a file or folder to the trash with `gio trash`. Without gio the data folder is renamed to a visible
/// `Golem data` in the home folder, so nothing is lost and the person can delete it.
fn trash(path: &Path, home: &Path) -> Result<(), String> {
    let gio = Command::new("gio").arg("trash").arg(path).output();
    if gio.is_ok_and(|o| o.status.success()) {
        return Ok(());
    }
    let name = kept_name(|n| home.join(n).exists());
    std::fs::rename(path, home.join(&name))
        .map_err(|e| format!("cannot move {} out of the way: {e}", path.display()))
}

/// Moves the data folder away and deletes the keyring items. A missing folder is fine.
fn remove_data(dir: &Path, home: &Path) -> Result<Cleared, String> {
    if dir.exists() {
        trash(dir, home)?;
    }
    Ok(linux::clear_secrets())
}

/// "Remove Golem…": confirm, undo what the app did, trash the app, quit. Runs on its own thread.
pub fn run(app: &AppHandle) {
    let dirs = Dirs::current();
    let trees = first_run::tree_paths(&crate::tree(app));
    let appimage = linux::in_appimage().then(linux::exec_path);
    let plan = plan(
        &dirs,
        &first_run::agents_dir(),
        first_run::job_files(),
        &trees,
        appimage,
    );
    let Some(pick) = linux::pick("Remove Golem?", &plan.describe(), BTN_REMOVE, BTN_DATA) else {
        return first_run::notify(
            "Remove Golem needs zenity or kdialog to ask you first. Install one, or remove Golem by hand: see the install guide.",
        );
    };
    if pick == Three::Cancel {
        return;
    }
    let with_data = pick == Three::Second;
    let data = data_dir(&dirs.home, std::env::var("GOLEM_HOME").ok().as_deref());
    if with_data && !linux::confirm("Delete your data?", &data_warning(&data), "Delete my data") {
        return;
    }
    crate::stop_children(app);
    // A unit left behind would point at a program that is gone, so any failure here stops the removal.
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
        if let Err(e) = crate::cli_link::uninstall(&dirs.home) {
            return first_run::notify(&format!("Golem was not removed. {e}"));
        }
    }
    if let Err(e) = linux::remove_entry(&dirs) {
        return first_run::notify(&format!("Golem was not removed. {e}"));
    }
    let mut after = Vec::new();
    if with_data {
        match remove_data(&data, &dirs.home) {
            Ok(Cleared::Done) => {}
            Ok(Cleared::NoTool) => after.push(
                "The keys golem saved are still in your keyring (secret-tool is not installed). Delete the items named golem in Passwords and Keys.".to_string(),
            ),
            Ok(Cleared::Failed(e)) => after.push(format!("The keys golem saved could not be deleted: {e}")),
            Err(e) => {
                return first_run::notify(&format!(
                    "Your data was not removed: {e} Golem itself is still here."
                ))
            }
        }
    }
    if let Some(file) = &plan.appimage {
        if let Err(e) = trash(file, &dirs.home) {
            after.push(format!("The app file {} stays: {e}", file.display()));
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
        .args(app_dirs(&dirs))
        .spawn();
    if !after.is_empty() {
        first_run::notify(&after.join("\n\n"));
    }
    app.exit(0);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("golem-rmlinux-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_data_folder() {
        let home = Path::new("/home/ann");
        assert_eq!(data_dir(home, None), PathBuf::from("/home/ann/.golem"));
        assert_eq!(data_dir(home, Some(" ")), PathBuf::from("/home/ann/.golem"));
        assert_eq!(data_dir(home, Some("/x/g")), PathBuf::from("/x/g"));
    }

    #[test]
    fn names_for_kept_data() {
        assert_eq!(kept_name(|_| false), "Golem data");
        assert_eq!(kept_name(|n| n == "Golem data"), "Golem data 2");
        assert_eq!(
            kept_name(|n| n == "Golem data" || n == "Golem data 2"),
            "Golem data 3"
        );
    }

    #[cfg(unix)]
    #[test]
    fn plan_for_an_appimage_install() {
        let home = scratch("plan");
        let dirs = Dirs::new(home.clone(), None, None);
        let tree = dirs.tree_copy();
        std::fs::create_dir_all(tree.join("bin")).unwrap();
        std::fs::write(tree.join("bin/golem"), "").unwrap();
        let units = home.join(".config/systemd/user");
        std::fs::create_dir_all(&units).unwrap();
        let (daemon, web) = (first_run::DAEMON_UNIT, first_run::WEB_UNIT);
        std::fs::write(
            units.join(daemon),
            format!(
                "ExecStart=\"{}/libexec/golem-daemon/golem-daemon\" \"run\"\n",
                tree.display()
            ),
        )
        .unwrap();
        std::fs::write(
            units.join(web),
            "ExecStart=\"/home/ann/.local/opt/golem/bin/golem\"\n",
        )
        .unwrap();
        let link = crate::cli_link::link_path(&home);
        std::fs::create_dir_all(link.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(tree.join("bin/golem"), &link).unwrap();
        linux::write_entry(&dirs, Path::new("/x/Golem.AppImage")).unwrap();
        std::fs::create_dir_all(dirs.app_cache()).unwrap();
        let image = home.join("Golem.AppImage");
        std::fs::write(&image, "").unwrap();

        let p = plan(
            &dirs,
            &units,
            (daemon, web),
            std::slice::from_ref(&tree),
            Some(image.clone()),
        );
        assert_eq!(p.daemon, Service::Ours);
        assert_eq!(p.web, Service::Other(Owner::Archive));
        assert_eq!(p.link, Link::Ours);
        assert!(p.entry);
        assert_eq!(p.dirs, vec![dirs.app_data(), dirs.app_cache()]);
        assert_eq!(p.appimage, Some(image));
        let text = p.describe();
        assert!(text.contains("background service this app installed"));
        assert!(text.contains("applications menu"));
        assert!(text.contains("~/.golem"));
        assert!(text.contains("keyring"));
        assert!(text.contains("same ~/.golem"));
    }

    #[test]
    fn plan_for_a_tarball() {
        let home = scratch("tarball");
        let dirs = Dirs::new(home.clone(), None, None);
        let p = plan(
            &dirs,
            &home.join("units"),
            ("a.service", "b.service"),
            &[home.join("Golem/lib/Golem/golem")],
            None,
        );
        assert_eq!(p.daemon, Service::Absent);
        assert_eq!(p.link, Link::Absent);
        assert!(!p.entry);
        assert!(p.dirs.is_empty());
        let t = p.describe();
        assert!(t.contains("Remove Golem and my data"));
        assert!(t.contains("Ollama"));
        assert!(!t.contains("same ~/.golem"));
        assert!(data_warning(Path::new("/home/ann/.golem")).contains("/home/ann/.golem"));
    }

    #[cfg(unix)]
    #[test]
    fn link_ownership() {
        let dir = scratch("link");
        let tree = dir.join("tree");
        std::fs::create_dir_all(tree.join("bin")).unwrap();
        std::fs::write(tree.join("bin/golem"), "").unwrap();
        let trees = vec![tree.clone()];
        let link = dir.join("link");
        assert_eq!(link_state(&link, &trees), Link::Absent);
        std::os::unix::fs::symlink(tree.join("bin/golem"), &link).unwrap();
        assert_eq!(link_state(&link, &trees), Link::Ours);
        std::fs::remove_file(&link).unwrap();
        std::os::unix::fs::symlink("/opt/other/bin/golem", &link).unwrap();
        assert_eq!(link_state(&link, &trees), Link::Other);
        std::fs::remove_file(&link).unwrap();
        std::fs::write(&link, "").unwrap();
        assert_eq!(link_state(&link, &trees), Link::Other);
    }
}
