#if DEBUG
import Foundation
import GolemKit

/// For the UI tests: `-uiTestFakePairing` swaps the relay and the Mac for scripted ones, and the
/// Keychain for memory, so a test needs no network and leaves nothing behind.
enum DebugEnvironment {
    static func fromLaunchArguments() -> AppEnvironment? {
        let arguments = ProcessInfo.processInfo.arguments
        guard arguments.contains("-uiTestFakePairing") else { return nil }
        // `-uiTestScenario <name>` starts already paired, with the Mac in that state.
        var scenario = FakeScenario.empty
        var paired: PairedMac?
        if let at = arguments.firstIndex(of: "-uiTestScenario"), at + 1 < arguments.count,
           let named = FakeScenario(rawValue: arguments[at + 1]) {
            scenario = named
            paired = PairedMac(
                relayURL: URL(string: "wss://relay.example.com")!, macSigningKey: Data(), macNoiseKey: Data(),
                name: "Studio Mac")
        }
        return AppEnvironment(
            store: InMemoryMacStore(paired),
            pairing: { FakePairing() },
            link: { _ in FakeLink(scenario: scenario) },
            authenticator: FakeAuthenticator(),
            deviceName: "iPhone 16",
            network: { AsyncStream { $0.yield(scenario != .offline) } })
    }
}

/// A pairing that always works: connecting, then the words, then paired.
struct FakePairing: PairingService {
    static let words = ["kiln", "otter", "maple"]

    func pair(with link: PairLink) -> AsyncThrowingStream<PairingStep, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                continuation.yield(.connecting)
                try? await Task.sleep(nanoseconds: 300_000_000)
                continuation.yield(.words(Self.words))
                // The owner confirming on the Mac, a moment later.
                try? await Task.sleep(nanoseconds: 1_500_000_000)
                guard !Task.isCancelled else { return }
                // The real service saves the Mac before it says `.paired`. The fake has no store of its own.
                continuation.yield(.paired(macName: link.macName))
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}

/// What the fake Mac shows, set by `-uiTestScenario <name>`.
enum FakeScenario: String {
    /// Connected, two idle chats, nothing waiting or running.
    case empty
    /// Two sessions wait for an approval.
    case needs
    /// Claude Code: one session asks to read a file (a swipe allows it), another is idle.
    case claude
    /// A safe read waits first (a swipe allows it), then a shell command (a swipe is refused).
    case safe
    /// One run in progress and one finished today, nothing waiting.
    case activity
    /// Five automation runs today at different times, with mixed results, and one still going.
    case automations
    /// One task running, with todos and two helpers: the running-task bar and its sheet.
    case runbar
    /// Six chats in three folders: one runs, one waits, three are idle, and one (`f6`) is a long Claude Code session.
    case folders
    /// The Mac cannot be reached.
    case disconnected
    /// Starts empty; an approval arrives a moment after launch, as a summary from the Mac.
    case live
    /// Two sessions wait; a moment after launch the Mac goes to sleep, and answers queue.
    case asleep
    /// Like `asleep`, with the phone's network off and the relay out of reach.
    case offline
    /// One chat (`s7`) whose full replay takes three seconds, so only a copy kept on the phone opens at once.
    case cached
    /// Starts with no link and a saved copy: a chat list (`s2` is kept on the phone, `s9` is not), Home's
    /// approval and one run today.
    case stored
    /// Like `stored`, then the link comes back some seconds after a message is queued (`-uiTestOnlineAfterQueue N`,
    /// 8 by default): a message typed offline is pending, then sent.
    case outbox

    /// Whether the phone starts with no link and a saved copy.
    var startsOffline: Bool { self == .stored || self == .outbox }
}

/// A Mac that is connected and has two sessions, or whatever the scenario says.
@MainActor
final class FakeLink: MacLink {
    private let scenario: FakeScenario
    private let sessionChannelFake: FakeSessionChannel
    let pendingAnswers: PendingAnswers

    // Called from the app model, on the main actor.
    nonisolated init(scenario: FakeScenario = .empty) {
        self.scenario = scenario
        sessionChannelFake = FakeSessionChannel(reachable: !scenario.startsOffline)
        pendingAnswers = MainActor.assumeIsolated { PendingAnswers() }
    }

