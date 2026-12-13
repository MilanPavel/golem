import Foundation
import Observation

// A session or a run, read on the phone: the transcript, the reply, the cancel, and the result.
// A routine's run is a session, so one model serves both. A new task makes a session first.

/// The Mac, as the session view and the new-task screen need it.
public protocol SessionChannel: Sendable {
    /// Every followed session's events. The stream is open when this returns, so an attach after it
    /// loses no replayed event.
    func events() async -> AsyncStream<GolemEvent>
    /// `session.attach` from the start of the log.
    func attach(sessionId: String) async throws
    /// `session.attach` with `after_seq`: only the events after it are replayed. Says where the Mac's log
    /// stands, when the Mac does.
    func attach(sessionId: String, afterSeq: Int) async throws -> SessionAttach
    /// `session.detach`.
    func detach(sessionId: String) async
    /// `message.send`. Returns the id of the run that answers.
    @discardableResult
    func send(sessionId: String, text: String) async throws -> String
    /// `message.send` with the ids of kept pictures and files. Without files it is `send(sessionId:text:)`.
    @discardableResult
    func send(sessionId: String, text: String, files: [String]) async throws -> String
    /// `run.cancel`.
    func cancel(runId: String) async throws
    /// `session.create` in a folder; nil is the Mac's default folder. Returns the new session's id.
    func create(folder: String?) async throws -> String
    /// `session.create` with a model, a `provider/model` ref sent as `model_profile`; nil is the Mac's default.
    func create(folder: String?, model: String?) async throws -> String
    /// The models a task can start on, from `model.list`.
    func models() async throws -> [ModelChoice]
    /// `session.rename`. Returns the title as the Mac stored it.
    func rename(sessionId: String, title: String) async throws -> String
    /// `session.close`: the Mac hides the session from its list.
    func close(sessionId: String) async throws
    /// `session.fork`: a new session that starts from the message. Returns its id.
    func fork(sessionId: String, atMessageId: String) async throws -> String
}

extension SessionChannel {
    @discardableResult
    public func send(sessionId: String, text: String, files: [String]) async throws -> String {
        try await send(sessionId: sessionId, text: text)
    }
}

/// What the Mac said to an attach: the newest `seq` of its log, and the oldest it still holds.
public struct SessionAttach: Sendable, Equatable {
    public var lastSeq: Int?
    public var firstSeq: Int?

    public init(lastSeq: Int? = nil, firstSeq: Int? = nil) {
        self.lastSeq = lastSeq
        self.firstSeq = firstSeq
    }
}

extension SessionChannel {
    /// A channel that cannot skip what the phone has replays from the start.
    public func attach(sessionId: String, afterSeq: Int) async throws -> SessionAttach {
        try await attach(sessionId: sessionId)
        return SessionAttach()
    }

    public func create(folder: String?, model: String?) async throws -> String {
        try await create(folder: folder)
    }

    public func models() async throws -> [ModelChoice] { [] }
}

extension SessionChannel {
    /// A channel that cannot branch says so; the Mac's own channel and the fake Mac override it.
    public func fork(sessionId: String, atMessageId: String) async throws -> String {
        throw SessionFailure.failed("The chat could not be branched.")
    }
}

public enum SessionFailure: Error, Equatable {
    case failed(String)

    public var message: String {
        switch self {
        case .failed(let message): message
        }
    }

    /// What a call says when the link to the Mac is down.
    public static let unreachableMessage = "Your Mac is not reachable."

    /// Whether the call failed only because the Mac could not be reached.
    public var isUnreachable: Bool { message == Self.unreachableMessage }

    /// What a send says when the link was already down: nothing left the phone, so it is safe to send again.
    public static let notSentMessage = "Your Mac is not reachable. Nothing was sent."

    /// Whether the send failed before anything left the phone.
    public var isNotSent: Bool { message == Self.notSentMessage }
}

/// The session calls over the connection.
public struct ConnectionSessionChannel: SessionChannel {
    private let connection: Connection

    public init(connection: Connection) {
        self.connection = connection
    }

