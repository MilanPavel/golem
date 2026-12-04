import Foundation
import Testing
@testable import GolemKit

// The folded chat: tool steps into one log, the counts text, the diff of an edit, the risk bars.

private func args(_ json: String = "{}") -> [String: JSONAny] {
    (try? JSONDecoder().decode([String: JSONAny].self, from: Data(json.utf8))) ?? [:]
}

private func tool(
    _ name: String, _ id: String, status: ToolStatus = .done, json: String = "{}", diff: String? = nil
) -> ToolBlock {
    var block = ToolBlock(callId: id, name: name, args: args(json), status: status)
    block.diff = diff
    return block
}

private func message(_ id: String, text: String = "", tools: [ToolBlock] = []) -> ChatMessage {
    ChatMessage(id: id, role: .assistant, text: text, streaming: false, tools: tools.isEmpty ? nil : tools)
}

private let editDiff = "--- a/src/cart.ts\n+++ b/src/cart.ts\n@@ -10,3 +10,3 @@\n a\n-  retry(2)\n+  retry(3)\n c\n"

@Test func consecutiveStepsAcrossMessagesAreOneLog() {
    let items = turnItems([
        message("m1", tools: [tool("read_file", "1"), tool("read_file", "2")]),
        message("m2", tools: [tool("grep", "3")]),
    ])
    #expect(items.count == 1)
    guard case .log(let log) = items[0] else { Issue.record("not a log"); return }
    #expect(log.steps.map(\.callId) == ["1", "2", "3"])
    #expect(log.id == "1")
}

@Test func anAnswerEndsTheLogAndTheNextStepsStartAnother() {
    let items = turnItems([
        message("m1", text: "Looking.", tools: [tool("read_file", "1")]),
        message("m2", text: "Done.", tools: [tool("shell", "2")]),
    ])
    let kinds = items.map { item -> String in
        switch item {
        case .answer: "answer"
        case .log: "log"
        case .approval: "approval"
        case .diff: "diff"
        }
    }
    #expect(kinds == ["answer", "log", "answer", "log"])
}