    var sessionChannel: any SessionChannel { sessionChannelFake }
    var eventStore: EventStore? { sessionChannelFake.store }

    /// The `stored` scenario: what the phone saved the last time the Mac answered.
    func prepareStore() async {
        guard scenario.startsOffline, let store = sessionChannelFake.store else { return }
        FakeSessionChannel.keepShortChat(in: store)
        let chats = [
            Self.approval("s1", title: "Fix the flaky test", subject: "rm -rf build", minutesAgo: 90),
            Self.chat("s2", "Upgrade httpx", "idle", in: "/Users/me/code/golem", minutesAgo: 60),
            Self.chat("s9", "Porto trip ideas", "idle", in: "/Users/me/notes", minutesAgo: 60 * 26),
        ]
        let runs = [
            RunLike(
                sessionId: "run2", kind: "routine", routine: "morning-brief", trigger: "schedule", status: .succeeded,
                startedAt: Self.iso(300), endedAt: Self.iso(240), summary: "Three PRs need a look.")
        ]
        await store.save(chats: chats, runs: runs, at: Date().addingTimeInterval(-3600))
    }

    /// Seconds between the first queued message and the link coming back, from `-uiTestOnlineAfterQueue`.
    private nonisolated static var onlineAfterQueue: Double {
        let arguments = ProcessInfo.processInfo.arguments
        if let at = arguments.firstIndex(of: "-uiTestOnlineAfterQueue"), at + 1 < arguments.count,
           let seconds = Double(arguments[at + 1]) { return seconds }
        return 8
    }

    private nonisolated static func iso(_ secondsAgo: TimeInterval) -> String {
        ISO8601DateFormatter().string(from: Date().addingTimeInterval(-secondsAgo))
    }

    private nonisolated static func chat(
        _ id: String, _ title: String, _ status: String, in folder: String, minutesAgo: Double, step: String? = nil
    ) -> InboxSession {
        var session = InboxSession(sessionId: id, title: title, status: status, updatedAt: iso(minutesAgo * 60))
        session.cwd = folder
        session.step = step
        return session
    }

    /// Chats in `/Users/me/code/golem`, `/Users/me/code/golem-docs` and `/Users/me/notes`.
    private nonisolated static func folderChats() -> [InboxSession] {
        var waiting = approval("f4", title: "Update the plan", subject: "git push", minutesAgo: 3)
        waiting.cwd = "/Users/me/code/golem-docs"
        waiting.waitLine = "Run a shell command"
        return [
            chat("f1", "Fix the flaky relay test", "idle", in: "/Users/me/code/golem", minutesAgo: 40),
            chat("f2", "Upgrade httpx", "running", in: "/Users/me/code/golem", minutesAgo: 1, step: "Running the tests"),
            chat("f3", "Write the release notes", "idle", in: "/Users/me/code/golem-docs", minutesAgo: 120),
            waiting,
            chat("f5", "Plan the week", "idle", in: "/Users/me/notes", minutesAgo: 60 * 30),
            Self.claude(chat("f6", "claude sessions", "idle", in: "/Users/me/code/golem", minutesAgo: 60 * 24 * 3)),
        ]
    }

    /// Two mirrored Claude Code sessions in `/Users/me/code/golem`: one asks to read a file, one is idle.
    private nonisolated static func claudeChats() -> [InboxSession] {
        let pending = InboxPending(
            kind: .approval, since: iso(120), callId: "call-cc1", name: "Read", subject: "README.md",
            source: "Claude Code's rules")
        let asking = InboxSession(
            sessionId: "cc1", title: "iPhone timeline #2233 follow-up", status: "waiting", pending: pending,
            updatedAt: iso(120))
        let quiet = InboxSession(sessionId: "cc2", title: "Claude sessions plan", status: "idle", updatedAt: iso(3600))
        return [asking, quiet].map { claude($0) }
    }

