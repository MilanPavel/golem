import GolemKit
import SwiftUI

/// New task: the Ask field with a mic, a folder from tiles, a model from tiles, and Start in the top bar.
struct NewTaskView: View {
    @State private var task: NewTaskModel
    @State private var dictation: DictationModel
    @State private var isDictating = false
    @FocusState private var askFocused: Bool
    let onStart: (String) -> Void
    let onCancel: () -> Void

    init(
        task: NewTaskModel, speech: any SpeechRecognizing = SpeechSource.make(), onStart: @escaping (String) -> Void,
        onCancel: @escaping () -> Void
    ) {
        _task = State(initialValue: task)
        _dictation = State(initialValue: DictationModel(recognizer: speech))
        self.onStart = onStart
        self.onCancel = onCancel
    }

    private let columns = [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)]

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    askField
                    if let error = task.error {
                        Text(error).font(.footnote).foregroundStyle(Theme.bad)
                            .padding(.top, 8).accessibilityIdentifier("newtask.error")
                    }
                    folderSection
                    modelSection
                }
                .padding(.horizontal, 18)
                .padding(.bottom, 30)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Theme.paper)
            .navigationTitle("New task")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", action: onCancel).accessibilityIdentifier("newtask.cancel")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Start") {
                        Task {
                            if let id = await task.start() { onStart(id) }
                        }
                    }
                    .fontWeight(.bold)
                    .disabled(!task.canStart)
                    .accessibilityIdentifier("newtask.start")
                }
            }
            .task { await task.loadModels() }
        }
        .tint(Theme.clay)
        .interactiveDismissDisabled(task.isStarting)
        .sheet(isPresented: $isDictating, onDismiss: { dictation.stop() }) {
            VoiceSheet(
                dictation: dictation,
                onCancel: { isDictating = false },
                onDone: {
                    task.dictated(dictation.stop())
                    isDictating = false
                })
        }
    }

    // MARK: - Ask

    private var askField: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Ask").font(.caption.weight(.semibold)).textCase(.uppercase).tracking(0.5).foregroundStyle(Theme.muted)
            HStack(alignment: .top, spacing: 10) {
                TextField("What should golem do?", text: $task.text, axis: .vertical)
                    .lineLimit(3...8)
                    .font(.body)
                    .focused($askFocused)
                    .accessibilityIdentifier("newtask.text")
                Button {
                    askFocused = false
                    dictation.start()
                    isDictating = true
                } label: {
                    Image(systemName: "mic.fill")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(.white)
                        .frame(width: 34, height: 34)
                        .background(Theme.clay, in: Circle())
                }
                .accessibilityLabel("Dictate")
                .accessibilityIdentifier("newtask.mic")
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .padding(.top, 14)
    }

    // MARK: - Folder

    private var folderSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                sectionTitle("Folder")
                if let word = task.pickedFrom {
                    Text("picked from \"\(word)\"")
                        .font(.caption.weight(.semibold)).foregroundStyle(Theme.clay)
                        .accessibilityIdentifier("newtask.pickedFrom")
                }
            }
            LazyVGrid(columns: columns, spacing: 8) {
                if task.folders.isEmpty {
                    tile(
                        title: "Default folder", detail: "Your Mac's choice", dot: nil,
                        selected: !task.isOtherFolder, id: "newtask.folder.default"
                    ) { task.pick(folder: nil) }
                }
                ForEach(task.folders, id: \.self) { folder in
                    tile(
                        title: folderName(folder), detail: folderPath(folder), dot: Color(hex: folderColor(folder)),
                        selected: !task.isOtherFolder && task.folder == folder, id: "newtask.folder.\(folderName(folder))"
                    ) { task.pick(folder: folder) }
                }
                tile(
                    title: "+ Other folder", detail: "Type a path", dot: nil, selected: task.isOtherFolder,
                    id: "newtask.folder.other"
                ) { task.pickOtherFolder() }
            }
            if task.isOtherFolder {
                TextField("~/code/project", text: $task.otherPath)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.system(.body, design: .monospaced))
                    .padding(12)
                    .background(Theme.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .padding(.top, 8)
                    .accessibilityIdentifier("newtask.otherpath")
            }
        }
    }

    // MARK: - Model

    private var modelSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            sectionTitle("Model")
            LazyVGrid(columns: columns, spacing: 8) {
                if task.models.isEmpty {
                    tile(
                        title: "Default", detail: "Your Mac's model", dot: nil, selected: true, id: "newtask.model.default"
                    ) {}
                }
                ForEach(task.models) { choice in
                    tile(
                        title: choice.label, detail: choice.detail, dot: nil,
                        selected: task.model == choice.ref || (task.model == nil && choice.isDefault),
                        id: "newtask.model.\(choice.ref)"
                    ) { task.model = choice.isDefault ? nil : choice.ref }
                }
            }
        }
    }

    // MARK: - Pieces

    private func sectionTitle(_ title: String) -> some View {
        Text(title).font(.caption.weight(.semibold)).textCase(.uppercase).tracking(0.5)
            .foregroundStyle(Theme.muted).padding(.top, 22).padding(.bottom, 8)
            .accessibilityAddTraits(.isHeader)
    }

    private func tile(
        title: String, detail: String, dot: Color?, selected: Bool, id: String, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    if let dot { Circle().fill(dot).frame(width: 9, height: 9) }
                    Text(title).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(Theme.ink).lineLimit(1)
                }
                Text(detail).font(.system(size: 11.5)).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.head)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 12).padding(.vertical, 11)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(selected ? Theme.clay : .clear, lineWidth: 1.5))
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier(id)
    }
}

