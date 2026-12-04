import Foundation

// The chat, v2: the steps of a turn folded into a few things to read. Consecutive tool steps become one
// work log ("Read 5 files, ran 2 searches"); a call that waits for an answer, or was answered, and an
// edit with a diff, stand apart so they can be answered and opened in place.

/// One thing in a golem turn, in the order it happened.
public enum TurnItem: Identifiable {
    /// A message of golem with text.
    case answer(ChatMessage)
    /// Consecutive tool steps, folded.
    case log(WorkLog)
    /// A call that waits for an answer, or has one.
    case approval(ToolBlock)
    /// An edit that carries its change.
    case diff(ToolBlock)

    public var id: String {
        switch self {
        case .answer(let message): "answer-\(message.id)"
        case .log(let log): "log-\(log.id)"
        case .approval(let tool): "approval-\(tool.callId)"
        case .diff(let tool): "diff-\(tool.callId)"
        }
    }
}

/// Tool steps that ran one after another, with nothing in between that needs the reader.
public struct WorkLog: Identifiable {
    public var steps: [ToolBlock]

    /// The first step's call id, which stays the same while the log grows.
    public var id: String { steps.first?.callId ?? "" }
    /// "Read 5 files, ran 2 searches".
    public var summary: String { workSummary(steps) }
    /// Some step has not finished: the log shows a spinner.
    public var isRunning: Bool { steps.contains { stepMark($0) == .run || stepMark($0) == .wait } }
    public var hasFailure: Bool { steps.contains(where: stepFailed) }
    /// "1 step", "5 steps".
    public var count: String { stepCount(steps.count) }
}

/// The items of one golem turn. A message with text is an answer; its tool calls follow it. Tool calls
/// fold into a log until one asks for an answer (or has been answered), or is an edit with a diff.
public func turnItems(_ steps: [ChatMessage]) -> [TurnItem] {
    var items: [TurnItem] = []
    var pending: [ToolBlock] = []

    func flush() {
        if !pending.isEmpty { items.append(.log(WorkLog(steps: pending))) }
        pending = []
    }

    for message in steps {
        if !message.text.isEmpty { flush(); items.append(.answer(message)) }
        for tool in message.tools ?? [] {
            if tool.approval != nil {
                flush()
                items.append(.approval(tool))
                if diffPreview(of: tool) != nil { items.append(.diff(tool)) }
            } else if diffPreview(of: tool) != nil {
                flush()
                items.append(.diff(tool))
            } else {
                pending.append(tool)
            }
        }
    }
    flush()
    return items
}

private func plural(_ count: Int, _ one: String, _ many: String) -> String {
    "\(count) \(count == 1 ? one : many)"
}

/// The kind a tool counts under, in the words of the summary.
private func kind(of name: String) -> (key: String, words: (Int) -> String) {
    if name.hasPrefix("mcp__") {
        let parts = name.dropFirst(5).components(separatedBy: "__")
        let server = parts.first.flatMap { $0.isEmpty ? nil : $0 } ?? "mcp"
        return ("mcp:\(server)", { plural($0, "\(server) call", "\(server) calls") })
    }
    switch name {
    case "read_file": return ("read", { "read \(plural($0, "file", "files"))" })
    case "list_dir", "glob", "grep": return ("search", { "ran \(plural($0, "search", "searches"))" })
    case "web_search": return ("web", { "ran \(plural($0, "web search", "web searches"))" })
    case "web_fetch": return ("fetch", { "fetched \(plural($0, "page", "pages"))" })
    case "write_file", "edit_file": return ("edit", { "edited \(plural($0, "file", "files"))" })
    case "shell", "shell_unsandboxed": return ("shell", { "ran \(plural($0, "command", "commands"))" })
    case "delegate": return ("delegate", { plural($0, "helper", "helpers") })
    default: return ("other", { plural($0, "other step", "other steps") })
    }
}