    /// The session as a mirrored Claude Code session in the golem folder.
    private nonisolated static func claude(_ row: InboxSession) -> InboxSession {
        var session = row
        session.cwd = "/Users/me/code/golem"
        session.origin = "claude-code"
        session.external = InboxExternal(tool: "claude-code", live: "idle", readOnly: true)
        return session
    }

    private nonisolated static func approval(_ id: String, title: String, subject: String, minutesAgo: Double) -> InboxSession {
        InboxSession(
            sessionId: id, title: title, status: "waiting",
            pending: InboxPending(
                kind: .approval, since: iso(minutesAgo * 60), callId: "call-\(id)", name: "shell", subject: subject,
                source: "rule: shell"),
            updatedAt: iso(minutesAgo * 60))
    }

    func start() -> AsyncStream<ConnectionState> {
        let scenario = scenario
        return AsyncStream { continuation in
            continuation.yield(.connecting)
            continuation.yield(scenario == .disconnected || scenario.startsOffline ? .macUnreachable : .connected)
            if scenario == .outbox {
                // The Mac comes back a while after the first message is queued, so the test sees it pending.
                let store = eventStore
                let channel = sessionChannelFake
                Task {
                    while let store, await store.outbox().isEmpty { try? await Task.sleep(nanoseconds: 100_000_000) }
                    try? await Task.sleep(nanoseconds: UInt64(Self.onlineAfterQueue * 1_000_000_000))
                    channel.setReachable(true)
                    continuation.yield(.connected)
                }
                return
            }
            guard scenario == .asleep || scenario == .offline else {
                continuation.finish()
                return
            }
            // The Mac goes away after the Inbox has been read, so what was read stays on screen.
            Task {
                try? await Task.sleep(nanoseconds: 1_500_000_000)
                continuation.yield(scenario == .offline ? .relayUnreachable : .macUnreachable)
                continuation.finish()
            }
        }
    }

    func refresh(into list: SessionListModel) async throws {
        switch scenario {
        case .empty, .live:
            list.replace(with: [
                InboxSession(sessionId: "s1", title: "Fix the flaky test", status: "running", updatedAt: "2026-11-21T10:00:00Z"),
                InboxSession(sessionId: "s2", title: "Upgrade httpx", status: "idle", updatedAt: "2026-11-21T09:00:00Z"),
                InboxSession(sessionId: "s3", title: "Release notes", status: "idle", updatedAt: "2026-11-21T08:00:00Z"),
            ])
        case .folders:
            list.replace(with: Self.folderChats())
        case .runbar:
            list.replace(with: [
                InboxSession(sessionId: "rb1", title: "Release notes for Sunday", status: "running", updatedAt: Self.iso(20)),
                InboxSession(sessionId: "s2", title: "Upgrade httpx", status: "idle", updatedAt: Self.iso(3600)),
            ])
        case .needs, .asleep, .offline:
            list.replace(with: [
                Self.approval("s1", title: "Fix the flaky test", subject: "rm -rf build", minutesAgo: 4),
                Self.approval("s2", title: "Upgrade httpx", subject: "uv lock --upgrade", minutesAgo: 1),
            ])
        case .claude:
            list.replace(with: Self.claudeChats())
        case .safe:
            list.replace(with: [
                InboxSession(
                    sessionId: "s4", title: "Read the docs", status: "waiting",
                    pending: InboxPending(
                        kind: .approval, since: Self.iso(300), callId: "call-s4", name: "read_file", subject: "README.md",
                        source: "rule: read"),
                    updatedAt: Self.iso(300)),
                Self.approval("s1", title: "Fix the flaky test", subject: "rm -rf build", minutesAgo: 1),
            ])
        case .stored, .outbox:
            guard scenario == .outbox, sessionChannelFake.isReachable else {
                throw SessionFailure.failed(SessionFailure.unreachableMessage)
            }
            list.replace(with: [Self.chat("s2", "Upgrade httpx", "idle", in: "/Users/me/code/golem", minutesAgo: 60)])
        case .cached:
            list.replace(with: [InboxSession(sessionId: "s7", title: "Cached chat", status: "idle", updatedAt: Self.iso(60))])
        case .activity, .automations, .disconnected:
            list.replace(with: [])
        }
    }