    public func events() async -> AsyncStream<GolemEvent> {
        await connection.events()
    }

    public func attach(sessionId: String) async throws {
        _ = try await attach(sessionId: sessionId, afterSeq: 0)
    }

    public func attach(sessionId: String, afterSeq: Int) async throws -> SessionAttach {
        do {
            let (result, first) = try await connection.attachDetailed(sessionID: sessionId, afterSeq: afterSeq)
            return SessionAttach(lastSeq: result.lastSeq, firstSeq: first)
        } catch {
            throw Self.failure(error, "The session could not be read.")
        }
    }

    public func detach(sessionId: String) async {
        try? await connection.detach(sessionID: sessionId)
    }

    public func send(sessionId: String, text: String) async throws -> String {
        try await send(sessionId: sessionId, text: text, files: [])
    }

    public func send(sessionId: String, text: String, files: [String]) async throws -> String {
        let params = MessageSendParams(cwd: nil, files: files.isEmpty ? nil : files, model: nil, sessionID: sessionId, skill: nil, stronger: nil, text: text)
        // Without a link nothing is written, which the outbox needs to know: it may send this one again.
        guard await connection.state == .connected else { throw SessionFailure.failed(SessionFailure.notSentMessage) }
        do {
            return try await connection.call("message.send", params, as: MessageSendResult.self).runID
        } catch {
            throw Self.failure(error, "The message did not reach your Mac.")
        }
    }

    public func cancel(runId: String) async throws {
        do {
            let _: RunCancelResult = try await connection.call("run.cancel", RunCancelParams(runID: runId))
        } catch {
            throw Self.failure(error, "The run could not be stopped.")
        }
    }

    public func create(folder: String?) async throws -> String {
        try await create(folder: folder, model: nil)
    }

    public func models() async throws -> [ModelChoice] {
        do {
            let list: ModelListResult = try await connection.call("model.list", ModelListParams(refresh: nil, showAll: nil))
            return modelChoices(list)
        } catch {
            throw Self.failure(error, "The models could not be read.")
        }
    }

    public func create(folder: String?, model: String?) async throws -> String {
        let params = SessionCreateParams(branch: nil, createBranch: false, cwd: folder, modelProfile: model, origin: .user, planFirst: nil, principal: nil)
        do {
            return try await connection.call("session.create", params, as: SessionCreateResult.self).sessionID
        } catch {
            throw Self.failure(error, "The session could not be made.")
        }
    }

    public func rename(sessionId: String, title: String) async throws -> String {
        do {
            return try await connection.call(
                "session.rename", SessionRenameParams(sessionID: sessionId, title: title), as: SessionRenameResult.self
            ).title
        } catch {
            throw Self.failure(error, "The session could not be renamed.")
        }
    }

    public func close(sessionId: String) async throws {
        do {
            let _: SessionCloseResult = try await connection.call("session.close", SessionCloseParams(sessionID: sessionId))
        } catch {
            throw Self.failure(error, "The session could not be archived.")
        }
    }

    public func fork(sessionId: String, atMessageId: String) async throws -> String {
        do {
            return try await connection.call(
                "session.fork", SessionForkParams(atMessageID: atMessageId, sessionID: sessionId), as: SessionForkResult.self
            ).sessionID
        } catch {
            throw Self.failure(error, "The chat could not be branched.")
        }
    }

    private static func failure(_ error: Error, _ fallback: String) -> SessionFailure {
        switch error {
        case ConnectionError.notConnected, ConnectionError.timedOut: .failed(SessionFailure.unreachableMessage)
        case ConnectionError.rpc(_, let message): .failed(message.isEmpty ? fallback : message)
        default: .failed(fallback)
        }
    }
}

public enum SessionLoad: Equatable, Sendable {
    case loading
    case ready
    case failed(String)
}

