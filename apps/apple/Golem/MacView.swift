import GolemKit
import SwiftUI

/// The Mac tab: is the Mac there, which model it uses, and Unpair.
///
/// "This iPhone" (the rules made here) is left out: the app does not know them yet.
struct MacView: View {
    let model: AppModel
    @State private var confirmingUnpair = false

    var body: some View {
        NavigationStack {
            List {
                Section { header }
                if let name = model.macInfo?.defaultModel {
                    Section("Models") {
                        LabeledContent {
                            Text(name).accessibilityIdentifier("mac.model")
                        } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Default model")
                                Text("Used when a chat does not pick one").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                Section {
                    Button("Unpair this iPhone", role: .destructive) { confirmingUnpair = true }
                        .frame(maxWidth: .infinity)
                        .accessibilityIdentifier("mac.unpair")
                }
                #if DEBUG
                Section("Debug") {
                    // Opens the approval sheet and the review card on fixtures, until the Inbox does it.
                    ForEach(DebugApprovals.all, id: \.id) { entry in
                        Button(entry.label) { model.present(approval: entry.request) }
                            .accessibilityIdentifier("debug.approval.\(entry.id)")
                    }
                    if ReviewFeature.isEnabled() {
                        Button("Review") {
                            model.present(review: .fixture, responder: FakeReviewResponder())
                        }
                        .accessibilityIdentifier("debug.review")
                    }
                    Button("Forget") { model.forgetMac() }
                        .accessibilityIdentifier("sessions.forget")
                }
                #endif
            }
            .navigationTitle("Mac")
            .navigationBarTitleDisplayMode(.large)
            .refreshable { await model.refreshMacInfo() }
            .task { await model.refreshMacInfo() }
            .confirmationDialog("Unpair this iPhone?", isPresented: $confirmingUnpair, titleVisibility: .visible) {
                Button("Unpair", role: .destructive) { model.forgetMac() }
                    .accessibilityIdentifier("mac.unpair.confirm")
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("This iPhone forgets \(model.macName). To remove it on the Mac too, open Settings \u{203A} Devices there.")
            }
        }
        .runBarInset(model)
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(model.macName).font(.title3.bold())
            TimelineView(.periodic(from: .now, by: 1)) { context in
                let state = MacState.make(model.connection, answeredAt: model.macAnsweredAt, now: context.date)
                Text("\u{25CF} \(state.text)")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(state.awake ? Color.green : Color.orange)
                    .accessibilityIdentifier("mac.state")
            }
            if model.linkStatus.isDown, let banner = model.banner {
                Text("\(banner.title). \(banner.detail)").font(.caption).foregroundStyle(.secondary)
                    .accessibilityIdentifier("mac.why")
            } else if let line = detailLine {
                Text(line).font(.caption).foregroundStyle(.secondary).accessibilityIdentifier("mac.detail")
            }
        }
        .padding(.vertical, 4)
    }

    private var detailLine: String? {
        let parts = [model.macInfo.map { "golem \($0.version)" }, model.relayHost].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " \u{b7} ")
    }
}

/// How the Mac tab says the Mac is: awake, or not there, with when it last answered.
struct MacState: Equatable {
    var awake: Bool
    var text: String

    static func make(_ connection: ConnectionState, answeredAt: Date?, now: Date) -> MacState {
        let last = answeredAt.map { "last answered \(clock($0))" }
        func join(_ head: String) -> String { [head, last].compactMap { $0 }.joined(separator: " \u{b7} ") }
        switch connection {
        case .connected:
            guard let answeredAt else { return MacState(awake: true, text: "Awake") }
            return MacState(awake: true, text: "Awake \u{b7} answered \(ago(now.timeIntervalSince(answeredAt)))")
        case .connecting: return MacState(awake: false, text: join("Connecting"))
        case .macUnreachable: return MacState(awake: false, text: join("Asleep or unreachable"))
        case .relayUnreachable: return MacState(awake: false, text: join("Relay unreachable"))
        case .stopped: return MacState(awake: false, text: join("Not connected"))
        }
    }

    static func ago(_ seconds: TimeInterval) -> String {
        let s = max(0, Int(seconds))
        if s < 60 { return "\(s) s ago" }
        if s < 3600 { return "\(s / 60) min ago" }
        return "\(s / 3600) h ago"
    }

    static func clock(_ date: Date) -> String {
        date.formatted(date: .omitted, time: .shortened)
    }
}
