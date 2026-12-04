import Foundation

// Offline mode: what the phone last saw, kept in the local store, and the words and flags the screens read
// from it when there is no link. The Home and Automations tabs are views over the chat list and the runs,
// so those two lists are the snapshots; a tab draws from them with no more data.

/// The names snapshots are kept under.
public enum SnapshotName {
    public static let chats = "chats"
    public static let runs = "runs"
}

/// The chat list and the runs as the Mac last sent them, and when the phone took them.
public struct OfflineSnapshot: Equatable {
    public var chats: [InboxSession]
    public var runs: [RunLike]
    public var takenAt: Date

    public init(chats: [InboxSession], runs: [RunLike], takenAt: Date) {
        self.chats = chats
        self.runs = runs
        self.takenAt = takenAt
    }
}

extension EventStore {
    /// Keeps the lists as the newest snapshot.
    @MainActor
    public func save(chats: [InboxSession], runs: [RunLike], at date: Date = Date()) async {
        let encoder = JSONEncoder()
        guard let chatsJSON = try? encoder.encode(chats), let runsJSON = try? encoder.encode(runs) else { return }
        await saveSnapshot(name: SnapshotName.runs, json: runsJSON, at: date)
        // The chat list goes last: its time is the snapshot's time, and it is there only with the runs.
        await saveSnapshot(name: SnapshotName.chats, json: chatsJSON, at: date)
    }

    /// The newest snapshot, or nil when none was kept or it cannot be read.
    @MainActor
    public func loadOfflineSnapshot() async -> OfflineSnapshot? {
        guard let chats = await snapshot(name: SnapshotName.chats) else { return nil }
        let decoder = JSONDecoder()
        guard let listed = try? decoder.decode([InboxSession].self, from: chats.json) else { return nil }
        var runs: [RunLike] = []
        if let stored = await snapshot(name: SnapshotName.runs), let decoded = try? decoder.decode([RunLike].self, from: stored.json) {
            runs = decoded
        }
        return OfflineSnapshot(chats: listed, runs: runs, takenAt: chats.takenAt)
    }
}

/// "Offline · updated 16:49", or "Offline · updated yesterday 16:49", or with the date for older ones.
public func offlineLine(
    updated: Date, now: Date = Date(), calendar: Calendar = .current, locale: Locale = .current
) -> String {
    let clock = updated.formatted(Date.FormatStyle(date: .omitted, time: .shortened, locale: locale, calendar: calendar, timeZone: calendar.timeZone))
    if calendar.isDate(updated, inSameDayAs: now) { return "Offline \u{b7} updated \(clock)" }
    if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(updated, inSameDayAs: yesterday) {
        return "Offline \u{b7} updated yesterday \(clock)"
    }
    let day = updated.formatted(Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone).day().month(.abbreviated))
    return "Offline \u{b7} updated \(day) \(clock)"
}

/// What the screens need to know to draw without a link: whether it is offline, when the lists were taken, and
/// which chats have a copy on the phone.
public struct OfflineState: Equatable, Sendable {
    /// What a tap on an action that needs the Mac says.
    public static let macOffline = "Your Mac is offline"
    /// What a chat without a copy on the phone says, in the list and when opened.
    public static let notSaved = "Not saved on this iPhone"

    public var isOffline: Bool
    /// When the lists on screen were taken.
    public var updated: Date?
    /// The chats kept on the phone.
    public var saved: Set<String>

    public init(isOffline: Bool, updated: Date? = nil, saved: Set<String> = []) {
        self.isOffline = isOffline
        self.updated = updated
        self.saved = saved
    }

    /// The state from a snapshot and the chats kept.
    public init(snapshot: OfflineSnapshot?, saved: Set<String>, isOffline: Bool) {
        self.init(isOffline: isOffline, updated: snapshot?.takenAt, saved: saved)
    }

    /// Whether a chat opens: with a link any does, without one only a chat kept on the phone.
    public func opens(_ sessionID: String) -> Bool {
        !isOffline || saved.contains(sessionID)
    }

    /// The note on a chat that cannot be read now, or nil.
    public func note(for sessionID: String) -> String? {
        opens(sessionID) ? nil : Self.notSaved
    }

    /// The line under a title while offline, or nil with a link.
    public func subline(now: Date = Date(), calendar: Calendar = .current, locale: Locale = .current) -> String? {
        guard isOffline, let updated else { return nil }
        return offlineLine(updated: updated, now: now, calendar: calendar, locale: locale)
    }
}
