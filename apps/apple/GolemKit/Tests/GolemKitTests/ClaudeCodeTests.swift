import Foundation
import Testing

@testable import GolemKit

private let summaryJSON = #"""
{"session_id":"cc","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:01Z","last_seq":3,
 "model_profile":"remote","status":"waiting","title":"Timeline","cwd":"/Users/me/code/golem","origin":"claude-code",
 "external":{"tool":"claude-code","source_id":"abc","transcript_path":"/x.jsonl","live":"waiting","read_only":true},
 "pending_items":[{"kind":"approval","since":"2026-01-01T00:00:01Z","call_id":"c","name":"Bash",
   "subject":"git push","source":"Claude Code's rules"}]}
"""#

@Test func aClaudeCodeSummaryIsRecognised() throws {
    let summary = try JSONDecoder().decode(SessionSummary.self, from: Data(summaryJSON.utf8))
    let session = try InboxSession(summary: summary)
    #expect(session.isClaudeCode)
    #expect(session.external?.readOnly == true)
    let plain = InboxSession(sessionId: "s", status: "idle")
    #expect(!plain.isClaudeCode)
}

@Test func aClaudeCodeQuestionIsAShellRunWithItsFolder() throws {
    let summary = try JSONDecoder().decode(SessionSummary.self, from: Data(summaryJSON.utf8))
    let session = try InboxSession(summary: summary)
    let item = try #require(inboxItems([session], now: parseTime("2026-01-01T00:05:00Z")!).first)
    #expect(item.fromClaude)
    #expect(item.cwd == "/Users/me/code/golem")
    #expect(item.headline == "Run `git push`")
}

@Test func claudeToolsFollowTheSafeRequestRule() {
    func ask(_ name: String, path: String? = nil) -> ApprovalRequest {
        ApprovalRequest(
            sessionId: "s", callId: "c", name: name, path: path, folder: "/Users/me/code/golem", origin: "T",
            fromClaude: true)
    }
    #expect(isRiskyApproval(ask("Bash")))
    #expect(!isRiskyApproval(ask("Read")))
    #expect(!isRiskyApproval(ask("Edit", path: "src/a.swift")))
    #expect(isRiskyApproval(ask("Edit", path: "/etc/hosts")))
    #expect(isRiskyApproval(ask("SomethingNew")))
}

@Test func theSheetNamesClaudeCodeAndOffersNoRule() {
    let request = ApprovalRequest(
        sessionId: "s", callId: "c", name: "Bash", command: "git push", folder: "/Users/me/code/golem", origin: "T",
        fromClaude: true)
    #expect(request.originLine == "Claude Code \u{b7} golem")
}
