import Foundation
import SQLite3

// The events of the chats this phone has opened, kept on the phone so a chat opens at once and asks
// the Mac only for what came after. One SQLite file per paired Mac, under Application Support.

/// One stored event: its `seq` and the JSON the Mac sent.
public struct StoredEvent: Sendable, Equatable {
    public let seq: Int
    public let json: Data

    public init(seq: Int, json: Data) {
        self.seq = seq
        self.json = json
    }
}

/// One saved screen of data: the JSON of a list as the Mac last sent it, and when this phone took it.
public struct StoredSnapshot: Sendable, Equatable {
    public let json: Data
    public let takenAt: Date

    public init(json: Data, takenAt: Date) {
        self.json = json
        self.takenAt = takenAt
    }
}

/// Where a message typed offline stands.
public enum OutgoingState: String, Sendable, Equatable {
    /// Saved on the phone, waiting for the Mac.
    case pending
    /// Handed to the link; the Mac has not answered yet. A message found in this state after a restart may
    /// have reached the Mac, so it is never sent again on its own.
    case sending
    /// The Mac refused it, or the link dropped while it was on its way.
    case failed
}

/// One message typed while the Mac could not be reached, kept in the outbox until the Mac has it.
public struct OutgoingMessage: Sendable, Equatable, Identifiable {
    public let id: String
    public let sessionID: String
    public let text: String
    public var state: OutgoingState
    /// Why it failed, for the line under it.
    public var error: String?
    public let createdAt: Date

    public init(
        id: String = UUID().uuidString, sessionID: String, text: String, state: OutgoingState = .pending,
        error: String? = nil, createdAt: Date = Date()
    ) {
        self.id = id
        self.sessionID = sessionID
        self.text = text
        self.state = state
        self.error = error
        self.createdAt = createdAt
    }
}

/// How much the store keeps: the most recent chats, and a size, whichever limit is hit first.
public struct StoreLimits: Sendable, Equatable {
    public var maxChats: Int
    public var maxBytes: Int

    public init(maxChats: Int = 50, maxBytes: Int = 200 * 1024 * 1024) {
        self.maxChats = maxChats
        self.maxBytes = maxBytes
    }
}

public enum EventStoreError: Error {
    case cannotOpen
}

/// A SQLite store of session events. Writes are buffered and committed together, off the caller's thread;
/// a read first commits what is buffered, so it sees every event recorded before it.
public final class EventStore: @unchecked Sendable {
    private let queue = DispatchQueue(label: "golem.event-store", qos: .utility)
    private let lock = NSLock()
    private var buffer: [(session: String, event: StoredEvent)] = []
    private var flushScheduled = false
    private var db: OpaquePointer?
    private let url: URL
    private let limits: StoreLimits

    /// Opens, or makes, the store at `url`. A file that cannot be read is replaced by an empty one.
    public init(url: URL, limits: StoreLimits = StoreLimits()) throws {
        self.url = url
        self.limits = limits
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        if !open() {
            removeFiles()
            guard open() else { throw EventStoreError.cannotOpen }
        }
        Self.protect(url)
    }

    deinit {
        if let db { sqlite3_close(db) }
    }

    /// Where the store of one paired Mac lives: a file named after the Mac's key.
    public static func url(for mac: PairedMac, in directory: URL? = nil) -> URL {
        let base = directory ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let name = mac.macSigningKey.prefix(12).map { String(format: "%02x", $0) }.joined()
        return base.appendingPathComponent("golem", isDirectory: true).appendingPathComponent("events-\(name).sqlite")
    }

    // MARK: Writing

    /// Remembers an event. It is written within a moment; a second event of the same `seq` changes nothing.
    public func record(sessionID: String, seq: Int, json: Data) {
        lock.lock()
        buffer.append((sessionID, StoredEvent(seq: seq, json: json)))
        let schedule = !flushScheduled
        flushScheduled = true
        lock.unlock()
        if schedule {
            queue.asyncAfter(deadline: .now() + 0.1) { [self] in commitBuffer() }
        }
    }