/// One session open on the phone. `run()` attaches it and folds its events until the task is cancelled,
/// then detaches. Reading the replay and reading live events are the same stream.
@MainActor @Observable
public final class SessionDetailModel {
    public let sessionID: String
    public let title: String
    public let transcript: TranscriptModel
    public private(set) var load: SessionLoad = .loading
    /// Why the last send or cancel failed.
    public private(set) var actionError: String?
    public private(set) var isSending = false
    /// What is typed in the composer. A failed send keeps it.
    public var draft = ""
    /// The pictures and files of the message being written. Nil when the phone cannot upload.
    public let files: DraftFiles?

    @ObservationIgnored private let channel: any SessionChannel
    @ObservationIgnored private let store: EventStore?
    /// Messages typed while the Mac could not be reached wait here. Nil sends only live.
    @ObservationIgnored private let outbox: MessageOutbox?
    /// The attach failed for want of a link, so it is made again when the link is back.
    @ObservationIgnored private var awaitingLink = false
    @ObservationIgnored private var isLinking = false
    @ObservationIgnored private let batchSize: Int
    @ObservationIgnored private let tick: Duration
    /// Events read but not yet folded into the transcript.
    @ObservationIgnored private var pending: [GolemEvent] = []
    /// The newest `seq` the Mac's log held when the attach was answered: events up to it are the replay and
    /// are folded in batches, later ones are live and are folded one by one. Nil until the attach is answered.
    @ObservationIgnored private var replayEnd: Int?
    /// Events in `pending` that are new to the person, not part of a first replay.
    @ObservationIgnored private var newPending = 0
    @ObservationIgnored private var hadStored = false
    /// The newest `seq` read, so a repeat from a second replay changes nothing.
    @ObservationIgnored private var seen = 0
    @ObservationIgnored private var hideNew: Task<Void, Never>?

    /// How many times the transcript was drawn from the Mac's events or the stored copy.
    public private(set) var drawCount = 0
    /// Events that arrived after the chat was drawn, for the small "N new" capsule. It goes to 0 a moment
    /// after the last one.
    public private(set) var newCount = 0
    /// True once the attach is answered and the replay is read, or the copy on the phone is known to be current.
    public private(set) var isCaughtUp = false

    public init(
        sessionID: String, title: String, channel: any SessionChannel, store: EventStore? = nil,
        batchSize: Int = 500, tick: Duration = .milliseconds(500), outbox: MessageOutbox? = nil, files: DraftFiles? = nil
    ) {
        self.files = files
        self.sessionID = sessionID
        self.title = title
        self.channel = channel
        self.store = store
        self.outbox = outbox
        self.batchSize = batchSize
        self.tick = tick
        transcript = TranscriptModel(sessionID: sessionID)
    }

    public var chat: ChatState { transcript.chat }

