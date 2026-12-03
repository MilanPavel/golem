import AVFoundation
import GolemKit
import Speech

/// The Speech framework as a `SpeechRecognizing`: on the iPhone when its language is supported there, else
/// through Apple's servers.
struct LiveSpeech: SpeechRecognizing {
    func listen() -> AsyncThrowingStream<String, Error> {
        AsyncThrowingStream { continuation in
            let session = ListeningSession(continuation: continuation)
            continuation.onTermination = { _ in session.stop() }
            Task { await session.begin() }
        }
    }
}

/// One run of the microphone and the recognizer. The audio callback runs on its own thread, so the parts it
/// touches are guarded by `lock`.
private final class ListeningSession: @unchecked Sendable {
    private let continuation: AsyncThrowingStream<String, Error>.Continuation
    private let lock = NSLock()
    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var stopped = false

    init(continuation: AsyncThrowingStream<String, Error>.Continuation) {
        self.continuation = continuation
    }

    func begin() async {
        guard await Self.allowed() else { return finish(throwing: SpeechFailure.denied) }
        guard let recognizer = SFSpeechRecognizer(locale: .current) ?? SFSpeechRecognizer(), recognizer.isAvailable else {
            return finish(throwing: SpeechFailure.unavailable)
        }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
        lock.lock()
        self.request = request
        lock.unlock()
        do {
            let audio = AVAudioSession.sharedInstance()
            try audio.setCategory(.record, mode: .measurement, options: .duckOthers)
            try audio.setActive(true, options: .notifyOthersOnDeactivation)
            let input = engine.inputNode
            input.installTap(onBus: 0, bufferSize: 1024, format: input.outputFormat(forBus: 0)) { [weak self] buffer, _ in
                self?.append(buffer)
            }
            engine.prepare()
            try engine.start()
        } catch {
            return finish(throwing: SpeechFailure.failed("The microphone could not start."))
        }
        let task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            if let result { self?.continuation.yield(result.bestTranscription.formattedString) }
            if error != nil || result?.isFinal == true { self?.stop() }
        }
        lock.lock()
        let wasStopped = stopped
        if !wasStopped { self.task = task }
        lock.unlock()
        if wasStopped { task.cancel() }
    }

    private func append(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        let request = request
        lock.unlock()
        request?.append(buffer)
    }

    func stop() {
        lock.lock()
        let already = stopped
        stopped = true
        let request = request, task = task
        self.request = nil
        self.task = nil
        lock.unlock()
        guard !already else { return }
        if engine.isRunning {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
        }
        request?.endAudio()
        task?.cancel()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        continuation.finish()
    }

    private func finish(throwing error: Error) {
        lock.lock()
        stopped = true
        lock.unlock()
        continuation.finish(throwing: error)
    }

    /// Speech recognition and the microphone, each asked once; refusing either ends it.
    private static func allowed() async -> Bool {
        let speech = await withCheckedContinuation { (answer: CheckedContinuation<Bool, Never>) in
            SFSpeechRecognizer.requestAuthorization { answer.resume(returning: $0 == .authorized) }
        }
        guard speech else { return false }
        return await AVAudioApplication.requestRecordPermission()
    }
}
