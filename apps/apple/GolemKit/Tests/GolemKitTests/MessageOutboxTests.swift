import Foundation
import Testing
@testable import GolemKit

// The outbox: a message typed with no link waits in the store, survives a restart, goes out in order when the
// link is back, and is never sent twice when the link flaps.

private func tempStoreURL() -> URL {
    FileManager.default.temporaryDirectory
        .appendingPathComponent("golem-outbox-\(UUID().uuidString)", isDirectory: true)
        .appendingPathComponent("events.sqlite")
}

/// A Mac whose `message.send` can be held, refused or lost, and that counts what it was asked.
private actor ScriptedChannel: SessionChannel {
    enum Mode {
        case works
        /// The link was already down: nothing left the phone.
        case notSent
        /// The send is on its way and does not answer until `release`.
        case hold
        /// The link dropped while the send was on its way.
        case lost
        case refuses(String)
    }

    var mode: Mode = .works
    private(set) var sent: [(session: String, text: String)] = []
    private var held: CheckedContinuation<Void, Never>?
    private(set) var attempts = 0

    func setMode(_ mode: Mode) { self.mode = mode }

    var isHolding: Bool { held != nil }

    /// Waits until a send is held, so a test never releases one that has not started.
    func waitUntilHolding() async {
        let deadline = Date().addingTimeInterval(10)
        while held == nil, Date() < deadline { try? await Task.sleep(for: .milliseconds(5)) }
    }

    func release() {
        held?.resume()
        held = nil
    }

    func send(sessionId: String, text: String) async throws -> String {
        attempts += 1
        switch mode {
        case .works:
            sent.append((sessionId, text))
            return "run"
        case .notSent:
            throw SessionFailure.failed(SessionFailure.notSentMessage)
        case .hold:
            await withCheckedContinuation { held = $0 }
            // The link dropped while it waited.
            throw SessionFailure.failed(SessionFailure.unreachableMessage)
        case .lost:
            throw SessionFailure.failed(SessionFailure.unreachableMessage)
        case .refuses(let message):
            throw SessionFailure.failed(message)
        }
    }

    func events() -> AsyncStream<GolemEvent> { AsyncStream { _ in } }
    var attachFails = false
    private(set) var attachCalls: [Int] = []

    func setAttachFails(_ value: Bool) { attachFails = value }

    func attach(sessionId: String) async throws {}

    func attach(sessionId: String, afterSeq: Int) async throws -> SessionAttach {
        attachCalls.append(afterSeq)
        if attachFails { throw SessionFailure.failed(SessionFailure.unreachableMessage) }
        return SessionAttach(lastSeq: afterSeq)
    }
    func detach(sessionId: String) async {}
    func cancel(runId: String) async throws {}
    func create(folder: String?) async throws -> String { "new" }
    func rename(sessionId: String, title: String) async throws -> String { title }
    func close(sessionId: String) async throws {}
}

@MainActor
struct MessageOutboxTests {
    @Test func aMessageTypedOfflineSurvivesARestart() async throws {
        let url = tempStoreURL()
        let first = MessageOutbox(store: try EventStore(url: url), channel: ScriptedChannel())
        await first.load()
        let one = await first.enqueue(sessionID: "s1", text: "first")
        await first.enqueue(sessionID: "s2", text: "second")

        // A new process: a new store on the same file, and an outbox that reads it.
        let channel = ScriptedChannel()
        let second = MessageOutbox(store: try EventStore(url: url), channel: channel)
        await second.load()
        #expect(second.messages.map(\.text) == ["first", "second"])
        #expect(second.messages.allSatisfy { $0.state == .pending })
        #expect(second.messages.first?.id == one.id)
        #expect(await channel.attempts == 0)

        await second.linkChanged(up: true)
        await waitUntil { second.messages.isEmpty }
        #expect(await channel.sent.map(\.text) == ["first", "second"])
        let third = MessageOutbox(store: try EventStore(url: url), channel: channel)
        await third.load()
        #expect(third.messages.isEmpty)
    }

