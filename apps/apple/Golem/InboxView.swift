import GolemKit
import SwiftUI

/// Home: what waits on you as a deck of cards, a place to ask, and what ran today.
struct InboxView: View {
    let model: AppModel
    var openChats: () -> Void = {}
    @State private var path: [SessionRoute] = []
    @State private var newTask: NewTaskModel?
    @State private var said: String?
    @State private var hopping = false

    var body: some View {
        NavigationStack(path: $path) {
            let inbox = model.inbox(now: Date())
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    header(inbox)
                    askField
                    needsYou(inbox)
                    TodayTimeline(model: model) { path.append($0) }
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 24)
            }
            .background(Theme.paper)
            .accessibilityIdentifier("inbox.list")
            .sessionDestination(model)
            .toolbar(.hidden, for: .navigationBar)
            .refreshable { await model.refresh() }
            .sheet(item: $newTask) { task in
                NewTaskView(task: task, onStart: { id in
                    newTask = nil
                    path.append(SessionRoute(sessionID: id, title: "New task"))
                }, onCancel: { newTask = nil })
            }
        }
        .runBarInset(model)
    }

    // MARK: Header

    private func header(_ inbox: Inbox) -> some View {
        ZStack(alignment: .topTrailing) {
            VStack(alignment: .leading, spacing: 0) {
                Text(Self.dateLine(Date())).font(.subheadline).foregroundStyle(Theme.muted).padding(.top, 8)
                Text(Self.greeting(Date())).font(.largeTitle.weight(.heavy)).foregroundStyle(Theme.ink)
                macPill
                if let stale = model.staleText {
                    Text("Last known \u{b7} \(stale)")
                        .font(.footnote).foregroundStyle(Theme.muted).padding(.top, 6)
                        .accessibilityIdentifier("inbox.stale")
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            mascot(inbox)
        }
    }

    private var macPill: some View {
        let connected = model.connection == .connected
        let text = model.banner?.cause == .noNetwork
            ? "No network" : ConnectionHeader.describe(model.connection, mac: model.macName)
        return HStack(spacing: 6) {
            Circle().fill(connected ? Theme.ok : Theme.warn).frame(width: 8, height: 8)
            Text(text).font(.caption).foregroundStyle(Theme.ink).accessibilityIdentifier("connection.state")
        }
        .padding(.vertical, 4)
        .padding(.leading, 8)
        .padding(.trailing, 10)
        .background(Theme.card, in: Capsule())
        .overlay(Capsule().stroke(Theme.line))
        .padding(.top, 8)
    }

    private func mascot(_ inbox: Inbox) -> some View {
        let waiting = inbox.needsYouCount
        return VStack(alignment: .trailing, spacing: 6) {
            Button {
                poke(waiting)
            } label: {
                GolemMark(width: 54, mood: waiting > 0 ? .awake : .happy, spark: true)
                    .offset(y: hopping ? -10 : 0)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("golem")
            .accessibilityIdentifier("home.mascot")
            if let said {
                Text(said)
                    .font(.footnote.weight(.semibold))
                    .padding(.horizontal, 10).padding(.vertical, 6)
                    .background(Theme.card, in: RoundedRectangle(cornerRadius: 14))
                    .shadow(color: .black.opacity(0.1), radius: 6, y: 3)
                    .transition(.scale(scale: 0.8, anchor: .topTrailing).combined(with: .opacity))
                    .accessibilityIdentifier("home.bubble")
            }
        }
        .padding(.top, 4)
    }

    private func poke(_ waiting: Int) {
        let words = waiting == 0 ? "All clear" : waiting == 1 ? "1 thing waits for you" : "\(waiting) things wait for you"
        withAnimation(.spring(duration: 0.3)) {
            hopping = true
            said = words
        }
        Task {
            try? await Task.sleep(nanoseconds: 300_000_000)
            withAnimation(.spring(duration: 0.3)) { hopping = false }
            try? await Task.sleep(nanoseconds: 2_500_000_000)
            withAnimation { said = nil }
        }
    }

    static func greeting(_ date: Date) -> String {
        let hour = Calendar.current.component(.hour, from: date)
        return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"
    }

    static func dateLine(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.setLocalizedDateFormatFromTemplate("EEEE")
        let day = formatter.string(from: date)
        let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
        let minute = String(format: "%02d", parts.minute ?? 0)
        return "\(day) \u{b7} \(parts.hour ?? 0):\(minute)"
    }

    // MARK: Ask

    private var askField: some View {
        HStack(spacing: 10) {
            Button { newTask = model.newTask() } label: {
                Text("Ask golem to do something\u{2026}")
                    .foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("home.ask")
            Button { newTask = model.newTask() } label: {
                Image(systemName: "mic.fill")
                    .foregroundStyle(.white)
                    .frame(width: 34, height: 34)
                    .background(Theme.clay, in: Circle())
            }
            .accessibilityLabel("Dictate")
            .accessibilityIdentifier("home.mic")
        }
        .padding(.vertical, 8)
        .padding(.leading, 14)
        .padding(.trailing, 10)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 18))
        .padding(.top, 14)
    }

    // MARK: Needs you

    private func needsYou(_ inbox: Inbox) -> some View {
        let count = inboxCount(inbox.needsYou) + inbox.reviews.count
        let cards = inbox.needsYou.map(DeckCard.item) + inbox.reviews.map(DeckCard.review)
        return VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(count > 0 ? "Needs you \u{b7} \(count)" : "Needs you").sectionStyle()
                Spacer()
                Button("All chats", action: openChats)
                    .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.clay)
            }
            .padding(.top, 22).padding(.bottom, 8)
            if cards.isEmpty {
                AllClearCard()
            } else {
                DeckView(model: model, cards: cards) { path.append($0) }
            }
        }
    }
}

