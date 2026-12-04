import Foundation
import Testing
@testable import GolemKit

// The running-task bar: which run it follows, how far along it is, the lanes of the sheet, the green
// "Done" bar, and the shared attach.

private nonisolated(unsafe) var nextSeq = 0

private func event(_ type: String, session: String = "s1", run: String = "r1", seq: Int? = nil, ts: String = "2026-12-03T08:30:00Z", _ data: [String: Any] = [:]) -> GolemEvent {
    nextSeq += 1
    let object: [String: Any] = [
        "type": type, "seq": seq ?? nextSeq, "session_id": session, "run_id": run, "ts": ts, "data": data,
    ]
    return try! JSONDecoder().decode(GolemEvent.self, from: JSONSerialization.data(withJSONObject: object))
}

private func todos(_ states: [String]) -> GolemEvent {
    event("todos.updated", [
        "todos": states.enumerated().map { ["id": "\($0.offset)", "text": "step \($0.offset + 1)", "status": $0.element] },
    ])
}

private func helperStarted(_ call: String, _ index: Int, _ label: String) -> GolemEvent {
    event("helper.started", [
        "agent": "worker", "call_id": call, "helper_id": "h\(index)", "index": index, "label": label, "model": "m",
        "pick_reason": "", "wish": "",
    ])
}

private func session(_ id: String, _ status: String, at: String? = nil, parent: String? = nil) -> InboxSession {
    var row = InboxSession(sessionId: id, status: status, updatedAt: at)
    row.parentSessionId = parent
    return row
}

// MARK: - Which run

@Test func aRunStartedOnThePhoneComesBeforeANewerOne() {
    let sessions = [
        session("mine", "running", at: "2026-12-03T08:00:00Z"),
        session("newer", "running", at: "2026-12-03T09:00:00Z"),
    ]
    #expect(pickBarRun(phoneStarted: ["mine"], sessions: sessions, runs: []) == "mine")
    #expect(pickBarRun(phoneStarted: [], sessions: sessions, runs: []) == "newer")
}

@Test func theNewestPhoneRunWinsAndAnEndedOneIsSkipped() {
    let sessions = [session("a", "running"), session("b", "running"), session("c", "idle")]
    #expect(pickBarRun(phoneStarted: ["a", "b"], sessions: sessions, runs: []) == "b")
    #expect(pickBarRun(phoneStarted: ["a", "c"], sessions: sessions, runs: []) == "a")
}

@Test func nothingRunningPicksNothing() {
    #expect(pickBarRun(phoneStarted: ["a"], sessions: [session("a", "idle")], runs: []) == nil)
}

@Test func aHelperSessionAndAWorkflowRunAreNotPicked() {
    let runs = [
        RunLike(sessionId: "wf", kind: "workflow", status: .running, startedAt: "2026-12-03T10:00:00Z"),
        RunLike(sessionId: "routine", kind: "routine", status: .running, startedAt: "2026-12-03T07:00:00Z"),
    ]
    let sessions = [session("helper", "running", at: "2026-12-03T11:00:00Z", parent: "lead")]
    #expect(pickBarRun(phoneStarted: [], sessions: sessions, runs: runs) == "routine")
}

@Test func aSessionOnlyTheEventsKnowRunsIsPicked() {
    #expect(pickBarRun(phoneStarted: ["new"], sessions: [], runs: [], locallyRunning: ["new"]) == "new")
}

@Test func aSessionWhoseEventsSayItEndedIsNotPicked() {
    let sessions = [session("a", "running", at: "2026-12-03T09:00:00Z"), session("b", "running", at: "2026-12-03T08:00:00Z")]
    #expect(pickBarRun(phoneStarted: [], sessions: sessions, runs: [], knownIdle: ["a"]) == "b")
}

// MARK: - Progress and words

@Test func progressIsTodosDoneOfTodosListed() {
    var watch = RunWatch(sessionId: "s1")
    watch.apply(event("run.started"))
    #expect(watch.progress == nil)
    watch.apply(todos(["done", "in_progress", "pending", "pending"]))
    #expect(watch.progress == RunProgress(done: 1, total: 4))
    #expect(watch.progress?.percent == 25)
    #expect(watch.stepLine == "Step 2 of 4 \u{b7} step 2")
}

@Test func withoutTodosHelpersEndedOfHelpersStartedIsTheProgress() {
    var watch = RunWatch(sessionId: "s1")
    watch.apply(event("run.started"))
    watch.apply(helperStarted("c1", 0, "fixes"))
    watch.apply(helperStarted("c1", 1, "breaking"))
    watch.apply(event("helper.ended", [
        "answer_tokens": 1, "call_id": "c1", "cost_usd": 0, "duration_ms": 1, "index": 0, "model_calls": 1, "stopped": "done",
        "tokens": 1, "working_ms": 1,
    ]))
    #expect(watch.progress == RunProgress(done: 1, total: 2))
}

