import GolemKit
import Observation
import SwiftUI
import UserNotifications

/// The live link to a paired Mac, as the session list needs it. A fake stands in for it in UI tests.
@MainActor
protocol MacLink: AnyObject {
    /// Starts connecting and reports each state.
    func start() -> AsyncStream<ConnectionState>
    /// Reads the Mac's sessions into the list, and asks the Mac to push each change after this.
    func refresh(into list: SessionListModel) async throws
    /// Reads the Mac's runs.
    func refresh(into runs: RunsModel) async throws
    /// A session's new summary, each time one changes.
    func summaries() -> AsyncStream<InboxSession>
    func stop() async
    /// The Mac's version and default model, from `daemon.status` and `model.list`.
    func macInfo() async throws -> MacInfo
    /// The full request for an Inbox item: the arguments, diff and folder come from the session's events.
    func approvalRequest(for item: InboxItem, folder: String?) async -> ApprovalRequest
    /// Answers approvals and hears when one is answered elsewhere.
    var approvals: any ApprovalChannel { get }
    /// Reads a session, replies, cancels, and makes new sessions.
    var sessionChannel: any SessionChannel { get }
    /// Answers given while the Mac could not be reached, and what became of them.
    var pendingAnswers: PendingAnswers { get }
    /// The phone's copy of the chats it opened. Nil when it could not be made.
    var eventStore: EventStore? { get }
    /// Pictures and files of messages, fetched on demand. Nil for a link that holds none.
    var pictures: PictureService? { get }
    /// Sends the pictures and files of a message to the Mac. Nil for a link that cannot.
    var uploader: FileUploader? { get }
    /// Called before the phone's copy is read at launch. A debug link seeds it here; the real one does nothing.
    func prepareStore() async
}

extension MacLink {
    func prepareStore() async {}
    var pictures: PictureService? { nil }
    var uploader: FileUploader? { nil }
}

/// What the Mac tells about itself.
struct MacInfo: Equatable {
    var version: String
    /// The model a new chat gets, as the Mac names it. Nil before one is chosen.
    var defaultModel: String?
}

/// The real link: one `Connection` to the Mac, through the relay.
@MainActor
final class ConnectionLink: MacLink {
    private let connection: Connection
    let pendingAnswers = PendingAnswers()
    let eventStore: EventStore?
    /// Tiles are kept in the Caches folder, which the system may clear; the Mac still has the pictures.
    let pictures: PictureService?

    var approvals: any ApprovalChannel { ConnectionApprovalChannel(connection: connection, pending: pendingAnswers) }
    var sessionChannel: any SessionChannel { ConnectionSessionChannel(connection: connection) }
    var uploader: FileUploader? { FileUploader(link: ConnectionUploadLink(connection: connection)) }

    func macInfo() async throws -> MacInfo {
        let status = try JSONDecoder().decode(DaemonStatus.self, from: try await connection.callRaw("daemon.status"))
        // The model list is a bonus: the Mac's version shows without it.
        let models: ModelListResult? = try? await connection.call(
            "model.list", ModelListParams(refresh: nil, showAll: nil))
        let ref = models?.modelListResultDefault
        let label = models?.models.first { $0.ref == ref }?.label ?? ref
        return MacInfo(version: status.version, defaultModel: label)
    }

    func approvalRequest(for item: InboxItem, folder: String?) async -> ApprovalRequest {
        await ApprovalRequestLoader.load(item: item, folder: folder, connection: connection)
            ?? ApprovalRequest(item: item, folder: folder)
    }

    init(mac: PairedMac, key: any DeviceKey) {
        connection = Connection(config: mac.connectionConfig(), key: key)
        let store = try? EventStore(url: EventStore.url(for: mac))
        eventStore = store
        let folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
            .appendingPathComponent("golem-pictures", isDirectory: true)
        pictures = PictureService(source: ConnectionFileSource(connection: connection), folder: folder)
        let connection = connection
        let pending = pendingAnswers
        Task {
            if let store { await connection.setEventRecorder { store.record(sessionID: $0, seq: $1, json: $2) } }
            pending.follow(await connection.outboxOutcomes())
        }
    }

