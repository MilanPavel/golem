import GolemKit
import SwiftUI

/// Where a Chats row, a Running row or a Today row goes: one session, which a routine's run is too.
struct SessionRoute: Hashable {
    let sessionID: String
    /// The name until the session list has a title for it.
    let title: String
}

extension View {
    /// Opens `SessionRoute` values in this navigation stack.
    func sessionDestination(_ model: AppModel) -> some View {
        navigationDestination(for: SessionRoute.self) { SessionScreen(model: model, route: $0) }
    }
}

/// The transcript of a session or run, the composer, and the full-screen result.
struct SessionScreen: View {
    let model: AppModel
    let route: SessionRoute
    @State private var detail: SessionDetailModel?
    @State private var showResult = false
    /// The chat a Branch from here made; it opens on top of this one.
    @State private var branch: SessionRoute?
    @State private var diffTool: ToolBlock?

    init(model: AppModel, route: SessionRoute) {
        self.model = model
        self.route = route
        _detail = State(initialValue: model.sessionDetail(sessionID: route.sessionID, title: route.title))
    }

    private var session: InboxSession? {
        model.sessions.sessions.first { $0.sessionId == route.sessionID }
    }

    private var title: String { session?.title ?? route.title }

    var body: some View {
        Group {
            if let detail {
                content(detail)
            } else {
                ContentUnavailableView("Your Mac is not connected", systemImage: "wifi.slash")
            }
        }
        .background(Theme.paper)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) { header }
        }
        .navigationDestination(item: $branch) { SessionScreen(model: model, route: $0) }
        // What was read is kept on the phone, so the list can tell which chats open without the Mac.
        .onDisappear { Task { await model.refreshSavedChats() } }
    }

    /// The title, then the folder's dot and the state, as the mock's chat header has them.
    private var header: some View {
        VStack(spacing: 1) {
            Text(title).font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.ink).lineLimit(1)
            HStack(spacing: 4) {
                if let line = LinkLine(model.linkStatus.display) {
                    LinkLineView(line: line)
                } else if session?.isClaudeCode == true { ClaudeMarkView(size: 11) }
                if LinkLine(model.linkStatus.display) != nil {
                    EmptyView()
                } else if let folder = session?.cwd {
                    Circle().fill(Color(hex: folderColor(folder))).frame(width: 7, height: 7)
                    Text("\(folderName(folder)) \u{b7} \(statusWord)")
                } else {
                    Text(statusWord)
                }
            }
            .font(.system(size: 11.5)).foregroundStyle(Theme.muted)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("session.header")
    }

    private var statusWord: String {
        guard let chat = detail?.chat else { return "idle" }
        if chat.phase == .waiting { return "needs you" }
        return chat.busy ? "running" : "idle"
    }

    private func content(_ detail: SessionDetailModel) -> some View {
        VStack(spacing: 0) {
            if let run = model.runs.runs.first(where: { $0.sessionId == route.sessionID }) {
                TimelineView(.periodic(from: .now, by: 30)) { context in
                    Text(runBannerText(run, now: nowMilliseconds(context.date)))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal)
                        .padding(.vertical, 8)
                        .background(.bar)
                        .accessibilityIdentifier("session.banner")
                }
            }
            TranscriptList(
                model: model, detail: detail, sessionID: route.sessionID, title: title, folder: session?.cwd,
                onBranch: { messageID in branchChat(detail, at: messageID) }, onDiff: { diffTool = $0 })
            if session?.isClaudeCode == true {
                ReadOnlyBar()
            } else {
                Composer(detail: detail, folder: session?.cwd, link: model.linkStatus)
            }
        }
        .task { await detail.run() }
        // A chat opened without a link attaches when the link is back, and what waited is sent.
        .onChange(of: model.connection == .connected) { _, up in
            if up { Task { await detail.linkRestored() } }
        }
        .toolbar {
            if detail.result != nil, !detail.chat.busy {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Result", systemImage: "doc.text") { showResult = true }
                        .accessibilityIdentifier("session.result")
                }
            }
        }
        .fullScreenCover(isPresented: $showResult) {
            if let message = detail.result {
                ResultView(title: title, message: message) { showResult = false }
            }
        }
        .sheet(item: $diffTool) { tool in
            if let diff = diffPreview(of: tool) { DiffSheet(diff: diff) { diffTool = nil } }
        }
    }

    /// `session.fork` at an answer, then the new chat opens.
    private func branchChat(_ detail: SessionDetailModel, at messageID: String) {
        let title = title
        Task {
            if let id = await detail.fork(at: messageID) {
                branch = SessionRoute(sessionID: id, title: "\(title) (branch)")
            }
        }
    }
}

