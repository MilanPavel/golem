import Foundation
import Testing
@testable import GolemKit

private func chat(
    _ id: String, _ status: String, cwd: String?, at: String, title: String? = nil, waiting: Bool = false
) -> InboxSession {
    var row = InboxSession(sessionId: id, title: title ?? id, status: status, updatedAt: at)
    row.cwd = cwd
    if waiting { row.pending = InboxPending(kind: .approval, since: at, callId: "c", name: "shell", subject: "ls") }
    return row
}

private let fixtures = [
    chat("a", "idle", cwd: "/Users/me/code/shop", at: "2026-11-21T09:00:00Z"),
    chat("b", "running", cwd: "/Users/me/code/shop", at: "2026-11-21T08:00:00Z"),
    chat("c", "waiting", cwd: "/Users/me/code/shop", at: "2026-11-21T07:00:00Z"),
    chat("d", "idle", cwd: "/Users/me/notes", at: "2026-11-21T10:00:00Z"),
    chat("e", "idle", cwd: nil, at: "2026-11-21T11:00:00Z"),
    chat("f", "closed", cwd: "/Users/me/code/shop", at: "2026-11-21T12:00:00Z"),
    chat("g", "idle", cwd: "/Users/me/code/shop", at: "2026-11-21T10:30:00Z"),
]

@Test func aFolderColorIsStableAndFromThePalette() {
    // The empty path hashes to the FNV offset basis: a fixed value, the same on every launch.
    #expect(folderColor("") == folderPalette[Int(2_166_136_261 % 5)])
    #expect(folderColor("~/code/shop") == folderColor("~/code/shop"))
    #expect(folderPalette.contains(folderColor("/Users/me/notes")))
    let colors = Set(["golem", "golem-docs", "notes", "shop", "a", "b", "c", "d"].map(folderColor))
    #expect(colors.count > 1)
}

@Test func theFolderNamePathAndInitial() {
    #expect(folderName("/Users/me/code/shop") == "shop")
    #expect(folderName("~/code/shop/") == "shop")
    #expect(folderName("~") == "~")
    #expect(folderName("/") == "/")
    #expect(folderInitial("/Users/me/.dotfiles") == "D")
    #expect(folderInitial("~") == "?")
    #expect(folderPath("/Users/me/code/shop") == "~/code/shop")
    #expect(folderPath("/home/me") == "~")
    #expect(folderPath("/srv/app") == "/srv/app")
    #expect(folderPath("~/code") == "~/code")
}

@Test func statusComesFromWaitingPendingAndStatus() {
    #expect(chatStatus(chat("x", "idle", cwd: nil, at: "", waiting: true)) == .needsYou)
    #expect(chatStatus(chat("x", "waiting", cwd: nil, at: "")) == .needsYou)
    #expect(chatStatus(chat("x", "running", cwd: nil, at: "")) == .running)
    #expect(chatStatus(chat("x", "closed", cwd: nil, at: "")) == .done)
    #expect(chatStatus(chat("x", "idle", cwd: nil, at: "")) == .idle)
}

private let utc: Calendar = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    return calendar
}()
private let noon = parseTime("2026-11-21T12:30:00Z")!

private func sections(_ rows: [InboxSession], query: String = "", filter: ChatFilter = .all, source: ChatSource = .all) -> [ChatSection] {
    chatSections(rows, query: query, filter: filter, source: source, now: noon, calendar: utc)
}

private func ids(_ sections: [ChatSection]) -> [String] { sections.flatMap(\.sessions).map(\.sessionId) }

@Test func sectionsGroupByTimeNewestFirst() {
    let rows = fixtures + [
        chat("y", "idle", cwd: nil, at: "2026-11-20T10:00:00Z"),
        chat("w", "idle", cwd: nil, at: "2026-11-16T10:00:00Z"),
        chat("o", "idle", cwd: nil, at: "2026-10-01T10:00:00Z"),
    ]
    let result = sections(rows)
    #expect(result.map(\.label) == [.today, .yesterday, .previousWeek, .earlier])
    #expect(ids(result) == ["f", "e", "g", "d", "a", "b", "c", "y", "w", "o"])
}

@Test func filtersAndSearchNarrowTheSections() {
    #expect(ids(sections(fixtures, filter: .needsYou)) == ["c"])
    #expect(ids(sections(fixtures, filter: .running)) == ["b"])
    #expect(ids(sections(fixtures, filter: .folder("/Users/me/notes"))) == ["d"])
    #expect(ids(sections(fixtures, query: "  D ")) == ["d"])
    // The folder's name matches too.
    #expect(ids(sections(fixtures, query: "NOTES")) == ["d"])
    #expect(sections(fixtures, query: "zzz").isEmpty)
    #expect(sections([]).isEmpty)
}

@Test func theSourceFilterSplitsClaudeCodeFromGolem() {
    var claude = chat("cc", "idle", cwd: "/Users/me/code/shop", at: "2026-11-21T09:30:00Z")
    claude.external = InboxExternal(tool: "claude-code", live: "idle", readOnly: true)
    let rows = fixtures + [claude]
    #expect(hasClaudeSessions(rows))
    #expect(!hasClaudeSessions(fixtures))
    #expect(ids(sections(rows, source: .claudeCode)) == ["cc"])
    #expect(!ids(sections(rows, source: .golem)).contains("cc"))
    #expect(ids(sections(rows, source: .golem)).count == fixtures.count)
    #expect(ids(sections(rows)).count == rows.count)
}

@Test func theFolderChipsAreNewestFirstEachOnce() {
    #expect(chatFolders(fixtures) == ["/Users/me/code/shop", "/Users/me/notes"])
}

@Test func theLineUnderATitleIsWhatItWaitsForOrItsStep() {
    var row = chat("x", "running", cwd: nil, at: "")
    #expect(chatPreview(row) == "")
    row.step = "Running tests"
    #expect(chatPreview(row) == "Running tests")
    row.waitLine = "Run a shell command"
    #expect(chatPreview(row) == "Run a shell command")
}
