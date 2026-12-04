import Foundation
import Testing
@testable import GolemKit

// The phone's own copy of the chats it opened: the store round-trips events, a reopen attaches after the
// last stored seq, a gap in the Mac's log drops the copy, the limits drop the oldest chats, and a long
// replay draws in a few batches.

private func tempStoreURL() -> URL {
    FileManager.default.temporaryDirectory
        .appendingPathComponent("golem-store-\(UUID().uuidString)", isDirectory: true)
        .appendingPathComponent("events.sqlite")
}

/// The JSON of a user message event, as the Mac sends it.
private func eventJSON(_ seq: Int, session: String = "s1") -> Data {
    let event: [String: Any] = [
        "type": "message.completed", "seq": seq, "session_id": session, "run_id": "r1", "ts": "2026-11-21T10:00:00Z",
        "data": ["message_id": "m\(seq)", "role": "user", "text": "question \(seq)", "interrupted": false,
                 "skill": NSNull(), "thinking": NSNull(), "thinking_ms": NSNull()],
    ]
    return try! JSONSerialization.data(withJSONObject: event, options: .sortedKeys)
}

private func record(_ store: EventStore, _ session: String, _ seqs: ClosedRange<Int>) {
    for seq in seqs { store.record(sessionID: session, seq: seq, json: eventJSON(seq, session: session)) }
}

/// A Mac in memory: it keeps a log, replays what comes after `after_seq` on attach, and writes each
/// event to the store as the connection does.
private actor MemoryMac: SessionChannel {
    var log: [Int] = []
    var firstSeq: Int?
    var refuseAfter = false
    var attachDelay: UInt64 = 0
    private(set) var attachCalls: [Int] = []
    private(set) var detachCount = 0
    private var subscribers: [AsyncStream<GolemEvent>.Continuation] = []
    private let store: EventStore?
    private let session: String

    init(session: String = "s1", log: ClosedRange<Int>, store: EventStore?) {
        self.session = session
        self.log = Array(log)
        self.store = store
    }

    func setFirstSeq(_ seq: Int?) { firstSeq = seq }
    func setRefuseAfter(_ value: Bool) { refuseAfter = value }
    func setAttachDelay(_ nanoseconds: UInt64) { attachDelay = nanoseconds }

    func events() -> AsyncStream<GolemEvent> {
        let (stream, continuation) = AsyncStream<GolemEvent>.makeStream(bufferingPolicy: .unbounded)
        subscribers.append(continuation)
        return stream
    }

    func attach(sessionId: String) async throws { _ = try await attach(sessionId: sessionId, afterSeq: 0) }

    func attach(sessionId: String, afterSeq: Int) async throws -> SessionAttach {
        attachCalls.append(afterSeq)
        if refuseAfter && afterSeq > 0 { throw SessionFailure.failed("after_seq is past the log") }
        for seq in log where seq > afterSeq { publish(seq) }
        if attachDelay > 0 { try? await Task.sleep(nanoseconds: attachDelay) }
        return SessionAttach(lastSeq: log.last, firstSeq: firstSeq)
    }

    /// An event that happened while the phone was not following.
    func happenedAway(_ seq: Int) { log.append(seq) }

    func append(_ seq: Int) {
        log.append(seq)
        publish(seq)
    }

    private func publish(_ seq: Int) {
        let json = eventJSON(seq, session: session)
        store?.record(sessionID: session, seq: seq, json: json)
        guard let event = try? JSONDecoder().decode(GolemEvent.self, from: json) else { return }
        for continuation in subscribers { continuation.yield(event) }
    }

    func detach(sessionId: String) async { detachCount += 1 }
    func send(sessionId: String, text: String) async throws -> String { "run" }
    func cancel(runId: String) async throws {}
    func create(folder: String?) async throws -> String { "new" }
    func rename(sessionId: String, title: String) async throws -> String { title }
    func close(sessionId: String) async throws {}
}

