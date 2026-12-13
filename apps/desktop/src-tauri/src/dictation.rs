//! Dictation: speaking a message into the composer, on this Mac. The page asks by navigating to
//! `golem-app://dictation?action=start` (or `stop`); the window's `on_navigation` stops that address and hands it
//! here, so no Tauri command is open to the remote page (as for "Add key…"). The words come back as
//! `golem-app-dictation` events on `window`, data only.
//!
//! The recognition is Apple's Speech framework and stays on the device: when the language has no on-device
//! model the page is told so, and sound is never sent to a server. The microphone is read with `AVAudioEngine`.
//! Only macOS has it; elsewhere `available()` is false and the page shows no microphone button.

// The Mac's recognizer is built on every system, but only a Mac runs it.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use tauri::{AppHandle, Url};

/// The address scheme the page navigates to, and its one host (as `add_key`).
const SCHEME: &str = "golem-app";
const HOST: &str = "dictation";

/// What the page asks for.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Action {
    Start,
    Stop,
}

/// What the app tells the page.
#[derive(Debug, PartialEq, Eq, Clone)]
pub enum Event {
    /// The microphone is on and the recognizer is listening.
    Listening,
    /// The words so far: the whole of what was said since the start, not only the new words.
    Partial(String),
    /// The words, final. Listening is over.
    Final(String),
    /// Listening is over without words.
    Failed(Reason),
}

/// Why dictation did not run. The page owns the wording.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Reason {
    /// Speech recognition or the microphone is not allowed (System Settings › Privacy & Security).
    Denied,
    /// No on-device model for the language (or no microphone): sound is not sent away instead.
    Unsupported,
    /// Anything else.
    Failed,
}

impl Reason {
    fn code(self) -> &'static str {
        match self {
            Reason::Denied => "denied",
            Reason::Unsupported => "unsupported",
            Reason::Failed => "failed",
        }
    }
}

/// True where the app can dictate: macOS.
pub fn available() -> bool {
    cfg!(target_os = "macos")
}

/// The action a `golem-app://dictation?action=<start|stop>` address asks for. None for any other address.
pub fn request(url: &Url) -> Option<Action> {
    if url.scheme() != SCHEME || url.host_str() != Some(HOST) {
        return None;
    }
    let (_, value) = url.query_pairs().find(|(key, _)| key == "action")?;
    match value.as_ref() {
        "start" => Some(Action::Start),
        "stop" => Some(Action::Stop),
        _ => None,
    }
}

/// The script that raises one event on the page's `window`. The text goes in as JSON, so quotes and
/// line breaks in what was said cannot leave the string.
pub fn script(event: &Event) -> String {
    let detail = match event {
        Event::Listening => serde_json::json!({ "kind": "listening" }),
        Event::Partial(text) => serde_json::json!({ "kind": "partial", "text": text }),
        Event::Final(text) => serde_json::json!({ "kind": "final", "text": text }),
        Event::Failed(reason) => serde_json::json!({ "kind": "error", "reason": reason.code() }),
    };
    format!("window.dispatchEvent(new CustomEvent('golem-app-dictation', {{ detail: {detail} }}));")
}

/// What the Speech framework's authorization status (`SFSpeechRecognizerAuthorizationStatus`) means: 3 allows.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn speech_allowed(status: isize) -> bool {
    status == 3
}

