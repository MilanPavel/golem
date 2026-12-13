import Foundation
import Observation

// The running-task bar and its sheet: which run to follow, how far along it is, and what each lane (the
// lead and its helpers) is doing. The pieces are pure; `RunBarModel` follows one session's events with them.

// MARK: - Which run

/// The session the bar follows: a run or turn started from this phone first (the newest of those that is
/// still running), else the newest running one. Nil when nothing runs.
///
/// A session counts as running when the Mac's list says so (a helper's own session does not count: its
/// lead does), when `run.list` says so (a workflow run has no session to open, so it does not count), or
/// when the phone's own events say so (`locallyRunning`), which is faster than the list. A session whose
/// own events say its run ended (`knownIdle`) does not count, whatever a list that is behind says.
public func pickBarRun(
    phoneStarted: [String], sessions: [InboxSession], runs: [RunLike], locallyRunning: Set<String> = [],
    knownIdle: Set<String> = []
) -> String? {
    var running: [(id: String, at: Double, order: Int)] = []
    var seen = Set<String>()
    func add(_ id: String, _ at: String?) {
        guard !knownIdle.contains(id), seen.insert(id).inserted else { return }
        running.append((id, at.flatMap(parseTime) ?? -.infinity, running.count))
    }
    for session in sessions where session.status == "running" && session.parentSessionId == nil {
        add(session.sessionId, session.updatedAt)
    }
    for run in runs where run.status == .running && run.kind != "workflow" { add(run.sessionId, run.startedAt) }
    for id in locallyRunning.sorted() { add(id, nil) }
    guard !running.isEmpty else { return nil }
    let ids = Set(running.map(\.id))
    if let mine = phoneStarted.last(where: ids.contains) { return mine }
    return running.min { left, right in
        left.at == right.at ? left.order < right.order : left.at > right.at
    }?.id
}

// MARK: - Progress

/// Steps done of steps known.
public struct RunProgress: Equatable, Sendable {
    public var done: Int
    public var total: Int

    public init(done: Int, total: Int) {
        self.done = done
        self.total = total
    }

    public var fraction: Double { total > 0 ? min(1, Double(done) / Double(total)) : 0 }
    /// `62`, for the ring's middle and a lane's corner.
    public var percent: Int { Int((fraction * 100).rounded()) }
}

/// The todos done of the todos listed; else the helpers ended of the helpers started; else nil, and the
/// ring turns without a fill.
public func barProgress(todos: [TodoItem], helpers: [HelperLane]) -> RunProgress? {
    if !todos.isEmpty { return RunProgress(done: todos.filter { $0.status == .done }.count, total: todos.count) }
    if !helpers.isEmpty { return RunProgress(done: helpers.filter(\.ended).count, total: helpers.count) }
    return nil
}

// MARK: - Lanes

public enum LaneState: String, Sendable, Equatable {
    case queued, running, waiting, done, failed
}

/// One helper of the run, as its `helper.*` events tell it.
public struct HelperLane: Equatable, Sendable, Identifiable {
    public var id: String
    public var label: String
    public var state: LaneState = .running
    /// What its latest tool call was.
    public var step: String?

    public var ended: Bool { state == .done || state == .failed }
}

/// A row of the sheet: the lead, or one helper.
public struct RunLane: Equatable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var line: String
    /// Nil when the lane's progress is not known: its bar moves without a fill.
    public var fraction: Double?
    public var state: LaneState

    /// What the lane's corner says: `62%`, or the state for a lane with no fraction.
    public var corner: String {
        if let fraction { return "\(Int((fraction * 100).rounded()))%" }
        return state == .running ? "" : state.rawValue
    }
}

private func toolPhrase(_ name: String) -> String {
    switch name {
    case "shell": return "running a command"
    case "read_file": return "reading a file"
    case "write_file", "edit_file": return "editing a file"
    case "list_dir", "glob", "grep": return "searching files"
    case "web_search": return "searching the web"
    case "web_fetch": return "fetching a page"
    case "delegate": return "waiting for helpers"
    default: return "using \(displayToolName(name))"
    }
}

// MARK: - One session's run, from its events

public enum RunEnd: Equatable, Sendable {
    case done
    case failed(String)
    case stopped
}

/// What the bar knows of one session's latest run. Folding is idempotent per `seq`: an event the watch
/// has seen is skipped, so a second attach that replays the log changes nothing.
public struct RunWatch: Equatable {
    public let sessionId: String
    public private(set) var running = false
    public private(set) var runId: String?
    /// The run waits for an answer about a tool call.
    public private(set) var waiting = false
    public private(set) var todos: [TodoItem] = []
    public private(set) var helpers: [HelperLane] = []
    /// How the latest run ended; nil while it runs.
    public private(set) var end: RunEnd?
    public private(set) var endedRunId: String?
    /// When the run ended, as the Mac wrote it.
    public private(set) var endedAt: String?
    private var tool: String?
    private var toolCallId: String?
    private var lastSeq = 0