extension Text {
    func sectionStyle() -> some View {
        font(.caption.weight(.bold)).textCase(.uppercase).tracking(0.6).foregroundStyle(Theme.muted)
    }
}

// MARK: - Empty state

/// The sleeping golem, with z's that float up.
private struct AllClearCard: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(spacing: 6) {
            ZStack(alignment: .topTrailing) {
                GolemMark(width: 70, mood: .sleeping)
                FloatingZ(delay: 0)
                FloatingZ(delay: 1.1)
            }
            .padding(.top, 8)
            Text("All clear").font(.headline).foregroundStyle(Theme.ink)
            Text("Nothing needs you. golem will tap you on the shoulder.")
                .font(.subheadline).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 16).padding(.horizontal, 14)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 22))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("inbox.empty")
    }
}

private struct FloatingZ: View {
    let delay: Double
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var up = false

    var body: some View {
        Text("z")
            .font(.system(.footnote, design: .rounded).weight(.bold))
            .foregroundStyle(Theme.muted)
            .opacity(reduceMotion ? 0.6 : (up ? 0 : 0.8))
            .offset(x: up ? 10 : 0, y: up ? -22 : 0)
            .onAppear {
                guard !reduceMotion else { return }
                withAnimation(.easeOut(duration: 2.2).repeatForever(autoreverses: false).delay(delay)) { up = true }
            }
    }
}

// MARK: - The deck

private enum DeckCard: Identifiable {
    case item(InboxItem)
    case review(RunLike)

    var id: String {
        switch self {
        case .item(let item): item.id
        case .review(let run): "review/\(run.sessionId)"
        }
    }
}

/// Words for a card, from an Inbox headline such as ``Run `rm -rf build` `` or ``Use `read_file` on `README.md` ``.
struct DeckWords: Equatable {
    var title: String
    var code: String?

    init(headline: String) {
        let parts = headline.components(separatedBy: "`")
        let spans = parts.enumerated().filter { $0.offset % 2 == 1 }.map(\.element)
        guard let first = spans.first else {
            title = headline
            code = nil
            return
        }
        if parts[0].trimmingCharacters(in: .whitespaces) == "Use", spans.count > 1 {
            title = "Use \(first)"
            code = spans[1]
            return
        }
        let lead = parts[0].trimmingCharacters(in: .whitespaces)
        title = lead == "Run" ? "Run a command" : lead
        let tail = parts.count > 2 ? parts[2].trimmingCharacters(in: .whitespaces) : ""
        code = tail.isEmpty ? first : "\(first) \(tail)"
    }
}

private struct DeckView: View {
    let model: AppModel
    let cards: [DeckCard]
    let open: (SessionRoute) -> Void
    @State private var notice: String?

