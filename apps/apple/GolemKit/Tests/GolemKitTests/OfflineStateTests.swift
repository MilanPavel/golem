import Foundation
import Testing
@testable import GolemKit

// Offline mode: the chat list and the runs round-trip through the store as snapshots, and the offline view
// state (the subline, which chats open, which are greyed out) comes from them.

private func tempStoreURL() -> URL {
    FileManager.default.temporaryDirectory
        .appendingPathComponent("golem-snap-\(UUID().uuidString)", isDirectory: true)
        .appendingPathComponent("events.sqlite")
}

private let utc: Calendar = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    return calendar
}()
private let gb = Locale(identifier: "en_GB")

private func date(_ iso: String) -> Date { ISO8601DateFormatter().date(from: iso)! }

@MainActor @Suite struct OfflineStateTests {
    private func sampleChats() -> [InboxSession] {
        var kept = InboxSession(sessionId: "s2", title: "Upgrade httpx", status: "idle", updatedAt: "2026-12-04T09:00:00Z")
        kept.cwd = "/Users/me/code/golem"
        let waiting = InboxSession(
            sessionId: "s1", title: "Fix the flaky test", status: "waiting",
            pending: InboxPending(
                kind: .approval, since: "2026-12-04T08:00:00Z", callId: "call-s1", name: "shell", subject: "rm -rf build",
                source: "rule: shell"),
            updatedAt: "2026-12-04T08:00:00Z")
        let other = InboxSession(sessionId: "s9", title: "Porto trip ideas", status: "idle", updatedAt: "2026-12-03T10:00:00Z")
        return [waiting, kept, other]
    }

    private func sampleRuns() -> [RunLike] {
        [RunLike(
            sessionId: "run2", kind: "routine", routine: "morning-brief", trigger: "schedule", status: .succeeded,
            startedAt: "2026-12-04T05:00:00Z", endedAt: "2026-12-04T05:01:00Z", summary: "Three PRs need a look.")]
    }

    @Test func snapshotsRoundTripThroughTheStore() async throws {
        let store = try EventStore(url: tempStoreURL())
        #expect(await store.loadOfflineSnapshot() == nil)
        let taken = Date(timeIntervalSince1970: 1_800_000_000)
        await store.save(chats: sampleChats(), runs: sampleRuns(), at: taken)
        let back = try #require(await store.loadOfflineSnapshot())
        #expect(back.chats == sampleChats())
        #expect(back.runs == sampleRuns())
        #expect(back.takenAt == taken)
        // The pending approval, which Home draws its deck from, survives.
        #expect(back.chats.first?.pending?.callId == "call-s1")
    }

    @Test func aNewSnapshotReplacesTheOldAndSurvivesAReopen() async throws {
        let url = tempStoreURL()
        let first = try EventStore(url: url)
        await first.save(chats: sampleChats(), runs: sampleRuns(), at: Date(timeIntervalSince1970: 100))
        await first.save(chats: [sampleChats()[1]], runs: [], at: Date(timeIntervalSince1970: 200))
        let second = try EventStore(url: url)
        let back = try #require(await second.loadOfflineSnapshot())
        #expect(back.chats.map(\.sessionId) == ["s2"])
        #expect(back.runs.isEmpty)
        #expect(back.takenAt == Date(timeIntervalSince1970: 200))
    }

    @Test func snapshotsAreNotChatsAndAreNotPruned() async throws {
        let store = try EventStore(url: tempStoreURL(), limits: StoreLimits(maxChats: 1, maxBytes: 1_000))
        await store.save(chats: sampleChats(), runs: sampleRuns())
        store.record(sessionID: "a", seq: 1, json: Data("{}".utf8))
        store.record(sessionID: "b", seq: 1, json: Data("{}".utf8))
        await store.flush()
        #expect(await store.sessionIDs().count == 1)
        #expect(await store.loadOfflineSnapshot() != nil)
    }

    @Test func destroyingTheStoreForgetsTheSnapshots() async throws {
        let url = tempStoreURL()
        let store = try EventStore(url: url)
        await store.save(chats: sampleChats(), runs: sampleRuns())
        await store.destroy()
        let fresh = try EventStore(url: url)
        #expect(await fresh.loadOfflineSnapshot() == nil)
    }

    @Test func theOfflineStateComesFromTheSnapshotAndTheChatsKept() async throws {
        let store = try EventStore(url: tempStoreURL())
        let taken = date("2026-12-04T16:49:00Z")
        await store.save(chats: sampleChats(), runs: sampleRuns(), at: taken)
        store.record(sessionID: "s2", seq: 1, json: Data("{}".utf8))
        let snapshot = await store.loadOfflineSnapshot()
        let state = OfflineState(snapshot: snapshot, saved: Set(await store.sessionIDs()), isOffline: true)
        #expect(state.updated == taken)
        #expect(state.subline(now: date("2026-12-04T18:00:00Z"), calendar: utc, locale: gb) == "Offline \u{b7} updated 16:49")
        #expect(state.opens("s2"))
        #expect(state.note(for: "s2") == nil)
        #expect(!state.opens("s9"))
        #expect(state.note(for: "s9") == "Not saved on this iPhone")
    }

