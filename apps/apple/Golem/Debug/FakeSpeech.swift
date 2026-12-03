#if DEBUG
import Foundation
import GolemKit

/// A recognizer that "hears" a fixed sentence, a word at a time, and keeps listening until it is stopped.
/// `-uiTestSpeech "<sentence>"` turns it on.
struct FakeSpeech: SpeechRecognizing {
    let sentence: String

    static func fromLaunchArguments() -> FakeSpeech? {
        let arguments = ProcessInfo.processInfo.arguments
        guard let at = arguments.firstIndex(of: "-uiTestSpeech"), at + 1 < arguments.count else { return nil }
        return FakeSpeech(sentence: arguments[at + 1])
    }

    func listen() -> AsyncThrowingStream<String, Error> {
        let words = sentence.split(separator: " ").map(String.init)
        return AsyncThrowingStream { continuation in
            let task = Task {
                for count in words.indices {
                    try? await Task.sleep(nanoseconds: 60_000_000)
                    guard !Task.isCancelled else { return }
                    continuation.yield(words[...count].joined(separator: " "))
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}
#endif