/// The tools counted by kind, in the order each kind first shows: `Read 5 files, ran 2 searches`.
/// A failure count ends it: `, 1 failed`. Empty with no tools.
public func workSummary(_ tools: [ToolBlock]) -> String {
    var order: [String] = []
    var counts: [String: Int] = [:]
    var words: [String: (Int) -> String] = [:]
    for tool in tools {
        let (key, make) = kind(of: tool.name)
        if counts[key] == nil { order.append(key); words[key] = make }
        counts[key, default: 0] += 1
    }
    var parts = order.compactMap { key in words[key].map { $0(counts[key] ?? 0) } }
    guard !parts.isEmpty else { return "" }
    let failed = tools.filter(stepFailed).count
    if failed > 0 { parts.append("\(failed) failed") }
    let text = parts.joined(separator: ", ")
    return text.prefix(1).uppercased() + text.dropFirst()
}

/// What one step shows next to its name: the file, command, pattern, address or query it was about.
public func stepSubject(_ tool: ToolBlock) -> String? {
    for key in ["path", "command", "pattern", "query", "url", "name", "task"] {
        if let text = tool.args[key]?.value as? String, !text.isEmpty {
            return text.split(whereSeparator: \.isNewline).first.map(String.init) ?? text
        }
    }
    return nil
}

/// `3 ms`, `1.2 s`, `38 s`, `2 min 5 s`. Nil when the call has not finished.
public func stepTime(_ ms: Int?) -> String? {
    guard let ms else { return nil }
    if ms < 1_000 { return "\(ms) ms" }
    if ms < 10_000 { return String(format: "%.1f s", Double(ms) / 1_000) }
    let seconds = Int((Double(ms) / 1_000).rounded())
    if seconds < 60 { return "\(seconds) s" }
    return "\(seconds / 60) min \(seconds % 60) s"
}

// MARK: - The diff card

public enum DiffLineKind: Sendable, Equatable {
    case added, removed, context, hunk
}

public struct DiffLine: Sendable, Equatable {
    public var kind: DiffLineKind
    /// The line without its `+`, `-` or space.
    public var text: String
}

/// An edit's change, read from a unified diff.
public struct DiffPreview: Sendable, Equatable {
    public var file: String
    public var added: Int
    public var removed: Int
    public var lines: [DiffLine]

    /// The first lines of the change, for the card: no hunk headers.
    public func head(_ count: Int = 5) -> [DiffLine] {
        Array(lines.filter { $0.kind != .hunk }.prefix(count))
    }
}

/// Reads a unified diff. The file is the `+++` line, else `fallbackFile`. Nil when there is no change to show.
public func parseDiff(_ diff: String, fallbackFile: String? = nil) -> DiffPreview? {
    var file = fallbackFile
    var lines: [DiffLine] = []
    var added = 0
    var removed = 0
    var inHunk = false
    for raw in diff.split(separator: "\n", omittingEmptySubsequences: false) {
        let line = String(raw)
        if !inHunk, line.hasPrefix("+++ ") {
            var name = String(line.dropFirst(4)).split(separator: "\t").first.map(String.init) ?? ""
            if name.hasPrefix("b/") { name = String(name.dropFirst(2)) }
            if !name.isEmpty, name != "/dev/null" { file = name }
        } else if !inHunk, line.hasPrefix("--- ") || line.hasPrefix("diff ") || line.hasPrefix("index ") {
            continue
        } else if line.hasPrefix("@@") {
            inHunk = true
            lines.append(DiffLine(kind: .hunk, text: line))
        } else if inHunk {
            if line.hasPrefix("+") {
                added += 1
                lines.append(DiffLine(kind: .added, text: String(line.dropFirst())))
            } else if line.hasPrefix("-") {
                removed += 1
                lines.append(DiffLine(kind: .removed, text: String(line.dropFirst())))
            } else if !line.hasPrefix("\\") {
                lines.append(DiffLine(kind: .context, text: String(line.dropFirst())))
            }
        }
    }
    while lines.last?.kind == .context, lines.last?.text.isEmpty == true { lines.removeLast() }
    guard added + removed > 0 else { return nil }
    return DiffPreview(file: file ?? "file", added: added, removed: removed, lines: lines)
}