    /// Marks a chat as opened just now, so it is the last to be dropped.
    public func touch(sessionID: String) async {
        await onQueue { [self] in
            commitBuffer()
            run("UPDATE sessions SET touched = ? WHERE session_id = ?", [.real(Date().timeIntervalSince1970), .text(sessionID)])
        }
    }

    /// Keeps the last data of a screen (the chat list, the runs) under a name, replacing the one before.
    /// Snapshots are small and few, so the chat limits do not touch them.
    public func saveSnapshot(name: String, json: Data, at date: Date = Date()) async {
        await onQueue { [self] in
            run(
                """
                INSERT INTO snapshots (name, json, taken_at) VALUES (?, ?, ?)
                ON CONFLICT (name) DO UPDATE SET json = excluded.json, taken_at = excluded.taken_at
                """, [.text(name), .blob(json), .real(date.timeIntervalSince1970)])
        }
    }

    /// Adds a message to the end of the outbox.
    public func outboxAdd(_ message: OutgoingMessage) async {
        await onQueue { [self] in
            run(
                "INSERT OR IGNORE INTO outbox (id, session_id, text, state, error, created) VALUES (?, ?, ?, ?, ?, ?)",
                [.text(message.id), .text(message.sessionID), .text(message.text), .text(message.state.rawValue),
                 .text(message.error ?? ""), .real(message.createdAt.timeIntervalSince1970)])
        }
    }

    /// Changes where a message stands.
    public func outboxSet(id: String, state: OutgoingState, error: String? = nil) async {
        await onQueue { [self] in
            run("UPDATE outbox SET state = ?, error = ? WHERE id = ?", [.text(state.rawValue), .text(error ?? ""), .text(id)])
        }
    }

    /// Forgets a message: the Mac has it, or the person deleted it.
    public func outboxRemove(id: String) async {
        await onQueue { [self] in run("DELETE FROM outbox WHERE id = ?", [.text(id)]) }
    }

    /// After a restart: a message that was on its way may have arrived, so it becomes `failed` and the person
    /// decides. Returns how many there were.
    @discardableResult
    public func outboxInterrupt(error: String) async -> Int {
        await onQueue { [self] in
            run("UPDATE outbox SET state = 'failed', error = ? WHERE state = 'sending'", [.text(error)])
        }
    }

    /// Forgets one chat's copy.
    public func drop(sessionID: String) async {
        await onQueue { [self] in
            lock.lock()
            buffer.removeAll { $0.session == sessionID }
            lock.unlock()
            commitBuffer()
            removeChat(sessionID)
        }
    }

    /// Deletes the store and its file, as when the phone is unpaired. The store is empty and shut after this.
    public func destroy() async {
        await onQueue { [self] in
            lock.lock()
            buffer.removeAll()
            lock.unlock()
            if let db { sqlite3_close(db) }
            db = nil
            removeFiles()
        }
    }

    // MARK: Reading

    /// A chat's stored events, oldest first.
    public func events(sessionID: String) async -> [StoredEvent] {
        await onQueue { [self] in
            commitBuffer()
            var out: [StoredEvent] = []
            query("SELECT seq, json FROM events WHERE session_id = ? ORDER BY seq", [.text(sessionID)]) { statement in
                let size = Int(sqlite3_column_bytes(statement, 1))
                let json = sqlite3_column_blob(statement, 1).map { Data(bytes: $0, count: size) } ?? Data()
                out.append(StoredEvent(seq: Int(sqlite3_column_int64(statement, 0)), json: json))
            }
            return out
        }
    }

    /// A saved screen's data and when it was taken, or nil when none was saved under this name.
    public func snapshot(name: String) async -> StoredSnapshot? {
        await onQueue { [self] in
            var found: StoredSnapshot?
            query("SELECT json, taken_at FROM snapshots WHERE name = ?", [.text(name)]) { statement in
                let size = Int(sqlite3_column_bytes(statement, 0))
                let json = sqlite3_column_blob(statement, 0).map { Data(bytes: $0, count: size) } ?? Data()
                found = StoredSnapshot(json: json, takenAt: Date(timeIntervalSince1970: sqlite3_column_double(statement, 1)))
            }
            return found
        }
    }

