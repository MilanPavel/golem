import GolemKit
import SwiftUI

/// The Chats tab: the Mac's sessions grouped by time, with a search field and filter chips.
struct SessionListView: View {
    let model: AppModel
    @State private var path: [SessionRoute] = []
    @State private var newTask: NewTaskModel?
    @State private var query = ""
    @State private var filter: ChatFilter = .all
    @State private var source: ChatSource = .all
    @State private var renaming: InboxSession?

    var body: some View {
        NavigationStack(path: $path) {
            // Ages count up, so the list redraws now and then.
            TimelineView(.periodic(from: .now, by: 30)) { context in
                list(now: nowMilliseconds(context.date))
            }
            .accessibilityIdentifier("sessions.list")
            .sessionDestination(model)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { plusButton }
            }
            .refreshable { await model.refresh() }
            .sheet(item: $newTask) { task in
                NewTaskView(task: task, onStart: { id in
                    newTask = nil
                    path.append(SessionRoute(sessionID: id, title: "New task"))
                }, onCancel: { newTask = nil })
            }
            .sheet(item: $renaming) { session in
                RenameView(title: session.title ?? "") { title in
                    renaming = nil
                    Task { await model.rename(sessionID: session.sessionId, to: title) }
                } onCancel: { renaming = nil }
            }
        }
        .runBarInset(model)
        // The running-task bar asked for a chat.
        .onChange(of: model.openChatRequest, initial: true) { _, request in
            guard let request else { return }
            model.openChatRequest = nil
            path = [request]
        }
    }

    private var plusButton: some View {
        Button { newTask = model.newTask() } label: {
            Image(systemName: "plus")
                .font(.system(size: 16, weight: .bold))
                .foregroundStyle(.white)
                .frame(width: 34, height: 34)
                .background(Theme.clay, in: Circle())
        }
        .accessibilityLabel("New task")
        .accessibilityIdentifier("chats.new")
    }

    /// The chip that is on: a folder that left the list falls back to All.
    private var shownFilter: ChatFilter {
        if case .folder(let folder) = filter, !chatFolders(model.sessions.sessions).contains(folder) { return .all }
        return filter
    }

    /// The source that is on: with no Claude Code session left, it falls back to Everywhere.
    private var shownSource: ChatSource {
        hasClaudeSessions(model.sessions.sessions) ? source : .all
    }

    private func sections(now: Double) -> [ChatSection] {
        chatSections(model.sessions.sessions, query: query, filter: shownFilter, source: shownSource, now: now)
    }

    private func list(now: Double) -> some View {
        let sections = sections(now: now)
        return List {
            Section {
                header
                chips
            }
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
            ForEach(sections, id: \.id) { section in
                timeSection(section, now: now)
            }
            footer
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(Theme.paper)
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Chats")
                .font(.system(size: 34, weight: .bold))
                .foregroundStyle(Theme.ink)
                .accessibilityAddTraits(.isHeader)
            LinkSubline(status: model.linkStatus).padding(.vertical, -8)
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(Theme.muted)
                TextField("Search chats", text: $query)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .accessibilityIdentifier("chats.search")
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(Theme.line, in: RoundedRectangle(cornerRadius: 12))
        }
    }

    private var chips: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 7) {
                chip("All", .all, id: "all")
                chip("Needs you", .needsYou, id: "needs")
                chip("Running", .running, id: "running")
                if hasClaudeSessions(model.sessions.sessions) {
                    sourceChip("golem", .golem, id: "golem")
                    sourceChip("Claude Code", .claudeCode, id: "claude")
                }
                ForEach(chatFolders(model.sessions.sessions), id: \.self) { folder in
                    chip(folderName(folder), .folder(folder), id: "folder.\(folderName(folder))")
                }
            }
        }
    }

    private func chip(_ title: String, _ value: ChatFilter, id: String) -> some View {
        chipButton(title, on: shownFilter == value, id: id) { filter = value }
    }

    /// A source chip turns the source on; tapping it again goes back to Everywhere.
    private func sourceChip(_ title: String, _ value: ChatSource, id: String) -> some View {
        chipButton(title, on: shownSource == value, id: "source.\(id)") { source = shownSource == value ? .all : value }
    }

    private func chipButton(_ title: String, on: Bool, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(on ? Theme.paper : Theme.ink)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(on ? Theme.ink : Theme.card, in: Capsule())
                .overlay(Capsule().stroke(on ? Theme.ink : Theme.line))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("chats.chip.\(id)")
    }

    private func timeSection(_ section: ChatSection, now: Double) -> some View {
        Section {
            ForEach(section.sessions) { session in
                row(session, now: now)
            }
        } header: {
            Text(section.label.rawValue)
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Theme.muted)
                .textCase(nil)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("chats.section.\(section.label.rawValue)")
        }
    }

    private func row(_ session: InboxSession, now: Double) -> some View {
        let title = session.title ?? "Untitled session"
        return NavigationLink(value: SessionRoute(sessionID: session.sessionId, title: title)) {
            ChatRow(
                session: session, title: title, age: chatAge(session, now: now),
                note: model.offline.note(for: session.sessionId))
        }
        .listRowBackground(Theme.card)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("chats.row.\(session.sessionId)")
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            // A Claude Code session is read from its transcript: golem renames and archives none of it.
            if !session.isClaudeCode {
                rowActions(session)
            }
        }
    }

    @ViewBuilder private func rowActions(_ session: InboxSession) -> some View {
        Button("Archive", systemImage: "archivebox") {
            Task { await model.archive(sessionID: session.sessionId) }
        }
        .tint(Theme.muted)
        Button("Rename", systemImage: "pencil") {
            renaming = session
        }
        .tint(Theme.clay)
    }

    @ViewBuilder private var footer: some View {
        if let error = model.listError, !model.isOffline {
            Text(error).foregroundStyle(Theme.bad).listRowBackground(Color.clear)
        } else if model.sessions.sessions.isEmpty, model.connection == .connected {
            Text("The Mac has no sessions yet.").foregroundStyle(Theme.muted).listRowBackground(Color.clear)
        } else if sections(now: nowMilliseconds(Date())).isEmpty {
            Text("No chats match.")
                .foregroundStyle(Theme.muted)
                .listRowBackground(Color.clear)
                .accessibilityIdentifier("chats.none")
        }
    }
}

