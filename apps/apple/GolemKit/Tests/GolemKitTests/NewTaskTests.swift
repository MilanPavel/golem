import Foundation
import Testing
@testable import GolemKit

private let recents = ["/Users/me/code/golem", "/Users/me/code/golem-docs", "/Users/me/notes", "~"]

@Suite struct GuessFolderTests {
    @Test func aWholeWordPicksItsFolder() {
        let guess = guessFolder(in: "Check the notes for next week", folders: recents)
        #expect(guess == FolderGuess(folder: "/Users/me/notes", word: "notes"))
    }

    @Test func caseDoesNotMatterAndTheWordKeepsItsSpelling() {
        let guess = guessFolder(in: "why is NOTES slow", folders: recents)
        #expect(guess == FolderGuess(folder: "/Users/me/notes", word: "NOTES"))
    }

    @Test func aPartOfAnotherWordIsNotAMatch() {
        #expect(guessFolder(in: "write footnotes", folders: recents) == nil)
        #expect(guessFolder(in: "fix golem-docs links", folders: ["/a/golem"]) == nil)
        #expect(guessFolder(in: "golemize it", folders: ["/a/golem"]) == nil)
    }

    @Test func theLongerNameWinsAndANameWithAHyphenIsOneWord() {
        let guess = guessFolder(in: "update golem-docs, then golem", folders: recents)
        #expect(guess?.folder == "/Users/me/code/golem-docs")
        #expect(guessFolder(in: "ship golem", folders: recents)?.folder == "/Users/me/code/golem")
    }

    @Test func punctuationEndsAWord() {
        #expect(guessFolder(in: "Look in notes.", folders: recents)?.word == "notes")
        #expect(guessFolder(in: "(notes)", folders: recents)?.folder == "/Users/me/notes")
    }

    @Test func noFolderNoGuess() {
        #expect(guessFolder(in: "anything", folders: []) == nil)
        #expect(guessFolder(in: "home ~ sweet", folders: ["~"]) == nil)
    }
}

private func model(_ ref: String, _ label: String, status: String = "ready", tier: String = "frontier", starred: Bool = false) throws -> ModelElement {
    let json: [String: Any] = [
        "label": label, "provider": ref.split(separator: "/").first.map(String.init) ?? "", "ref": ref, "source": "remote",
        "status": status, "tier": tier, "starred": starred,
    ]
    return try JSONDecoder().decode(ModelElement.self, from: JSONSerialization.data(withJSONObject: json))
}

@Suite struct ModelChoicesTests {
    @Test func theDefaultComesFirstThenStarredAndOnlyReadyModelsStay() throws {
        let list = [
            try model("ollama/qwen", "qwen3.8", tier: "local"),
            try model("openai/gpt", "GPT", starred: true),
            try model("anthropic/sonnet", "Sonnet 5.5"),
            try model("openai/old", "Old", status: "needs_key"),
        ]
        let choices = modelChoices(list, defaultRef: "anthropic/sonnet")
        #expect(choices.map(\.ref) == ["anthropic/sonnet", "openai/gpt", "ollama/qwen"])
        #expect(choices[0].isDefault)
        #expect(choices[0].detail == "default, anthropic")
        #expect(choices[2].detail == "local, free")
    }

    @Test func atMostTheLimit() throws {
        let list = try (0..<6).map { try model("p/m\($0)", "M\($0)") }
        #expect(modelChoices(list, defaultRef: nil, limit: 3).count == 3)
    }
}

@MainActor
private struct StubSpeech: SpeechRecognizing {
    var steps: [String]
    var failure: SpeechFailure?

    nonisolated func listen() -> AsyncThrowingStream<String, Error> {
        let steps = steps, failure = failure
        return AsyncThrowingStream { continuation in
            for step in steps { continuation.yield(step) }
            if let failure { continuation.finish(throwing: failure) }
        }
    }
}

@Suite struct DictationTests {
    @Test @MainActor func theWordsGrowAndStopReturnsThem() async {
        let model = DictationModel(recognizer: StubSpeech(steps: ["check", "check the notes"]))
        model.start()
        for _ in 0..<100 where model.words != "check the notes" { await Task.yield() }
        #expect(model.stop() == "check the notes")
        #expect(!model.isListening)
    }

    @Test @MainActor func aRefusalSaysWhy() async {
        let model = DictationModel(recognizer: StubSpeech(steps: [], failure: .denied))
        model.start()
        for _ in 0..<100 where model.error == nil { await Task.yield() }
        #expect(model.error == SpeechFailure.denied.message)
        #expect(!model.isListening)
    }
}

@Suite struct NewTaskGuessTests {
    @MainActor private func task() -> NewTaskModel {
        struct Idle: SessionChannel {
            func events() async -> AsyncStream<GolemEvent> { AsyncStream { _ in } }
            func attach(sessionId: String) async throws {}
            func detach(sessionId: String) async {}
            func send(sessionId: String, text: String) async throws -> String { "r" }
            func cancel(runId: String) async throws {}
            func create(folder: String?) async throws -> String { "n" }
            func rename(sessionId: String, title: String) async throws -> String { title }
            func close(sessionId: String) async throws {}
        }
        return NewTaskModel(folders: recents, channel: Idle())
    }

    @Test @MainActor func theWordsPickTheFolderAndSayWhy() {
        let task = task()
        #expect(task.folder == "/Users/me/code/golem")
        task.dictated("Check the notes for next week")
        #expect(task.folder == "/Users/me/notes")
        #expect(task.pickedFrom == "notes")
        task.text = "Check the plan"
        #expect(task.pickedFrom == nil)
    }

    @Test @MainActor func aTapOnATileEndsTheGuessing() {
        let task = task()
        task.pick(folder: "/Users/me/code/golem-docs")
        task.dictated("Check the notes")
        #expect(task.folder == "/Users/me/code/golem-docs")
        #expect(task.pickedFrom == nil)
    }

    @Test @MainActor func otherFolderTakesTheTypedPath() {
        let task = task()
        task.pickOtherFolder()
        #expect(task.folder == nil)
        task.otherPath = " ~/work/shop "
        #expect(task.folder == "~/work/shop")
    }

    @Test @MainActor func dictatedWordsGoAfterTheTypedOnes() {
        let task = task()
        task.text = "First"
        task.dictated(" and then this ")
        #expect(task.text == "First and then this")
        task.dictated("   ")
        #expect(task.text == "First and then this")
    }
}