    /// The outbox, oldest first.
    public func outbox() async -> [OutgoingMessage] {
        await onQueue { [self] in
            var out: [OutgoingMessage] = []
            query("SELECT id, session_id, text, state, error, created FROM outbox ORDER BY n", []) { statement in
                let error = String(cString: sqlite3_column_text(statement, 4))
                out.append(
                    OutgoingMessage(
                        id: String(cString: sqlite3_column_text(statement, 0)),
                        sessionID: String(cString: sqlite3_column_text(statement, 1)),
                        text: String(cString: sqlite3_column_text(statement, 2)),
                        state: OutgoingState(rawValue: String(cString: sqlite3_column_text(statement, 3))) ?? .failed,
                        error: error.isEmpty ? nil : error,
                        createdAt: Date(timeIntervalSince1970: sqlite3_column_double(statement, 5))))
            }
            return out
        }
    }

    /// The newest `seq` stored for a chat.
    public func lastSeq(sessionID: String) async -> Int? {
        await onQueue { [self] in
            commitBuffer()
            var seq: Int?
            query("SELECT last_seq FROM sessions WHERE session_id = ?", [.text(sessionID)]) {
                seq = Int(sqlite3_column_int64($0, 0))
            }
            return seq
        }
    }

    /// The chats kept, most recently opened first.
    public func sessionIDs() async -> [String] {
        await onQueue { [self] in
            commitBuffer()
            var ids: [String] = []
            query("SELECT session_id FROM sessions ORDER BY touched DESC, session_id", []) {
                ids.append(String(cString: sqlite3_column_text($0, 0)))
            }
            return ids
        }
    }

    /// Writes what is buffered now, and returns when it is on disk.
    public func flush() async {
        await onQueue { [self] in commitBuffer() }
    }

    // MARK: Inside the queue

    private func onQueue<T: Sendable>(_ work: @escaping @Sendable () -> T) async -> T {
        await withCheckedContinuation { continuation in
            queue.async { continuation.resume(returning: work()) }
        }
    }

    private enum Value {
        case text(String)
        case int(Int)
        case real(Double)
        case blob(Data)
    }

    private func open() -> Bool {
        let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX
        guard sqlite3_open_v2(url.path, &db, flags, nil) == SQLITE_OK else {
            if let db { sqlite3_close(db) }
            db = nil
            return false
        }
        let schema = """
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        CREATE TABLE IF NOT EXISTS events (
            session_id TEXT NOT NULL, seq INTEGER NOT NULL, json BLOB NOT NULL, PRIMARY KEY (session_id, seq)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS sessions (
            session_id TEXT PRIMARY KEY, last_seq INTEGER NOT NULL, bytes INTEGER NOT NULL, touched REAL NOT NULL
        );
        CREATE TABLE IF NOT EXISTS snapshots (
            name TEXT PRIMARY KEY, json BLOB NOT NULL, taken_at REAL NOT NULL
        );
        CREATE TABLE IF NOT EXISTS outbox (
            n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, session_id TEXT NOT NULL, text TEXT NOT NULL,
            state TEXT NOT NULL, error TEXT NOT NULL, created REAL NOT NULL
        );
        """
        guard sqlite3_exec(db, schema, nil, nil, nil) == SQLITE_OK else {
            sqlite3_close(db)
            db = nil
            return false
        }
        return true
    }

    private func removeFiles() {
        for suffix in ["", "-wal", "-shm"] {
            try? FileManager.default.removeItem(atPath: url.path + suffix)
        }
    }