private struct ChatRow: View {
    let session: InboxSession
    let title: String
    let age: String
    /// Why the chat cannot be read now, as it is offline and not kept on the phone. It shows greyed out.
    var note: String?

    /// The folder, then what the session is doing.
    private func subtitle(_ preview: String) -> String {
        if let note { return note }
        let folder = session.cwd.map { folderName($0) } ?? ""
        return [folder, preview].filter { !$0.isEmpty }.joined(separator: " \u{b7} ")
    }

    var body: some View {
        let status = chatStatus(session)
        let preview = chatPreview(session)
        return HStack(spacing: 12) {
            if session.isClaudeCode { ClaudeBadge(side: 26) }
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.system(size: 14.5, weight: .semibold))
                    .foregroundStyle(Theme.ink)
                    .lineLimit(1)
                Text(subtitle(preview))
                    .font(.system(size: 12.5))
                    .foregroundStyle(Theme.muted)
                    .lineLimit(1)
            }
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 4) {
                StatusPill(status: status)
                Text(age).font(.system(size: 12)).foregroundStyle(Theme.muted)
            }
        }
        .opacity(note == nil ? 1 : 0.5)
    }
}

/// Needs you is red, Running clay with a pulsing dot, Done green, Idle grey.
private struct StatusPill: View {
    let status: ChatStatus
    @State private var pulse = false

    var body: some View {
        HStack(spacing: 4) {
            if status == .running {
                Circle()
                    .fill(Theme.clay)
                    .frame(width: 6, height: 6)
                    .opacity(pulse ? 0.3 : 1)
                    .onAppear {
                        withAnimation(.easeInOut(duration: 0.7).repeatForever(autoreverses: true)) { pulse = true }
                    }
            }
            Text(status.label).font(.system(size: 11.5, weight: .semibold))
        }
        .foregroundStyle(tone)
        .padding(.horizontal, 8)
        .padding(.vertical, 2)
        .background(tone.opacity(0.14), in: Capsule())
    }

    private var tone: Color {
        switch status {
        case .needsYou: Theme.bad
        case .running: Theme.clay
        case .done: Theme.ok
        case .idle: Theme.muted
        }
    }
}

/// The sheet that renames a chat: one field, Cancel and Save.
private struct RenameView: View {
    @State var title: String
    @FocusState private var focused: Bool
    let onSave: (String) -> Void
    let onCancel: () -> Void

    var body: some View {
        NavigationStack {
            Form {
                TextField("Title", text: $title)
                    .focused($focused)
                    .accessibilityIdentifier("chats.rename.field")
            }
            .navigationTitle("Rename chat")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: onCancel) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { onSave(title) }
                        .disabled(title.trimmingCharacters(in: .whitespaces).isEmpty)
                        .accessibilityIdentifier("chats.rename.save")
                }
            }
        }
        .presentationDetents([.medium])
        .onAppear { focused = true }
    }
}