    @Test func aMessageThatWasOnItsWayWhenTheAppStoppedIsNotSentAgainByItself() async throws {
        let url = tempStoreURL()
        let channel = ScriptedChannel()
        await channel.setMode(.hold)
        let first = MessageOutbox(store: try EventStore(url: url), channel: channel)
        await first.load()
        await first.linkChanged(up: true)
        let queued = Task { await first.enqueue(sessionID: "s1", text: "on its way") }
        await channel.waitUntilHolding()
        #expect(first.messages.first?.state == .sending)

        // The app is killed here: a new outbox reads what was kept.
        let fresh = ScriptedChannel()
        let second = MessageOutbox(store: try EventStore(url: url), channel: fresh)
        await second.load()
        #expect(second.messages.map(\.state) == [.failed])
        #expect(second.messages.first?.error == OutboxWords.interrupted)
        await second.linkChanged(up: true)
        #expect(await fresh.attempts == 0)

        await channel.release()
        await queued.value
    }

    @Test func itDrainsInOrderWhenTheLinkIsBack() async throws {
        let channel = ScriptedChannel()
        let outbox = MessageOutbox(store: try EventStore(url: tempStoreURL()), channel: channel)
        await outbox.load()
        for text in ["a", "b", "c", "d"] { await outbox.enqueue(sessionID: text < "c" ? "s1" : "s2", text: text) }
        // Offline: nothing is sent.
        #expect(await channel.attempts == 0)
        #expect(outbox.messages(for: "s1").map(\.text) == ["a", "b"])

        await outbox.linkChanged(up: true)
        await waitUntil { outbox.messages.isEmpty }
        #expect(await channel.sent.map(\.text) == ["a", "b", "c", "d"])
    }

    @Test func nothingIsSentTwiceWhenTheLinkFlaps() async throws {
        let channel = ScriptedChannel()
        let store = try EventStore(url: tempStoreURL())
        let outbox = MessageOutbox(store: store, channel: channel)
        await outbox.load()
        await outbox.enqueue(sessionID: "s1", text: "one")
        await outbox.enqueue(sessionID: "s1", text: "two")

        // The link is up, then drops before the first send leaves the phone: it goes back to waiting.
        await channel.setMode(.notSent)
        await outbox.linkChanged(up: true)
        await waitUntil { outbox.messages.first?.state == .pending && outbox.messages.count == 2 }
        #expect(outbox.messages.map(\.state) == [.pending, .pending])
        await outbox.linkChanged(up: false)

        // Up again and it works: each goes out once.
        await channel.setMode(.works)
        await outbox.linkChanged(up: true)
        await waitUntil { outbox.messages.isEmpty }
        #expect(await channel.sent.map(\.text) == ["one", "two"])
        await outbox.linkChanged(up: false)
        await outbox.linkChanged(up: true)
        await outbox.linkChanged(up: true)
        #expect(await channel.sent.map(\.text) == ["one", "two"])
        #expect(await store.outbox().isEmpty)
    }

    @Test func aDropWhileSendingFailsTheMessageInsteadOfSendingItTwice() async throws {
        let channel = ScriptedChannel()
        let outbox = MessageOutbox(store: try EventStore(url: tempStoreURL()), channel: channel)
        await outbox.load()
        await outbox.enqueue(sessionID: "s1", text: "one")
        await outbox.enqueue(sessionID: "s1", text: "two")
        await outbox.enqueue(sessionID: "s2", text: "other")

        await channel.setMode(.hold)
        let drain = Task { await outbox.linkChanged(up: true) }
        await channel.waitUntilHolding()
        #expect(outbox.messages.first?.state == .sending)
        // The link drops and comes back while the first send has no answer.
        await outbox.linkChanged(up: false)
        await outbox.linkChanged(up: true)
        await channel.setMode(.works)
        await channel.release()
        await drain.value

        await waitUntil { outbox.messages.count == 2 && !outbox.messages.contains { $0.state == .sending } }
        // "one" may have arrived: it waits for the person. "two" is held behind it. Another chat goes on.
        let states = Dictionary(uniqueKeysWithValues: outbox.messages.map { ($0.text, $0.state) })
        #expect(states == ["one": .failed, "two": .pending])
        #expect(await channel.sent.map(\.text) == ["other"])

        let failed = try #require(outbox.messages.first { $0.state == .failed })
        await outbox.retry(id: failed.id)
        await waitUntil { outbox.messages.isEmpty }
        #expect(await channel.sent.map(\.text) == ["other", "one", "two"])
    }