    /// Attaches the session and follows it. Returns when the task is cancelled or the stream ends.
    ///
    /// A chat kept on the phone is drawn first, then attached after its last `seq`, so only what is new
    /// comes. A chat not kept is replayed in a few large batches.
    public func run() async {
        let channel = channel
        let id = sessionID
        transcript.reset()
        load = .loading
        pending = []
        newPending = 0
        replayEnd = nil
        isCaughtUp = false
        hadStored = false
        seen = 0
        let events = await channel.events()
        let after = await drawStored()
        let attach = Task { @MainActor [weak self] in await self?.attach(after: after) }
        let ticker = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: self?.tick ?? .milliseconds(500))
                self?.tickOnce()
            }
        }
        for await event in events {
            guard event.sessionID == id, accept(event) else { continue }
            pending.append(event)
            if hadStored || !isReplay(event) { newPending += 1 }
            if !replaying || pending.count >= batchSize { flush() }
        }
        flush()
        ticker.cancel()
        attach.cancel()
        // A cancelled task cannot make the call itself.
        Task { await channel.detach(sessionId: id) }
    }

    /// Draws what the phone kept of this chat, folded off the main thread. Returns its last `seq`, or 0.
    private func drawStored() async -> Int {
        guard let store else { return 0 }
        let id = sessionID
        let stored = await store.events(sessionID: id)
        guard !stored.isEmpty else { return 0 }
        let folded = await Task.detached { foldStored(stored) }.value
        transcript.restore(folded.chat)
        drawCount += 1
        hadStored = true
        seen = folded.lastSeq
        load = .ready
        await store.touch(sessionID: id)
        return folded.lastSeq
    }

    private func attach(after: Int) async {
        do {
            let info = try await channel.attach(sessionId: sessionID, afterSeq: after)
            if after > 0, logMovedOn(info, after: after) {
                // The replay after the stale `after_seq` is already on its way into the stream. Let the reader
                // take all of it before the reset, or its tail would land after the reset and hide the new replay.
                await drainReplay(upTo: info.lastSeq ?? 0)
                await startOver(detaching: true)
                return
            }
            finishAttach(info)
        } catch {
            guard !Task.isCancelled else { return }
            awaitingLink = (error as? SessionFailure)?.isUnreachable == true
            if after > 0, awaitingLink {
                // No link: the copy on the phone is all there is, and it is kept. It reads as it did.
                isCaughtUp = true
                load = .ready
            } else if after > 0 {
                await startOver(detaching: false)
            } else {
                fail(error)
            }
        }
    }

    /// The link came back. A chat whose attach failed for want of it attaches now, after the last `seq` read,
    /// so the Mac's new events reach the open screen without leaving it.
    public func linkRestored() async {
        guard awaitingLink, !isLinking else { return }
        awaitingLink = false
        isLinking = true
        defer { isLinking = false }
        if seen == 0 {
            // Nothing was read: it is the first read of a chat that was never kept.
            load = .loading
            replayEnd = nil
        }
        await attach(after: seen)
    }

    /// Waits until the reader has taken every event up to `seq`. Bounded, in case an event never decodes.
    private func drainReplay(upTo seq: Int) async {
        let deadline = Date().addingTimeInterval(3)
        while self.seen < seq, !Task.isCancelled, Date() < deadline {
            try? await Task.sleep(nanoseconds: 5_000_000)
        }
    }

    /// The Mac's log no longer reaches back to the stored copy: it starts after it, or ends before it.
    private func logMovedOn(_ info: SessionAttach, after: Int) -> Bool {
        if let first = info.firstSeq, first > after + 1 { return true }
        if let last = info.lastSeq, last < after { return true }
        return false
    }

    /// Drops this chat's stored copy and replays it from the first event.
    private func startOver(detaching: Bool) async {
        await store?.drop(sessionID: sessionID)
        pending = []
        newPending = 0
        transcript.reset()
        hadStored = false
        seen = 0
        replayEnd = nil
        load = .loading
        if detaching { await channel.detach(sessionId: sessionID) }
        guard !Task.isCancelled else { return }
        do {
            finishAttach(try await channel.attach(sessionId: sessionID, afterSeq: 0))
        } catch {
            if !Task.isCancelled { fail(error) }
        }
    }

    private func accept(_ event: GolemEvent) -> Bool {
        guard let seq = event.seq else { return true }
        guard seq > seen else { return false }
        seen = seq
        return true
    }

    /// An event of the replay: at or below the newest `seq` the Mac held when it answered the attach. Until it
    /// answers, what arrives is replay.
    private func isReplay(_ event: GolemEvent) -> Bool {
        guard let end = replayEnd else { return true }
        return (event.seq ?? 0) <= end
    }

    /// True while events up to the end of the replay are still to come.
    private var replaying: Bool {
        guard let end = replayEnd else { return true }
        return seen < end
    }

    private func finishAttach(_ info: SessionAttach) {
        replayEnd = info.lastSeq ?? 0
        isCaughtUp = true
        load = .ready
        if !replaying { flush() }
    }

    private func fail(_ error: Error) {
        replayEnd = 0
        load = .failed((error as? SessionFailure)?.message ?? "The session could not be read.")
        flush()
    }

    /// Every tick: shows what a long replay has brought so far.
    private func tickOnce() {
        flush()
    }

    /// Folds the pending events into the transcript in one pass, and draws once.
    private func flush() {
        guard !pending.isEmpty else { return }
        let batch = pending
        pending = []
        transcript.apply(contentsOf: batch)
        drawCount += 1
        if newPending > 0 { noteNew(newPending) }
        newPending = 0
    }

    private func noteNew(_ count: Int) {
        newCount += count
        hideNew?.cancel()
        hideNew = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(2.5))
            guard !Task.isCancelled else { return }
            self?.newCount = 0
        }
    }

    /// Whether the composer may send.
    public var canSend: Bool {
        !isSending && (!draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !(files?.readyIDs.isEmpty ?? true))
    }

    /// Sends the draft as a reply. The reply shows when the Mac's events bring it back. The pictures and files
    /// that are ready go with it; one still on its way is waited for, and one that failed is left out.
    public func send() async {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !isSending else { return }
        isSending = true
        actionError = nil
        defer { isSending = false }
        await files?.settle()
        let ids = files?.readyIDs ?? []
        guard !text.isEmpty || !ids.isEmpty else { return }
        // No link: the message is saved and goes out when the Mac is back. The outbox keeps only text, so a
        // message with files stays in the composer instead.
        if let outbox, !outbox.isOnline, ids.isEmpty {
            await outbox.enqueue(sessionID: sessionID, text: text)
            draft = ""
            return
        }
        do {
            try await channel.send(sessionId: sessionID, text: text, files: ids)
            draft = ""
            files?.clear()
        } catch let failure as SessionFailure where failure.isNotSent && outbox != nil && ids.isEmpty {
            // The link went down a moment ago; nothing left the phone.
            await outbox?.enqueue(sessionID: sessionID, text: text)
            draft = ""
        } catch let failure as SessionFailure {
            actionError = failure.message
        } catch {
            actionError = "The message did not reach your Mac."
        }
    }

    /// This chat's messages that wait for the Mac, or failed to go.
    public var outgoing: [OutgoingMessage] { outbox?.messages(for: sessionID) ?? [] }

    public func retryOutgoing(_ id: String) async { await outbox?.retry(id: id) }

    public func deleteOutgoing(_ id: String) async { await outbox?.delete(id: id) }

    /// Stops the running turn.
    public func cancelRun() async {
        guard let runId = chat.runId else { return }
        actionError = nil
        do {
            try await channel.cancel(runId: runId)
        } catch let failure as SessionFailure {
            actionError = failure.message
        } catch {
            actionError = "The run could not be stopped."
        }
    }

    /// Branches the chat at one of golem's answers. Returns the new session's id, or nil with `actionError` set.
    public func fork(at messageID: String) async -> String? {
        actionError = nil
        do {
            return try await channel.fork(sessionId: sessionID, atMessageId: messageID)
        } catch let failure as SessionFailure {
            actionError = failure.message
        } catch {
            actionError = "The chat could not be branched."
        }
        return nil
    }

    /// The last finished reply of golem, for reading full screen. Nil while a reply streams or there is none.
    public var result: ChatMessage? { lastResult(chat.messages) }

    /// A token that changes whenever the transcript grows, so a screen can follow the bottom.
    public var growth: Int {
        let last = chat.messages.last
        let tools: Int = chat.messages.reduce(0) { $0 + ($1.tools?.count ?? 0) }
        let count: Int = chat.messages.count * 1_000_003
        let length: Int = (last?.text.utf8.count ?? 0) * 31
        let busy: Int = chat.busy ? 1 : 0
        let waiting: Int = outgoing.count * 17
        return count + length + tools + busy + waiting
    }
}

