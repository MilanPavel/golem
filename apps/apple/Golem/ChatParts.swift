import AVFoundation
import GolemKit
import SwiftUI

// The parts of the chat, v2: the folded work log, the approval in place, the diff card and its sheet,
// and the answer with its long-press menu. Styled after the iPhone mock (`vChat`).

/// Reads an answer aloud. A second tap on Read aloud stops it.
@MainActor
final class Speaker {
    static let shared = Speaker()
    private let synthesizer = AVSpeechSynthesizer()

    func toggle(_ text: String) {
        if synthesizer.isSpeaking {
            synthesizer.stopSpeaking(at: .immediate)
        } else {
            synthesizer.speak(AVSpeechUtterance(string: text))
        }
    }
}

private let cardShape = RoundedRectangle(cornerRadius: 16)

private extension View {
    /// The white card of the mock, with its hairline.
    func chatCard() -> some View {
        background(Theme.card, in: cardShape)
            .overlay(cardShape.stroke(Color.black.opacity(0.05), lineWidth: 1))
    }
}

// MARK: - The work log

/// Consecutive tool steps as one card: what was done, a check or a spinner, and the steps when it opens.
struct LogCard: View {
    let log: WorkLog
    @State private var open = false

    var body: some View {
        VStack(spacing: 0) {
            Button {
                withAnimation(.easeOut(duration: 0.15)) { open.toggle() }
            } label: {
                header
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(log.summary), \(log.count)")
            .accessibilityValue(open ? "expanded" : "collapsed")
            .accessibilityIdentifier("session.log.\(log.id)")
            if open {
                Divider().overlay(Theme.line)
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(log.steps) { step in StepLine(tool: step) }
                }
                .padding(.horizontal, 12).padding(.top, 6).padding(.bottom, 10)
            }
        }
        .chatCard()
    }

    private var header: some View {
        HStack(spacing: 8) {
            Group {
                if log.isRunning {
                    ProgressView().controlSize(.mini).tint(Theme.clay)
                } else {
                    Image(systemName: log.hasFailure ? "exclamationmark.circle.fill" : "checkmark")
                        .foregroundStyle(log.hasFailure ? Theme.bad : Theme.ok)
                }
            }
            .frame(width: 16)
            Text(log.summary).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(Theme.ink)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(log.count).font(.system(size: 12)).foregroundStyle(Theme.muted)
            Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.muted)
                .rotationEffect(.degrees(open ? 90 : 0))
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .contentShape(Rectangle())
    }
}

/// One step of a log: its mark, what it was about, and how long it took.
private struct StepLine: View {
    let tool: ToolBlock

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            mark.frame(width: 14)
            Text(label).font(.system(size: 12.5, design: .monospaced)).foregroundStyle(Theme.ink.opacity(0.8))
                .lineLimit(2).frame(maxWidth: .infinity, alignment: .leading)
            if let time = stepTime(tool.durationMs) {
                Text(time).font(.system(size: 11.5)).foregroundStyle(Theme.muted)
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(label), \(words)")
        .accessibilityIdentifier("session.tool.\(tool.callId)")
    }

    private var label: String {
        [displayToolName(tool.name), stepSubject(tool)].compactMap { $0 }.joined(separator: " ")
    }

    private var words: String {
        switch stepMark(tool) {
        case .allow: "done"
        case .deny: "failed"
        case .wait: "waiting for you"
        case .run: "running"
        }
    }

    @ViewBuilder
    private var mark: some View {
        switch stepMark(tool) {
        case .allow: Image(systemName: "checkmark").foregroundStyle(Theme.ok).font(.system(size: 11, weight: .bold))
        case .deny: Image(systemName: "xmark").foregroundStyle(Theme.bad).font(.system(size: 11, weight: .bold))
        case .wait, .run: ProgressView().controlSize(.mini).tint(Theme.clay)
        }
    }
}

// MARK: - The approval in place

/// A call that waits for an answer, in the chat where it happened. Answered, it stays as one quiet line.
struct ApprovalCard: View {
    let model: AppModel
    let tool: ToolBlock
    let sessionID: String
    let title: String
    let folder: String?
    @State private var answerer: ApprovalSheetModel?

    private var request: ApprovalRequest {
        ApprovalRequest(tool: tool, sessionId: sessionID, origin: title, folder: folder)
    }

    /// The line that says it was answered, or nil while the call waits.
    private var answered: String? {
        switch answerer?.phase {
        case .answered(let decision)?: return approvalAnswerText(decision, fromPhone: true)
        case .queued?: return "Waiting to send"
        case .answeredElsewhere?: return ApprovalSheetModel.answeredElsewhereText
        default: break
        }
        return tool.approval?.answer.map { approvalAnswerText($0.decision, fromPhone: false, elsewhere: $0.elsewhere) }
    }

