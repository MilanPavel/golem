import AVFoundation
import SwiftUI
import UIKit
import VisionKit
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

/// The camera scanner for the pairing QR code: VisionKit's `DataScannerViewController`, which
/// SwiftUI cannot make by itself. It calls `onLink` once for a `golem://` code. It scans only
/// while the app is active and the view is on screen.
struct ScannerView: View {
    let onLink: (String) -> Void
    @Environment(\.scenePhase) private var scenePhase
    @State private var problem: ScannerProblem?

    var body: some View {
        if DataScannerViewController.isSupported {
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

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])],
            qualityLevel: .balanced,
            recognizesMultipleItems: false,
            isHighFrameRateTrackingEnabled: false,
            isPinchToZoomEnabled: true,
            isGuidanceEnabled: false,
            isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {
        let coordinator = context.coordinator
        coordinator.onLink = onLink
        coordinator.setProblem = { problem = $0 }
        coordinator.sync(scanner, active: active)
    }

    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) {
        coordinator.shutDown(scanner)
    }

    func makeCoordinator() -> Coordinator { Coordinator(onLink: onLink) }

    /// The one owner of this scanner's start and stop.
    @MainActor
    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        var onLink: (String) -> Void
        var setProblem: (ScannerProblem?) -> Void = { _ in }
        private var startTask: Task<Void, Never>?
        private var startToken: UUID?
        private var handled = false
        private var closed = false
        /// A start failed for this stretch of being active; do not retry until the app comes back.
        private var blocked = false

        init(onLink: @escaping (String) -> Void) { self.onLink = onLink }

        func sync(_ scanner: DataScannerViewController, active: Bool) {
            guard !closed else { return }
            if active {
                guard !handled, !blocked, startTask == nil, !scanner.isScanning else { return }
                start(scanner)
            } else {
                blocked = false
                stop(scanner)
            }
        }

        func shutDown(_ scanner: DataScannerViewController) {
            closed = true
            stop(scanner)
        }

        private func start(_ scanner: DataScannerViewController) {
            log.info("start requested")
            let token = UUID()
            startToken = token
            startTask = Task { @MainActor [weak self, weak scanner] in
                guard let self, let scanner else { return }
                defer { if self.startToken == token { self.startTask = nil; self.startToken = nil } }
                var status = AVCaptureDevice.authorizationStatus(for: .video)
                log.info("access status \(status.rawValue)")
                if status == .notDetermined {
                    _ = await AVCaptureDevice.requestAccess(for: .video)
                    status = AVCaptureDevice.authorizationStatus(for: .video)
                    log.info("access status after asking \(status.rawValue)")
                }
                guard !Task.isCancelled else { return }
                if status == .denied || status == .restricted {
                    self.fail(.denied, "camera access denied")
                    return
                }
                // The view gets its window a moment after the first update.
                var waited = 0
                while scanner.view.window == nil, waited < 30 {
                    try? await Task.sleep(for: .milliseconds(100))
                    guard !Task.isCancelled else { return }
                    waited += 1
                }
                guard !Task.isCancelled, !self.closed, !self.handled,
                      UIApplication.shared.applicationState == .active,
                      scanner.view.window != nil
                else { return }
                guard DataScannerViewController.isAvailable else {
                    self.fail(.unavailable, "scanner not available")
                    return
                }
                do {
                    try scanner.startScanning()
                    self.setProblem(nil)
                    log.info("started")
                } catch {
                    self.fail(.failed(error.localizedDescription), "start failed: \(error)")
                }
            }
        }

        private func fail(_ problem: ScannerProblem, _ why: String) {
            log.error("\(why, privacy: .public)")
            blocked = true
            setProblem(problem)
        }

        private func stop(_ scanner: DataScannerViewController) {
            startToken = nil
            startTask?.cancel()
            startTask = nil
            if scanner.isScanning {
                scanner.stopScanning()
                log.info("stopped")
            }
        }

        func dataScanner(_ scanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            guard !handled else { return }
            for case .barcode(let barcode) in addedItems {
                if let text = barcode.payloadStringValue, text.lowercased().hasPrefix("golem://") {
                    handled = true
                    stop(scanner)
                    onLink(text)
                    return
                }
            }
        }

        func dataScanner(_ scanner: DataScannerViewController, becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable) {
            log.error("became unavailable: \(String(describing: error), privacy: .public)")
            stop(scanner)
            setProblem(error == .cameraRestricted ? .denied : .unavailable)
        }
    }
}
