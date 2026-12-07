//! "Add key…": the page asks for a provider's API key by navigating to `golem-app://add-key?provider=<id>`.
//! The window's `on_navigation` stops that address and hands it here, so no Tauri command is open to the
//! remote page. The key is typed into a native dialog (never the page), then goes to the bundled
//! `golem auth set <provider>` on stdin: not in argv, not in the environment, not in a log.

// The Mac's osascript helpers are built and tested on every system but only run on a Mac.
#![cfg_attr(target_os = "linux", allow(dead_code))]

use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Url};

/// The hosted providers a key can be added for, with the name the dialog shows. Same ids as the page's list.
const PROVIDERS: [(&str, &str); 6] = [
    ("anthropic", "Anthropic"),
    ("openai", "OpenAI"),
    ("google", "Google"),
    ("deepseek", "DeepSeek"),
    ("xai", "xAI"),
    ("moonshot", "Moonshot"),
];

/// The address scheme the page navigates to, and its one host.
const SCHEME: &str = "golem-app";
const HOST: &str = "add-key";

/// One dialog at a time.
static BUSY: AtomicBool = AtomicBool::new(false);

/// The provider id, when it is a known one made of letters, digits, dash and underscore. Anything else is None.
pub fn valid_provider(id: &str) -> Option<&'static str> {
    let plain = !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !plain {
        return None;
    }
    PROVIDERS
        .iter()
        .find(|(known, _)| *known == id)
        .map(|(known, _)| *known)
}

/// The dialog's name for a provider.
fn display_name(id: &str) -> &'static str {
    PROVIDERS
        .iter()
        .find(|(known, _)| *known == id)
        .map_or("API", |(_, name)| name)
}

/// The provider a `golem-app://add-key?provider=<id>` address asks for. None for any other address.
pub fn request(url: &Url) -> Option<&'static str> {
    if url.scheme() != SCHEME || url.host_str() != Some(HOST) {
        return None;
    }
    let (_, id) = url.query_pairs().find(|(name, _)| name == "provider")?;
    valid_provider(&id)
}

/// `-e <line>` for each script line, then the texts the script reads as argv.
fn osascript_args(script: &[&str], texts: &[String]) -> Vec<String> {
    script
        .iter()
        .flat_map(|line| ["-e".to_string(), (*line).to_string()])
        .chain(texts.iter().cloned())
        .collect()
}

/// The arguments of `osascript` for a dialog with a hidden answer. The texts travel as argv, never inside the script.
pub fn dialog_args(provider: &str) -> Vec<String> {
    let name = display_name(provider);
    osascript_args(
        &[
            "on run argv",
            "set answer to display dialog (item 1 of argv) with title (item 2 of argv) default answer \"\" with hidden answer buttons {\"Cancel\", \"Save\"} default button \"Save\"",
            "return text returned of answer",
            "end run",
        ],
        &[
            format!("Paste your {name} API key. It stays in the Keychain on your computer."),
            format!("Add your {name} key"),
        ],
    )
}

/// The arguments of `osascript` for a message the person must read.
pub fn alert_args(title: &str, message: &str) -> Vec<String> {
    osascript_args(
        &[
            "on run argv",
            "display alert (item 1 of argv) message (item 2 of argv) as critical",
            "end run",
        ],
        &[title.to_string(), message.to_string()],
    )
}

/// `<tree>/bin/golem auth set <provider>`, with stdin and output piped. The key is not part of it.
pub fn auth_set_command(tree: &Path, provider: &str) -> Command {
    let mut command = Command::new(tree.join("bin/golem"));
    command
        .args(["auth", "set", provider])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command
}

/// What the dialog gave back.
#[derive(Debug, PartialEq, Eq)]
enum Answer {
    Key(String),
    Cancelled,
    Failed(String),
}

/// True when this computer can take a key in a native dialog: always on a Mac, on Linux when zenity or kdialog is
/// installed. The page shows "Add key…" only then (`addKey` in the bridge).
pub fn available() -> bool {
    cfg!(target_os = "macos") || (cfg!(target_os = "linux") && crate::linux::tool().is_some())
}

#[cfg(target_os = "linux")]
fn ask(provider: &str) -> Answer {
    let name = display_name(provider);
    match crate::linux::ask_secret(
        &format!("Add your {name} key"),
        &format!("Paste your {name} API key. It stays in your system keyring, on this computer."),
    ) {
        Ok(Some(key)) => Answer::Key(key),
        Ok(None) => Answer::Cancelled,
        Err(e) => Answer::Failed(e),
    }
}

/// A message the person must read.
fn alert(title: &str, message: &str) {
    #[cfg(target_os = "linux")]
    crate::linux::tell(title, message);
    #[cfg(not(target_os = "linux"))]
    let _ = Command::new("osascript")
        .args(alert_args(title, message))
        .output();
}

#[cfg(not(target_os = "linux"))]
fn ask(provider: &str) -> Answer {
    let out = match Command::new("osascript")
        .args(dialog_args(provider))
        .output()
    {
        Ok(out) => out,
        Err(e) => return Answer::Failed(format!("cannot show the dialog: {e}")),
    };
    parse_dialog(
        out.status.success(),
        &String::from_utf8_lossy(&out.stdout),
        &String::from_utf8_lossy(&out.stderr),
    )
}

/// osascript prints the answer and a newline; "User canceled." (error -128) is a Cancel.
fn parse_dialog(ok: bool, stdout: &str, stderr: &str) -> Answer {
    if ok {
        let key = stdout.trim();
        return if key.is_empty() {
            Answer::Cancelled
        } else {
            Answer::Key(key.to_string())
        };
    }
    if stderr.contains("-128") || stderr.contains("User canceled") {
        Answer::Cancelled
    } else {
        Answer::Failed("the key dialog failed".to_string())
    }
}