    public init(sessionId: String) {
        self.sessionId = sessionId
    }

    public mutating func apply(_ event: GolemEvent) {
        guard event.sessionID == sessionId else { return }
        if let seq = event.seq {
            guard seq > lastSeq else { return }
            lastSeq = seq
        }
        switch event {
        case .runStarted(let event):
            running = true
            runId = event.runID
            end = nil
            waiting = false
            todos = []
            helpers = []
            tool = nil
            toolCallId = nil
        case .runCompleted(let event): finish(.done, event.runID, event.ts)
        case .runFailed(let event): finish(.failed(event.data.message), event.runID, event.ts)
        case .runCancelled(let event): finish(.stopped, event.runID, event.ts)
        case .approvalNeeded(let event):
            running = true
            waiting = true
            runId = event.runID
        case .approvalResolved:
            waiting = false
        case .todosUpdated(let event):
            todos = event.data.todos.map { TodoItem(id: $0.id, text: $0.text, status: $0.status) }
        case .toolRequested(let event) where event.data.parentCallID == nil:
            tool = event.data.name
            toolCallId = event.data.callID
        case .toolStarted(let event) where event.data.parentCallID == nil:
            toolCallId = event.data.callID
        case .toolCompleted(let event) where event.data.callID == toolCallId:
            clearTool()
        case .toolFailed(let event) where event.data.callID == toolCallId:
            clearTool()
        case .helperStarted(let event):
            update(helper: event.data.callID, event.data.index, label: event.data.label) { $0.state = .running }
        case .helperState(let event):
            update(helper: event.data.callID, event.data.index) {
                switch event.data.state {
                case .queued: $0.state = .queued
                case .running: $0.state = .running
                case .waiting:
                    $0.state = .waiting
                    if let line = event.data.line, !line.isEmpty { $0.step = line }
                }
            }
        case .helperStep(let event):
            update(helper: event.data.callID, event.data.index) {
                if $0.ended { return }
                let what = event.data.summary.flatMap { $0.isEmpty ? nil : $0 } ?? toolPhrase(event.data.name)
                $0.step = what
                if $0.state == .waiting || $0.state == .queued { $0.state = .running }
            }
        case .helperEnded(let event):
            update(helper: event.data.callID, event.data.index) {
                switch event.data.stopped {
                case .done: $0.state = .done
                default: $0.state = .failed
                }
            }
        default:
            break
        }
    }

    private mutating func finish(_ how: RunEnd, _ id: String?, _ ts: String) {
        running = false
        waiting = false
        end = how
        endedRunId = id ?? runId
        endedAt = ts
        clearTool()
    }

    private mutating func clearTool() {
        tool = nil
        toolCallId = nil
    }

    private mutating func update(
        helper callId: String, _ index: Int, label: String? = nil, _ change: (inout HelperLane) -> Void
    ) {
        let id = "\(callId)#\(index)"
        let at = helpers.firstIndex { $0.id == id }
        var lane = at.map { helpers[$0] } ?? HelperLane(id: id, label: label ?? "helper \(index + 1)")
        if let label, !label.isEmpty { lane.label = label }
        change(&lane)
        if let at { helpers[at] = lane } else { helpers.append(lane) }
    }

    /// The tool the lead runs now, as words.
    public var toolWords: String? { tool.map(toolPhrase) }

    public var progress: RunProgress? { barProgress(todos: todos, helpers: helpers) }

    /// The bar's second line: `Step 2 of 4 · comparing step times`, else what the tool call does.
    public var stepLine: String {
        if waiting { return "Waiting for your answer" }
        if !todos.isEmpty {
            let done = todos.filter { $0.status == .done }.count
            let current = todos.first { $0.status == .inProgress } ?? todos.first { $0.status != .done }
            if let current { return "Step \(min(done + 1, todos.count)) of \(todos.count) \u{b7} \(current.text)" }
            return "All \(todos.count) steps done"
        }
        if let toolWords { return toolWords.prefix(1).uppercased() + String(toolWords.dropFirst()) }
        return running ? "Working\u{2026}" : ""
    }

    /// The sheet's rows: the lead first, then one per helper. A run with no helpers has the one lane.
    public var lanes: [RunLane] {
        let leadState: LaneState = waiting ? .waiting : running ? .running : .done
        var lanes = [RunLane(id: "main", title: "Main", line: stepLine, fraction: leadFraction, state: leadState)]
        for helper in helpers {
            let fraction: Double? = helper.ended ? 1 : nil
            let line = helper.step ?? (helper.state == .queued ? "queued" : "starting\u{2026}")
            lanes.append(RunLane(
                id: helper.id, title: "Helper \u{b7} \(helper.label)", line: line, fraction: fraction, state: helper.state))
        }
        return lanes
    }