/// The newest finished assistant message that has text.
public func lastResult(_ messages: [ChatMessage]) -> ChatMessage? {
    guard let last = messages.last(where: { $0.role == .assistant && !$0.text.isEmpty }), !last.streaming else {
        return nil
    }
    return last
}

/// A message as styled text. Inline Markdown (bold, italic, code, links) is drawn; line breaks stay as
/// typed. Text that does not parse is shown as it is.
public func markdownText(_ text: String) -> AttributedString {
    let options = AttributedString.MarkdownParsingOptions(
        interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible)
    return (try? AttributedString(markdown: text, options: options)) ?? AttributedString(text)
}

// MARK: - New task

/// The folders sessions ran in, newest first, each once.
public func recentFolders(_ sessions: [InboxSession], limit: Int = 8) -> [String] {
    let ordered = sessions.enumerated().sorted { left, right in
        let x = left.element.updatedAt.flatMap(parseTime) ?? -.infinity
        let y = right.element.updatedAt.flatMap(parseTime) ?? -.infinity
        return x == y ? left.offset < right.offset : x > y
    }
    var seen = Set<String>()
    var folders: [String] = []
    for entry in ordered {
        guard let cwd = entry.element.cwd, !cwd.isEmpty, seen.insert(cwd).inserted else { continue }
        folders.append(cwd)
        if folders.count == limit { break }
    }
    return folders
}