/// The text without the key, in case a tool echoed it.
fn scrub(text: &str, key: &str) -> String {
    if key.is_empty() {
        text.to_string()
    } else {
        text.replace(key, "…")
    }
}

/// Runs `golem auth set`, with the key on stdin. Ok is the CLI's own line; Err is what it said, without the key.
fn save(tree: &Path, provider: &str, key: &str) -> Result<String, String> {
    let mut child = auth_set_command(tree, provider)
        .spawn()
        .map_err(|e| format!("cannot run golem: {e}"))?;
    let mut stdin = child.stdin.take().expect("piped");
    stdin
        .write_all(key.as_bytes())
        .and_then(|()| stdin.write_all(b"\n"))
        .map_err(|e| format!("cannot give golem the key: {e}"))?;
    drop(stdin);
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    let said = |bytes: &[u8]| scrub(String::from_utf8_lossy(bytes).trim(), key);
    if out.status.success() {
        Ok(said(&out.stdout))
    } else {
        let text = said(&out.stderr);
        Err(if text.is_empty() {
            "golem could not save the key".to_string()
        } else {
            text
        })
    }
}

/// Asks for the key in a native dialog and saves it, on its own thread. A second request while one runs is dropped.
/// The page notices a saved key by itself; only a failure is shown, in a native alert.
pub fn start(app: &AppHandle, provider: &'static str) {
    if BUSY.swap(true, Ordering::SeqCst) {
        return;
    }
    let tree = crate::tree(app);
    std::thread::spawn(move || {
        let failure = match ask(provider) {
            Answer::Key(key) => save(&tree, provider, &key).err(),
            Answer::Failed(message) => Some(message),
            Answer::Cancelled => None,
        };
        if let Some(message) = failure {
            let title = format!("Could not save your {} key", display_name(provider));
            alert(&title, &message);
        }
        BUSY.store(false, Ordering::SeqCst);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    #[test]
    fn only_known_plain_providers() {
        assert_eq!(valid_provider("anthropic"), Some("anthropic"));
        assert_eq!(valid_provider("xai"), Some("xai"));
        for bad in [
            "",
            "Anthropic",
            "anthropic ",
            "anthropic;ls",
            "../x",
            "mcp/git",
            "unknown",
            "a b",
        ] {
            assert_eq!(valid_provider(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_request_address() {
        assert_eq!(
            request(&url("golem-app://add-key?provider=openai")),
            Some("openai")
        );
        assert_eq!(request(&url("golem-app://add-key?provider=evil")), None);
        assert_eq!(request(&url("golem-app://add-key")), None);
        assert_eq!(request(&url("golem-app://other?provider=openai")), None);
        assert_eq!(request(&url("https://add-key/?provider=openai")), None);
    }

    #[test]
    fn the_dialog_takes_its_texts_as_arguments() {
        let args = dialog_args("anthropic");
        assert_eq!(args[args.len() - 1], "Add your Anthropic key");
        assert!(args[args.len() - 2].contains("Anthropic"));
        let script = &args[..args.len() - 2];
        assert!(script.iter().any(|a| a.contains("hidden answer")));
        assert!(script.iter().all(|a| !a.contains("Anthropic")));
        assert_eq!(script.iter().filter(|a| *a == "-e").count(), 4);
    }

    #[test]
    fn the_alert_keeps_the_message_out_of_the_script() {
        let args = alert_args("Title", "say \"hi\" & quit");
        assert_eq!(&args[args.len() - 2..], ["Title", "say \"hi\" & quit"]);
        assert!(args[..args.len() - 2].iter().all(|a| !a.contains("hi")));
    }

    #[test]
    fn the_command_has_no_key_and_pipes_stdin() {
        let command = auth_set_command(Path::new("/app/golem"), "anthropic");
        assert_eq!(command.get_program(), "/app/golem/bin/golem");
        let args: Vec<_> = command.get_args().collect();
        assert_eq!(args, ["auth", "set", "anthropic"]);
        assert_eq!(command.get_envs().count(), 0);
    }

    #[test]
    fn the_answers() {
        assert_eq!(parse_dialog(true, "sk-1\n", ""), Answer::Key("sk-1".into()));
        assert_eq!(parse_dialog(true, "\n", ""), Answer::Cancelled);
        assert_eq!(
            parse_dialog(false, "", "execution error: User canceled. (-128)"),
            Answer::Cancelled
        );
        assert!(matches!(parse_dialog(false, "", "boom"), Answer::Failed(_)));
    }

    #[test]
    fn the_key_never_shows_in_a_message() {
        assert_eq!(scrub("bad key sk-1 here", "sk-1"), "bad key … here");
        assert_eq!(scrub("plain", ""), "plain");
    }

    #[cfg(unix)]
    #[test]
    fn the_key_goes_to_stdin() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("golem-add-key-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("bin")).unwrap();
        let seen = dir.join("seen");
        let script = dir.join("bin/golem");
        // A stand-in golem: records its arguments and what it read on stdin.
        std::fs::write(
            &script,
            format!(
                "#!/bin/sh\necho \"$@\" > {0}.args\ncat > {0}.stdin\necho saved\n",
                seen.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(save(&dir, "openai", "sk-secret").unwrap(), "saved");
        assert_eq!(
            std::fs::read_to_string(dir.join("seen.stdin")).unwrap(),
            "sk-secret\n"
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("seen.args"))
                .unwrap()
                .trim(),
            "auth set openai"
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