// MARK: - The transcript

private struct TranscriptList: View {
    let model: AppModel
    let detail: SessionDetailModel
    let sessionID: String
    let title: String
    let folder: String?
    let onBranch: (String) -> Void
    let onDiff: (ToolBlock) -> Void
    /// Whether the end of the transcript is on screen. New content scrolls into view only then.
    @State private var atBottom = true
    @State private var lastGrowth = Date.distantPast
    private let bottomID = "bottom"

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
                    ForEach(detail.transcript.turns, id: \.id) { turn in
                        TurnView(
                            model: model, turn: turn, sessionID: sessionID, title: title, folder: folder,
                            onBranch: onBranch, onDiff: onDiff)
                    }
                    ForEach(detail.outgoing) { message in
                        OutgoingRow(message: message, detail: detail)
                    }
                    Status(detail: detail)
                    TodosView(todos: detail.chat.todos)
                    Color.clear.frame(height: 1)
                        .id(bottomID)
                        .onAppear { setAtBottom(true) }
                        .onDisappear { setAtBottom(false) }
                }
                .padding()
            }
            .defaultScrollAnchor(.bottom)
            .accessibilityIdentifier("session.transcript")
            .onChange(of: detail.growth) {
                // The sentinel leaves the screen because content grew, not because the person scrolled,
                // so a change in the next moment does not count as theirs.
                lastGrowth = Date()
                if atBottom { proxy.scrollTo(bottomID, anchor: .bottom) }
            }
            .overlay(alignment: .bottomTrailing) {
                if !atBottom {
                    Button {
                        atBottom = true
                        withAnimation { proxy.scrollTo(bottomID, anchor: .bottom) }
                    } label: {
                        Image(systemName: "arrow.down.circle.fill").font(.title).padding()
                    }
                    .accessibilityLabel("Jump to the latest")
                    .accessibilityIdentifier("session.latest")
                }
            }
            .overlay(alignment: .bottom) {
                NewCapsule(count: detail.newCount)
            }
            .overlay {
                switch detail.load {
                case .loading where detail.chat.messages.isEmpty: ChatSkeleton()
                case .failed(let message) where detail.chat.messages.isEmpty && message == SessionFailure.unreachableMessage:
                    // No link, and no copy of this chat on the phone: say so rather than wait for the Mac.
                    ContentUnavailableView(
                        OfflineState.notSaved, systemImage: "iphone.slash",
                        description: Text("Open it once while your Mac is online and it stays here."))
                        .background(Theme.paper)
                        .accessibilityIdentifier("session.notSaved")
                case .failed(let message) where detail.chat.messages.isEmpty:
                    ContentUnavailableView(message, systemImage: "exclamationmark.triangle")
                        .background(Theme.paper)
                default: EmptyView()
                }
            }
        }
    }

    private func setAtBottom(_ value: Bool) {
        guard Date().timeIntervalSince(lastGrowth) > 0.3 else { return }
        atBottom = value
    }
}

/// A quiet stand-in while a chat that was never opened on this phone is read: grey lines, no motion.
private struct ChatSkeleton: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            bar(0.45, trailing: true)
            bar(0.85)
            bar(0.6)
            bar(0.35, trailing: true)
            bar(0.8)
        }
        .padding()
        .frame(maxHeight: .infinity, alignment: .top)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Opening the chat")
        .accessibilityIdentifier("session.skeleton")
    }

    private func bar(_ width: Double, trailing: Bool = false) -> some View {
        RoundedRectangle(cornerRadius: 10)
            .fill(Theme.line)
            .frame(height: 38)
            .containerRelativeFrame(.horizontal) { size, _ in size * width }
            .frame(maxWidth: .infinity, alignment: trailing ? .trailing : .leading)
    }
}