    @Test func aRefusedMessageFailsAndDeleteForgetsIt() async throws {
        let channel = ScriptedChannel()
        await channel.setMode(.refuses("session not found"))
        let store = try EventStore(url: tempStoreURL())
        let outbox = MessageOutbox(store: store, channel: channel)
        await outbox.load()
        await outbox.linkChanged(up: true)
        await outbox.enqueue(sessionID: "s1", text: "lost")
        #expect(outbox.messages.first?.state == .failed)
        #expect(outbox.messages.first?.error == "session not found")
        #expect(await store.outbox().first?.state == .failed)

        let failed = try #require(outbox.messages.first)
        await outbox.delete(id: failed.id)
        #expect(outbox.messages.isEmpty)
        #expect(await store.outbox().isEmpty)
        #expect(await channel.attempts == 1)
    }

    @Test func theComposerSavesAMessageOfflineAndSendsLiveOnline() async throws {
        let channel = ScriptedChannel()
        let outbox = MessageOutbox(store: try EventStore(url: tempStoreURL()), channel: channel)
        await outbox.load()
        let model = SessionDetailModel(sessionID: "s1", title: "chat", channel: channel, outbox: outbox)
        model.draft = "typed offline"
        await model.send()
        #expect(model.draft.isEmpty)
        #expect(model.actionError == nil)
        #expect(model.outgoing.map(\.text) == ["typed offline"])
        #expect(await channel.attempts == 0)

        await outbox.linkChanged(up: true)
        await waitUntil { model.outgoing.isEmpty }
        #expect(await channel.sent.map(\.text) == ["typed offline"])

        // Online, a message goes straight to the Mac. If the link went down a moment ago it is saved.
        model.draft = "live"
        await model.send()
        #expect(await channel.sent.map(\.text) == ["typed offline", "live"])
        await channel.setMode(.notSent)
        model.draft = "just dropped"
        await model.send()
        #expect(model.outgoing.map(\.text) == ["just dropped"])
        #expect(model.actionError == nil)
    }

    @Test func anOpenChatAttachesAgainWhenTheLinkIsBack() async throws {
        let store = try EventStore(url: tempStoreURL())
        let json = try JSONSerialization.data(withJSONObject: [
            "type": "message.completed", "seq": 4, "session_id": "s1", "run_id": "r1", "ts": "2026-11-21T10:00:00Z",
            "data": ["message_id": "m4", "role": "user", "text": "kept", "interrupted": false, "skill": NSNull(),
                     "thinking": NSNull(), "thinking_ms": NSNull()],
        ] as [String: Any])
        store.record(sessionID: "s1", seq: 4, json: json)
        let channel = ScriptedChannel()
        await channel.setAttachFails(true)
        let model = SessionDetailModel(sessionID: "s1", title: "chat", channel: channel, store: store)
        let running = Task { await model.run() }
        await waitUntil { model.isCaughtUp }
        #expect(await channel.attachCalls == [4])

        // The link is back: the chat attaches after the last seq it read, once, however often it is told.
        await channel.setAttachFails(false)
        await model.linkRestored()
        await model.linkRestored()
        let calls = await channel.attachCalls
        #expect(calls == [4, 4], "\(calls)")
        running.cancel()
    }
}