@Test func aWaitingCallStandsApartAndSplitsTheLog() {
    var waiting = tool("shell", "2", status: .waiting, json: #"{"command":"rm -rf build"}"#)
    waiting.approval = ToolApproval(source: "built-in default", subject: "rm -rf build")
    let items = turnItems([message("m1", tools: [tool("read_file", "1"), waiting, tool("read_file", "3")])])
    #expect(items.count == 3)
    guard case .log(let first) = items[0], case .approval(let call) = items[1], case .log(let last) = items[2] else {
        Issue.record("wrong order")
        return
    }
    #expect(first.steps.count == 1 && last.steps.count == 1)
    #expect(call.callId == "2")
}

@Test func anAnsweredCallKeepsItsCardAndAnEditWithADiffGetsADiffCard() {
    var edit = tool("edit_file", "2", json: #"{"path":"src/cart.ts"}"#, diff: editDiff)
    edit.approval = ToolApproval(
        source: "built-in default", subject: "src/cart.ts", answer: ApprovalAnswer(decision: .allow, rule: nil, edited: false))
    let plain = tool("write_file", "3", diff: editDiff)
    let items = turnItems([message("m1", tools: [edit, plain])])
    #expect(items.map(\.id) == ["approval-2", "diff-2", "diff-3"])
}

@Test func anEditWithoutADiffStaysInTheLog() {
    let items = turnItems([message("m1", tools: [tool("edit_file", "1"), tool("read_file", "2")])])
    #expect(items.count == 1)
}

@Test func theLogRunsWhileAStepIsNotDone() {
    let running = WorkLog(steps: [tool("read_file", "1"), tool("shell", "2", status: .running)])
    #expect(running.isRunning)
    #expect(!WorkLog(steps: [tool("read_file", "1")]).isRunning)
    var failed = tool("shell", "2")
    failed.status = .failed
    #expect(WorkLog(steps: [failed]).hasFailure)
}

@Test func theSummaryCountsByKindInOrderOfAppearance() {
    let tools = [
        tool("read_file", "1"), tool("read_file", "2"), tool("grep", "3"), tool("read_file", "4"),
        tool("read_file", "5"), tool("read_file", "6"), tool("glob", "7"),
    ]
    #expect(workSummary(tools) == "Read 5 files, ran 2 searches")
}

@Test func theSummaryUsesTheSingularAndNamesOtherKinds() {
    #expect(workSummary([tool("read_file", "1")]) == "Read 1 file")
    #expect(workSummary([tool("shell", "1"), tool("web_fetch", "2"), tool("mcp__github__get_me", "3")])
        == "Ran 1 command, fetched 1 page, 1 github call")
    #expect(workSummary([tool("something_new", "1"), tool("something_new", "2")]) == "2 other steps")
    #expect(workSummary([]) == "")
}

@Test func theSummaryEndsWithTheFailures() {
    var failed = tool("shell", "2")
    failed.status = .failed
    #expect(workSummary([tool("shell", "1"), failed]) == "Ran 2 commands, 1 failed")
}

@Test func aStepShowsWhatItWasAbout() {
    #expect(stepSubject(tool("read_file", "1", json: #"{"path":"notes.txt"}"#)) == "notes.txt")
    #expect(stepSubject(tool("shell", "1", json: #"{"command":"uv run pytest\nsecond"}"#)) == "uv run pytest")
    #expect(stepSubject(tool("todo_write", "1")) == nil)
}

@Test func stepTimesAreShort() {
    #expect(stepTime(nil) == nil)
    #expect(stepTime(3) == "3 ms")
    #expect(stepTime(1_240) == "1.2 s")
    #expect(stepTime(38_400) == "38 s")
    #expect(stepTime(125_000) == "2 min 5 s")
}

@Test func aUnifiedDiffGivesTheFileCountsAndLines() throws {
    let diff = try #require(parseDiff(editDiff))
    #expect(diff.file == "src/cart.ts")
    #expect(diff.added == 1 && diff.removed == 1)
    #expect(diff.lines.map(\.kind) == [.hunk, .context, .removed, .added, .context])
    #expect(diff.lines[2].text == "  retry(2)")
    #expect(diff.head(2).map(\.kind) == [.context, .removed])
}

@Test func aDiffWithoutAHeaderTakesTheCallsPathAndOneWithoutChangesIsNil() throws {
    let diff = try #require(parseDiff("@@ -1 +1 @@\n-a\n+b\n", fallbackFile: "x.txt"))
    #expect(diff.file == "x.txt")
    #expect(parseDiff("", fallbackFile: "x.txt") == nil)
    #expect(parseDiff("no change here") == nil)
}

@Test func aLineStartingWithDashesInsideAHunkIsARemovedLine() throws {
    let diff = try #require(parseDiff("+++ b/a.md\n@@ -1,2 +1,1 @@\n--- old rule\n+new\n"))
    #expect(diff.removed == 1 && diff.added == 1)
}

@Test func theRiskIsOneToThreeBars() {
    func request(_ name: String, command: String? = nil, path: String? = nil, folder: String? = "~/code/shop") -> ApprovalRequest {
        ApprovalRequest(sessionId: "s", callId: "c", name: name, command: command, path: path, folder: folder, origin: "o")
    }
    #expect(approvalRisk(request("read_file", path: "a")) == 1)
    #expect(approvalRisk(request("shell", command: "uv run pytest")) == 2)
    #expect(approvalRisk(request("shell", command: "git push --force")) == 3)
    #expect(approvalRisk(request("edit_file", path: "src/a.ts")) == 2)
    #expect(approvalRisk(request("edit_file", path: "/etc/hosts")) == 3)
    #expect(approvalRisk(request("mcp__linear__create_issue")) == 3)
    #expect(approvalRisk(request("whatever")) == 3)
}

@Test func theRequestOfACallCarriesItsFacts() {
    var call = tool("shell", "c1", status: .waiting, json: #"{"command":"git status"}"#)
    call.approval = ToolApproval(source: "built-in default", subject: nil)
    let request = ApprovalRequest(tool: call, sessionId: "s1", origin: "Fix it", folder: "~/code/shop")
    #expect(request.command == "git status")
    #expect(request.subject == "git status")
    #expect(request.sessionId == "s1" && request.callId == "c1")
    #expect(request.folder == "~/code/shop")
    #expect(isRiskyApproval(request))
}

@Test func theAnswerLineSaysWhereItCameFrom() {
    #expect(approvalAnswerText(.allow, fromPhone: true) == "Allowed once from the iPhone")
    #expect(approvalAnswerText(.deny, fromPhone: true) == "Denied from the iPhone")
    #expect(approvalAnswerText(.allowAlways, fromPhone: false) == "Always allowed")
    #expect(approvalAnswerText(.deny, fromPhone: false, elsewhere: true) == "Answered in the terminal")
}

@Test func theModelAndDurationComeFromTheEvents() {
    var chat = ChatState()
    chat.messages = [message("m1", tools: [tool("read_file", "1", status: .running)])]
    let completed = """
    {"type":"tool.completed","seq":1,"session_id":"s","run_id":"r","ts":"2026-11-21T08:30:00Z",
     "data":{"call_id":"1","duration_ms":38,"failed":false,"preview":"","summary":"1 line","truncated":false}}
    """
    if let event = try? JSONDecoder().decode(GolemEvent.self, from: Data(completed.utf8)) { chat.apply(event) }
    #expect(chat.messages[0].tools?.first?.durationMs == 38)
    let selected = """
    {"type":"model.selected","seq":2,"session_id":"s","run_id":null,"ts":"2026-11-21T08:30:00Z",
     "data":{"model_name":"qwen3.8","model_profile":"local","reason":"user"}}
    """
    if let event = try? JSONDecoder().decode(GolemEvent.self, from: Data(selected.utf8)) { chat.apply(event) }
    #expect(chat.model == "qwen3.8")
}

@Test func theCardNamesWhatIsAsked() {
    func title(_ name: String, path: String? = nil) -> String {
        approvalTitle(ApprovalRequest(sessionId: "s", callId: "c", name: name, path: path, origin: "o"))
    }
    #expect(title("shell") == "Run a shell command")
    #expect(title("edit_file", path: "src/cart.ts") == "Edit cart.ts")
    #expect(title("mcp__linear__create_issue") == "Use linear \u{b7} create_issue")
}