/// The voice sheet: a breathing orb, the words as they are heard, Cancel and Done.
private struct VoiceSheet: View {
    let dictation: DictationModel
    let onCancel: () -> Void
    let onDone: () -> Void
    @State private var breathing = false

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                Circle().fill(Theme.clay.opacity(0.06)).frame(width: 166, height: 166)
                Circle().fill(Theme.clay.opacity(0.12)).frame(width: 138, height: 138)
                Circle()
                    .fill(RadialGradient(
                        colors: [Color(hex: 0xf0a571), Theme.clay, Color(hex: 0x8f4518)],
                        center: UnitPoint(x: 0.35, y: 0.3), startRadius: 0, endRadius: 80))
                    .frame(width: 110, height: 110)
            }
            .scaleEffect(breathing ? 1.06 : 1)
            .padding(.top, 36)
            .accessibilityIdentifier("voice.orb")
            Text(shown)
                .font(.system(size: 18))
                .foregroundStyle(dictation.error == nil ? Theme.ink : Theme.bad)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity, minHeight: 76, alignment: .top)
                .padding(.top, 34)
                .accessibilityIdentifier("voice.words")
            Spacer(minLength: 0)
            HStack(spacing: 8) {
                Button(action: onCancel) { label("Cancel", filled: false) }
                    .accessibilityIdentifier("voice.cancel")
                Button(action: onDone) { label("Done", filled: true) }
                    .accessibilityIdentifier("voice.done")
            }
        }
        .padding(.horizontal, 18).padding(.bottom, 10)
        .frame(maxWidth: .infinity)
        .background(Theme.paper)
        .presentationDetents([.height(440)])
        .presentationDragIndicator(.visible)
        .presentationCornerRadius(30)
        .onAppear {
            withAnimation(.easeInOut(duration: 1.6).repeatForever(autoreverses: true)) { breathing = true }
        }
    }

    private var shown: String {
        if let error = dictation.error { return error }
        return dictation.words.isEmpty ? "Listening…" : dictation.words
    }

    private func label(_ title: String, filled: Bool) -> some View {
        Text(title).font(.system(size: 16, weight: .semibold))
            .foregroundStyle(filled ? Color.white : Theme.ink)
            .frame(maxWidth: .infinity).padding(.vertical, 14)
            .background(filled ? Theme.clay : Theme.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}