    var body: some View {
        let request = request
        VStack(alignment: .leading, spacing: 6) {
            if let answered {
                quiet(answered, request)
            } else {
                asking(request)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 18))
        .overlay(outline(waiting: answered == nil))
        .shadow(color: answered == nil ? Theme.clay.opacity(0.14) : .clear, radius: 11, y: 8)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("session.approval.\(tool.callId)")
    }

    private func outline(waiting: Bool) -> some View {
        RoundedRectangle(cornerRadius: 18)
            .stroke(waiting ? Theme.clay : Color.black.opacity(0.05), lineWidth: waiting ? 1.5 : 1)
    }

    private func quiet(_ text: String, _ request: ApprovalRequest) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(approvalTitle(request)).font(.system(size: 13)).foregroundStyle(Theme.muted)
            HStack(spacing: 6) {
                Image(systemName: "checkmark").font(.system(size: 11, weight: .bold))
                Text(text)
            }
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(text.hasPrefix("Denied") ? Theme.bad : Theme.ok)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("session.approval.result")
        }
    }

    private func asking(_ request: ApprovalRequest) -> some View {
        let risky = isRiskyApproval(request)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Text("NEEDS YOU").font(.system(size: 12, weight: .bold)).tracking(0.5).foregroundStyle(Theme.clay)
                Spacer(minLength: 0)
                RiskBars(level: approvalRisk(request))
            }
            Text(approvalTitle(request)).font(.system(size: 16, weight: .semibold)).foregroundStyle(Theme.ink)
            if let detail = request.command ?? request.subject ?? Optional(request.detail), !detail.isEmpty {
                Text(detail)
                    .font(.system(size: 12.5, design: .monospaced)).foregroundStyle(Theme.ink.opacity(0.85))
                    .lineLimit(4).frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10).background(Theme.paper, in: RoundedRectangle(cornerRadius: 10))
                    .accessibilityIdentifier("session.approval.detail")
            }
            if case .failed(let message)? = answerer?.phase {
                Text(message).font(.footnote).foregroundStyle(Theme.bad)
            }
            HStack(spacing: 8) {
                if risky {
                    button("Review", filled: true, id: "review") { model.present(approval: request) }
                } else {
                    button("Allow once", filled: true, id: "allow") { answer(request) { await $0.allowOnce() } }
                }
                button("Deny", filled: false, id: "deny") { answer(request) { await $0.deny() } }
            }
            .padding(.top, 6)
            .disabled(answerer?.isBusy == true)
        }
    }

    private func button(_ text: String, filled: Bool, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(text).font(.system(size: 14, weight: .semibold))
                .foregroundStyle(filled ? Color.white : Theme.bad)
                .frame(maxWidth: .infinity).frame(height: 40)
                .background(filled ? Theme.clay : Theme.bad.opacity(0.1), in: RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("session.approval.\(id)")
    }

    private func answer(_ request: ApprovalRequest, _ send: @escaping @MainActor (ApprovalSheetModel) async -> Void) {
        guard let sheet = answerer ?? model.answerer(for: request) else { return }
        answerer = sheet
        Task { await send(sheet) }
    }
}

/// Three bars: how much care the call asks for.
private struct RiskBars: View {
    let level: Int

    var body: some View {
        HStack(spacing: 3) {
            ForEach(1...3, id: \.self) { bar in
                Capsule().fill(bar <= level ? Theme.warn : Theme.line).frame(width: 14, height: 5)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Risk \(level) of 3")
        .accessibilityIdentifier("session.approval.risk")
    }
}

// MARK: - The diff

private func lineColor(_ kind: DiffLineKind) -> Color {
    switch kind {
    case .added: Theme.ok.opacity(0.14)
    case .removed: Theme.bad.opacity(0.14)
    case .context, .hunk: .clear
    }
}

private func lineMark(_ kind: DiffLineKind) -> String {
    switch kind {
    case .added: "+"
    case .removed: "-"
    case .context: " "
    case .hunk: ""
    }
}

private struct DiffLines: View {
    let lines: [DiffLine]
    /// In the sheet a long line scrolls sideways; in the card it is cut off.
    var scrolls = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                Text(verbatim: line.kind == .hunk ? line.text : lineMark(line.kind) + line.text)
                    .font(.system(size: 11.5, design: .monospaced))
                    .foregroundStyle(line.kind == .hunk ? Theme.muted : Theme.ink)
                    .lineLimit(1).fixedSize(horizontal: scrolls, vertical: false)
                    .padding(.horizontal, 12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(lineColor(line.kind))
            }
        }
        .fixedSize(horizontal: scrolls, vertical: false)
    }
}

/// +N and -M, green and red.
private struct DiffCounts: View {
    let diff: DiffPreview

