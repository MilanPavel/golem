import AVFoundation
import SwiftUI
import UIKit
import os

private let log = Logger(subsystem: "dev.golem.app", category: "scanner")

/// Why the camera is not showing.
enum ScannerProblem: Equatable {
    case denied
    case unavailable
    case failed(String)

    var text: String {
        switch self {
        case .denied: "Camera access is off for golem."
        case .unavailable: "The camera is not available right now."
        case .failed(let error): "The camera could not start: \(error)"
        }
    }
}

/// The camera scanner for the pairing QR code, on AVFoundation alone (VisionKit's scanner left
/// the whole phone's camera stuck, B.124). It calls `onLink` once for a `golem://` code. It scans
/// only while the view is on screen and the app is active.
struct ScannerView: View {
    let onLink: (String) -> Void
    @Environment(\.scenePhase) private var scenePhase
    @State private var problem: ScannerProblem?

    var body: some View {
        if AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) != nil {
            ZStack {
                ScannerRepresentable(active: scenePhase == .active, onLink: onLink, problem: $problem)
                if let problem {
                    Placeholder(text: problem.text, showsSettings: problem == .denied)
                }
            }
        } else {
            Placeholder(text: "This device has no camera to scan with.")
        }
    }
}

private struct Placeholder: View {
    let text: String
    var showsSettings = false

    var body: some View {
        ZStack {
            Color.black
            VStack(spacing: 12) {
                Text(text)
                    .foregroundStyle(.white)
                    .multilineTextAlignment(.center)
                if showsSettings {
                    Button("Open Settings") {
                        if let url = URL(string: UIApplication.openSettingsURLString) {
                            UIApplication.shared.open(url)
                        }
                    }
                    .buttonStyle(.bordered)
                    .tint(.white)
                    .accessibilityIdentifier("pair.openSettings")
                }
            }
            .padding()
        }
    }
}

private struct ScannerRepresentable: UIViewControllerRepresentable {
    let active: Bool
    let onLink: (String) -> Void
    @Binding var problem: ScannerProblem?

    func makeUIViewController(context: Context) -> CameraViewController {
        CameraViewController()
    }

    func updateUIViewController(_ controller: CameraViewController, context: Context) {
        controller.onLink = onLink
        controller.onProblem = { problem = $0 }
        controller.setSceneActive(active)
    }

    static func dismantleUIViewController(_ controller: CameraViewController, coordinator: ()) {
        controller.shutDown()
    }
}

/// The capture session and the queue every call on it goes through. `AVCaptureSession` is not
/// Sendable, but it is only touched on `queue` (and its preview layer on the main thread, which
/// Apple allows), so the box is `@unchecked Sendable`.
private final class SessionBox: @unchecked Sendable {
    let session = AVCaptureSession()
    let queue = DispatchQueue(label: "dev.golem.app.scanner.session")
    private let lock = NSLock()
    private var _wanted = false
    /// Queue-only: the session was set up.
    var configured = false

    /// Set on the main thread, re-read on the queue before `startRunning`, so a late start
    /// cannot run after a stop.
    var wanted: Bool {
        get { lock.lock(); defer { lock.unlock() }; return _wanted }
        set { lock.lock(); defer { lock.unlock() }; _wanted = newValue }
    }
}

/// Holds notification tokens and removes them when it goes away.
private final class Observers: @unchecked Sendable {
    private var tokens: [NSObjectProtocol] = []
    func add(_ token: NSObjectProtocol) { tokens.append(token) }
    deinit { tokens.forEach { NotificationCenter.default.removeObserver($0) } }
}