/// Waits until the chat shows `messages` and the attach is answered.
@MainActor
private func settle(_ model: SessionDetailModel, messages: Int, seconds: Double = 30) async {
    let deadline = Date().addingTimeInterval(seconds)
    while Date() < deadline, model.chat.messages.count != messages || !model.isCaughtUp {
        try? await Task.sleep(nanoseconds: 10_000_000)
    }
}

@Suite(.timeLimit(.minutes(1)))
struct EventStoreTests {
    @Test func theStoreRoundTripsEventsAndIgnoresARepeat() async throws {
        let store = try EventStore(url: tempStoreURL())
        record(store, "s1", 1...5)
        store.record(sessionID: "s1", seq: 3, json: Data("repeat".utf8))
        record(store, "s2", 1...2)
        let events = await store.events(sessionID: "s1")
        #expect(events.map(\.seq) == [1, 2, 3, 4, 5])
        #expect(events[2].json == eventJSON(3))
        #expect(await store.lastSeq(sessionID: "s1") == 5)
        #expect(await store.lastSeq(sessionID: "s2") == 2)
        #expect(await store.lastSeq(sessionID: "none") == nil)
    }

    @Test func theStoreSurvivesBeingOpenedAgain() async throws {
        let url = tempStoreURL()
        let first = try EventStore(url: url)
        record(first, "s1", 1...3)
        await first.flush()
        let second = try EventStore(url: url)
        #expect(await second.lastSeq(sessionID: "s1") == 3)
        await second.drop(sessionID: "s1")
        #expect(await second.events(sessionID: "s1").isEmpty)
    }

    @Test func destroyingTheStoreDeletesItsFile() async throws {
        let url = tempStoreURL()
        let store = try EventStore(url: url)
        record(store, "s1", 1...3)
        await store.flush()
        #expect(FileManager.default.fileExists(atPath: url.path))
        await store.destroy()
        #expect(!FileManager.default.fileExists(atPath: url.path))
    }

    @Test func moreChatsThanTheLimitDropTheOldestOpened() async throws {
        let store = try EventStore(url: tempStoreURL(), limits: StoreLimits(maxChats: 3, maxBytes: 1 << 30))
        for name in ["a", "b", "c"] {
            record(store, name, 1...2)
            await store.flush()
            try await Task.sleep(nanoseconds: 5_000_000)
        }
        await store.touch(sessionID: "a")
        record(store, "d", 1...2)
        await store.flush()
        let kept = await store.sessionIDs()
        #expect(Set(kept) == ["a", "c", "d"])
        #expect(kept.first == "d" || kept.first == "a")
        #expect(await store.events(sessionID: "b").isEmpty)
    }

    @Test func moreBytesThanTheLimitDropTheOldestOpened() async throws {
        let size = eventJSON(1).count * 2
        let store = try EventStore(url: tempStoreURL(), limits: StoreLimits(maxChats: 50, maxBytes: size * 2 + 10))
        for name in ["a", "b", "c"] {
            record(store, name, 1...2)
            await store.flush()
            try await Task.sleep(nanoseconds: 5_000_000)
        }
        #expect(Set(await store.sessionIDs()) == ["b", "c"])
    }

    @Test func aStoredChatFoldsToItsTranscript() async throws {
        let store = try EventStore(url: tempStoreURL())
        record(store, "s1", 1...4)
        let folded = foldStored(await store.events(sessionID: "s1"))
        #expect(folded.lastSeq == 4)
        #expect(folded.chat.messages.map(\.text) == ["question 1", "question 2", "question 3", "question 4"])
    }