@Test func withNothingKnownTheProgressIsNilAndTheLineSaysWhatTheToolDoes() {
    var watch = RunWatch(sessionId: "s1")
    watch.apply(event("run.started"))
    #expect(watch.progress == nil)
    #expect(watch.stepLine == "Working\u{2026}")
    watch.apply(event("tool.requested", ["call_id": "t1", "message_id": "m", "name": "shell", "args": [:]]))
    #expect(watch.stepLine == "Running a command")
    watch.apply(event("tool.completed", [
        "call_id": "t1", "duration_ms": 1, "failed": false, "preview": "", "summary": "ok", "truncated": false,
    ]))
    #expect(watch.stepLine == "Working\u{2026}")
}

@Test func anApprovalMakesTheLineSayWaiting() {
    var watch = RunWatch(sessionId: "s1")
    watch.apply(event("run.started"))
    watch.apply(event("approval.needed", [
        "call_id": "t1", "name": "shell", "args": [:], "source": "rule", "subject": "rm",
    ]))
    #expect(watch.running && watch.waiting)
    #expect(watch.stepLine == "Waiting for your answer")
}

// MARK: - Lanes

@Test func aRunWithoutHelpersHasOneLaneAndWithHelpersOnePerHelperAndTheLead() {
    var watch = RunWatch(sessionId: "s1")
    watch.apply(event("run.started"))
    #expect(watch.lanes.map(\.title) == ["Main"])
    watch.apply(helperStarted("c1", 0, "fixes"))
    watch.apply(event("helper.step", [
        "call_id": "c1", "calls": 1, "index": 0, "name": "grep", "status": "running", "step_id": "x", "summary": "grouping 9 fixes",
    ]))
    watch.apply(helperStarted("c1", 1, "breaking"))
    watch.apply(event("helper.state", ["call_id": "c1", "index": 1, "state": "waiting", "line": "needs an answer"]))
    let lanes = watch.lanes
    #expect(lanes.map(\.title) == ["Main", "Helper \u{b7} fixes", "Helper \u{b7} breaking"])
    #expect(lanes[1].line == "grouping 9 fixes")
    #expect(lanes[1].state == .running)
    #expect(lanes[2].state == .waiting)
    #expect(lanes[2].line == "needs an answer")
}

// MARK: - Replay

@Test func anEventSeenBeforeIsSkipped() {
    var watch = RunWatch(sessionId: "s1")
    let started = event("run.started", seq: 5)
    watch.apply(started)
    watch.apply(event("run.completed", seq: 6))
    #expect(!watch.running)
    // A replay from the start brings the old events back; they change nothing.
    watch.apply(started)
    #expect(!watch.running)
}

@Test func anotherSessionsEventChangesNothing() {
    var watch = RunWatch(sessionId: "s1")
    watch.apply(event("run.started", session: "s2"))
    #expect(!watch.running)
}

// MARK: - The bar

@Test func theBarRunsThenTurnsGreenForAFinishedRunAndGoesForAStoppedOne() {
    var watch = RunWatch(sessionId: "s1")
    watch.apply(event("run.started"))
    #expect(barState(watch, showEnd: true)?.kind == .running)
    watch.apply(event("run.completed"))
    let done = barState(watch, showEnd: true)
    #expect(done?.kind == .done)
    #expect(done?.step == "Done \u{b7} tap to read the result")
    #expect(barState(watch, showEnd: false) == nil)

    var stopped = RunWatch(sessionId: "s1")
    stopped.apply(event("run.started"))
    stopped.apply(event("run.cancelled", ["reason": "user"]))
    #expect(barState(stopped, showEnd: true) == nil)

    var failed = RunWatch(sessionId: "s1")
    failed.apply(event("run.started"))
    failed.apply(event("run.failed", ["message": "no model"]))
    #expect(barState(failed, showEnd: true)?.kind == .failed)
}

@Test func anOldEndIsNotFresh() {
    let now = parseTime("2026-12-03T08:31:00Z")!
    #expect(isFreshEnd("2026-12-03T08:30:30Z", now: now))
    #expect(!isFreshEnd("2026-12-03T08:00:00Z", now: now))
    #expect(isFreshEnd(nil, now: now))
}

// MARK: - The model