    @Test func withALinkEveryChatOpensAndThereIsNoSubline() {
        let state = OfflineState(isOffline: false, updated: Date(), saved: [])
        #expect(state.opens("s9"))
        #expect(state.note(for: "s9") == nil)
        #expect(state.subline() == nil)
    }

    @Test func theLineSaysYesterdayAndThenTheDate() {
        let taken = date("2026-12-03T16:49:00Z")
        #expect(
            offlineLine(updated: taken, now: date("2026-12-04T08:00:00Z"), calendar: utc, locale: gb)
                == "Offline \u{b7} updated yesterday 16:49")
        let older = offlineLine(updated: taken, now: date("2026-12-09T08:00:00Z"), calendar: utc, locale: gb)
        #expect(older == "Offline \u{b7} updated 3 Dec 16:49")
    }

    @Test func noSnapshotMeansNoSubline() {
        let state = OfflineState(snapshot: nil, saved: [], isOffline: true)
        #expect(state.subline() == nil)
    }

    // MARK: The link line

    @Test func aSavedCopyTimesTheLineWhenTheLinkWasNeverUp() async throws {
        let taken = Date(timeIntervalSince1970: 500)
        let status = LinkStatus(delay: .milliseconds(30), now: { Date(timeIntervalSince1970: 9_000) })
        status.seedLastUp(taken)
        status.update(.offline)
        await waitUntil { status.isDown }
        #expect(status.display == .offline(asOf: taken))
    }

    @Test func aTimeSeenLiveBeatsTheSavedCopy() async throws {
        let moment = Date(timeIntervalSince1970: 1_000)
        let status = LinkStatus(delay: .milliseconds(30), now: { moment })
        status.update(.up)
        status.seedLastUp(Date(timeIntervalSince1970: 5))
        status.update(.offline)
        await waitUntil { status.isDown }
        #expect(status.display == .offline(asOf: moment))
    }

    @Test func aTappedActionSaysTheMacIsOfflineAndADropSaysReconnecting() async throws {
        let status = LinkStatus(delay: .milliseconds(30), capsuleTime: .milliseconds(100))
        status.update(.offline)
        status.noteActionNeedsMac()
        #expect(!status.capsuleVisible, "nothing shows before the drop does")
        await waitUntil { status.capsuleVisible }
        #expect(status.capsuleText == "Reconnecting to your Mac")
        await waitUntil { !status.capsuleVisible }
        status.noteActionNeedsMac()
        #expect(status.capsuleVisible)
        #expect(status.capsuleText == "Your Mac is offline")
    }

    // MARK: A saved chat without the Mac

    @Test func aSavedChatKeepsItsCopyWhenTheMacCannotBeReached() async throws {
        let store = try EventStore(url: tempStoreURL())
        let event: [String: Any] = [
            "type": "message.completed", "seq": 1, "session_id": "s2", "run_id": "r1", "ts": "2026-11-21T10:00:00Z",
            "data": ["message_id": "m1", "role": "user", "text": "question 1", "interrupted": false],
        ]
        store.record(sessionID: "s2", seq: 1, json: try JSONSerialization.data(withJSONObject: event))
        let model = SessionDetailModel(sessionID: "s2", title: "Upgrade httpx", channel: UnreachableChannel(), store: store)
        let run = Task { await model.run() }
        try await Task.sleep(for: .milliseconds(400))
        run.cancel()
        #expect(model.load == .ready)
        #expect(model.chat.messages.count == 1)
        #expect(await store.lastSeq(sessionID: "s2") == 1, "the copy is not dropped")
    }
}

/// A channel with no link: every call fails as a lost connection does.
private struct UnreachableChannel: SessionChannel {
    func events() async -> AsyncStream<GolemEvent> { AsyncStream { _ in } }
    func attach(sessionId: String) async throws { throw SessionFailure.failed(SessionFailure.unreachableMessage) }
    func attach(sessionId: String, afterSeq: Int) async throws -> SessionAttach {
        throw SessionFailure.failed(SessionFailure.unreachableMessage)
    }
    func detach(sessionId: String) async {}
    func send(sessionId: String, text: String) async throws -> String { throw SessionFailure.failed(SessionFailure.unreachableMessage) }
    func cancel(runId: String) async throws {}
    func create(folder: String?) async throws -> String { "" }
    func rename(sessionId: String, title: String) async throws -> String { title }
    func close(sessionId: String) async throws {}
}
