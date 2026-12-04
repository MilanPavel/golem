#if DEBUG
import Foundation
import GolemKit
import os

/// A Mac that keeps a log for each session, replays it on attach, and answers a reply, a cancel and a new
/// task the way the daemon does, with events. For the UI tests.
///
/// - `s1`: a long transcript (40 questions). A new message arrives a few seconds after it is opened.
/// - `f6`: a long Claude Code session whose `attach` fails as a dropped link does, after its replay.
/// - `s2`: a short one with a tool step and todos.
/// - `f1`: a chat that reads folded: a work log of five steps, an edit with a diff, answers to branch from.
/// - `f2`: a run that waits on a read-only call (Allow once answers it in place). `f4`: one that waits on a shell
///   command (Review). `fork-N`: what Branch from here makes.
/// - `run1`: a routine run still going. `run2`: a routine run that finished with a morning brief.
/// - `rb1`: a task running with todos and two helpers, for the running-task bar and its sheet.
actor FakeSessionChannel: SessionChannel {
    private var log: [String: [GolemEvent]] = [:]
    private var attached: Set<String> = []
    private var subscribers: [UUID: AsyncStream<GolemEvent>.Continuation] = [:]
    private var counter = 0
    /// The phone's copy of what this Mac sent, as the real connection keeps it.
    nonisolated let store: EventStore? = try? EventStore(
        url: FileManager.default.temporaryDirectory.appendingPathComponent("golem-ui-\(UUID().uuidString)/events.sqlite"))

    /// False for a Mac that cannot be reached: every call fails as it does without a link.
    private nonisolated let reachableFlag: OSAllocatedUnfairLock<Bool>
    private var reachable: Bool { reachableFlag.withLock { $0 } }
    /// Texts the phone sent to this Mac, in order, so a test can tell a message went out once.
    private(set) var sentTexts: [String] = []

    nonisolated var isReachable: Bool { reachableFlag.withLock { $0 } }
    nonisolated func setReachable(_ value: Bool) { reachableFlag.withLock { $0 = value } }

    init(reachable: Bool = true) {
        reachableFlag = OSAllocatedUnfairLock(initialState: reachable)
        log["s7"] = Self.cachedChat()
        log["s1"] = Self.long()
        log["f6"] = Self.long(session: "f6")
        log["s2"] = Self.short()
        log["s3"] = Self.blocks()
        log["f1"] = Self.folded()
        log["f2"] = Self.askingRead()
        log["f4"] = Self.askingShell()
        log["run1"] = Self.runningRoutine()
        log["run2"] = Self.morningBrief()
        log["rb1"] = Self.runningWithHelpers()
    }

    /// Puts the events of `s2` in the phone's copy, as if the chat had been opened before.
    nonisolated static func keepShortChat(in store: EventStore) {
        for event in short() {
            guard let seq = event.seq, let json = stash.withLock({ $0[seq] }) else { continue }
            store.record(sessionID: "s2", seq: seq, json: json)
        }
    }

    func events() -> AsyncStream<GolemEvent> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<GolemEvent>.makeStream(bufferingPolicy: .unbounded)
        subscribers[id] = continuation
        continuation.onTermination = { [weak self] _ in Task { await self?.drop(id) } }
        return stream
    }

    private func drop(_ id: UUID) { subscribers[id] = nil }

    func attach(sessionId: String) async throws {
        _ = try await attach(sessionId: sessionId, afterSeq: 0)
    }

    /// Replays what came after `afterSeq`. The whole of `s7` takes three seconds, as a long chat does over the relay.
    func attach(sessionId: String, afterSeq: Int) async throws -> SessionAttach {
        guard reachable else { throw SessionFailure.failed(SessionFailure.unreachableMessage) }
        attached.insert(sessionId)
        if sessionId == "s7", afterSeq == 0 { try? await Task.sleep(nanoseconds: 3_000_000_000) }
        for event in log[sessionId] ?? [] where (event.seq ?? 0) > afterSeq { publish(event) }
        // A 20 MB session: the replay arrives, then the link drops before the reply to `attach` does.
        if sessionId == "f6" { throw SessionFailure.failed("Your Mac is not reachable.") }
        if sessionId == "s1" {
            Task {
                try? await Task.sleep(nanoseconds: 6_000_000_000)
                self.append("s1", [Self.assistant("s1", "late", "A new note arrived while you were reading.", run: "late-run")])
            }
        }
        return SessionAttach(lastSeq: log[sessionId]?.last?.seq)
    }

    func detach(sessionId: String) async {
        attached.remove(sessionId)
    }

    func send(sessionId: String, text: String) async throws -> String {
        // Nothing leaves a phone that has no link, as the real channel says.
        guard reachable else { throw SessionFailure.failed(SessionFailure.notSentMessage) }
        sentTexts.append(text)
        counter += 1
        let run = "reply-\(counter)"
        let id = "reply-\(counter)"
        append(sessionId, [
            Self.event(sessionId, "message.completed", run, Self.message("\(id)-u", role: "user", text: text)),
            Self.event(sessionId, "run.started", run, [:], ts: Self.now()),
        ])
        Task {
            try? await Task.sleep(nanoseconds: 300_000_000)
            self.append(sessionId, [
                Self.assistant(sessionId, id, "Got it: \(text)" + (made[sessionId].map { " (\($0))" } ?? ""), run: run),
                Self.event(sessionId, "run.completed", run, [:], ts: Self.now()),
            ])
        }
        return run
    }

    func cancel(runId: String) async throws {
        for (session, events) in log {
            for event in events.reversed() {
                if case .runStarted(let started) = event, started.runID == runId {
                    append(session, [Self.event(session, "run.cancelled", runId, ["reason": "user"])])
                    return
                }
            }
        }
    }

    func create(folder: String?) async throws -> String {
        try await create(folder: folder, model: nil)
    }

    /// Ready models, the first the default.
    func models() async throws -> [ModelChoice] {
        [
            ModelChoice(ref: "anthropic/sonnet-5.5", label: "Sonnet 5.5", detail: "default, anthropic", isDefault: true),
            ModelChoice(ref: "ollama/qwen3.8", label: "qwen3.8 local", detail: "local, free", isDefault: false),
        ]
    }

    /// Where and with what each new session was made, which its first reply says, so a UI test can see it.
    private var made: [String: String] = [:]

    func create(folder: String?, model: String?) async throws -> String {
        counter += 1
        let id = "new\(counter)"
        let parts = [folder.map { "in \($0)" }, model.map { "with \($0)" }].compactMap { $0 }
        if !parts.isEmpty { made[id] = parts.joined(separator: " ") }
        return id
    }

    /// What the Chats tab asked for, as `session.rename` and `session.close` would carry it.
    private(set) var renames: [String: String] = [:]
    private(set) var closed: [String] = []

    func rename(sessionId: String, title: String) async throws -> String {
        let stored = String(title.prefix(60))
        renames[sessionId] = stored
        return stored
    }

    func close(sessionId: String) async throws {
        closed.append(sessionId)
    }

    func fork(sessionId: String, atMessageId: String) async throws -> String {
        counter += 1
        let id = "fork-\(counter)"
        log[id] = [
            Self.event(id, "message.completed", "fk", Self.message("fu", role: "user", text: "Branched from \(atMessageId)")),
            Self.event(id, "run.started", "fk", [:]),
            Self.event(id, "message.completed", "fk", Self.message("fa", role: "assistant", text: "Branched from here.")),
            Self.event(id, "run.completed", "fk", [:]),
        ]
        return id
    }

    private func append(_ session: String, _ events: [GolemEvent]) {
        log[session, default: []].append(contentsOf: events)
        guard attached.contains(session) else { return }
        for event in events { publish(event) }
    }

    private func publish(_ event: GolemEvent) {
        if let id = event.sessionID, let seq = event.seq, let json = Self.stash.withLock({ $0[seq] }) {
            store?.record(sessionID: id, seq: seq, json: json)
        }
        for continuation in subscribers.values { continuation.yield(event) }
    }

    // MARK: - Fixtures

    /// The Mac's clock, for events that must read as just now.
    private static func now() -> String { ISO8601DateFormatter().string(from: Date()) }

    /// Each event gets the next `seq`, so a client that skips what it has seen still takes every new one.
    private nonisolated(unsafe) static var lastSeq = 0
    private static let seqLock = NSLock()
    /// The JSON of each event by `seq`, which the phone's copy keeps.
    private static let stash = OSAllocatedUnfairLock(initialState: [Int: Data]())

    private static func event(
        _ session: String, _ type: String, _ run: String?, _ data: [String: Any], ts: String = "2026-11-21T08:30:00Z"
    ) -> GolemEvent {
        let seq = seqLock.withLock { () -> Int in
            lastSeq += 1
            return lastSeq
        }
        let object: [String: Any] = [
            "type": type, "seq": seq, "session_id": session, "run_id": run ?? "", "ts": ts, "data": data,
        ]
        // The fixtures are written here, so a bad one is a bug in this file.
        let data = try! JSONSerialization.data(withJSONObject: object)
        stash.withLock { $0[seq] = data }
        return try! JSONDecoder().decode(GolemEvent.self, from: data)
    }

    private static func message(_ id: String, role: String, text: String) -> [String: Any] {
        ["message_id": id, "role": role, "text": text, "interrupted": false]
    }

    private static func assistant(_ session: String, _ id: String, _ text: String, run: String) -> GolemEvent {
        event(session, "message.completed", run, message(id, role: "assistant", text: text))
    }

    private static func long(session: String = "s1") -> [GolemEvent] {
        var events: [GolemEvent] = []
        for index in 1...40 {
            let run = "run-\(index)"
            events.append(event(session, "message.completed", run, message("q\(index)", role: "user", text: "Question \(index)")))
            events.append(event(session, "run.started", run, [:]))
            events.append(event(session, "message.started", run, ["message_id": "a\(index)", "role": "assistant"]))
            if index % 3 == 0 {
                events.append(event(session, "tool.requested", run, [
                    "call_id": "c\(index)", "message_id": "a\(index)", "name": "read_file", "args": ["path": "notes.txt"],
                ]))
                events.append(event(session, "tool.completed", run, [
                    "call_id": "c\(index)", "duration_ms": 3, "failed": false, "preview": "1| a", "summary": "42 lines",
                    "truncated": false,
                ]))
            }
            events.append(event(session, "message.completed", run, message(
                "a\(index)", role: "assistant", text: "Answer \(index). It has **bold** words and enough text to wrap onto a second line of the screen.")))
            events.append(event(session, "run.completed", run, [:]))
        }
        return events
    }

    /// Twelve questions and answers.
    private static func cachedChat() -> [GolemEvent] {
        (1...12).flatMap { index -> [GolemEvent] in
            let run = "c-run-\(index)"
            return [
                event("s7", "message.completed", run, message("cq\(index)", role: "user", text: "Cached question \(index)")),
                event("s7", "run.started", run, [:]),
                assistant("s7", "ca\(index)", "Cached answer \(index).", run: run),
                event("s7", "run.completed", run, [:]),
            ]
        }
    }

    private static func short() -> [GolemEvent] {
        [
            event("s2", "message.completed", "r1", message("u1", role: "user", text: "Upgrade httpx")),
            event("s2", "run.started", "r1", [:]),
            event("s2", "message.started", "r1", ["message_id": "m1", "role": "assistant"]),
            event("s2", "tool.requested", "r1", [
                "call_id": "t1", "message_id": "m1", "name": "shell", "args": ["command": "uv lock --upgrade"],
            ]),
            event("s2", "tool.failed", "r1", ["call_id": "t1", "message": "exit 1"]),
            event("s2", "todos.updated", "r1", ["todos": [
                ["id": "1", "text": "Bump the pin", "status": "done"],
                ["id": "2", "text": "Run the tests", "status": "in_progress"],
            ]]),
            event("s2", "message.completed", "r1", message("m1", role: "assistant", text: "The lock failed; trying again.")),
            event("s2", "run.completed", "r1", [:]),
        ]
    }

    private static func tool(
        _ session: String, _ run: String, _ message: String, _ id: String, _ name: String, _ args: [String: Any],
        ms: Int, summary: String, diff: String? = nil
    ) -> [GolemEvent] {
        var done: [String: Any] = [
            "call_id": id, "duration_ms": ms, "failed": false, "preview": "", "summary": summary, "truncated": false,
        ]
        if let diff { done["diff"] = diff }
        return [
            event(session, "tool.requested", run, ["call_id": id, "message_id": message, "name": name, "args": args]),
            event(session, "tool.completed", run, done),
        ]
    }

    /// `f1`: five read steps in two messages, an edit with its diff, and two answers.
    private static func folded() -> [GolemEvent] {
        let diff = """
        --- a/packages/relay/src/bun/server.test.ts
        +++ b/packages/relay/src/bun/server.test.ts
        @@ -41,7 +41,9 @@
           const mac = await open("/v1/mac");
           const macId = await login(mac.ws, mac.inbox, "mac");
        -  await new Promise((r) => setTimeout(r, 30));
        +  // Wait for the relay's answer, not a fixed time.
        +  mac.ws.send(JSON.stringify({ type: "push" }));
        +  await next(mac.inbox, 2);
           const dev = await open("/v1/device");

        """
        var events: [GolemEvent] = [
            Self.modelSelected("f1"),
            event("f1", "message.completed", "r1", message("u1", role: "user", text: "Fix the flaky relay test")),
            event("f1", "run.started", "r1", [:]),
            event("f1", "message.started", "r1", ["message_id": "a1", "role": "assistant"]),
        ]
        events.append(event("f1", "message.completed", "r1", message(
            "a1", role: "assistant", text: "Let me read the relay and its test first.")))
        events += tool("f1", "r1", "a1", "c1", "read_file", ["path": "packages/relay/src/bun/server.ts"], ms: 12, summary: "210 lines")
        events += tool("f1", "r1", "a1", "c2", "read_file", ["path": "packages/relay/src/bun/server.test.ts"], ms: 9, summary: "88 lines")
        events += tool("f1", "r1", "a1", "c3", "grep", ["pattern": "setTimeout"], ms: 40, summary: "3 matches")
        events.append(event("f1", "message.started", "r1", ["message_id": "a2", "role": "assistant"]))
        events += tool("f1", "r1", "a2", "c4", "read_file", ["path": "packages/relay/src/bun/queue.ts"], ms: 8, summary: "64 lines")
        events += tool("f1", "r1", "a2", "c5", "read_file", ["path": "packages/relay/package.json"], ms: 4, summary: "30 lines")
        events += tool("f1", "r1", "a2", "c6", "read_file", ["path": "packages/relay/src/bun/index.ts"], ms: 5, summary: "12 lines")
        events += tool("f1", "r1", "a2", "c7", "glob", ["pattern": "packages/relay/**/*.test.ts"], ms: 22, summary: "4 files")
        events.append(event("f1", "message.completed", "r1", message("a2", role: "assistant", text: "")))
        events.append(event("f1", "message.started", "r1", ["message_id": "a3", "role": "assistant"]))
        events += tool(
            "f1", "r1", "a3", "c8", "edit_file", ["path": "packages/relay/src/bun/server.test.ts"], ms: 31,
            summary: "edited", diff: diff)
        events.append(event("f1", "message.completed", "r1", message(
            "a3", role: "assistant",
            text: "I changed the test to **wait for the relay's answer** instead of a fixed time. Shall I run it 20 times?")))
        events.append(event("f1", "run.completed", "r1", [:]))
        return events
    }

    private static func modelSelected(_ session: String) -> GolemEvent {
        let object: [String: Any] = [
            "type": "model.selected", "seq": 1, "session_id": session, "run_id": NSNull(), "ts": "2026-11-21T08:30:00Z",
            "data": ["model_name": "qwen3.8", "model_profile": "local", "reason": "user"],
        ]
        let data = try! JSONSerialization.data(withJSONObject: object)
        return try! JSONDecoder().decode(GolemEvent.self, from: data)
    }

    private static func asking(_ session: String, _ run: String, _ user: String, name: String, args: [String: Any], subject: String)
        -> [GolemEvent]
    {
        [
            event(session, "message.completed", run, message("u1", role: "user", text: user)),
            event(session, "run.started", run, [:]),
            event(session, "message.started", run, ["message_id": "m1", "role": "assistant"]),
            event(session, "tool.requested", run, ["call_id": "k1", "message_id": "m1", "name": name, "args": args]),
            event(session, "approval.needed", run, [
                "call_id": "k1", "message_id": "m1", "name": name, "args": args, "source": "built-in default",
                "subject": subject,
            ]),
        ]
    }

    /// `f2`: the run waits on reading a file, which needs no Face ID.
    private static func askingRead() -> [GolemEvent] {
        asking("f2", "rf2", "Upgrade httpx", name: "read_file", args: ["path": "pyproject.toml"], subject: "pyproject.toml")
    }

    /// `f4`: the run waits on a shell command, which opens the sheet.
    private static func askingShell() -> [GolemEvent] {
        asking(
            "f4", "rf4", "Update the plan", name: "shell", args: ["command": "git push origin main --force-with-lease"],
            subject: "git push origin main --force-with-lease")
    }

    private static func runningRoutine() -> [GolemEvent] {
        [
            event("run1", "message.completed", "rr", message("u1", role: "user", text: "Summarize the open PRs")),
            event("run1", "run.started", "rr", [:]),
            event("run1", "message.started", "rr", ["message_id": "m1", "role": "assistant"]),
            event("run1", "message.delta", "rr", ["message_id": "m1", "text": "Fetching the open PRs"]),
        ]
    }

    /// `rb1`: a release task, step 2 of 4, with a helper that groups fixes and one that waits for an answer.
    private static func runningWithHelpers() -> [GolemEvent] {
        let t = now()
        return [
            event("rb1", "message.completed", "rb-run", message("u1", role: "user", text: "Write the release notes"), ts: t),
            event("rb1", "run.started", "rb-run", [:], ts: t),
            event("rb1", "todos.updated", "rb-run", ["todos": [
                ["id": "1", "text": "Collect the commits", "status": "done"],
                ["id": "2", "text": "Sort the commits", "status": "in_progress"],
                ["id": "3", "text": "Check for breaking changes", "status": "pending"],
                ["id": "4", "text": "Write the notes", "status": "pending"],
            ]], ts: t),
            event("rb1", "helper.started", "rb-run", [
                "agent": "worker", "call_id": "d1", "helper_id": "h0", "index": 0, "label": "fixes", "model": "m",
                "pick_reason": "", "wish": "",
            ], ts: t),
            event("rb1", "helper.step", "rb-run", [
                "call_id": "d1", "calls": 2, "index": 0, "name": "grep", "status": "running", "step_id": "x1",
                "summary": "grouping 9 fixes",
            ], ts: t),
            event("rb1", "helper.started", "rb-run", [
                "agent": "worker", "call_id": "d1", "helper_id": "h1", "index": 1, "label": "breaking", "model": "m",
                "pick_reason": "", "wish": "",
            ], ts: t),
            event("rb1", "helper.state", "rb-run", [
                "call_id": "d1", "index": 1, "state": "waiting", "line": "checking for breaking changes",
            ], ts: t),
        ]
    }

    /// `s3`: one answer with every block kind and a code line far wider than the screen.
    private static func blocks() -> [GolemEvent] {
        let text = """
        # Release notes
        Version **0.23** is out, see `CHANGELOG.md` and [the site](https://heygolem.dev).

        ## What changed
        - The relay is *ready* for **Fly.io**
        - The iPhone stays connected
        - `golem serve` has a new flag

        ### Steps to update
        1. Pull the latest code
        2. Run `just check`
        3. Restart the daemon

        > Tip: run the update at night, nobody is waiting for the Mac then.

        ```bash
        golem serve --relay wss://relay.heygolem.dev --pair --name "my very long device name" --log-level debug --no-browser
        ```
        That is all.
        """
        return [
            event("s3", "message.completed", "r1", message("u1", role: "user", text: "Write the release notes")),
            event("s3", "run.started", "r1", [:]),
            event("s3", "message.completed", "r1", message("m1", role: "assistant", text: text)),
            event("s3", "run.completed", "r1", [:]),
        ]
    }

    private static func morningBrief() -> [GolemEvent] {
        [
            event("run2", "message.completed", "mb", message("u1", role: "user", text: "Write the morning brief")),
            event("run2", "run.started", "mb", [:]),
            event("run2", "message.completed", "mb", message(
                "m1", role: "assistant",
                text: "Good morning.\nPRs: 6 open, 2 waiting on you.\nCI: 2 failing on main.\nLinear: 3 assigned.")),
            event("run2", "run.completed", "mb", [:]),
        ]
    }
}
#endif
