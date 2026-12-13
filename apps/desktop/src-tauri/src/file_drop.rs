//! A file dropped on the golem window. Tauri takes the drop before the page sees it (`dragDropEnabled`), so the
//! page never gets a `File`; it gets real paths here, as a `golem-app-drop` event on `window`. The page sends each
//! path to the daemon with `file.add_path`. No Tauri command or capability is open to the remote page: this is
//! one script the app runs in it, with data only.

use std::path::PathBuf;

use tauri::{DragDropEvent, WebviewEvent, WebviewWindow};

/// The script for a drag event, or None for one the page does not need (the cursor moving over the window).
pub fn script(event: &DragDropEvent) -> Option<String> {
    let detail = match event {
        DragDropEvent::Enter { paths, .. } => {
            serde_json::json!({ "phase": "enter", "count": paths.len() })
        }
        DragDropEvent::Drop { paths, .. } => {
            serde_json::json!({ "phase": "drop", "paths": strings(paths) })
        }
        DragDropEvent::Leave => serde_json::json!({ "phase": "leave" }),
        _ => return None,
    };
    Some(format!(
        "window.dispatchEvent(new CustomEvent('golem-app-drop', {{ detail: {detail} }}));"
    ))
}

fn strings(paths: &[PathBuf]) -> Vec<String> {
    paths
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect()
}

/// Passes the window's drag events on to its page.
pub fn watch(window: &WebviewWindow) {
    let target = window.clone();
    window.on_webview_event(move |event| {
        let WebviewEvent::DragDrop(drag) = event else {
            return;
        };
        if let Some(js) = script(drag) {
            let _ = target.eval(js);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::PhysicalPosition;

    fn at() -> PhysicalPosition<f64> {
        PhysicalPosition::new(1.0, 2.0)
    }

    #[test]
    fn a_drop_carries_its_paths_as_json() {
        let js = script(&DragDropEvent::Drop {
            paths: vec![PathBuf::from("/Users/a/it's \"x\".png")],
            position: at(),
        })
        .unwrap();
        assert!(js.starts_with("window.dispatchEvent(new CustomEvent('golem-app-drop'"));
        assert!(
            js.contains(r#""paths":["/Users/a/it's \"x\".png"]"#),
            "{js}"
        );
        assert!(js.contains(r#""phase":"drop""#));
    }

    #[test]
    fn entering_and_leaving_say_so() {
        let enter = script(&DragDropEvent::Enter {
            paths: vec![PathBuf::from("/a"), PathBuf::from("/b")],
            position: at(),
        })
        .unwrap();
        assert!(
            enter.contains(r#""phase":"enter""#)
                && enter.contains(r#""count":2"#)
                && !enter.contains("/a")
        );
        assert!(script(&DragDropEvent::Leave)
            .unwrap()
            .contains(r#""phase":"leave""#));
    }

    #[test]
    fn moving_over_the_window_is_not_passed_on() {
        assert!(script(&DragDropEvent::Over { position: at() }).is_none());
    }
}