    var body: some View {
        VStack(spacing: 0) {
            ZStack(alignment: .top) {
                ForEach(Array(cards.prefix(3).enumerated().reversed()), id: \.element.id) { index, card in
                    DeckCardView(model: model, card: card, isTop: index == 0, open: open, notice: $notice)
                        .scaleEffect(1 - 0.045 * Double(index))
                        .offset(y: 9 * CGFloat(index))
                        .opacity(index == 0 ? 1 : (index == 1 ? 0.85 : 0.6))
                        .zIndex(Double(3 - index))
                        .allowsHitTesting(index == 0)
                }
            }
            .frame(height: 236, alignment: .top)
            .animation(.spring(duration: 0.35), value: cards.map(\.id))
            HStack {
                Text(notice ?? "\u{2190} deny")
                    .foregroundStyle(notice == nil ? Theme.muted : Theme.warn)
                    .accessibilityIdentifier("deck.notice")
                Spacer()
                if notice == nil {
                    Text("tap for details")
                    Spacer()
                    Text("allow \u{2192}")
                }
            }
            .font(.caption2)
            .padding(.horizontal, 4)
        }
    }
}

private struct DeckCardView: View {
    let model: AppModel
    let card: DeckCard
    let isTop: Bool
    let open: (SessionRoute) -> Void
    @Binding var notice: String?
    @State private var dx: CGFloat = 0
    @State private var busy = false
    @State private var cardNotice: String?

    private let threshold: CGFloat = 90

