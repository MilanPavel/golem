import GolemKit
import SwiftUI

// The running-task bar: a dark bar above the tab bar while a task runs, and the dark sheet it opens. Colors and
// sizes follow `golem-docs/mocks/iphone-v2` (.np, .runp).

private enum BarColor {
    static let bar = Color(hex: 0x1f1b17)
    static let track = Color(hex: 0x3b342d)
    static let step = Color(hex: 0xbdb3a7)
    static let eyes = Color(hex: 0xffc56b)
    static let doneBar = Color(hex: 0x1f3a2a)
    static let doneEyes = Color(hex: 0xbff0cf)
    static let doneRing = Color(hex: 0x5cc383)
    static let failedBar = Color(hex: 0x3a1f1b)
    static let failedRing = Color(hex: 0xe5705c)
    static let ring = Color(hex: 0xe08a4f)
    static let sheet = Color(hex: 0x1b1714)
    static let lane = Color(hex: 0x28221d)
    static let laneTrack = Color(hex: 0x3c342c)
    static let laneText = Color(hex: 0xa99c8e)
    static let sheetText = Color(hex: 0xf2ebe3)
    static let button = Color(hex: 0x2e2722)
    static let stop = Color(hex: 0xff8c75)
    static let kicker = Color(hex: 0xe8b48d)
}

extension View {
    /// Puts the running-task bar above what is below this view (the tab bar), and makes room for it, so it
    /// covers neither a button nor a list row.
    func runBarInset(_ model: AppModel) -> some View {
        modifier(RunBarInset(model: model))
    }
}

private struct RunBarInset: ViewModifier {
    let model: AppModel
    @State private var sheet = false

    func body(content: Content) -> some View {
        content
            .safeAreaInset(edge: .bottom, spacing: 0) { RunBar(model: model, sheet: $sheet) }
            .sheet(isPresented: $sheet) { RunSheet(model: model) }
    }
}

/// A ring that fills to `progress`, or turns when the progress is not known.
struct RunRing<Content: View>: View {
    let progress: RunProgress?
    var size: CGFloat = 38
    var lineWidth: CGFloat = 4
    var fill = BarColor.ring
    var track = BarColor.track
    @ViewBuilder var content: Content
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var turning = false

    var body: some View {
        ZStack {
            Circle().stroke(track, lineWidth: lineWidth)
            if let progress {
                Circle()
                    .trim(from: 0, to: max(0.02, progress.fraction))
                    .stroke(fill, style: StrokeStyle(lineWidth: lineWidth, lineCap: .butt))
                    .rotationEffect(.degrees(-90))
                    .animation(.easeOut(duration: 0.6), value: progress.fraction)
            } else {
                Circle()
                    .trim(from: 0, to: 0.28)
                    .stroke(fill, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
                    .rotationEffect(.degrees(turning ? 270 : -90))
                    .onAppear {
                        guard !reduceMotion else { return }
                        withAnimation(.linear(duration: 1.4).repeatForever(autoreverses: false)) { turning = true }
                    }
            }
            content
        }
        .frame(width: size, height: size)
    }
}

struct RunBar: View {
    let model: AppModel
    @Binding var sheet: Bool