@MainActor
final class CameraViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var onLink: (String) -> Void = { _ in }
    var onProblem: (ScannerProblem?) -> Void = { _ in }

    private let box = SessionBox()
    private let observers = Observers()
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var visible = false
    private var sceneActive = true
    private var handled = false
    private var closed = false
    private var denied = false
    private var askingAccess = false
    private var retriedAfterError = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        let layer = AVCaptureVideoPreviewLayer(session: box.session)
        layer.videoGravity = .resizeAspectFill
        view.layer.addSublayer(layer)
        previewLayer = layer
        observe()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        visible = true
        refresh()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        visible = false
        refresh()
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        visible = false
        refresh()
    }

    deinit {
        // Stop for sure before the session goes away.
        let box = box
        box.wanted = false
        box.queue.sync {
            if box.session.isRunning { box.session.stopRunning() }
        }
    }

    func setSceneActive(_ active: Bool) {
        guard sceneActive != active else { return }
        sceneActive = active
        refresh()
    }

    func shutDown() {
        closed = true
        refresh()
    }

    private var shouldRun: Bool { visible && sceneActive && !handled && !closed && !denied }

    /// The one place that decides to start or stop.
    private func refresh() {
        if shouldRun {
            start()
        } else {
            stop()
        }
    }

    private func start() {
        guard !box.wanted, !askingAccess else { return }
        log.info("start requested")
        var status = AVCaptureDevice.authorizationStatus(for: .video)
        log.info("access status \(status.rawValue)")
        if status == .notDetermined {
            askingAccess = true
            Task { @MainActor [weak self] in
                _ = await AVCaptureDevice.requestAccess(for: .video)
                guard let self else { return }
                self.askingAccess = false
                status = AVCaptureDevice.authorizationStatus(for: .video)
                log.info("access status after asking \(status.rawValue)")
                self.refresh()
            }
            return
        }
        if status == .denied || status == .restricted {
            denied = true
            log.error("camera access denied")
            onProblem(.denied)
            return
        }
        box.wanted = true
        let box = box
        box.queue.async { [weak self] in
            guard box.wanted else { return }
            if !box.configured {
                box.configured = true
                if let error = Self.configure(box.session, delegate: self) {
                    log.error("configure failed: \(error, privacy: .public)")
                    Task { @MainActor in self?.onProblem(.failed(error)) }
                    return
                }
            }
            guard box.wanted, !box.session.isRunning, !box.session.outputs.isEmpty else { return }
            box.session.startRunning()
            log.info("started")
            Task { @MainActor in
                // A stop may have come in meanwhile; the next refresh settles it.
                if box.wanted { self?.onProblem(nil) }
            }
        }
    }

    private func stop() {
        guard box.wanted else { return }
        box.wanted = false
        let box = box
        box.queue.async {
            guard box.session.isRunning else { return }
            box.session.stopRunning()
            log.info("stopped")
        }
    }

    /// Runs on the session queue. Returns an error text, or nil when set up.
    private nonisolated static func configure(_ session: AVCaptureSession, delegate: CameraViewController?) -> String? {
        session.beginConfiguration()
        defer { session.commitConfiguration() }
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) else {
            return "no back camera"
        }
        let input: AVCaptureDeviceInput
        do { input = try AVCaptureDeviceInput(device: device) } catch { return error.localizedDescription }
        guard session.canAddInput(input) else { return "cannot add the camera input" }
        session.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else { return "cannot add the code output" }
        session.addOutput(output)
        output.setMetadataObjectsDelegate(delegate, queue: .main)
        guard output.availableMetadataObjectTypes.contains(.qr) else { return "this camera cannot read QR codes" }
        output.metadataObjectTypes = [.qr]
        return nil
    }

    nonisolated func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput metadataObjects: [AVMetadataObject], from connection: AVCaptureConnection) {
        let texts = metadataObjects.compactMap { ($0 as? AVMetadataMachineReadableCodeObject)?.stringValue }
        MainActor.assumeIsolated {
            guard !handled else { return }
            if let text = texts.first(where: { $0.lowercased().hasPrefix("golem://") }) {
                handled = true
                refresh()
                onLink(text)
            }
        }
    }

    private func observe() {
        let center = NotificationCenter.default
        let session = box.session
        observers.add(center.addObserver(forName: AVCaptureSession.wasInterruptedNotification, object: session, queue: .main) { [weak self] note in
            let reason = (note.userInfo?[AVCaptureSessionInterruptionReasonKey] as? Int) ?? -1
            MainActor.assumeIsolated {
                log.error("interrupted, reason \(reason)")
                self?.onProblem(.unavailable)
            }
        })
        observers.add(center.addObserver(forName: AVCaptureSession.interruptionEndedNotification, object: session, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                log.info("interruption ended")
                self?.onProblem(nil)
            }
        })
        observers.add(center.addObserver(forName: AVCaptureSession.runtimeErrorNotification, object: session, queue: .main) { [weak self] note in
            let error = (note.userInfo?[AVCaptureSessionErrorKey] as? NSError)?.localizedDescription ?? "unknown"
            MainActor.assumeIsolated {
                guard let self else { return }
                log.error("runtime error: \(error, privacy: .public)")
                self.onProblem(.unavailable)
                guard !self.retriedAfterError, self.box.wanted else { return }
                self.retriedAfterError = true
                self.box.wanted = false
                self.refresh()
            }
        })
    }
}
