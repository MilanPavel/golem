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
                    let out = min(1, max(0, (t - Self.fadeOutAt) / (Self.duration - Self.fadeOutAt)))
                    content(time: t, fade: 1 - out)
                        .scaleEffect(1 + 0.06 * out)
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

    private func stars(time: Double) -> some View {
        GeometryReader { proxy in
            let points: [(CGFloat, CGFloat)] = [
                (40, 120), (320, 90), (300, 210), (70, 260), (210, 150), (110, 700), (300, 640), (180, 90), (350, 420), (30, 480),
            ]
            ForEach(points.indices, id: \.self) { index in
                let delay = (Double(index) * 0.37).truncatingRemainder(dividingBy: 2.4)
                let phase = ((time - delay).truncatingRemainder(dividingBy: 2.4) + 2.4).truncatingRemainder(dividingBy: 2.4) / 2.4
                RoundedRectangle(cornerRadius: 1)
                    .fill(Color(hex: 0xf4e3c8))
                    .frame(width: 3, height: 3)
                    .opacity(time < delay ? 0 : 0.55 * (1 - abs(phase - 0.5) * 2))
                    .position(x: points[index].0 / 390 * proxy.size.width, y: points[index].1 / 844 * proxy.size.height)
            }
        }
    }

    /// A ring of light that leaves the golem as it wakes.
    private func ring(time: Double) -> some View {
        let p = min(1, max(0, (time - 1.8) / 1.1))
        let scale = 0.4 + 1.3 * p
        return Circle()
            .stroke(Color(red: 1, green: 200 / 255, blue: 120 / 255).opacity(0.5), lineWidth: 1.5)
            .frame(width: 220, height: 220)
            .scaleEffect(scale)
            .opacity(reduceMotion || time < 1.8 ? 0 : 0.8 * (1 - p))
            .offset(y: -40)
    }

    private func wordmark(time: Double) -> some View {
        let p = reduceMotion ? 1 : min(1, max(0, (time - 2.05) / 0.6))
        let eased = 1 - pow(1 - p, 3)
        return (Text("golem").foregroundColor(Color(hex: 0xf4e6d6)) + Text(".").foregroundColor(Color(hex: 0xffc56b)))
            .font(.system(size: 44, weight: .heavy))
            .kerning(-1.54 + (0.1 * 44 + 1.54) * (1 - eased))
            .opacity(eased)
            .offset(y: 10 * (1 - eased))
    }

    private func statusLine(time: Double) -> some View {
        let showConnected = connected && (reduceMotion || time >= 2.95)
        return ZStack {
            Text("Reaching your Mac…")
                .foregroundStyle(Color(hex: 0xbfae9c))
                .opacity(showConnected ? 0 : (reduceMotion ? 1 : min(1, max(0, (time - 2.2) / 0.3))))
            Text("● Connected")
                .foregroundStyle(Color(hex: 0x9fd8b0))
                .opacity(showConnected ? 1 : 0)
        }
        .font(.system(size: 13, weight: .medium))
        .animation(.easeOut(duration: 0.4), value: showConnected)
        .frame(width: 260, height: 18)
    }
}

#Preview {
    SplashView(connected: true, onFinish: {})
}
