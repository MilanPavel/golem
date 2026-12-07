//! The `golem` command: a symlink `~/.local/bin/golem` to the tree's `bin/golem`. Never `/usr/local/bin`.

use std::path::{Path, PathBuf};

/// `~/.local/bin/golem`.
pub fn link_path(home: &Path) -> PathBuf {
    home.join(".local/bin/golem")
}

/// What `install` did, for the message the user reads.
#[derive(Debug, PartialEq, Eq)]
pub struct Installed {
    pub link: PathBuf,
    pub on_path: bool,
}

impl Installed {
    pub fn message(&self) -> String {
        let link = self.link.display();
        let rc = if cfg!(target_os = "macos") {
            ".zshrc"
        } else {
            ".profile"
        };
        if self.on_path {
            format!("The golem command is installed at {link}.")
        } else {
            format!(
                "The golem command is installed at {link}, but ~/.local/bin is not on your PATH. \
                 Add it with: echo 'export PATH=\"$HOME/.local/bin:$PATH\"' >> ~/{rc}"
            )
        }
    }
}

/// True when `dir` is one of the entries of a PATH string.
pub fn dir_on_path(dir: &Path, path_var: &str) -> bool {
    std::env::split_paths(path_var).any(|entry| entry == dir)
}

/// PATH as the user's login shell sees it. The app's own PATH is the minimal one macOS gives apps.
fn login_path() -> String {
    let fallback = if cfg!(target_os = "macos") {
        "/bin/zsh"
    } else {
        "/bin/sh"
    };
    let shell = std::env::var("SHELL").unwrap_or_else(|_| fallback.into());
    std::process::Command::new(shell)
        .args(["-lc", "printf %s \"$PATH\""])
        .output()
        .ok()
        .and_then(|out| String::from_utf8(out.stdout).ok())
        .unwrap_or_default()
}

/// Links `~/.local/bin/golem` to `<tree>/bin/golem`. A symlink that exists is replaced; a real file is not.
pub fn install(home: &Path, tree: &Path) -> Result<Installed, String> {
    install_with(home, tree, &login_path())
}

pub fn install_with(home: &Path, tree: &Path, path_var: &str) -> Result<Installed, String> {
    let link = link_path(home);
    let target = tree.join("bin/golem");
    if !target.exists() {
        return Err(format!("{} does not exist", target.display()));
    }
    let dir = link.parent().expect("has a parent");
    std::fs::create_dir_all(dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    match std::fs::symlink_metadata(&link) {
        Ok(meta) if meta.file_type().is_symlink() => std::fs::remove_file(&link)
            .map_err(|e| format!("cannot replace {}: {e}", link.display()))?,
        Ok(_) => {
            return Err(format!(
                "{} exists and is not a link; left alone",
                link.display()
            ))
        }
        Err(_) => {}
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(&target, &link)
        .map_err(|e| format!("cannot link {}: {e}", link.display()))?;
    Ok(Installed {
        on_path: dir_on_path(dir, path_var),
        link,
    })
}

/// Removes the link, when it is a link. Returns whether there was one.
pub fn uninstall(home: &Path) -> Result<bool, String> {
    let link = link_path(home);
    match std::fs::symlink_metadata(&link) {
        Ok(meta) if meta.file_type().is_symlink() => std::fs::remove_file(&link)
            .map(|_| true)
            .map_err(|e| format!("cannot remove {}: {e}", link.display())),
        Ok(_) => Err(format!("{} is not a link; left alone", link.display())),
        Err(_) => Ok(false),
    }
}

/// True when the link exists.
pub fn is_installed(home: &Path) -> bool {
    std::fs::symlink_metadata(link_path(home)).is_ok_and(|m| m.file_type().is_symlink())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("golem-cli-link-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("tree/bin")).unwrap();
        std::fs::write(dir.join("tree/bin/golem"), "#!/bin/sh\n").unwrap();
        std::fs::create_dir_all(dir.join("home")).unwrap();
        dir
    }

    #[test]
    fn links_and_unlinks() {
        let dir = scratch("link");
        let (home, tree) = (dir.join("home"), dir.join("tree"));
        let done = install_with(&home, &tree, "/usr/bin").unwrap();
        assert!(!done.on_path);
        assert!(done.message().contains("not on your PATH"));
        assert_eq!(
            std::fs::read_link(&done.link).unwrap(),
            tree.join("bin/golem")
        );
        assert!(is_installed(&home));
        assert!(uninstall(&home).unwrap());
        assert!(!is_installed(&home));
        assert!(!uninstall(&home).unwrap());
    }

    #[test]
    fn reports_a_path_that_has_the_folder() {
        let dir = scratch("path");
        let (home, tree) = (dir.join("home"), dir.join("tree"));
        let path = format!("/usr/bin:{}", home.join(".local/bin").display());
        assert!(install_with(&home, &tree, &path).unwrap().on_path);
    }

    #[test]
    fn replaces_a_link_but_not_a_file() {
        let dir = scratch("replace");
        let (home, tree) = (dir.join("home"), dir.join("tree"));
        std::fs::create_dir_all(home.join(".local/bin")).unwrap();
        std::os::unix::fs::symlink("/nowhere", link_path(&home)).unwrap();
        install_with(&home, &tree, "").unwrap();
        assert_eq!(
            std::fs::read_link(link_path(&home)).unwrap(),
            tree.join("bin/golem")
        );
        std::fs::remove_file(link_path(&home)).unwrap();
        std::fs::write(link_path(&home), "mine").unwrap();
        assert!(install_with(&home, &tree, "").is_err());
        assert!(uninstall(&home).is_err());
        assert_eq!(std::fs::read_to_string(link_path(&home)).unwrap(), "mine");
    }

    #[test]
    fn needs_a_tree() {
        let dir = scratch("tree");
        assert!(install_with(&dir.join("home"), &dir.join("nope"), "").is_err());
    }
}