    private var leadFraction: Double? {
        if !todos.isEmpty { return RunProgress(done: todos.filter { $0.status == .done }.count, total: todos.count).fraction }
        return running ? nil : 1
    }
}

// MARK: - What the bar shows

public enum BarKind: String, Sendable, Equatable {
    case running, done, failed
}

public struct BarState: Equatable, Sendable {
    public var sessionId: String
    public var kind: BarKind
    public var runId: String?
    public var progress: RunProgress?
    public var step: String
    public var lanes: [RunLane]
}

/// How long the green "Done" bar stays.
public let BAR_DONE_SECONDS: Double = 10

/// The bar of one session's watch: nil when it neither runs nor ended just now.
public func barState(_ watch: RunWatch, showEnd: Bool) -> BarState? {
    if watch.running {
        return BarState(
            sessionId: watch.sessionId, kind: .running, runId: watch.runId, progress: watch.progress,
            step: watch.stepLine, lanes: watch.lanes)
    }
    guard showEnd, let end = watch.end else { return nil }
    switch end {
    case .done:
        return BarState(
            sessionId: watch.sessionId, kind: .done, runId: watch.endedRunId, progress: RunProgress(done: 1, total: 1),
            step: "Done \u{b7} tap to read the result", lanes: watch.lanes)
    case .failed(let message):
        return BarState(
            sessionId: watch.sessionId, kind: .failed, runId: watch.endedRunId, progress: nil,
            step: "Failed \u{b7} \(message)", lanes: watch.lanes)
    case .stopped:
        return nil
    }
}

/// Whether an end the Mac wrote at `ts` is recent enough to be shown. A replay of an old run is not. An
/// unreadable time passes, and so does a phone clock that is behind: it only costs nothing.
public func isFreshEnd(_ ts: String?, now: Double, window: Double = 60) -> Bool {
    guard let ts, let at = parseTime(ts) else { return true }
    return now - at <= window * 1000
}

// MARK: - Following a session

/// Follows the session the bar shows: attaches it, folds its events, and keeps the green "Done" bar for
/// ten seconds. The screen decides which session through `pickBarRun`.
@MainActor @Observable
public final class RunBarModel {
    /// What the bar shows now, or nil for no bar.
    public private(set) var state: BarState?
    /// Why the last Stop failed.
    public private(set) var stopError: String?
    /// Sessions the phone sent a message to, oldest first.
    public private(set) var phoneStarted: [String] = []
    /// Sessions whose events say they run, which the Mac's list may not say yet.
    public private(set) var locallyRunning: Set<String> = []
    /// Sessions whose events say their latest run ended.
    public private(set) var knownIdle: Set<String> = []

    @ObservationIgnored private var channel: (any SessionChannel)?
    @ObservationIgnored private var shownEnds: Set<String> = []
    @ObservationIgnored private var doneTask: Task<Void, Never>?
    @ObservationIgnored private var watches: [String: RunWatch] = [:]
    @ObservationIgnored private let now: () -> Date
    @ObservationIgnored private let doneSeconds: Double

    public init(now: @escaping () -> Date = Date.init, doneSeconds: Double = BAR_DONE_SECONDS) {
        self.now = now
        self.doneSeconds = doneSeconds
    }

    /// The Mac to follow; nil forgets everything, as unpairing does.
    public func connect(_ channel: (any SessionChannel)?) {
        self.channel = channel
        if channel == nil {
            doneTask?.cancel()
            state = nil
            watches = [:]
            phoneStarted = []
            locallyRunning = []
            knownIdle = []
            shownEnds = []
        }
    }

    /// The phone sent a message or made a task in this session.
    public func noteStarted(sessionID: String) {
        phoneStarted.removeAll { $0 == sessionID }
        phoneStarted.append(sessionID)
        locallyRunning.insert(sessionID)
        knownIdle.remove(sessionID)
    }

    /// Follows `sessionID` until the task is cancelled; nil follows nothing. Detaches at the end.
    public func follow(_ sessionID: String?) async {
        guard let channel else { return }
        guard let sessionID else {
            if state?.kind == .running { state = nil }
            return
        }
        // What was read before is kept: a replay of the same log changes nothing, so following the session
        // again after the pick moved does not start over.
        // A bar for another session goes; a green one stays until its time is up.
        if state?.sessionId != sessionID, state?.kind == .running { state = nil }
        let events = await channel.events()
        let attach = Task { try? await channel.attach(sessionId: sessionID) }
        for await event in events {
            guard event.sessionID == sessionID else { continue }
            // One watch per session, read and written here each time: two follows of one session (the pick
            // moved and came back) must not fold into copies of their own.
            var watch = watches[sessionID] ?? RunWatch(sessionId: sessionID)
            watch.apply(event)
            watches[sessionID] = watch
            show(watch)
        }
        attach.cancel()
        Task { await channel.detach(sessionId: sessionID) }
    }

