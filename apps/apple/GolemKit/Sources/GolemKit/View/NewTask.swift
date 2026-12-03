import Foundation
import Observation

// The new-task sheet: the model tiles, the folder guessed from the words, and dictation.

/// A model a task can run on, as a tile shows it.
public struct ModelChoice: Equatable, Hashable, Identifiable, Sendable {
    /// The `provider/model` ref, sent as `model_profile`.
    public var ref: String
    public var label: String
    /// The small line under the label.
    public var detail: String
    /// The model a new session gets when none is named.
    public var isDefault: Bool
    public var id: String { ref }

    public init(ref: String, label: String, detail: String, isDefault: Bool) {
        self.ref = ref
        self.label = label
        self.detail = detail
        self.isDefault = isDefault
    }
}

/// The tiles for `model.list`: models that are ready to run, the default first, then the starred ones,
/// then the rest in the Mac's order, at most `limit`.
public func modelChoices(_ list: ModelListResult, limit: Int = 4) -> [ModelChoice] {
    modelChoices(list.models, defaultRef: list.modelListResultDefault, limit: limit)
}

public func modelChoices(_ models: [ModelElement], defaultRef: String?, limit: Int = 4) -> [ModelChoice] {
    let ready = models.filter { $0.status == .ready }
    func rank(_ model: ModelElement) -> Int {
        if model.ref == defaultRef { return 0 }
        return model.starred == true ? 1 : 2
    }
    let ordered = ready.enumerated().sorted { left, right in
        let x = rank(left.element), y = rank(right.element)
        return x == y ? left.offset < right.offset : x < y
    }.map(\.element)
    return ordered.prefix(limit).map { model in
        let isDefault = model.ref == defaultRef
        let detail = model.tier == .local ? "local, free" : model.provider
        return ModelChoice(
            ref: model.ref, label: model.label, detail: isDefault ? "default, \(detail)" : detail, isDefault: isDefault)
    }
}

/// The folder a task's words name.
public struct FolderGuess: Equatable, Sendable {
    public var folder: String
    /// The word as it was written in the text.
    public var word: String
}

/// A recent folder whose last path component appears in the text as a whole word, ignoring case. When
/// several do, the longest name wins, then the newest folder (the first in `folders`). A letter, digit,
/// `_` or `-` next to the name makes it part of another word.
public func guessFolder(in text: String, folders: [String]) -> FolderGuess? {
    var best: (guess: FolderGuess, length: Int)?
    for folder in folders {
        let name = folderName(folder)
        guard name.count >= 2, name != "~" else { continue }
        let pattern = "(?<![\\p{L}\\p{N}_-])" + NSRegularExpression.escapedPattern(for: name) + "(?![\\p{L}\\p{N}_-])"
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]),
              let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              let range = Range(match.range, in: text) else { continue }
        if best == nil || name.count > best!.length {
            best = (FolderGuess(folder: folder, word: String(text[range])), name.count)
        }
    }
    return best?.guess
}

// MARK: - Dictation

/// Turns speech into words. The app's is the Speech framework; a UI test's hears a fixed sentence.
public protocol SpeechRecognizing: Sendable {
    /// Asks for permission, then listens and yields the words heard so far each time they change. It
    /// throws a `SpeechFailure` when it cannot listen. Ending the consumer's task stops the listening.
    func listen() -> AsyncThrowingStream<String, Error>
}

public enum SpeechFailure: Error, Equatable, Sendable {
    /// Speech or microphone permission was refused.
    case denied
    /// This iPhone cannot recognize speech now.
    case unavailable
    case failed(String)

    public var message: String {
        switch self {
        case .denied: "golem needs the microphone and speech recognition. Turn them on in Settings."
        case .unavailable: "Speech recognition is not available right now."
        case .failed(let text): text
        }
    }
}

/// One dictation: the words so far, and why it stopped if it did.
@MainActor @Observable
public final class DictationModel {
    public private(set) var words = ""
    public private(set) var isListening = false
    public private(set) var error: String?

    @ObservationIgnored private let recognizer: any SpeechRecognizing
    @ObservationIgnored private var task: Task<Void, Never>?

    public init(recognizer: any SpeechRecognizing) {
        self.recognizer = recognizer
    }

    /// Starts listening. A second call while listening does nothing.
    public func start() {
        guard task == nil else { return }
        words = ""
        error = nil
        isListening = true
        let stream = recognizer.listen()
        task = Task { [weak self] in
            do {
                for try await heard in stream {
                    self?.words = heard
                }
            } catch let failure as SpeechFailure {
                self?.error = failure.message
            } catch {
                self?.error = SpeechFailure.unavailable.message
            }
            self?.isListening = false
        }
    }

    /// Stops listening and returns the words heard.
    @discardableResult
    public func stop() -> String {
        task?.cancel()
        task = nil
        isListening = false
        return words
    }
}