/// "3 new" over the composer while the newest events arrive. It fades when they stop.
private struct NewCapsule: View {
    let count: Int

    var body: some View {
        Group {
            if count > 0 {
                Label("\(count) new", systemImage: "arrow.down")
                    .font(.system(size: 11.5))
                    .foregroundStyle(Theme.card)
                    .padding(.horizontal, 12).padding(.vertical, 7)
                    .background(Theme.ink.opacity(0.9), in: Capsule())
                    .padding(.bottom, 10)
                    .transition(.opacity)
                    .accessibilityIdentifier("session.new")
            }
        }
        .animation(.easeOut(duration: 0.4), value: count > 0)
        .allowsHitTesting(false)
    }
}

private struct TurnView: View {
    let model: AppModel
    let turn: Turn
    let sessionID: String
    let title: String
    let folder: String?
    let onBranch: (String) -> Void
    let onDiff: (ToolBlock) -> Void

    var body: some View {
        switch turn {
        case .user(_, let message):
            VStack(alignment: .trailing, spacing: 6) {
                if let files = message.files {
                    MessageFiles(files: files, service: model.pictures)
                }
                if !message.text.isEmpty {
                    Text(markdownText(message.text))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 13).padding(.vertical, 9)
                        .background(Theme.clay, in: UnevenRoundedRectangle(
                            topLeadingRadius: 20, bottomLeadingRadius: 20, bottomTrailingRadius: 6, topTrailingRadius: 20))
                }
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
            .padding(.leading, 40)
            .accessibilityIdentifier("session.msg.\(message.id)")
        case .golem(_, let steps):
            ForEach(turnItems(steps)) { item in
                itemView(item)
            }
        }
    }

    @ViewBuilder
    private func itemView(_ item: TurnItem) -> some View {
        switch item {
        case .answer(let message):
            AnswerView(message: message, onBranch: onBranch)
        case .log(let log):
            LogCard(log: log)
        case .approval(let tool):
            ApprovalCard(model: model, tool: tool, sessionID: sessionID, title: title, folder: folder)
        case .diff(let tool):
            if let diff = diffPreview(of: tool) {
                DiffCard(tool: tool, diff: diff) { onDiff(tool) }
            }
        }
    }
}

/// A message typed while the Mac could not be reached: faded while it waits, with what is to happen to it under
/// it. When it failed, the person picks Retry or Delete.
private struct OutgoingRow: View {
    let message: OutgoingMessage
    let detail: SessionDetailModel

    var body: some View {
        VStack(alignment: .trailing, spacing: 4) {
            Text(markdownText(message.text))
                .foregroundStyle(.white)
                .padding(.horizontal, 13).padding(.vertical, 9)
                .background(
                    Theme.clay.opacity(message.state == .failed ? 0.4 : 0.6),
                    in: UnevenRoundedRectangle(
                        topLeadingRadius: 20, bottomLeadingRadius: 20, bottomTrailingRadius: 6, topTrailingRadius: 20))
                .accessibilityIdentifier("session.outgoing.\(message.id)")
            switch message.state {
            case .pending:
                caption(OutboxWords.saved, id: "session.outgoing.saved")
            case .sending:
                caption(OutboxWords.sending, id: "session.outgoing.sending")
            case .failed:
                VStack(alignment: .trailing, spacing: 4) {
                    HStack(spacing: 6) {
                        Text("\(OutboxWords.notSent) \u{b7}").foregroundStyle(Theme.bad)
                        Button("Retry") { Task { await detail.retryOutgoing(message.id) } }
                            .accessibilityIdentifier("session.outgoing.retry")
                        Text("/")
                        Button("Delete", role: .destructive) { Task { await detail.deleteOutgoing(message.id) } }
                            .accessibilityIdentifier("session.outgoing.delete")
                    }
                    if let error = message.error {
                        Text(error).foregroundStyle(Theme.muted).multilineTextAlignment(.trailing)
                    }
                }
                .font(.system(size: 11.5))
                .accessibilityIdentifier("session.outgoing.failed")
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 40)
    }

    private func caption(_ text: String, id: String) -> some View {
        Text(text).font(.system(size: 11.5)).foregroundStyle(Theme.muted).accessibilityIdentifier(id)
    }
}

/// What golem is doing now, and a failure or notice of the last run.
private struct Status: View {
    let detail: SessionDetailModel

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let phase = detail.chat.phase {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text(phase == .waiting ? "Waiting for your answer" : "Working\u{2026}")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                .accessibilityIdentifier("session.working")
            }
            if let error = detail.chat.error {
                Text(error).font(.footnote).foregroundStyle(.red).accessibilityIdentifier("session.error")
            }
            if let notice = detail.chat.notice {
                Text(notice).font(.footnote).foregroundStyle(.secondary)
            }
        }
    }
}