    private func show(_ watch: RunWatch) {
        if watch.running {
            locallyRunning.insert(watch.sessionId)
            knownIdle.remove(watch.sessionId)
            state = barState(watch, showEnd: false)
            return
        }
        locallyRunning.remove(watch.sessionId)
        if watch.end != nil { knownIdle.insert(watch.sessionId) }
        guard let endedRun = watch.endedRunId ?? watch.runId, watch.end != nil else { return }
        let key = "\(watch.sessionId)/\(endedRun)"
        guard !shownEnds.contains(key) else {
            if state?.sessionId == watch.sessionId, state?.kind == .running { state = nil }
            return
        }
        let fresh = isFreshEnd(watch.endedAt, now: now().timeIntervalSince1970 * 1000)
        shownEnds.insert(key)
        guard fresh, let ended = barState(watch, showEnd: true) else {
            if state?.sessionId == watch.sessionId, state?.kind == .running { state = nil }
            return
        }
        state = ended
        doneTask?.cancel()
        let seconds = doneSeconds
        doneTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            guard !Task.isCancelled else { return }
            self?.dismiss()
        }
    }

    /// Hides the green bar.
    public func dismiss() {
        doneTask?.cancel()
        if state?.kind != .running { state = nil }
    }

    /// `run.cancel` for the run on the bar. The bar goes when the Mac's cancel event arrives.
    public func stop() async {
        guard let channel, let runId = state?.runId, state?.kind == .running else { return }
        stopError = nil
        do {
            try await channel.cancel(runId: runId)
        } catch let failure as SessionFailure {
            stopError = failure.message
        } catch {
            stopError = "The run could not be stopped."
        }
    }
}

// MARK: - One attach per session, shared

/// Counts the screens that follow each session, so the bar and the chat can both follow one: the Mac is told
/// to detach only when the last of them lets go. It tells the bar when the phone sends a message.
public final class SharedSessionChannel: SessionChannel, @unchecked Sendable {
    private let base: any SessionChannel
    private let lock = NSLock()
    private var counts: [String: Int] = [:]
    private let sent: @Sendable (String) -> Void

    /// `sent` is called with the session id after each message the phone sends.
    public init(_ base: any SessionChannel, sent: @escaping @Sendable (String) -> Void = { _ in }) {
        self.base = base
        self.sent = sent
    }

    public func events() async -> AsyncStream<GolemEvent> { await base.events() }

    public func attach(sessionId: String) async throws {
        lock.withLock { counts[sessionId, default: 0] += 1 }
        do {
            try await base.attach(sessionId: sessionId)
        } catch {
            release(sessionId)
            throw error
        }
    }

    public func attach(sessionId: String, afterSeq: Int) async throws -> SessionAttach {
        lock.withLock { counts[sessionId, default: 0] += 1 }
        do {
            return try await base.attach(sessionId: sessionId, afterSeq: afterSeq)
        } catch {
            release(sessionId)
            throw error
        }
    }

    public func detach(sessionId: String) async {
        if release(sessionId) { await base.detach(sessionId: sessionId) }
    }

    /// True when no one follows the session any more.
    @discardableResult
    private func release(_ id: String) -> Bool {
        lock.withLock {
            let left = max(0, (counts[id] ?? 0) - 1)
            counts[id] = left == 0 ? nil : left
            return left == 0
        }
    }

    public func send(sessionId: String, text: String) async throws -> String {
        let run = try await base.send(sessionId: sessionId, text: text)
        sent(sessionId)
        return run
    }

    public func send(sessionId: String, text: String, files: [String]) async throws -> String {
        let run = try await base.send(sessionId: sessionId, text: text, files: files)
        sent(sessionId)
        return run
    }

    public func cancel(runId: String) async throws { try await base.cancel(runId: runId) }
    public func create(folder: String?) async throws -> String { try await base.create(folder: folder) }
    public func create(folder: String?, model: String?) async throws -> String {
        try await base.create(folder: folder, model: model)
    }
    public func models() async throws -> [ModelChoice] { try await base.models() }
    public func rename(sessionId: String, title: String) async throws -> String {
        try await base.rename(sessionId: sessionId, title: title)
    }
    public func close(sessionId: String) async throws { try await base.close(sessionId: sessionId) }
    public func fork(sessionId: String, atMessageId: String) async throws -> String {
        try await base.fork(sessionId: sessionId, atMessageId: atMessageId)
    }
}