    var body: some View {
        let ratio = max(-1, min(1, dx / threshold))
        let rotation = Angle.degrees(Double(dx) / 18)
        VStack(alignment: .leading, spacing: 0) {
            who
            titleBlock
            Spacer(minLength: 0)
            if let status = cardNotice ?? answerText {
                Text(status)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.warn)
                    .padding(.bottom, 6)
                    .accessibilityIdentifier("inbox.answer.\(callId)")
            }
            actions
        }
        .padding(16)
        .frame(maxWidth: .infinity, minHeight: 220, maxHeight: 220, alignment: .topLeading)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 22))
        .shadow(color: .black.opacity(0.1), radius: 14, y: 8)
        .overlay(alignment: .topLeading) { stamp("ALLOW", Theme.ok, angle: -10).opacity(max(0, ratio)).padding(16) }
        .overlay(alignment: .topTrailing) { stamp("DENY", Theme.bad, angle: 10).opacity(max(0, -ratio)).padding(16) }
        .offset(x: dx)
        .rotationEffect(rotation, anchor: .bottom)
        .contentShape(RoundedRectangle(cornerRadius: 22))
        .onTapGesture { details() }
        .gesture(drag, including: isTop && swipes ? .gesture : .subviews)
        .accessibilityElement(children: .combine)
        .accessibilityHidden(!isTop)
        .accessibilityIdentifier(isTop ? "deck.top" : "deck.behind")
        .accessibilityActions {
            if showsAllow { Button("Allow") { Task { await decide(.allow) } } }
            Button("Deny") { Task { await decide(.deny) } }
            Button("Review") { details() }
        }
        .task(id: callId) {
            if isTop, let item, swipes { await model.loadRisk(for: item) }
        }
    }

    // MARK: Content

    private var item: InboxItem? {
        if case .item(let item) = card { item } else { nil }
    }

    private var swipes: Bool { item?.kind == .approval }

    private var callId: String { item?.callId ?? "" }

    private var answerText: String? {
        item.flatMap { model.pendingAnswer(for: $0) }?.rowText
    }

    private var who: some View {
        HStack(spacing: 8) {
            if item?.fromClaude == true {
                ClaudeBadge()
            } else {
                iconBadge
            }
            Text(whoText).font(.caption).foregroundStyle(Theme.muted).lineLimit(1)
        }
    }

    private var iconBadge: some View {
        Image(systemName: icon)
            .font(.caption.weight(.semibold))
            .foregroundStyle(Theme.clay)
            .frame(width: 24, height: 24)
            .background(Theme.claySoft, in: RoundedRectangle(cornerRadius: 7))
    }

    /// `Claude Code · golem` for a Claude Code question, else the session and the rule that asks.
    private var whoText: String {
        if let item, item.fromClaude {
            return item.cwd.map { "Claude Code \u{b7} \(folderName($0))" } ?? "Claude Code"
        }
        let name = item?.sessionTitle ?? "Review"
        let source = item?.source.flatMap { $0.isEmpty ? nil : " \u{b7} \($0)" } ?? ""
        return "\(name)\(source)"
    }

    private var icon: String {
        switch card {
        case .review: "doc.text"
        case .item(let item): item.kind == .consent ? "creditcard" : "terminal"
        }
    }

    private var titleBlock: some View {
        let words = wordsForCard
        return VStack(alignment: .leading, spacing: 4) {
            Text(words.title).font(.headline).foregroundStyle(Theme.ink).lineLimit(2).padding(.top, 8)
            if let code = words.code {
                Text(code)
                    .font(.system(.footnote, design: .monospaced))
                    .foregroundStyle(Theme.ink)
                    .lineLimit(3)
                    .padding(8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.paper, in: RoundedRectangle(cornerRadius: 10))
            }
            if let age = ageLine {
                Text(age).font(.caption).foregroundStyle(Theme.muted)
            }
        }
    }

    private var wordsForCard: DeckWords {
        switch card {
        case .item(let item): item.fromClaude ? claudeWords(item) : DeckWords(headline: item.headline)
        case .review(let run): DeckWords(headline: "Read the draft of \(runName(run))")
        }
    }

    /// The mock's card: the session's title, with the command under it.
    private func claudeWords(_ item: InboxItem) -> DeckWords {
        var words = DeckWords(headline: item.headline)
        words.title = item.sessionTitle
        return words
    }

    private var ageLine: String? {
        guard let item, !item.age.isEmpty else { return nil }
        return item.age == "now" ? "waiting now" : "waiting \(item.age)"
    }

    private func stamp(_ text: String, _ color: Color, angle: Double) -> some View {
        Text(text)
            .font(.system(size: 15, weight: .heavy))
            .tracking(1)
            .foregroundStyle(color)
            .padding(.horizontal, 10).padding(.vertical, 4)
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(color, lineWidth: 2.5))
            .rotationEffect(.degrees(angle))
            .accessibilityHidden(true)
    }

    /// Allow only for a call known to be safe; a risky one, or one still loading, shows Review.
    private var showsAllow: Bool {
        guard swipes, let item else { return false }
        return model.isRisky(item) == false
    }

    private var actions: some View {
        HStack(spacing: 8) {
            if swipes {
                if showsAllow {
                    Button { Task { await decide(.allow) } } label: { Text("Allow").frame(maxWidth: .infinity) }
                        .buttonStyle(.borderedProminent).tint(Theme.clay)
                        .accessibilityIdentifier("deck.allow")
                } else {
                    Button { details() } label: { Text("Review").frame(maxWidth: .infinity) }
                        .buttonStyle(.borderedProminent).tint(Theme.clay)
                        .accessibilityIdentifier("deck.review")
                }
                Button { Task { await decide(.deny) } } label: { Text("Deny").frame(maxWidth: .infinity) }
                    .buttonStyle(.bordered).tint(Theme.muted)
                    .accessibilityIdentifier("deck.deny")
            } else {
                Button { details() } label: { Text("Review").frame(maxWidth: .infinity) }
                    .buttonStyle(.borderedProminent).tint(Theme.clay)
                    .accessibilityIdentifier("deck.review")
            }
        }
        .disabled(!isTop || busy)
    }

    // MARK: Gestures

    private var drag: some Gesture {
        DragGesture(minimumDistance: 12)
            .onChanged { value in
                guard !busy else { return }
                dx = value.translation.width
            }
            .onEnded { value in
                guard !busy else { return }
                let moved = value.translation.width
                if moved > threshold {
                    Task { await decide(.allow) }
                } else if moved < -threshold {
                    Task { await decide(.deny) }
                } else {
                    withAnimation(.spring(duration: 0.3)) { dx = 0 }
                }
            }
    }

    private func details() {
        switch card {
        case .item(let item):
            if item.kind == .approval {
                model.present(item: item)
            } else {
                open(SessionRoute(sessionID: item.sessionId, title: item.sessionTitle))
            }
        case .review(let run):
            open(SessionRoute(sessionID: run.sessionId, title: runName(run)))
        }
    }

    /// Answers by a swipe or a button. The card waits where it was dropped until the Mac takes the answer.
    private func decide(_ decision: Decision) async {
        guard let item, isTop, !busy else { return }
        busy = true
        defer { busy = false }
        let side: CGFloat = decision == .allow ? 1 : -1
        withAnimation(.spring(duration: 0.25)) { dx = side * 120 }
        let result = await model.answer(item: item, decision)
        switch result {
        case .sent:
            Haptics.decision(decision)
            withAnimation(.easeIn(duration: 0.25)) { dx = side * 420 }
            try? await Task.sleep(nanoseconds: 250_000_000)
            if let id = item.callId { model.hide(callId: id) }
        case .queued:
            // The Mac is away: the card stays and says its answer waits.
            Haptics.decision(decision)
            withAnimation(.spring(duration: 0.3)) { dx = 0 }
        case .refused:
            Haptics.warning()
            if decision == .allow { flash("Needs a look first") }
            withAnimation(.spring(duration: 0.3)) { dx = 0 }
        case .waiting, .failed:
            Haptics.warning()
            if result == .failed { flash("The answer did not go through") }
            withAnimation(.spring(duration: 0.3)) { dx = 0 }
        }
    }

    private func flash(_ text: String) {
        notice = text
        Task {
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            if notice == text { notice = nil }
        }
    }
}

