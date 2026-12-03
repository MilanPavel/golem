import Foundation

// The Chats tab as pure functions: the folder a session ran in, its color, its status, and the sections
// the list shows. The screen only draws what these return.

/// What a chat is doing, in the order the list shows it.
public enum ChatStatus: Int, Sendable, CaseIterable, Comparable {
    case needsYou, running, idle, done

    public static func < (left: ChatStatus, right: ChatStatus) -> Bool { left.rawValue < right.rawValue }

    /// The pill's words.
    public var label: String {
        switch self {
        case .needsYou: "Needs you"
        case .running: "Running"
        case .idle: "Idle"
        case .done: "Done"
        }
    }
}

/// A session's status: waiting or holding a pending item is Needs you, `running` is Running, `closed`
/// is Done and anything else is Idle.
public func chatStatus(_ session: InboxSession) -> ChatStatus {
    if session.status == "waiting" || !pendingItemsOf(session).isEmpty { return .needsYou }
    switch session.status {
    case "running": return .running
    case "closed": return .done
    default: return .idle
    }
}

/// The line under a title: what the session waits for, else its current step. Empty when it has neither.
public func chatPreview(_ session: InboxSession) -> String {
    for text in [session.waitLine, session.step] {
        if let text, !text.trimmingCharacters(in: .whitespaces).isEmpty { return text }
    }
    return ""
}

/// How long ago the session changed: `now`, `4m`, `2h`, `3d`. Empty without a readable time.
public func chatAge(_ session: InboxSession, now: Double) -> String {
    session.updatedAt.map { ageText($0, now: now) } ?? ""
}

// MARK: - Folders

/// The folder colors, as 0xRRGGBB: clay, blue, green, violet, amber.
public let folderPalette: [UInt32] = [0xc2652a, 0x5b7fa8, 0x6b9a6e, 0x8a6bb0, 0xb7791f]

/// A stable color for a folder path: FNV-1a over its UTF-8 bytes picks from the palette, so it is the
/// same on every launch. (`hashValue` is seeded anew each launch.)
public func folderColor(_ path: String) -> UInt32 {
    var hash: UInt32 = 2_166_136_261
    for byte in path.utf8 {
        hash ^= UInt32(byte)
        hash = hash &* 16_777_619
    }
    return folderPalette[Int(hash % UInt32(folderPalette.count))]
}

/// The last component of a path: `~/code/shop` is `shop`. A path with none is `~` or `/`.
public func folderName(_ path: String) -> String {
    let parts = path.split(separator: "/").map(String.init)
    return parts.last ?? (path.hasPrefix("~") ? "~" : "/")
}

/// The folder's initial, upper case, for its color square.
public func folderInitial(_ path: String) -> String {
    let name = folderName(path).drop { $0 == "~" || $0 == "." }
    return name.first.map { String($0).uppercased() } ?? "?"
}

/// The path with the home folder as `~`. The summary carries no home, so `/Users/<name>` and
/// `/home/<name>` are read as one.
public func folderPath(_ path: String) -> String {
    let parts = path.split(separator: "/", omittingEmptySubsequences: false)
    guard path.hasPrefix("/"), parts.count >= 3, parts[1] == "Users" || parts[1] == "home", !parts[2].isEmpty else {
        return path
    }
    let rest = parts.dropFirst(3).joined(separator: "/")
    return rest.isEmpty ? "~" : "~/" + rest
}

// MARK: - Sections

/// What the chips pick.
public enum ChatFilter: Hashable, Sendable {
    case all, needsYou, running
    /// One folder, by its path.
    case folder(String)
}

public struct ChatSection: Equatable {
    /// The folder's path; nil for sessions without one.
    public var path: String?
    public var sessions: [InboxSession]
    public var id: String { path ?? "" }
}

/// The folders sessions ran in, for the chips: newest first, each once. Sessions without a folder add none.
public func chatFolders(_ sessions: [InboxSession]) -> [String] {
    recentFolders(sessions, limit: .max)
}

/// The sections of the list. A session stays when its title (or its folder's name) holds `query`, ignoring
/// case, and the filter lets it through. Sections come newest first, the folderless one last; inside, the
/// sessions are Needs you, Running, Idle, Done, and the newest first within each.
public func chatSections(_ sessions: [InboxSession], query: String = "", filter: ChatFilter = .all) -> [ChatSection] {
    let needle = query.trimmingCharacters(in: .whitespaces).lowercased()
    func passes(_ session: InboxSession) -> Bool {
        switch filter {
        case .all: break
        case .needsYou: if chatStatus(session) != .needsYou { return false }
        case .running: if chatStatus(session) != .running { return false }
        case .folder(let path): if session.cwd != path { return false }
        }
        guard !needle.isEmpty else { return true }
        let title = (session.title ?? "Untitled session").lowercased()
        let folder = session.cwd.map { folderName($0).lowercased() } ?? ""
        return title.contains(needle) || folder.contains(needle)
    }
    func time(_ session: InboxSession) -> Double { session.updatedAt.flatMap(parseTime) ?? -.infinity }
    typealias Entry = (offset: Int, element: InboxSession)
    func before(_ left: Entry, _ right: Entry) -> Bool {
        let x = chatStatus(left.element), y = chatStatus(right.element)
        if x != y { return x < y }
        let a = time(left.element), b = time(right.element)
        return a == b ? left.offset < right.offset : a > b
    }
    var buckets: [String: [Entry]] = [:]
    for entry in sessions.enumerated() where passes(entry.element) {
        buckets[entry.element.cwd ?? "", default: []].append(entry)
    }
    let built = buckets.map { key, entries -> (newest: Double, section: ChatSection) in
        let sorted = entries.sorted(by: before)
        let newest = entries.map { time($0.element) }.max() ?? -.infinity
        return (newest, ChatSection(path: key.isEmpty ? nil : key, sessions: sorted.map(\.element)))
    }
    return built.sorted { left, right in
        let x = left.section.path == nil, y = right.section.path == nil
        if x != y { return y }
        return left.newest == right.newest ? left.section.id < right.section.id : left.newest > right.newest
    }.map(\.section)
}
