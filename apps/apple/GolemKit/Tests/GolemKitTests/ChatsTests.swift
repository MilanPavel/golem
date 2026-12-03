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

@Test func sectionsFollowFoldersNewestFirstAndFolderlessLast() {
    let sections = chatSections(fixtures)
    #expect(sections.map(\.path) == ["/Users/me/code/shop", "/Users/me/notes", nil])
}

@Test func rowsAreNeedsYouRunningIdleDoneThenNewest() {
    let shop = chatSections(fixtures)[0].sessions.map(\.sessionId)
    #expect(shop == ["c", "b", "g", "a", "f"])
}

@Test func filtersAndSearchNarrowTheSections() {
    #expect(chatSections(fixtures, filter: .needsYou).flatMap(\.sessions).map(\.sessionId) == ["c"])
    #expect(chatSections(fixtures, filter: .running).flatMap(\.sessions).map(\.sessionId) == ["b"])
    #expect(chatSections(fixtures, filter: .folder("/Users/me/notes")).map(\.path) == ["/Users/me/notes"])
    #expect(chatSections(fixtures, query: "  D ").flatMap(\.sessions).map(\.sessionId) == ["d"])
    // The folder's name matches too.
    #expect(chatSections(fixtures, query: "NOTES").flatMap(\.sessions).map(\.sessionId) == ["d"])
    #expect(chatSections(fixtures, query: "zzz").isEmpty)
    #expect(chatSections([]).isEmpty)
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