    @Test @MainActor func aReopenedChatShowsAtOnceAndAttachesAfterTheLastSeq() async throws {
        let store = try EventStore(url: tempStoreURL())
        let mac = MemoryMac(log: 1...6, store: store)
        let first = SessionDetailModel(sessionID: "s1", title: "t", channel: mac, store: store, tick: .seconds(3600))
        let firstRun = Task { await first.run() }
        await settle(first, messages: 6)
        firstRun.cancel()
        await firstRun.value
        #expect(await mac.attachCalls == [0])

        await mac.happenedAway(7)
        let second = SessionDetailModel(sessionID: "s1", title: "t", channel: mac, store: store, tick: .seconds(3600))
        let secondRun = Task { await second.run() }
        await settle(second, messages: 7)
        #expect(second.chat.messages.count == 7)
        #expect(await mac.attachCalls.last == 6)
        #expect(second.newCount > 0)
        secondRun.cancel()
        await secondRun.value
    }

    @Test @MainActor func aChatWithNothingNewDrawsFromTheCopyAlone() async throws {
        let store = try EventStore(url: tempStoreURL())
        record(store, "s1", 1...5)
        let mac = MemoryMac(log: 1...5, store: store)
        let model = SessionDetailModel(sessionID: "s1", title: "t", channel: mac, store: store, tick: .seconds(3600))
        let run = Task { await model.run() }
        await settle(model, messages: 5)
        #expect(model.drawCount == 1)
        #expect(await mac.attachCalls == [5])
        run.cancel()
        await run.value
    }

    @Test @MainActor func aGapInTheMacsLogDropsTheCopyAndReplaysFromZero() async throws {
        let store = try EventStore(url: tempStoreURL())
        record(store, "s1", 1...5)
        let mac = MemoryMac(log: 20...25, store: store)
        await mac.setFirstSeq(20)
        let model = SessionDetailModel(sessionID: "s1", title: "t", channel: mac, store: store, tick: .seconds(3600))
        let run = Task { await model.run() }
        await settle(model, messages: 6)
        #expect(await mac.attachCalls == [5, 0])
        #expect(await mac.detachCount >= 1)
        #expect(model.chat.messages.map(\.text).first == "question 20")
        #expect(await store.events(sessionID: "s1").map(\.seq).first == 20)
        run.cancel()
        await run.value
    }

    @Test @MainActor func aLogThatEndsBeforeTheCopyDropsIt() async throws {
        let store = try EventStore(url: tempStoreURL())
        record(store, "s1", 1...9)
        let mac = MemoryMac(log: 1...3, store: store)
        let model = SessionDetailModel(sessionID: "s1", title: "t", channel: mac, store: store, tick: .seconds(3600))
        let run = Task { await model.run() }
        await settle(model, messages: 3)
        #expect(await mac.attachCalls == [9, 0])
        run.cancel()
        await run.value
    }

    @Test @MainActor func anAttachTheMacRefusesDropsTheCopyAndReplaysFromZero() async throws {
        let store = try EventStore(url: tempStoreURL())
        record(store, "s1", 1...4)
        let mac = MemoryMac(log: 1...2, store: store)
        await mac.setRefuseAfter(true)
        let model = SessionDetailModel(sessionID: "s1", title: "t", channel: mac, store: store, tick: .seconds(3600))
        let run = Task { await model.run() }
        await settle(model, messages: 2)
        #expect(await mac.attachCalls == [4, 0])
        run.cancel()
        await run.value
    }

    @Test @MainActor func aReplayOfTwoThousandEventsDrawsInAFewBatches() async throws {
        let mac = MemoryMac(log: 1...2000, store: nil)
        await mac.setAttachDelay(300_000_000)
        let model = SessionDetailModel(sessionID: "s1", title: "t", channel: mac, store: nil, tick: .seconds(3600))
        let run = Task { await model.run() }
        await settle(model, messages: 2000)
        #expect(model.chat.messages.count == 2000)
        #expect(model.drawCount >= 1 && model.drawCount <= 6, "drew \(model.drawCount) times")
        #expect(model.newCount == 0, "a first replay is not shown as new")
        run.cancel()
        await run.value
    }
}
