import GolemKit
import SwiftUI

/// Automations: what the routines and workflows did today, on a 24 h line, then one row for each.
struct AutomationsView: View {
    let model: AppModel
    @State private var path: [SessionRoute] = []

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                // Elapsed times and the "now" mark move, so the screen redraws each minute.
                TimelineView(.periodic(from: .now, by: 30)) { context in
                    content(now: context.date)
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 24)
            }
            .background(Theme.paper)
            .accessibilityIdentifier("automations.list")
            .sessionDestination(model)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .principal) { ConnectionHeader(model: model) } }
            .refreshable { await model.refresh() }
        }
    }

    private func content(now: Date) -> some View {
        let ms = nowMilliseconds(now)
        let dots = dayDots(model.runs.runs, now: ms)
        let rows = automationRows(dots)
        return VStack(alignment: .leading, spacing: 0) {
            Text("Automations").font(.largeTitle.weight(.bold)).foregroundStyle(Theme.ink).padding(.top, 4)
            Text("Today").sectionStyle().padding(.top, 18).padding(.bottom, 8)
            DayRibbon(dots: dots, now: now)
            if dots.isEmpty {
                Text("Nothing has run yet today.")
                    .font(.subheadline).foregroundStyle(Theme.muted)
                    .padding(.top, 14)
                    .accessibilityIdentifier("automations.empty")
            }
            section("Routines", rows.filter { !$0.isWorkflow }, ms: ms)
            section("Workflows", rows.filter(\.isWorkflow), ms: ms)
            Text("To change a schedule or a step, open golem on your Mac.")
                .font(.caption).foregroundStyle(Theme.muted)
                .padding(.top, 14).padding(.horizontal, 4)
                .accessibilityIdentifier("automations.footnote")
        }
    }

    @ViewBuilder private func section(_ title: String, _ rows: [AutomationRow], ms: Double) -> some View {
        if !rows.isEmpty {
            Text(title).sectionStyle().padding(.top, 22).padding(.bottom, 8)
            VStack(spacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                    if index > 0 { Divider().padding(.leading, 14) }
                    rowView(row, ms: ms)
                }
            }
            .background(Theme.card, in: RoundedRectangle(cornerRadius: 18))
        }
    }

    private func rowView(_ row: AutomationRow, ms: Double) -> some View {
        let last = row.last
        let failed = last.status == .failed
        let times = row.runs.count == 1 ? "" : "\(row.runs.count) runs today \u{b7} "
        return Button { path.append(SessionRoute(sessionID: last.sessionId, title: row.name)) } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.name).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
                    Text(times + runRowLine(last, now: ms))
                        .font(.caption).foregroundStyle(Theme.muted).lineLimit(1)
                    Text(runResultLine(last))
                        .font(.caption).foregroundStyle(failed ? Theme.bad : Theme.ink.opacity(0.7)).lineLimit(2)
                }
                Spacer(minLength: 8)
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.muted)
            }
            .padding(14)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("automations.row.\(row.name)")
    }
}

/// The 24 h line: hours above it, a clay mark for now, a dot for each run.
private struct DayRibbon: View {
    let dots: [DayDot]
    let now: Date

    private static let dot: CGFloat = 16

    private func color(_ status: RunStatus) -> Color {
        switch status {
        case .succeeded: Theme.ok
        case .failed: Theme.bad
        case .running, .queued, .waiting: Theme.clay
        default: Theme.muted
        }
    }

    static func word(_ status: RunStatus) -> String {
        switch status {
        case .succeeded: "ok"
        case .failed: "failed"
        case .running, .queued, .waiting: "running"
        default: "other"
        }
    }

    private var nowPosition: Double {
        dayPosition(of: nowMilliseconds(now), now: nowMilliseconds(now)) ?? 0
    }

    var body: some View {
        let counts = dayCounts(dots)
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                ForEach(["00", "06", "12", "18", "24"], id: \.self) { hour in
                    Text(hour)
                    if hour != "24" { Spacer() }
                }
            }
            .font(.system(size: 11, design: .monospaced)).foregroundStyle(Theme.muted)
            .accessibilityHidden(true)
            GeometryReader { geometry in
                let width = geometry.size.width
                ZStack(alignment: .topLeading) {
                    Rectangle().fill(Theme.line).frame(height: 2).offset(y: 27)
                    Rectangle().fill(Theme.clay).frame(width: 2).padding(.vertical, 6)
                        .offset(x: width * nowPosition - 1)
                        .accessibilityHidden(true)
                    Text("now").font(.system(size: 10, weight: .bold, design: .monospaced)).foregroundStyle(Theme.clay)
                        .fixedSize()
                        .offset(x: min(max(width * nowPosition - 10, 0), width - 22), y: -4)
                        .accessibilityHidden(true)
                    ForEach(dots) { dot in
                        Circle().fill(color(dot.run.status))
                            .overlay(Circle().stroke(Theme.card, lineWidth: 3))
                            .overlay(Circle().stroke(Theme.ink.opacity(0.08), lineWidth: 0.5).padding(-1))
                            .frame(width: Self.dot, height: Self.dot)
                            .offset(x: width * dot.position - Self.dot / 2, y: 20)
                            .accessibilityElement()
                            .accessibilityLabel(runName(dot.run))
                            .accessibilityValue(Self.word(dot.run.status))
                            .accessibilityIdentifier("automations.dot.\(dot.id)")
                    }
                }
            }
            .frame(height: 56)
            HStack(spacing: 14) {
                legend(counts.ok, "ok", Theme.ok)
                legend(counts.failed, "failed", Theme.bad)
                legend(counts.running, "running", Theme.clay)
            }
            .font(.system(size: 11.5)).foregroundStyle(Theme.muted)
            .accessibilityElement(children: .combine)
            .accessibilityLabel(dayCountsWords(counts))
            .accessibilityIdentifier("automations.counts")
        }
        .padding(.horizontal, 14).padding(.top, 14).padding(.bottom, 12)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 18))
    }

    @ViewBuilder private func legend(_ count: Int, _ word: String, _ color: Color) -> some View {
        if count > 0 {
            HStack(spacing: 4) {
                Circle().fill(color).frame(width: 7, height: 7)
                Text("\(count) \(word)")
            }
        }
    }
}