/// The new-task screen: the text, a folder, a model, and Start.
@MainActor @Observable
public final class NewTaskModel: Identifiable {
    public let folders: [String]
    /// Nil is the Mac's default folder, which is also what an empty list offers.
    public private(set) var folder: String?
    public var text = "" {
        didSet { guessFromText() }
    }
    /// The models to pick from, once `loadModels` has read them. Empty means the Mac's default only.
    public private(set) var models: [ModelChoice] = []
    /// The ref picked; nil is the default.
    public var model: String?
    /// The word that picked the folder, while the pick is the guess.
    public private(set) var pickedFrom: String?
    /// "Other folder" is on: the folder is the path typed.
    public private(set) var isOtherFolder = false
    public var otherPath = "" {
        didSet { if isOtherFolder { folder = typedPath } }
    }
    public private(set) var isStarting = false
    public private(set) var error: String?

    @ObservationIgnored private let channel: any SessionChannel
    /// Set once the session exists, so a retry after a failed send does not make a second one.
    @ObservationIgnored private var createdID: String?
    /// A tap on a folder tile ends the guessing: the person knows better.
    @ObservationIgnored private var chosenByHand = false

    public init(folders: [String], channel: any SessionChannel) {
        self.folders = folders
        folder = folders.first
        self.channel = channel
    }

    private var typedPath: String? {
        let path = otherPath.trimmingCharacters(in: .whitespaces)
        return path.isEmpty ? nil : path
    }

    /// Reads `model.list`. A Mac that does not answer leaves the default as the only choice.
    public func loadModels() async {
        guard models.isEmpty, let choices = try? await channel.models() else { return }
        models = choices
    }

    /// Picks a recent folder, or the Mac's default with nil.
    public func pick(folder: String?) {
        chosenByHand = true
        isOtherFolder = false
        pickedFrom = nil
        self.folder = folder
    }

    /// Turns "Other folder" on: the folder is what is typed in `otherPath`.
    public func pickOtherFolder() {
        chosenByHand = true
        isOtherFolder = true
        pickedFrom = nil
        folder = typedPath
    }

    private func guessFromText() {
        guard !chosenByHand else { return }
        if let guess = guessFolder(in: text, folders: folders) {
            folder = guess.folder
            pickedFrom = guess.word
        } else {
            pickedFrom = nil
        }
    }

    /// The words from the mic go after what is typed, and may pick the folder.
    public func dictated(_ words: String) {
        let heard = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !heard.isEmpty else { return }
        let before = text.trimmingCharacters(in: .whitespacesAndNewlines)
        text = before.isEmpty ? heard : before + " " + heard
    }

    public var canStart: Bool {
        !isStarting && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// Makes the session, sends the text, and returns the session's id. Nil when it failed: `error` says why.
    public func start() async -> String? {
        let task = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !isStarting, !task.isEmpty else { return nil }
        isStarting = true
        error = nil
        defer { isStarting = false }
        do {
            let id: String
            if let createdID { id = createdID } else {
                let chosen = model.flatMap { ref in models.first { $0.ref == ref }?.isDefault == true ? nil : ref }
                id = try await channel.create(folder: folder, model: chosen)
            }
            createdID = id
            try await channel.send(sessionId: id, text: task)
            return id
        } catch let failure as SessionFailure {
            error = failure.message
        } catch {
            self.error = "The task did not start."
        }
        return nil
    }
}