    func start() -> AsyncStream<ConnectionState> {
        let connection = connection
        return AsyncStream { continuation in
            let task = Task {
                for await state in await connection.states() { continuation.yield(state) }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
            Task { await connection.start() }
        }
    }

    func refresh(into list: SessionListModel) async throws {
        try await list.refresh(from: connection)
    }

    func refresh(into runs: RunsModel) async throws {
        try await runs.refresh(from: connection)
    }

    func summaries() -> AsyncStream<InboxSession> {
        let connection = connection
        return AsyncStream { continuation in
            let task = Task {
                for await summary in await connection.summaries() { continuation.yield(summary) }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    func stop() async {
        pendingAnswers.stopFollowing()
        await connection.stop()
    }
}

/// What the app needs from the outside, so a test can swap it.
struct AppEnvironment {
    var store: any MacStore
    /// The phone's half of pairing. Throws when the device key cannot be made.
    var pairing: () throws -> any PairingService
    var link: (PairedMac) throws -> any MacLink
    var now: () -> Date = Date.init
    /// Puts the count on the app icon. Does nothing without the badge permission.
    var setBadge: @MainActor (Int) -> Void = { _ in }
    /// Face ID or the passcode, for an Always allow and a risky Allow once.
    var authenticator: any ApprovalAuthenticator = LocalAuthenticator()
    /// This phone's name, as the rule note shows it.
    var deviceName = "this iPhone"
    /// Whether the phone has a network, now and after each change.
    var network: () -> AsyncStream<Bool> = { NetworkMonitor.updates() }

    @MainActor
    static func live() -> AppEnvironment {
        let store = KeychainMacStore()
        return AppEnvironment(
            store: store,
            pairing: {
                RelayPairing(
                    key: try DeviceKeys.load(), deviceName: UIDevice.current.name,
                    deviceModel: UIDevice.current.model, store: store)
            },
            link: { ConnectionLink(mac: $0, key: try DeviceKeys.load()) },
            setBadge: { Badge.set($0) },
            deviceName: UIDevice.current.name)
    }
}

/// Which screen the app shows.
enum Screen: Equatable {
    /// Scan a code. `message` says why the last try failed.
    case scan(message: String?)
    /// Reaching the relay and the Mac.
    case connecting
    /// The words, waiting for the owner on the Mac.
    case confirm(words: [String])
    case paired(macName: String)
    /// The tabs: Home, Chats, Automations, Mac.
    case tabs
}

/// What became of a swipe on the Home deck.
enum DeckAnswer: Equatable {
    case sent, queued, waiting, refused, failed
}

/// The app icon's badge. It needs the user's permission for badges; without it, nothing happens.
enum Badge {
    @MainActor static func set(_ count: Int) {
        Task {
            let center = UNUserNotificationCenter.current()
            let settings = await center.notificationSettings()
            if settings.badgeSetting == .notSupported { return }
            if settings.authorizationStatus == .notDetermined {
                guard (try? await center.requestAuthorization(options: [.badge])) == true else { return }
            } else if settings.badgeSetting != .enabled {
                return
            }
            try? await center.setBadgeCount(count)
        }
    }
}

@MainActor @Observable
final class AppModel {
    private(set) var screen: Screen
    private(set) var macName = ""
    private(set) var connection: ConnectionState = .stopped(.stopped) {
        didSet {
            syncLinkStatus()
            if let outbox { let up = connection == .connected; Task { await outbox.linkChanged(up: up) } }
            if oldValue == .connected, connection != .connected { saveSnapshotAtDrop() }
        }
    }
    private(set) var listError: String?
    /// Whether the phone itself has a network. It tells "no network" from "can't reach the relay".
    private(set) var networkAvailable = true { didSet { syncLinkStatus() } }
    /// How a lost link reads on screen: the sublines, the capsule and the Mac tab's dot.
    let linkStatus = LinkStatus(capsuleTime: AppModel.capsuleTime)

    private static var capsuleTime: Duration {
        #if DEBUG
        // `-uiTestCapsuleSeconds N` keeps the capsule up longer, for a slow test to see it.
        let arguments = ProcessInfo.processInfo.arguments
        if let at = arguments.firstIndex(of: "-uiTestCapsuleSeconds"), at + 1 < arguments.count,
           let seconds = Int(arguments[at + 1]) { return .seconds(seconds) }
        #endif
        return LinkStatus.capsuleTime
    }
    /// When the Inbox was last read from, or pushed to by, the Mac.
    private(set) var lastUpdated: Date?
    /// When the lists on screen were taken: the Mac's last answer, or the saved copy read at launch.
    private(set) var snapshotDate: Date?
    /// The chats with a copy on the phone.
    private(set) var savedChats: Set<String> = []
    /// Whether the Mac answered since launch. After that the saved copy is older than what is on screen.
    private var wasLive = false
    /// What `daemon.status` last said, and when the Mac answered.
    private(set) var macInfo: MacInfo?
    private(set) var macAnsweredAt: Date?
    let sessions = SessionListModel()
    let runs = RunsModel()
    /// The running-task bar above the tabs.
    let runBar = RunBarModel()
    /// A chat the bar asked to open; the Chats tab takes it and clears it.
    var openChatRequest: SessionRoute?
    /// The approval sheet that is open, if any. Whoever lists approvals sets it with `present(approval:)`.
    private(set) var presentedApproval: ApprovalSheetModel?
    /// The review card that is open, if any. Only set while `ReviewFeature` is on.
    private(set) var presentedReview: ReviewModel?
    /// Calls this phone answered from the Home deck, hidden until the Mac's next summary drops them.
    private(set) var answeredCalls: Set<String> = []
    /// Whether a call is risky, once its request has been read. Missing while it loads.
    private(set) var riskyCalls: [String: Bool] = [:]

    private let environment: AppEnvironment
    private var pairingTask: Task<Void, Never>?
    private var pairingLink: PairLink?
    private var link: (any MacLink)?
    /// Where the pictures of a chat come from, while the Mac is paired.
    var pictures: PictureService? { link?.pictures }
    /// The Mac's session calls, shared so the bar and a chat can follow one session together.
    private var sharedChannel: SharedSessionChannel?
    @ObservationIgnored private var draftFilesBySession: [String: DraftFiles] = [:]
    /// Messages typed while the Mac could not be reached; they go out when it is back.
    private(set) var outbox: MessageOutbox?
    private var linkTask: Task<Void, Never>?
    private var summaryTask: Task<Void, Never>?
    private var runsTask: Task<Void, Never>?
    private var openingApproval = false
    private var networkTask: Task<Void, Never>?
    @ObservationIgnored private let inboxModel: InboxModel

    init(environment: AppEnvironment) {
        self.environment = environment
        inboxModel = InboxModel(sessions: sessions, runs: runs)
        if let mac = try? environment.store.load() {
            macName = mac.name
            screen = .tabs
            startLink(to: mac)
        } else {
            screen = .scan(message: nil)
        }
        let updates = environment.network()
        networkTask = Task { [weak self] in
            for await available in updates { self?.networkAvailable = available }
        }
    }

    // MARK: - Pairing

    /// A pair link from the camera, the paste field, or a tapped link.
    func handle(linkText text: String) {
        guard case .scan = screen else { return }
        let link: PairLink
        do {
            link = try PairLink(parsing: text, now: environment.now())
        } catch let failure as PairLink.Failure {
            screen = .scan(message: Self.message(for: failure))
            return
        } catch {
            screen = .scan(message: "That is not a golem pairing code.")
            return
        }
        let service: any PairingService
        do {
            service = try environment.pairing()
        } catch {
            screen = .scan(message: "This iPhone could not make its key.")
            return
        }
        screen = .connecting
        macName = link.macName
        pairingLink = link
        pairingTask = Task { [weak self] in
            do {
                for try await step in service.pair(with: link) {
                    guard let self else { return }
                    switch step {
                    case .connecting: self.screen = .connecting
                    case .words(let words): self.screen = .confirm(words: words)
                    case .paired(let name):
                        self.macName = name
                        self.screen = .paired(macName: name)
                    }
                }
            } catch {
                self?.screen = .scan(message: Self.message(for: error as? PairingFailure))
            }
        }
    }

    /// Back to the scanner, from any pairing screen.
    func cancelPairing() {
        pairingTask?.cancel()
        pairingTask = nil
        screen = .scan(message: nil)
    }

    /// After "Paired with …": on to the sessions.
    func continueToSessions() {
        guard case .paired = screen, let pairingLink else { return }
        let mac = PairedMac(link: pairingLink)
        self.pairingLink = nil
        screen = .tabs
        startLink(to: mac)
    }

    // MARK: - Sessions

    private func startLink(to mac: PairedMac) {
        linkTask?.cancel()
        let link: any MacLink
        do {
            link = try environment.link(mac)
        } catch {
            listError = "This iPhone could not make its key."
            return
        }
        self.link = link
        showSavedCopy(from: link)
        let runBar = runBar
        let shared = SharedSessionChannel(link.sessionChannel) { id in Task { @MainActor in runBar.noteStarted(sessionID: id) } }
        sharedChannel = shared
        let outbox = MessageOutbox(store: link.eventStore, channel: shared)
        self.outbox = outbox
        Task { await outbox.load() }
        runBar.connect(shared)
        let states = link.start()
        let summaries = link.summaries()
        summaryTask?.cancel()
        summaryTask = Task { [weak self] in
            for await summary in summaries {
                guard let self else { return }
                self.apply(summary)
            }
        }
        linkTask = Task { [weak self] in
            for await state in states {
                guard let self else { return }
                self.connection = state
                if state == .connected { await self.refresh() }
                if case .stopped(let reason) = state, reason != .stopped { self.handleStop(reason) }
            }
        }
    }

    func refresh() async {
        guard let link else { return }
        var read = false
        do {
            try await link.refresh(into: sessions)
            lastUpdated = environment.now()
            listError = nil
            read = true
            wasLive = true
        } catch {
            listError = "The Mac's sessions could not be read."
        }
        updateBadge()
        link.pendingAnswers.prune(keeping: Set(inbox(now: environment.now()).needsYou.compactMap(\.callId)))
        await refreshMacInfo()
        // A Mac that does not answer `run.list` leaves Running and Today empty; the rest still works.
        try? await link.refresh(into: runs)
        // The lists are kept for the next time there is no link. Nothing on screen shows it happen.
        if read { await saveSnapshot(at: environment.now()) }
        await refreshSavedChats()
    }

    /// Draws the lists saved the last time the Mac answered, so every tab has something before the link is up
    /// and while it is down. Skipped when the Mac has answered already.
    private func showSavedCopy(from link: any MacLink) {
        Task { [weak self] in
            await link.prepareStore()
            guard let store = link.eventStore else { return }
            let snapshot = await store.loadOfflineSnapshot()
            let saved = Set(await store.sessionIDs())
            guard let self, self.link === link else { return }
            self.savedChats = saved
            guard let snapshot, !self.wasLive else { return }
            self.sessions.replace(with: snapshot.chats)
            self.runs.replace(with: snapshot.runs)
            self.snapshotDate = snapshot.takenAt
            self.lastUpdated = self.lastUpdated ?? snapshot.takenAt
            self.linkStatus.seedLastUp(snapshot.takenAt)
        }
    }

    /// Keeps the lists on screen as the newest snapshot.
    private func saveSnapshot(at date: Date) async {
        guard let store = link?.eventStore else { return }
        snapshotDate = date
        await store.save(chats: sessions.sessions, runs: runs.runs, at: date)
    }

    /// The Mac went away: what summaries brought since the last read is kept too.
    private func saveSnapshotAtDrop() {
        guard wasLive else { return }
        let date = environment.now()
        Task { await saveSnapshot(at: date) }
    }

    /// Reads which chats the phone keeps, after one was opened or the Mac answered.
    func refreshSavedChats() async {
        guard let store = link?.eventStore else { return }
        savedChats = Set(await store.sessionIDs())
    }

    /// Reads the Mac's version and default model. A Mac that does not answer keeps what was read before.
    func refreshMacInfo() async {
        guard let link, let info = try? await link.macInfo() else { return }
        macInfo = info
        macAnsweredAt = environment.now()
    }

    /// The relay's host, as the Mac tab shows it.
    var relayHost: String? {
        (try? environment.store.load())?.relayURL.host
    }

    /// What the Inbox shows now.
    func inbox(now: Date) -> Inbox {
        var inbox = inboxModel.inbox(now: nowMilliseconds(now))
        if !answeredCalls.isEmpty { inbox.needsYou.removeAll { $0.callId.map(answeredCalls.contains) ?? false } }
        return inbox
    }

    /// Nil while the request has not been read: the deck shows Review until it is known.
    func isRisky(_ item: InboxItem) -> Bool? {
        item.callId.flatMap { riskyCalls[$0] }
    }

    /// Reads the call's request, as the swipe does, to know whether the card may offer Allow.
    func loadRisk(for item: InboxItem) async {
        guard let link, let callId = item.callId, riskyCalls[callId] == nil else { return }
        let folder = sessions.sessions.first { $0.sessionId == item.sessionId }?.cwd
        let request = await link.approvalRequest(for: item, folder: folder)
        riskyCalls[callId] = isRiskyApproval(request)
    }

    /// Takes an answered call out of the deck.
    func hide(callId: String) {
        answeredCalls.insert(callId)
    }

    /// A summary from the Mac: the session list and the badge change at once. A routine run's row has no
    /// event of its own, so the runs are read again, once for a burst of summaries.
    private func apply(_ summary: InboxSession) {
        if summary.status == "closed" {
            sessions.remove(sessionID: summary.sessionId)
        } else {
            sessions.update(summary)
        }
        lastUpdated = environment.now()
        updateBadge()
        guard runsTask == nil, let link else { return }
        runsTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 300_000_000)
            guard let self, !Task.isCancelled else { return }
            try? await link.refresh(into: self.runs)
            self.runsTask = nil
        }
    }

    private func updateBadge() {
        environment.setBadge(inboxModel.badgeCount(now: nowMilliseconds(environment.now())))
    }

    private func handleStop(_ reason: StopReason) {
        switch reason {
        case .pairAgain, .revoked:
            // The Mac does not know this phone any more: forget it and ask for a new code.
            forgetMac()
        default:
            break
        }
    }

    /// Unpairs this iPhone: removes the Mac's keys from the Keychain and returns to pairing. The Mac still lists
    /// the device until it is revoked there; the phone has no method to tell it.
    func forgetMac() {
        macInfo = nil
        macAnsweredAt = nil
        linkTask?.cancel()
        summaryTask?.cancel()
        runsTask?.cancel()
        runsTask = nil
        let old = link
        old?.pendingAnswers.clear()
        // The chats kept on the phone go with the pairing.
        if let store = old?.eventStore { Task { await store.destroy() } }
        link = nil
        sharedChannel = nil
        outbox = nil
        runBar.connect(nil)
        Task { await old?.stop() }
        try? environment.store.forget()
        sessions.replace(with: [])
        runs.replace(with: [])
        lastUpdated = nil
        snapshotDate = nil
        savedChats = []
        wasLive = false
        dismissApproval()
        environment.setBadge(0)
        connection = .stopped(.stopped)
        screen = .scan(message: nil)
    }

    // MARK: - Approvals

    /// Opens the approval sheet for a request. Nothing happens without a link to the Mac.
    func present(approval request: ApprovalRequest) {
        guard let link else { return }
        presentedApproval = ApprovalSheetModel(
            request: request, deviceName: environment.deviceName, authenticator: environment.authenticator,
            channel: link.approvals)
    }

    /// Opens the sheet for an approval in the Inbox. The Inbox item has no arguments or diff, so the link
    /// reads them from the session's events first; a tap while one is loading is ignored.
    func present(item: InboxItem) {
        guard let link, item.kind == .approval, item.callId != nil, !openingApproval else { return }
        if connection != .connected { linkStatus.noteActionNeedsMac() }
        // Its answer is queued; there is nothing to decide until the Mac has dealt with it.
        if let callId = item.callId, link.pendingAnswers.isWaiting(callId: callId) { return }
        openingApproval = true
        let folder = sessions.sessions.first { $0.sessionId == item.sessionId }?.cwd
        Task { [weak self] in
            let request = await link.approvalRequest(for: item, folder: folder)
            guard let self else { return }
            self.openingApproval = false
            self.present(approval: request)
        }
    }

    /// Answers an approval from the Home deck. A right swipe on a risky call opens the sheet instead (Face ID
    /// lives there), and so does a request the phone could not read in full.
    func answer(item: InboxItem, _ decision: Decision) async -> DeckAnswer {
        guard let link, item.kind == .approval, let callId = item.callId else { return .refused }
        if link.pendingAnswers.isWaiting(callId: callId) { return .waiting }
        let folder = sessions.sessions.first { $0.sessionId == item.sessionId }?.cwd
        let request = await link.approvalRequest(for: item, folder: folder)
        if decision == .allow, isRiskyApproval(request) {
            present(approval: request)
            return .refused
        }
        let sheet = ApprovalSheetModel(
            request: request, deviceName: environment.deviceName, authenticator: environment.authenticator,
            channel: link.approvals)
        if decision == .deny { await sheet.deny() } else { await sheet.allowOnce() }
        switch sheet.phase {
        case .answered, .answeredElsewhere: return .sent
        case .queued:
            linkStatus.noteActionNeedsMac()
            return .queued
        default: return .failed
        }
    }

    func dismissApproval() {
        presentedApproval?.stopFollowing()
        presentedApproval = nil
    }

    /// Opens the review card for a draft. The protocol has no review events yet, so this is off in a
    /// release build and a debug build opens a fixture.
    func present(review request: ReviewRequest, responder: any ReviewResponder) {
        guard ReviewFeature.isEnabled() else { return }
        presentedReview = ReviewModel(request: request, responder: responder)
    }

    func dismissReview() {
        presentedReview = nil
    }

    // MARK: - Sessions and new tasks

    /// The model for a session or run screen. Nil without a link to the Mac.
    func sessionDetail(sessionID: String, title: String) -> SessionDetailModel? {
        link.map {
            SessionDetailModel(
                sessionID: sessionID, title: title, channel: sharedChannel ?? $0.sessionChannel, store: $0.eventStore,
                outbox: outbox, files: draftFiles(for: sessionID))
        }
    }

    /// The pictures and files of a chat's unsent message. They stay when the person leaves the chat and comes back.
    private func draftFiles(for sessionID: String) -> DraftFiles {
        if let kept = draftFilesBySession[sessionID] { return kept }
        let made = DraftFiles { [weak self] in self?.link?.uploader }
        draftFilesBySession[sessionID] = made
        return made
    }

    /// The model for the new-task screen, with the folders sessions ran in. Nil without a link to the Mac.
    func newTask() -> NewTaskModel? {
        // A new task starts on the Mac. Without it the button stays, and a tap says why nothing opens.
        if isOffline {
            linkStatus.noteActionNeedsMac()
            return nil
        }
        return link.map { NewTaskModel(folders: recentFolders(sessions.sessions), channel: sharedChannel ?? $0.sessionChannel) }
    }

    /// Renames a session on the Mac, then shows the title the Mac stored.
    func rename(sessionID: String, to title: String) async {
        guard let link else { return }
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        do {
            let stored = try await link.sessionChannel.rename(sessionId: sessionID, title: trimmed)
            sessions.rename(sessionID: sessionID, title: stored)
            listError = nil
        } catch {
            listError = (error as? SessionFailure)?.message ?? "The session could not be renamed."
        }
    }

    /// Archives a session: the Mac hides it from its list, and so does the phone.
    func archive(sessionID: String) async {
        guard let link else { return }
        do {
            try await link.sessionChannel.close(sessionId: sessionID)
            sessions.remove(sessionID: sessionID)
            updateBadge()
            listError = nil
        } catch {
            listError = (error as? SessionFailure)?.message ?? "The session could not be archived."
        }
    }

    // MARK: - Running task

    /// The session the bar follows now: see `pickBarRun`.
    var barSessionID: String? {
        pickBarRun(
            phoneStarted: runBar.phoneStarted, sessions: sessions.sessions, runs: runs.runs,
            locallyRunning: runBar.locallyRunning, knownIdle: runBar.knownIdle)
    }

    /// The name on the bar: the session's title, a routine's name, or `New task` while the Mac has none.
    func barTitle(for sessionID: String) -> String {
        if let title = sessions.sessions.first(where: { $0.sessionId == sessionID })?.title, !title.isEmpty { return title }
        if let run = runs.runs.first(where: { $0.sessionId == sessionID }) { return runName(run) }
        return "New task"
    }

    /// Opens a session in the Chats tab.
    func openChat(sessionID: String) {
        openChatRequest = SessionRoute(sessionID: sessionID, title: barTitle(for: sessionID))
    }

    // MARK: - Offline

    private func syncLinkStatus() {
        switch connection {
        case .stopped: linkStatus.update(.up)
        case .connected: linkStatus.update(networkAvailable ? .up : .offline)
        case .connecting: linkStatus.update(networkAvailable ? .reconnecting : .offline)
        case .macUnreachable, .relayUnreachable: linkStatus.update(.offline)
        }
    }

    /// Whether the link is down and the subline says so. Until then the tabs show their data as if live.
    var isOffline: Bool {
        if case .offline = linkStatus.display { return true }
        return false
    }

    /// What the screens need to draw without a link: the time of the saved lists and the chats kept.
    var offline: OfflineState {
        OfflineState(isOffline: isOffline, updated: snapshotDate ?? lastUpdated, saved: savedChats)
    }

    /// The banner for the connection now, or nil when all is well.
    var banner: OfflineBanner? {
        OfflineBanner.make(
            state: connection, networkAvailable: networkAvailable, waiting: link?.pendingAnswers.waitingCount ?? 0)
    }

    /// What became of an answer given for this Inbox item while the Mac could not be reached.
    func pendingAnswer(for item: InboxItem) -> PendingAnswer? {
        guard let callId = item.callId else { return nil }
        return link?.pendingAnswers.answer(for: callId)
    }

    /// "Updated 08:47" while the Inbox is not live, so it reads as what was last known.
    var staleText: String? {
        guard connection != .connected, case .tabs = screen else { return nil }
        return OfflineBanner.updatedText(lastUpdated)
    }

    // MARK: - Words for people

    static func message(for failure: PairLink.Failure) -> String {
        switch failure {
        case .notAPairLink: "That is not a golem pairing code."
        case .unsupportedVersion: "This code is from a newer golem. Update the app."
        case .badRelay: "This code names a relay the app will not use."
        case .malformed: "This pairing code is damaged. Make a new one on your Mac."
        case .expired: "This code has expired. Make a new one on your Mac."
        }
    }

    static func message(for failure: PairingFailure?) -> String {
        switch failure {
        case .expired?: "The code ran out or was already used. Make a new one on your Mac."
        case .wrongCode?: "Your Mac did not accept this code. Make a new one."
        case .refused?: "The pairing was refused on your Mac."
        case .macUnreachable?: "Your Mac is not reachable. Is golem running, with the relay set?"
        case .relayUnreachable?: "The relay cannot be reached. Check the network."
        case .failed?, nil: "Pairing did not work. Make a new code on your Mac and try again."
        }
    }

    // MARK: - Answers in the chat

    /// The model that answers one call from its card in the chat, with the same Face ID and queue rules as the
    /// approval sheet. Nil without a link to the Mac.
    func answerer(for request: ApprovalRequest) -> ApprovalSheetModel? {
        link.map {
            ApprovalSheetModel(
                request: request, deviceName: environment.deviceName, authenticator: environment.authenticator,
                channel: $0.approvals)
        }
    }
}