    var body: some View {
        HStack(spacing: 4) {
            Text("+\(diff.added)").foregroundStyle(Theme.ok)
            Text("\u{2212}\(diff.removed)").foregroundStyle(Theme.bad)
        }
        .font(.system(size: 12, weight: .bold, design: .monospaced))
    }
}

/// An edit: the file, +N and -M and the first lines. A tap opens the whole change.
struct DiffCard: View {
    let tool: ToolBlock
    let diff: DiffPreview
    let onOpen: () -> Void

    var body: some View {
        Button(action: onOpen) {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 8) {
                    Image(systemName: "doc.text").foregroundStyle(Theme.muted)
                    Text(diff.file.split(separator: "/").last.map(String.init) ?? diff.file)
                        .font(.system(size: 13.5, weight: .semibold)).foregroundStyle(Theme.ink).lineLimit(1)
                    Spacer(minLength: 0)
                    DiffCounts(diff: diff)
                }
                .padding(.horizontal, 12).padding(.vertical, 10)
                DiffLines(lines: diff.head()).padding(.bottom, 8)
            }
            .chatCard()
            .clipShape(cardShape)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(diff.file), \(diff.added) added, \(diff.removed) removed")
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("session.diff.\(tool.callId)")
    }
}

/// The whole change, full screen, with green and red lines.
struct DiffSheet: View {
    let diff: DiffPreview
    let onClose: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(diff.file.split(separator: "/").last.map(String.init) ?? diff.file)
                    .font(.system(size: 20, weight: .bold)).lineLimit(1)
                    .accessibilityIdentifier("diff.title")
                Spacer()
                Button("Done", action: onClose).fontWeight(.semibold).tint(Theme.clay)
                    .accessibilityIdentifier("diff.done")
            }
            HStack(spacing: 8) {
                Text(diff.file).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.head)
                DiffCounts(diff: diff)
            }
            .font(.system(size: 13))
            ScrollView([.vertical, .horizontal]) {
                DiffLines(lines: diff.lines, scrolls: true).padding(.vertical, 8)            }
            .chatCard()
            .clipShape(cardShape)
            .padding(.top, 8)
            .accessibilityIdentifier("diff.lines")
        }
        .padding(.horizontal, 16).padding(.top, 20).padding(.bottom, 8)
        .background(Theme.paper)
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
    }
}

// MARK: - The answer

/// One answer of golem. A long press offers Copy, Read aloud and Branch from here.
struct AnswerView: View {
    let message: ChatMessage
    let onBranch: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let thinking = thinkingLine(message) {
                Text(thinking).font(.caption).foregroundStyle(Theme.muted)
            }
            MarkdownView(text: message.text)
                .foregroundStyle(Theme.ink)
                .accessibilityIdentifier("session.msg.\(message.id)")
            if message.interrupted == true {
                Text("stopped before it finished").font(.caption).foregroundStyle(Theme.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .contextMenu {
            Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = message.text }
            Button("Read aloud", systemImage: "speaker.wave.2") { Speaker.shared.toggle(spoken(message.text)) }
            if !message.streaming {
                Button("Branch from here", systemImage: "arrow.triangle.branch") { onBranch(message.id) }
            }
        }
    }

    /// The text without its Markdown marks.
    private func spoken(_ text: String) -> String {
        String(markdownText(text).characters)
    }
}

// MARK: - The context row

/// Above the composer: the model, the folder, and Stop while a turn runs.
struct ContextRow: View {
    let model: String?
    let folder: String?
    let canStop: Bool
    let onStop: () -> Void

    var body: some View {
        if model != nil || folder != nil || canStop {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    if let model { pill("Model", model).accessibilityIdentifier("session.context.model") }
                    if let folder { pill("Folder", folder).accessibilityIdentifier("session.context.folder") }
                    if canStop {
                        Button(action: onStop) {
                            Label("Stop", systemImage: "stop.fill").font(.system(size: 12, weight: .semibold))
                                .padding(.horizontal, 10).padding(.vertical, 4)
                                .foregroundStyle(Theme.clay)
                                .background(Theme.claySoft, in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Stop")
                        .accessibilityIdentifier("session.cancel")
                    }
                }
                .padding(.horizontal, 14)
            }
        }
    }

    private func pill(_ name: String, _ value: String) -> some View {
        HStack(spacing: 4) {
            Text(name).foregroundStyle(Theme.ink.opacity(0.7))
            Text(value).fontWeight(.semibold).foregroundStyle(Theme.ink)
        }
        .font(.system(size: 12))
        .padding(.horizontal, 9).padding(.vertical, 4)
        .background(Theme.card, in: Capsule())
        .overlay(Capsule().stroke(Theme.line, lineWidth: 1))
        .accessibilityElement(children: .combine)
    }
}