@MainActor
private enum Haptics {
    static func decision(_ decision: Decision) {
        if decision == .allow {
            UINotificationFeedbackGenerator().notificationOccurred(.success)
        } else {
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        }
    }

    static func warning() {
        UINotificationFeedbackGenerator().notificationOccurred(.warning)
    }
}

// MARK: - Today

/// The running and finished runs as one timeline, a dot for each: running, done, failed.
private struct TodayTimeline: View {
    let model: AppModel
    let open: (SessionRoute) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Today").sectionStyle().padding(.top, 22).padding(.bottom, 8)
            // Elapsed times count up, so the timeline redraws each second.
            TimelineView(.periodic(from: .now, by: 1)) { context in
                let now = context.date
                let inbox = model.inbox(now: now)
                let ms = nowMilliseconds(now)
                if inbox.running.isEmpty && inbox.today.isEmpty {
                    Text("Nothing has run yet today.")
                        .font(.subheadline).foregroundStyle(Theme.muted)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(14)
                        .background(Theme.card, in: RoundedRectangle(cornerRadius: 18))
                        .accessibilityIdentifier("inbox.today.empty")
                } else {
                    rows(inbox, ms: ms)
                }
            }
        }
    }

    private func rows(_ inbox: Inbox, ms: Double) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(inbox.running) { run in
                row(run, time: "now", detail: runRowLine(run, now: ms), id: "inbox.running.\(run.sessionId)")
            }
            ForEach(inbox.today) { run in
                row(
                    run, time: runStartedText(run, now: ms), detail: runResultLine(run),
                    id: "inbox.today.\(run.sessionId)")
            }
        }
        .padding(.leading, 18)
        .background(alignment: .leading) {
            Rectangle().fill(Theme.line).frame(width: 2).padding(.vertical, 8).padding(.leading, 5)
        }
        .padding(.vertical, 6)
        .padding(.trailing, 14)
        .padding(.leading, 14)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 18))
    }

    private func row(_ run: RunLike, time: String, detail: String, id: String) -> some View {
        Button { open(SessionRoute(sessionID: run.sessionId, title: runName(run))) } label: {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(runName(run)).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                    if !detail.isEmpty {
                        Text(detail).font(.caption).foregroundStyle(Theme.muted).lineLimit(2)
                    }
                }
                Spacer()
                Text(time).font(.caption).foregroundStyle(Theme.muted)
            }
            .padding(.vertical, 6)
            .overlay(alignment: .leading) { TimelineDot(status: run.status).offset(x: -17, y: -2) }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(id)
    }
}

private struct TimelineDot: View {
    let status: RunStatus
    @State private var pulse = false

    private var color: Color {
        switch status {
        case .succeeded: Theme.ok
        case .failed: Theme.bad
        case .running, .queued, .waiting: Theme.clay
        default: Theme.muted
        }
    }

    private var isOpen: Bool { status == .running || status == .queued || status == .waiting }

    var body: some View {
        Circle()
            .fill(isOpen ? Theme.card : color)
            .overlay(Circle().stroke(color, lineWidth: 2))
            .frame(width: 10, height: 10)
            .scaleEffect(isOpen && pulse ? 1.25 : 1)
            .onAppear {
                guard isOpen else { return }
                withAnimation(.easeInOut(duration: 0.7).repeatForever()) { pulse = true }
            }
            .accessibilityHidden(true)
    }
}