/// Runs what the page asked for.
pub fn run(app: &AppHandle, action: Action) {
    #[cfg(target_os = "macos")]
    match action {
        Action::Start => mac::start(app),
        Action::Stop => mac::stop(app),
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, action);
}

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, CStr};
    use std::ptr;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::Mutex;
    use std::time::Duration;

    use block2::RcBlock;
    use objc2::rc::{Allocated, Retained};
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send};
    use objc2_foundation::NSString;
    use tauri::{AppHandle, Manager};

    use super::{script, speech_allowed, Event, Reason};

    #[link(name = "Speech", kind = "framework")]
    extern "C" {}
    #[link(name = "AVFoundation", kind = "framework")]
    extern "C" {}

    /// How long after "stop" the recognizer may take to give its last words before what was heard is used.
    const LAST_WORDS: Duration = Duration::from_secs(4);

    /// One run of the microphone and the recognizer.
    struct Session {
        id: u64,
        /// Kept for the whole task: a recognizer released while its task runs can end the task silently.
        _recognizer: Retained<AnyObject>,
        engine: Retained<AnyObject>,
        request: Retained<AnyObject>,
        task: Option<Retained<AnyObject>>,
        last: String,
        stopping: bool,
    }

    // SAFETY: the Speech and AVFoundation objects used here may be messaged from any thread, and the
    // session is only reached through the SESSION lock.
    unsafe impl Send for Session {}

    static SESSION: Mutex<Option<Session>> = Mutex::new(None);
    /// True from the press until the session exists (the two permission questions can take a while).
    static STARTING: AtomicBool = AtomicBool::new(false);
    static NEXT: AtomicU64 = AtomicU64::new(1);

    fn emit(app: &AppHandle, event: &Event) {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.eval(script(event));
        }
    }

    fn lock() -> std::sync::MutexGuard<'static, Option<Session>> {
        SESSION.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Asks for speech recognition, then the microphone, then listens. The system asks the person once each.
    pub fn start(app: &AppHandle) {
        if lock().is_some() || STARTING.swap(true, Ordering::SeqCst) {
            return;
        }
        let app = app.clone();
        let speech = RcBlock::new(move |status: isize| {
            if !speech_allowed(status) {
                return fail(&app, Reason::Denied);
            }
            let app = app.clone();
            let mic = RcBlock::new(move |granted: Bool| {
                if !granted.as_bool() {
                    return fail(&app, Reason::Denied);
                }
                // SAFETY: `begin` documents its own contract.
                match unsafe { begin(&app) } {
                    Ok(()) => {
                        STARTING.store(false, Ordering::SeqCst);
                        emit(&app, &Event::Listening);
                    }
                    Err(reason) => fail(&app, reason),
                }
            });
            let kind = NSString::from_str("soun");
            // SAFETY: AVCaptureDevice's class method; the block is copied by the call.
            unsafe {
                let _: () = msg_send![class!(AVCaptureDevice), requestAccessForMediaType: &*kind, completionHandler: &*mic];
            }
        });
        // SAFETY: SFSpeechRecognizer's class method; the block is copied by the call.
        unsafe {
            let _: () = msg_send![class!(SFSpeechRecognizer), requestAuthorization: &*speech];
        }
    }

    fn fail(app: &AppHandle, reason: Reason) {
        STARTING.store(false, Ordering::SeqCst);
        emit(app, &Event::Failed(reason));
    }

    /// Builds the recognizer, the microphone tap and the task, and starts them.
    ///
    /// # Safety
    /// Calls into Speech and AVFoundation with the types those methods document.
    unsafe fn begin(app: &AppHandle) -> Result<(), Reason> {
        let locale: Retained<AnyObject> = msg_send![class!(NSLocale), currentLocale];
        let alloc: Allocated<AnyObject> = msg_send![class!(SFSpeechRecognizer), alloc];
        let recognizer: Option<Retained<AnyObject>> = msg_send![alloc, initWithLocale: &*locale];
        let recognizer = recognizer.ok_or(Reason::Unsupported)?;
        let available: Bool = msg_send![&*recognizer, isAvailable];
        let on_device: Bool = msg_send![&*recognizer, supportsOnDeviceRecognition];
        // On the device or not at all: sound never goes to a server.
        if !available.as_bool() || !on_device.as_bool() {
            return Err(Reason::Unsupported);
        }
        let request: Retained<AnyObject> =
            msg_send![class!(SFSpeechAudioBufferRecognitionRequest), new];
        let _: () = msg_send![&*request, setRequiresOnDeviceRecognition: Bool::YES];
        let _: () = msg_send![&*request, setShouldReportPartialResults: Bool::YES];

        let engine: Retained<AnyObject> = msg_send![class!(AVAudioEngine), new];
        let input: Option<Retained<AnyObject>> = msg_send![&*engine, inputNode];
        let input = input.ok_or(Reason::Failed)?;
        let format: Option<Retained<AnyObject>> = msg_send![&*input, outputFormatForBus: 0usize];
        let format = format.ok_or(Reason::Failed)?;
        // No microphone gives a format with no sample rate, and installing a tap on it raises.
        let rate: f64 = msg_send![&*format, sampleRate];
        let channels: u32 = msg_send![&*format, channelCount];
        if rate <= 0.0 || channels == 0 {
            return Err(Reason::Unsupported);
        }
        let to = request.clone();
        let tap = RcBlock::new(move |buffer: *mut AnyObject, _when: *mut AnyObject| {
            // SAFETY: appendAudioPCMBuffer: may be called from the audio thread.
            unsafe {
                let _: () = msg_send![&*to, appendAudioPCMBuffer: buffer];
            }
        });
        let _: () = msg_send![&*input, installTapOnBus: 0usize, bufferSize: 1024u32, format: &*format, block: &*tap];
        let _: () = msg_send![&*engine, prepare];
        let mut error: *mut AnyObject = ptr::null_mut();
        let started: Bool =
            msg_send![&*engine, startAndReturnError: &mut error as *mut *mut AnyObject];
        if !started.as_bool() {
            let _: () = msg_send![&*input, removeTapOnBus: 0usize];
            return Err(Reason::Failed);
        }

        let id = NEXT.fetch_add(1, Ordering::SeqCst);
        let handle = app.clone();
        let handler = RcBlock::new(move |result: *mut AnyObject, error: *mut AnyObject| {
            // SAFETY: both arguments are the framework's objects, or nil.
            unsafe { on_result(&handle, id, result, error) }
        });
        let task: Retained<AnyObject> = msg_send![&*recognizer, recognitionTaskWithRequest: &*request, resultHandler: &*handler];
        *lock() = Some(Session {
            id,
            _recognizer: recognizer,
            engine,
            request,
            task: Some(task),
            last: String::new(),
            stopping: false,
        });
        Ok(())
    }

    /// One answer of the recognizer: words so far, the last words, or an error.
    ///
    /// # Safety
    /// `result` is an `SFSpeechRecognitionResult` or nil; `error` an `NSError` or nil.
    unsafe fn on_result(app: &AppHandle, id: u64, result: *mut AnyObject, error: *mut AnyObject) {
        if !result.is_null() {
            let text = transcript(result).unwrap_or_default();
            let is_final: Bool = msg_send![result, isFinal];
            let mut guard = lock();
            let Some(session) = guard.as_mut().filter(|s| s.id == id) else {
                return;
            };
            session.last = text.clone();
            if !is_final.as_bool() {
                drop(guard);
                return emit(app, &Event::Partial(text));
            }
            let done = guard.take();
            drop(guard);
            if let Some(done) = done {
                teardown(&done, false);
            }
            return emit(app, &Event::Final(text));
        }
        if error.is_null() {
            return;
        }
        // An error after "stop" is how the recognizer ends when it heard nothing more: what was heard stands.
        let mut guard = lock();
        let Some(session) = guard.as_ref().filter(|s| s.id == id) else {
            return;
        };
        let (stopping, last) = (session.stopping, session.last.clone());
        let done = guard.take();
        drop(guard);
        if let Some(done) = done {
            teardown(&done, false);
        }
        emit(
            app,
            &if stopping {
                Event::Final(last)
            } else {
                Event::Failed(Reason::Failed)
            },
        );
    }

    /// The best transcription of a result, as one string.
    unsafe fn transcript(result: *mut AnyObject) -> Option<String> {
        let best: Option<Retained<AnyObject>> = msg_send![result, bestTranscription];
        let text: Option<Retained<AnyObject>> = msg_send![&*best?, formattedString];
        let chars: *const c_char = msg_send![&*text?, UTF8String];
        (!chars.is_null()).then(|| CStr::from_ptr(chars).to_string_lossy().into_owned())
    }

    /// Stops the microphone and ends the request; `cancel` also ends the task (it is not waited for).
    fn teardown(session: &Session, cancel: bool) {
        // SAFETY: each message goes to an object this session made.
        unsafe {
            let running: Bool = msg_send![&*session.engine, isRunning];
            if running.as_bool() {
                let _: () = msg_send![&*session.engine, stop];
                let input: Option<Retained<AnyObject>> = msg_send![&*session.engine, inputNode];
                if let Some(input) = input {
                    let _: () = msg_send![&*input, removeTapOnBus: 0usize];
                }
            }
            let _: () = msg_send![&*session.request, endAudio];
            if cancel {
                if let Some(task) = &session.task {
                    let _: () = msg_send![&**task, cancel];
                }
            }
        }
    }

    /// The second press: the microphone stops now, and the recognizer gets a moment to give its last words.
    pub fn stop(app: &AppHandle) {
        let id = {
            let mut guard = lock();
            let Some(session) = guard.as_mut().filter(|s| !s.stopping) else {
                return;
            };
            session.stopping = true;
            teardown(session, false);
            session.id
        };
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(LAST_WORDS);
            let mut guard = lock();
            let Some(session) = guard.as_ref().filter(|s| s.id == id) else {
                return;
            };
            let last = session.last.clone();
            let done = guard.take();
            drop(guard);
            if let Some(done) = done {
                teardown(&done, true);
            }
            emit(&app, &Event::Final(last));
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    #[test]
    fn the_page_asks_by_address() {
        assert_eq!(
            request(&url("golem-app://dictation?action=start")),
            Some(Action::Start)
        );
        assert_eq!(
            request(&url("golem-app://dictation?action=stop")),
            Some(Action::Stop)
        );
    }

    #[test]
    fn other_addresses_are_not_dictation() {
        assert_eq!(request(&url("golem-app://dictation?action=erase")), None);
        assert_eq!(request(&url("golem-app://dictation")), None);
        assert_eq!(request(&url("golem-app://add-key?action=start")), None);
        assert_eq!(request(&url("https://dictation/?action=start")), None);
    }

    #[test]
    fn what_was_said_travels_as_json() {
        let js = script(&Event::Final("say \"hi\"\nit's me </script>".into()));
        assert!(
            js.starts_with("window.dispatchEvent(new CustomEvent('golem-app-dictation'"),
            "{js}"
        );
        assert!(js.contains(r#""kind":"final""#));
        assert!(
            js.contains(r#""text":"say \"hi\"\nit's me </script>""#),
            "{js}"
        );
        assert!(!js.contains('\n'));
    }

    #[test]
    fn the_events() {
        assert!(script(&Event::Listening).contains(r#""kind":"listening""#));
        assert!(script(&Event::Partial("so far".into()))
            .contains(r#""kind":"partial","text":"so far""#));
        assert!(
            script(&Event::Failed(Reason::Denied)).contains(r#""kind":"error","reason":"denied""#)
        );
        assert!(script(&Event::Failed(Reason::Unsupported)).contains(r#""reason":"unsupported""#));
        assert!(script(&Event::Failed(Reason::Failed)).contains(r#""reason":"failed""#));
    }

    #[test]
    fn only_status_three_allows_speech() {
        assert!(speech_allowed(3));
        assert!(!speech_allowed(0) && !speech_allowed(1) && !speech_allowed(2));
    }
}