/// The change a call carries, or nil when its events brought none.
public func diffPreview(of tool: ToolBlock) -> DiffPreview? {
    guard let diff = tool.diff, !diff.isEmpty else { return nil }
    return parseDiff(diff, fallbackFile: tool.args["path"]?.value as? String)
}

// MARK: - The inline approval

extension ApprovalRequest {
    /// The question for a call in the transcript. `origin` is the chat's title.
    public init(tool: ToolBlock, sessionId: String, origin: String, folder: String?) {
        func text(_ key: String) -> String? {
            guard let value = tool.args[key]?.value as? String, !value.isEmpty else { return nil }
            return value
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        let json = (try? encoder.encode(tool.args)).flatMap { String(data: $0, encoding: .utf8) } ?? ""
        let isShell = tool.name == "shell" || tool.name == "shell_unsandboxed"
        self.init(
            sessionId: sessionId, callId: tool.callId, name: tool.name, command: isShell ? text("command") : nil,
            subject: tool.approval?.subject ?? text("command") ?? text("path"), diff: tool.diff,
            argsText: tool.args.isEmpty ? "" : json, path: text("path"), folder: folder, origin: origin,
            source: tool.approval?.source ?? "")
    }
}

/// How much care a call asks for, 1 to 3, as the three bars of the card. Reading is 1. Changing files in
/// the session's folder and an ordinary shell command are 2. A command that deletes, forces or pushes, a
/// change outside the folder, an MCP tool that is not read-only and a tool the app does not know are 3.
public func approvalRisk(_ request: ApprovalRequest) -> Int {
    let name = request.name
    let reads = [
        "read_file", "list_dir", "glob", "grep", "git_status", "git_diff", "git_log", "web_fetch", "web_search",
        "read_artifact", "todo_write",
    ]
    if reads.contains(name) { return 1 }
    if name == "shell" || name == "shell_unsandboxed" {
        let command = request.command ?? ""
        let sharp = ["rm ", "sudo", "--force", " -f ", "push", "reset --hard", "chmod", "curl", "| sh"]
        return name == "shell_unsandboxed" || sharp.contains(where: command.contains) ? 3 : 2
    }
    if name.hasPrefix("mcp__") { return request.mcpReadOnly == true ? 1 : 3 }
    if name == "write_file" || name == "edit_file" { return isRiskyApproval(request) ? 3 : 2 }
    return 3
}

/// What the iPhone says of a question nobody answered in golem: never "Denied".
public let answeredInTerminalText = "Answered in the terminal"

/// The quiet line of an answered call: `Allowed once`, `Always allowed`, `Denied`. `fromPhone` adds
/// ` from the iPhone`; an answer the transcript only heard about says no more than what was decided.
public func approvalAnswerText(_ decision: Decision, fromPhone: Bool, elsewhere: Bool = false) -> String {
    if elsewhere { return answeredInTerminalText }
    let base: String
    switch decision {
    case .deny: base = "Denied"
    case .allowAlways: base = "Always allowed"
    default: base = "Allowed once"
    }
    return fromPhone ? "\(base) from the iPhone" : base
}

/// The headline of a card that asks about a call: `Run a shell command`, `Edit src/cart.ts`.
public func approvalTitle(_ request: ApprovalRequest) -> String {
    let file = request.path.map { $0.split(separator: "/").last.map(String.init) ?? $0 }
    switch request.name {
    case "shell", "shell_unsandboxed": return "Run a shell command"
    case "edit_file": return file.map { "Edit \($0)" } ?? "Edit a file"
    case "write_file": return file.map { "Write \($0)" } ?? "Write a file"
    case "read_file": return file.map { "Read \($0)" } ?? "Read a file"
    default: return "Use \(displayToolName(request.name))"
    }
}