private struct TodosView: View {
    let todos: [TodoItem]

    var body: some View {
        if !todos.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                Text(todoSummary(todos)).font(.footnote.weight(.semibold))
                ForEach(todos) { todo in
                    Label(todo.text, systemImage: todo.status == .done ? "checkmark.circle.fill" : todo.status == .inProgress ? "circle.dotted" : "circle")
                        .font(.footnote)
                        .foregroundStyle(todo.status == .done ? .secondary : .primary)
                }
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.quaternary, in: RoundedRectangle(cornerRadius: 10))
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("session.todos")
        }
    }
}

// MARK: - The composer

/// The context row and the reply field. The keyboard's microphone dictates into it.
private struct Composer: View {
    @Bindable var detail: SessionDetailModel
    let folder: String?
    let link: LinkStatus

    var body: some View {
        VStack(spacing: 7) {
            if let error = detail.actionError {
                Text(error).font(.footnote).foregroundStyle(Theme.bad)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 18)
                    .accessibilityIdentifier("session.actionError")
            }
            ContextRow(
                model: detail.chat.model, folder: folder.map { folderPath($0) },
                canStop: detail.chat.busy && detail.chat.runId != nil,
                onStop: {
                    link.noteActionNeedsMac()
                    Task { await detail.cancelRun() }
                })
            replyBox
        }
        .padding(.vertical, 8)
        .background(Theme.paper)
    }

    private var replyBox: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let files = detail.files { DraftFileTiles(draft: files).padding(.top, 4) }
            fieldRow
        }
        .padding(6)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 24))
        .overlay(RoundedRectangle(cornerRadius: 24).stroke(Color.black.opacity(0.05), lineWidth: 1))
        .shadow(color: .black.opacity(0.06), radius: 6, y: 2)
        .padding(.horizontal, 10)
    }

    private var fieldRow: some View {
        HStack(alignment: .bottom, spacing: 6) {
            if let files = detail.files { AddFilesButton(draft: files) }
            TextField("Reply\u{2026}", text: $detail.draft, axis: .vertical)
                .lineLimit(1...5)
                .padding(.horizontal, 12).padding(.vertical, 8)
                .accessibilityIdentifier("session.composer")
            Button {
                // Offline, the message is saved and the bubble says so; the capsule is for what needs the Mac.
                Task { await detail.send() }
            } label: {
                Image(systemName: "arrow.up").font(.system(size: 15, weight: .bold)).foregroundStyle(.white)
                    .frame(width: 36, height: 36)
                    .background(Theme.clay.opacity(detail.canSend ? 1 : 0.35), in: Circle())
            }
            .disabled(!detail.canSend)
            .accessibilityLabel("Send")
            .accessibilityIdentifier("session.send")
        }
    }
}

// MARK: - The result

/// A finished run's last message, full screen and large, for reading.
private struct ResultView: View {
    let title: String
    let message: ChatMessage
    let onClose: () -> Void

    var body: some View {
        NavigationStack {
            ScrollView {
                MarkdownView(text: message.text)
                    .font(.title3)
                    .lineSpacing(4)
                    .textSelection(.enabled)
                    .padding()
                    .accessibilityIdentifier("result.text")
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done", action: onClose).accessibilityIdentifier("result.done")
                }
            }
        }
    }
}