    func refresh(into runs: RunsModel) async throws {
        if scenario == .automations {
            refreshAutomations(into: runs)
            return
        }
        guard scenario == .activity else { return }
        let dayStart = Calendar.current.startOfDay(for: Date()).timeIntervalSince1970
        let formatter = ISO8601DateFormatter()
        func today(_ secondsAgo: TimeInterval) -> String {
            formatter.string(from: Date(timeIntervalSince1970: max(dayStart, Date().timeIntervalSince1970 - secondsAgo)))
        }
        runs.replace(with: [
            RunLike(
                sessionId: "run1", kind: "routine", routine: "pr-digest", trigger: "schedule", status: .running,
                startedAt: Self.iso(75)),
            RunLike(
                sessionId: "run2", kind: "routine", routine: "morning-brief", trigger: "schedule", status: .succeeded,
                startedAt: today(300), endedAt: today(240), summary: "Three PRs need a look."),
        ])
    }

    /// Runs spread over the day so far, so their order on the axis never depends on the time of the test.
    private func refreshAutomations(into runs: RunsModel) {
        let now = Date().timeIntervalSince1970
        let elapsed = max(now - Calendar.current.startOfDay(for: Date()).timeIntervalSince1970, 1000)
        func at(_ share: Double) -> String { Self.iso(elapsed * (1 - share)) }
        func routine(
            _ id: String, _ name: String, _ share: Double, _ status: RunStatus, _ result: String? = nil,
            kind: String = "routine"
        ) -> RunLike {
            RunLike(
                sessionId: id, kind: kind, routine: name, trigger: kind == "routine" ? "schedule" : nil, status: status,
                startedAt: at(share), endedAt: at(share - 0.01),
                summary: status == .failed ? nil : result, reason: status == .failed ? result : nil,
                steps: kind == "workflow" ? 4 : nil)
        }
        runs.replace(with: [
            routine("a1", "morning-brief", 0.1, .succeeded, "Six PRs, two failing builds."),
            routine("a2", "sentry-triage", 0.3, .succeeded, "No new errors."),
            routine("a3", "sentry-triage", 0.5, .failed, "Sentry token expired."),
            routine("a4", "upgrade-dependencies", 0.7, .succeeded, "12 packages are up to date.", kind: "workflow"),
            RunLike(
                sessionId: "a5", kind: "routine", routine: "pr-digest", trigger: "schedule", status: .running,
                startedAt: Self.iso(75)),
            // Yesterday and a detached ask: neither is on today's line.
            RunLike(
                sessionId: "a6", kind: "routine", routine: "dep-report", trigger: "schedule", status: .failed,
                startedAt: Self.iso(86_400 * 1.5), reason: "uv.lock out of date"),
            RunLike(sessionId: "a7", kind: "ask", status: .succeeded, startedAt: Self.iso(600), summary: "Done."),
        ])
    }

    func summaries() -> AsyncStream<InboxSession> {
        let scenario = scenario
        return AsyncStream { continuation in
            guard scenario == .live else { return }
            Task {
                try? await Task.sleep(nanoseconds: 6_000_000_000)
                continuation.yield(Self.approval("s3", title: "Deploy the docs", subject: "git push", minutesAgo: 0))
            }
        }
    }

    func stop() async {}

    func macInfo() async throws -> MacInfo {
        MacInfo(version: "0.24.0", defaultModel: "Sonnet 5.5")
    }

    var approvals: any ApprovalChannel {
        scenario == .asleep || scenario == .offline ? FakeOfflineChannel(pending: pendingAnswers) : FakeApprovalChannel()
    }