private actor ScriptedChannel: SessionChannel {
    private var continuation: AsyncStream<GolemEvent>.Continuation?
    private(set) var attached: [String] = []
    private(set) var detached: [String] = []
    private(set) var cancelled: [String] = []

    func events() -> AsyncStream<GolemEvent> {
        let (stream, continuation) = AsyncStream<GolemEvent>.makeStream(bufferingPolicy: .unbounded)
        self.continuation = continuation
        return stream
    }
    func emit(_ event: GolemEvent) { continuation?.yield(event) }
    func attach(sessionId: String) async throws { attached.append(sessionId) }
    func detach(sessionId: String) async { detached.append(sessionId) }
    func send(sessionId: String, text: String) async throws -> String { "r1" }
    func cancel(runId: String) async throws { cancelled.append(runId) }
    func create(folder: String?) async throws -> String { "new" }
    func rename(sessionId: String, title: String) async throws -> String { title }
    func close(sessionId: String) async throws {}
    private(set) var forked: [String] = []
    func fork(sessionId: String, atMessageId: String) async throws -> String {
        forked.append("\(sessionId)@\(atMessageId)")
        return "fork1"
    }
}

private func eventually(_ what: String, sourceLocation: SourceLocation = #_sourceLocation, _ check: @MainActor () async -> Bool) async {
    let deadline = Date().addingTimeInterval(5)
    while Date() < deadline {
        if await check() { return }
        try? await Task.sleep(nanoseconds: 10_000_000)
    }
    Issue.record("timed out waiting for \(what)", sourceLocation: sourceLocation)
}

@MainActor @Test func theModelShowsARunStopsItAndKeepsTheDoneBar() async {
    let channel = ScriptedChannel()
    let model = RunBarModel(now: { parseTime("2026-12-03T08:30:05Z").map { Date(timeIntervalSince1970: $0 / 1000) }! }, doneSeconds: 0.3)
    model.connect(channel)
    let following = Task { await model.follow("s1") }
    await eventually("attach") { await channel.attached == ["s1"] }
    await channel.emit(event("run.started"))
    await channel.emit(todos(["done", "pending"]))
    await eventually("the running bar") { model.state?.kind == .running && model.state?.progress?.done == 1 }
    #expect(model.state?.runId == "r1")

    await model.stop()
    #expect(await channel.cancelled == ["r1"])

    await channel.emit(event("run.completed"))
    await eventually("the done bar") { model.state?.kind == .done }
    // The same end, replayed, does not bring the bar back once it is gone.
    await eventually("the done bar goes") { model.state == nil }
    following.cancel()
    await eventually("detach") { await channel.detached == ["s1"] }
}

@MainActor @Test func aStoppedRunLeavesNoBar() async {
    let channel = ScriptedChannel()
    let model = RunBarModel()
    model.connect(channel)
    let following = Task { await model.follow("s1") }
    await eventually("attach") { await channel.attached == ["s1"] }
    await channel.emit(event("run.started"))
    await eventually("the bar") { model.state != nil }
    await channel.emit(event("run.cancelled", ["reason": "user"]))
    await eventually("no bar") { model.state == nil }
    following.cancel()
}

@MainActor @Test func theModelRemembersWhatThePhoneStartedAndForgetsOnUnpair() {
    let model = RunBarModel()
    model.noteStarted(sessionID: "a")
    model.noteStarted(sessionID: "b")
    model.noteStarted(sessionID: "a")
    #expect(model.phoneStarted == ["b", "a"])
    model.connect(nil)
    #expect(model.phoneStarted.isEmpty)
}

// MARK: - Shared attach

@Test func theSharedChannelDetachesOnlyWhenTheLastFollowerLetsGo() async throws {
    let base = ScriptedChannel()
    let sent = Sent()
    let shared = SharedSessionChannel(base, sent: { id in Task { await sent.add(id) } })
    try await shared.attach(sessionId: "s1")
    try await shared.attach(sessionId: "s1")
    #expect(await base.attached == ["s1", "s1"])
    await shared.detach(sessionId: "s1")
    #expect(await base.detached.isEmpty)
    await shared.detach(sessionId: "s1")
    #expect(await base.detached == ["s1"])

    // Branching goes through to the Mac's own channel, not the protocol's default that throws.
    #expect(try await shared.fork(sessionId: "s1", atMessageId: "m1") == "fork1")
    #expect(await base.forked == ["s1@m1"])

    _ = try await shared.send(sessionId: "s2", text: "hi")
    await eventually("sent") { await sent.ids == ["s2"] }
}

private actor Sent {
    private(set) var ids: [String] = []
    func add(_ id: String) { ids.append(id) }
}