    /// Not backed up, and readable after the first unlock.
    private static func protect(_ url: URL) {
        var directory = url.deletingLastPathComponent()
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? directory.setResourceValues(values)
        #if os(iOS)
        let paths = [url.path, url.path + "-wal", url.path + "-shm", directory.path]
        let attributes: [FileAttributeKey: Any] = [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
        for path in paths { try? FileManager.default.setAttributes(attributes, ofItemAtPath: path) }
        #endif
    }

    private func bind(_ statement: OpaquePointer?, _ values: [Value]) {
        let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
        for (index, value) in values.enumerated() {
            let slot = Int32(index + 1)
            switch value {
            case .text(let text): sqlite3_bind_text(statement, slot, text, -1, transient)
            case .int(let number): sqlite3_bind_int64(statement, slot, Int64(number))
            case .real(let number): sqlite3_bind_double(statement, slot, number)
            case .blob(let data):
                _ = data.withUnsafeBytes { sqlite3_bind_blob(statement, slot, $0.baseAddress, Int32(data.count), transient) }
            }
        }
    }

    @discardableResult
    private func run(_ sql: String, _ values: [Value]) -> Int {
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK else { return 0 }
        defer { sqlite3_finalize(statement) }
        bind(statement, values)
        sqlite3_step(statement)
        return Int(sqlite3_changes(db))
    }

    private func query(_ sql: String, _ values: [Value], row: (OpaquePointer?) -> Void) {
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK else { return }
        defer { sqlite3_finalize(statement) }
        bind(statement, values)
        while sqlite3_step(statement) == SQLITE_ROW { row(statement) }
    }

    private func commitBuffer() {
        lock.lock()
        let batch = buffer
        buffer = []
        flushScheduled = false
        lock.unlock()
        guard db != nil, !batch.isEmpty else { return }
        sqlite3_exec(db, "BEGIN", nil, nil, nil)
        let now = Date().timeIntervalSince1970
        for (session, event) in batch {
            let added = run(
                "INSERT OR IGNORE INTO events (session_id, seq, json) VALUES (?, ?, ?)",
                [.text(session), .int(event.seq), .blob(event.json)])
            guard added > 0 else { continue }
            run(
                """
                INSERT INTO sessions (session_id, last_seq, bytes, touched) VALUES (?, ?, ?, ?)
                ON CONFLICT (session_id) DO UPDATE SET last_seq = max(last_seq, excluded.last_seq), bytes = bytes + excluded.bytes
                """, [.text(session), .int(event.seq), .int(event.json.count), .real(now)])
        }
        prune()
        sqlite3_exec(db, "COMMIT", nil, nil, nil)
    }

    private func removeChat(_ sessionID: String) {
        run("DELETE FROM events WHERE session_id = ?", [.text(sessionID)])
        run("DELETE FROM sessions WHERE session_id = ?", [.text(sessionID)])
    }

    /// Drops the chats opened longest ago until both limits hold.
    private func prune() {
        var rows: [(id: String, bytes: Int)] = []
        query("SELECT session_id, bytes FROM sessions ORDER BY touched DESC, session_id", []) {
            rows.append((String(cString: sqlite3_column_text($0, 0)), Int(sqlite3_column_int64($0, 1))))
        }
        var total = rows.reduce(0) { $0 + $1.bytes }
        while let oldest = rows.last, rows.count > limits.maxChats || (total > limits.maxBytes && rows.count > 1) {
            removeChat(oldest.id)
            total -= oldest.bytes
            rows.removeLast()
        }
    }
}

/// A chat's stored events folded into a transcript. Pure and off the main thread: decoding 1800 events is
/// the slow part of opening a chat.
public struct FoldedChat: @unchecked Sendable {
    public var chat: ChatState
    /// The newest `seq` folded.
    public var lastSeq: Int
}

public func foldStored(_ events: [StoredEvent]) -> FoldedChat {
    let decoder = JSONDecoder()
    var chat = ChatState()
    for stored in events {
        guard let event = try? decoder.decode(GolemEvent.self, from: stored.json) else { continue }
        chat.apply(event)
    }
    return FoldedChat(chat: chat, lastSeq: events.last?.seq ?? 0)
}