    /// A shell call whose command is the subject the fake session says.
    func approvalRequest(for item: InboxItem, folder: String?) async -> ApprovalRequest {
        if item.callId == "call-s4" {
            return ApprovalRequest(
                sessionId: item.answerSessionId, callId: "call-s4", name: "read_file", subject: "README.md",
                path: "README.md", folder: "~/code/shop", origin: item.sessionTitle, source: "rule: read")
        }
        if item.callId == "call-cc1" {
            return ApprovalRequest(
                sessionId: item.answerSessionId, callId: "call-cc1", name: "Read", subject: "README.md",
                path: "README.md", folder: "~/code/golem", origin: item.sessionTitle, source: "Claude Code's rules",
                fromClaude: true)
        }
        let command = Self.commands[item.callId ?? ""] ?? "true"
        return ApprovalRequest(
            sessionId: item.answerSessionId, callId: item.callId ?? "", name: "shell", command: command, subject: command,
            folder: "~/code/shop", origin: item.sessionTitle, source: item.source ?? "built-in default")
    }

    private nonisolated static let commands = [
        "call-s1": "rm -rf build", "call-s2": "uv lock --upgrade", "call-s3": "git push",
    ]
}

/// Face ID that always passes.
struct FakeAuthenticator: ApprovalAuthenticator {
    func isAvailable() -> Bool { true }
    func confirm(reason: String) async -> Bool { true }
}

/// A Mac that takes every answer, and answers the call `call-elsewhere` itself a second after the sheet opens.
struct FakeApprovalChannel: ApprovalChannel {
    func respond(sessionId: String, callId: String, decision: Decision) async throws {
        try? await Task.sleep(nanoseconds: 100_000_000)
    }

    func resolutions() -> AsyncStream<ApprovalResolution> {
        AsyncStream { continuation in
            let task = Task {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                guard !Task.isCancelled else { return }
                continuation.yield(ApprovalResolution(
                    sessionId: "s1", callId: "call-elsewhere", decision: .deny, device: nil))
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}

/// A Mac that is away: every answer waits, as the real channel does when the outbox takes it.
struct FakeOfflineChannel: ApprovalChannel {
    let pending: PendingAnswers

    func respond(sessionId: String, callId: String, decision: Decision) async throws {
        await pending.record(sessionId: sessionId, callId: callId, decision: decision)
        throw ApprovalFailure.queued
    }

    func resolutions() -> AsyncStream<ApprovalResolution> { AsyncStream { _ in } }
}

/// The approvals the debug menu opens.
enum DebugApprovals {
    static let all: [(id: String, label: String, request: ApprovalRequest)] = [
        ("shell", "Shell command", ApprovalRequest(
            sessionId: "s1", callId: "call-shell", name: "shell", command: "git push origin main --force-with-lease",
            subject: "git push origin main --force-with-lease", folder: "~/code/shop", origin: "Fix the flaky test",
            source: "built-in default")),
        ("edit", "Edit a file in the folder", ApprovalRequest(
            sessionId: "s1", callId: "call-edit", name: "edit_file", subject: "src/cart.ts",
            diff: "--- a/src/cart.ts\n+++ b/src/cart.ts\n@@ -10,3 +10,3 @@\n-  retry(2)\n+  retry(3)\n",
            path: "src/cart.ts", folder: "~/code/shop", origin: "Fix the flaky test", source: "built-in default")),
        ("mcp", "MCP tool", ApprovalRequest(
            sessionId: "s1", callId: "call-mcp", name: "mcp__linear__create_issue",
            argsText: "{\n  \"team\": \"Web\",\n  \"title\": \"NPE in checkout\"\n}", folder: "~/code/shop",
            origin: "NPE in checkout", source: "built-in default")),
        ("claude", "Claude Code command", ApprovalRequest(
            sessionId: "cc1", callId: "call-claude", name: "Bash", command: "git push -u origin fix/timeline-midnight",
            subject: "git push -u origin fix/timeline-midnight", folder: "~/code/golem",
            origin: "iPhone timeline #2233 follow-up", source: "Claude Code's rules", fromClaude: true)),
        ("elsewhere", "Answered on the Mac", ApprovalRequest(
            sessionId: "s1", callId: "call-elsewhere", name: "read_file", subject: "README.md", path: "README.md",
            folder: "~/code/shop", origin: "Upgrade httpx", source: "built-in default")),
    ]
}

/// A review step that takes every answer.
struct FakeReviewResponder: ReviewResponder {
    func answer(_ answer: ReviewAnswer, for review: ReviewRequest) async throws {}
}
#endif