    var body: some View {
        Group {
            if let state = model.runBar.state {
                bar(state)
                    .padding(.horizontal, 14)
                    .padding(.bottom, 8)
                    .padding(.top, 4)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.easeOut(duration: 0.25), value: model.runBar.state?.kind)
    }

    private func background(_ kind: BarKind) -> Color {
        switch kind {
        case .running: BarColor.bar
        case .done: BarColor.doneBar
        case .failed: BarColor.failedBar
        }
    }

    private func bar(_ state: BarState) -> some View {
        HStack(spacing: 4) {
            Button { open(state) } label: {
                HStack(spacing: 11) {
                    ring(state)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(model.barTitle(for: state.sessionId))
                            .font(.system(size: 13.5, weight: .bold)).foregroundStyle(.white).lineLimit(1)
                            .accessibilityIdentifier("runbar.title")
                        Text(state.step)
                            .font(.system(size: 11.5)).foregroundStyle(BarColor.step).lineLimit(1)
                            .accessibilityIdentifier("runbar.step")
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("runbar.open")
            Button { trailing(state) } label: {
                Image(systemName: state.kind == .running ? "stop.fill" : "xmark")
                    .font(.system(size: state.kind == .running ? 11 : 12, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 30, height: 30)
                    .background(BarColor.track, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(state.kind == .running ? "Stop" : "Dismiss")
            .accessibilityIdentifier(state.kind == .running ? "runbar.stop" : "runbar.dismiss")
        }
        .padding(.leading, 10).padding(.trailing, 12)
        .frame(height: 58)
        .background(background(state.kind), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .shadow(color: .black.opacity(0.18), radius: 12, y: 6)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("runbar")
    }

    @ViewBuilder private func ring(_ state: BarState) -> some View {
        switch state.kind {
        case .running:
            RunRing(progress: state.progress) {
                GolemMark(width: 20, mood: .looking, eyeColor: BarColor.eyes)
            }
        case .done:
            RunRing(progress: state.progress, fill: BarColor.doneRing, track: BarColor.doneRing) {
                GolemMark(width: 20, mood: .happy, eyeColor: BarColor.doneEyes)
            }
        case .failed:
            RunRing(progress: RunProgress(done: 1, total: 1), fill: BarColor.failedRing, track: BarColor.failedRing) {
                GolemMark(width: 20, mood: .awake, eyeColor: BarColor.eyes)
            }
        }
    }

    private func open(_ state: BarState) {
        if state.kind == .running {
            sheet = true
        } else {
            model.runBar.dismiss()
            model.openChat(sessionID: state.sessionId)
        }
    }

    private func trailing(_ state: BarState) {
        if state.kind == .running {
            Task { await model.runBar.stop() }
        } else {
            model.runBar.dismiss()
        }
    }
}

/// The dark sheet: the title, a big ring, one lane per helper, Stop and Open chat.
struct RunSheet: View {
    let model: AppModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let state = model.runBar.state {
                content(state)
            } else {
                Color.clear
            }
        }
        .padding(.horizontal, 20).padding(.top, 18).padding(.bottom, 12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(BarColor.sheet)
        .presentationBackground(BarColor.sheet)
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .preferredColorScheme(.dark)
        // A run that was stopped is gone from the bar, and the sheet goes with it.
        .onChange(of: model.runBar.state == nil) { _, gone in if gone { dismiss() } }
    }

    private func content(_ state: BarState) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("LIVE \u{b7} \(model.macName.uppercased())")
                    .font(.system(size: 11, weight: .bold, design: .monospaced)).tracking(0.7)
                    .foregroundStyle(BarColor.kicker)
                Spacer()
                Button("Close") { dismiss() }
                    .font(.system(size: 15, weight: .semibold)).foregroundStyle(BarColor.kicker)
                    .accessibilityIdentifier("runsheet.close")
            }
            Text(model.barTitle(for: state.sessionId))
                .font(.system(size: 22, weight: .bold)).foregroundStyle(.white).lineLimit(2)
                .padding(.top, 6)
                .accessibilityIdentifier("runsheet.title")
            bigRing(state).frame(maxWidth: .infinity).padding(.top, 18).padding(.bottom, 6)
            ScrollView {
                VStack(spacing: 8) {
                    ForEach(state.lanes) { lane in laneRow(lane) }
                }
                .padding(.top, 14)
            }
            .accessibilityIdentifier("runsheet.lanes")
            buttons(state).padding(.top, 16)
        }
    }

    private func bigRing(_ state: BarState) -> some View {
        let done = state.kind == .done
        return RunRing(
            progress: state.progress, size: 150, lineWidth: 11, fill: done ? BarColor.doneRing : BarColor.ring,
            track: BarColor.laneTrack
        ) {
            VStack(spacing: 0) {
                GolemMark(width: 64, mood: done ? .happy : .looking, spark: true, eyeColor: BarColor.eyes)
                Text(done ? "Done" : state.progress.map { "\($0.percent)%" } ?? "Working")
                    .font(.system(size: 22, weight: .heavy)).foregroundStyle(.white).padding(.top, 6)
                    .accessibilityIdentifier("runsheet.percent")
                Text(ringCaption(state)).font(.system(size: 12)).foregroundStyle(BarColor.laneText)
            }
        }
    }

    private func ringCaption(_ state: BarState) -> String {
        let helpers = state.lanes.count - 1
        if state.kind == .done { return helpers > 0 ? "all \(state.lanes.count) lanes" : "all steps" }
        guard let progress = state.progress else { return helpers > 0 ? "\(state.lanes.count) lanes" : "no step count yet" }
        return "step \(min(progress.done + 1, progress.total)) of \(progress.total)"
    }

    private func laneRow(_ lane: RunLane) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(lane.title).font(.system(size: 13, weight: .semibold)).foregroundStyle(BarColor.sheetText)
                Spacer()
                Text(lane.corner).font(.system(size: 12, weight: .medium)).foregroundStyle(BarColor.laneText)
            }
            LaneBar(fraction: lane.fraction).padding(.top, 8)
            Text(lane.line)
                .font(.system(size: 11.5, design: .monospaced)).foregroundStyle(BarColor.laneText).lineLimit(1)
                .padding(.top, 6)
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .background(BarColor.lane, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("runsheet.lane.\(lane.id)")
    }

    private func buttons(_ state: BarState) -> some View {
        HStack(spacing: 8) {
            if state.kind == .running {
                Button { Task { await model.runBar.stop() } } label: { label("Stop", BarColor.stop) }
                    .accessibilityIdentifier("runsheet.stop")
            }
            Button {
                dismiss()
                model.openChat(sessionID: state.sessionId)
            } label: { label("Open chat", BarColor.sheetText) }
                .accessibilityIdentifier("runsheet.open")
        }
    }

    private func label(_ text: String, _ color: Color) -> some View {
        Text(text).font(.system(size: 16, weight: .semibold)).foregroundStyle(color)
            .frame(maxWidth: .infinity).frame(height: 48)
            .background(BarColor.button, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

/// A lane's bar: filled to the fraction, or a stretch that slides when the fraction is not known.
private struct LaneBar: View {
    let fraction: Double?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var slide = false

    private let gradient = LinearGradient(
        colors: [Theme.clay, BarColor.ring], startPoint: .leading, endPoint: .trailing)

    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule().fill(BarColor.laneTrack)
                if let fraction {
                    Capsule().fill(gradient).frame(width: proxy.size.width * max(0.02, min(1, fraction)))
                        .animation(.easeOut(duration: 0.6), value: fraction)
                } else {
                    Capsule().fill(gradient).frame(width: proxy.size.width * 0.3)
                        .offset(x: slide ? proxy.size.width * 0.7 : 0)
                        .onAppear {
                            guard !reduceMotion else { return }
                            withAnimation(.easeInOut(duration: 1.1).repeatForever(autoreverses: true)) { slide = true }
                        }
                }
            }
            .clipShape(Capsule())
        }
        .frame(height: 6)
    }
}
