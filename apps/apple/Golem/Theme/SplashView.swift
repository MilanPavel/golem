import SwiftUI

/// The opening: stone blocks fall into place, the eyes light amber, the spark glows, "golem." fades in, and the line
/// under it says the app is reaching the Mac, then that it is connected. It lasts at most 3.5 s, and a tap skips it.
/// With Reduce Motion it is a plain fade.
struct SplashView: View {
    /// True once the Mac answers; the line then says "Connected".
    let connected: Bool
    let onFinish: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var start = Date()

    /// The whole splash, with the fade out, ends here.
    static let duration = 3.5
    private static let fadeOutAt = 3.1
    private static let reducedDuration = 1.4

    var body: some View {
        ZStack {
            background
            if reduceMotion {
                content(time: 10, fade: 1)
                    .transition(.opacity)
            } else {
                TimelineView(.animation) { timeline in
                    let t = timeline.date.timeIntervalSince(start)
                    let out: Double = Self.progress(t, from: Self.fadeOutAt, over: Self.duration - Self.fadeOutAt)
                    content(time: t, fade: 1.0 - out)
                        .scaleEffect(CGFloat(1.0 + 0.06 * out))
                }
            }
            Text("tap to skip")
                .font(.system(size: 11))
                .foregroundStyle(Color(hex: 0x7d6e60))
                .frame(maxHeight: .infinity, alignment: .bottom)
                .padding(.bottom, 40)
        }
        .ignoresSafeArea()
        .contentShape(Rectangle())
        .onTapGesture { onFinish() }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("golem")
        .accessibilityHint("Tap to skip")
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("splash")
        .task {
            start = Date()
            try? await Task.sleep(nanoseconds: UInt64((reduceMotion ? Self.reducedDuration : Self.duration) * 1_000_000_000))
            onFinish()
        }
    }

    private var background: some View {
        GeometryReader { proxy in
            RadialGradient(
                colors: [Color(hex: 0x3a2a1f), Color(hex: 0x1d1612), Color(hex: 0x0f0b09)],
                center: UnitPoint(x: 0.5, y: 0.42), startRadius: 0, endRadius: max(proxy.size.width, proxy.size.height) * 0.62)
        }
    }

    private func content(time: Double, fade: Double) -> some View {
        ZStack {
            if !reduceMotion { stars(time: time) }
            ring(time: time)
            VStack(spacing: 0) {
                GolemMark(
                    width: 150, mood: .awake, spark: true, eyeColor: Color(hex: 0x2a1408), splashTime: time,
                    overflowTop: 260, overflowBottom: 24)
                wordmark(time: time).padding(.top, 30)
                statusLine(time: time).padding(.top, 12)
            }
        }
        .opacity(reduceMotion ? fadeIn(time) : fade)
    }

    private func fadeIn(_ time: Double) -> Double { min(1, time / 0.3) }

    // MARK: Parts

    private static let starPoints: [CGPoint] = [
        CGPoint(x: 40, y: 120), CGPoint(x: 320, y: 90), CGPoint(x: 300, y: 210), CGPoint(x: 70, y: 260),
        CGPoint(x: 210, y: 150), CGPoint(x: 110, y: 700), CGPoint(x: 300, y: 640), CGPoint(x: 180, y: 90),
        CGPoint(x: 350, y: 420), CGPoint(x: 30, y: 480),
    ]

    private static func starOpacity(index: Int, time: Double) -> Double {
        let delay: Double = (Double(index) * 0.37).truncatingRemainder(dividingBy: 2.4)
        guard time >= delay else { return 0 }
        let phase: Double = (time - delay).truncatingRemainder(dividingBy: 2.4) / 2.4
        return 0.55 * (1.0 - abs(phase - 0.5) * 2.0)
    }

    private func stars(time: Double) -> some View {
        GeometryReader { proxy in
            ForEach(0..<Self.starPoints.count, id: \.self) { (index: Int) in
                let point: CGPoint = Self.starPoints[index]
                let x: CGFloat = point.x / 390 * proxy.size.width
                let y: CGFloat = point.y / 844 * proxy.size.height
                RoundedRectangle(cornerRadius: 1)
                    .fill(Color(hex: 0xf4e3c8))
                    .frame(width: 3, height: 3)
                    .opacity(Self.starOpacity(index: index, time: time))
                    .position(x: x, y: y)
            }
        }
    }

    private static func progress(_ time: Double, from start: Double, over length: Double) -> Double {
        let raw: Double = (time - start) / length
        return min(1.0, max(0.0, raw))
    }

    /// A ring of light that leaves the golem as it wakes.
    private func ring(time: Double) -> some View {
        let p: Double = Self.progress(time, from: 1.8, over: 1.1)
        let scale: CGFloat = CGFloat(0.4 + 1.3 * p)
        let visible: Bool = !reduceMotion && time >= 1.8
        let opacity: Double = visible ? 0.8 * (1.0 - p) : 0.0
        let color: Color = Color(red: 1, green: 0.78, blue: 0.47).opacity(0.5)
        return Circle()
            .stroke(color, lineWidth: 1.5)
            .frame(width: 220, height: 220)
            .scaleEffect(scale)
            .opacity(opacity)
            .offset(y: -40)
    }

    private func wordmark(time: Double) -> some View {
        let p: Double = reduceMotion ? 1.0 : Self.progress(time, from: 2.05, over: 0.6)
        let inverse: Double = 1.0 - p
        let eased: Double = 1.0 - inverse * inverse * inverse
        let kerning: CGFloat = CGFloat(-1.54 + 5.94 * (1.0 - eased))
        let word: Text = Text("golem").foregroundColor(Color(hex: 0xf4e6d6))
        let dot: Text = Text(".").foregroundColor(Color(hex: 0xffc56b))
        let both: Text = word + dot
        return both
            .font(.system(size: 44, weight: .heavy))
            .kerning(kerning)
            .opacity(eased)
            .offset(y: CGFloat(10.0 * (1.0 - eased)))
    }

    private func statusLine(time: Double) -> some View {
        let showConnected: Bool = connected && (reduceMotion || time >= 2.95)
        let reaching: Double = reduceMotion ? 1.0 : Self.progress(time, from: 2.2, over: 0.3)
        let reachingOpacity: Double = showConnected ? 0.0 : reaching
        let connectedOpacity: Double = showConnected ? 1.0 : 0.0
        return ZStack {
            Text("Reaching your Mac…")
                .foregroundStyle(Color(hex: 0xbfae9c))
                .opacity(reachingOpacity)
            Text("● Connected")
                .foregroundStyle(Color(hex: 0x9fd8b0))
                .opacity(connectedOpacity)
        }
        .font(.system(size: 13, weight: .medium))
        .animation(.easeOut(duration: 0.4), value: showConnected)
        .frame(width: 260, height: 18)
    }
}

#Preview {
    SplashView(connected: true, onFinish: {})
}
