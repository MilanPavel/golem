import GolemKit
import SwiftUI

/// The stone golem of app icon D: a 9x6 grid of bevelled blocks, with eyes that change by mood.
/// Awake it blinks slowly, looking its eyes move side to side, and the gold spark on its chest breathes.
/// With Reduce Motion it stands still.
struct GolemMark: View {
    var width: CGFloat = 96
    var mood: GolemArt.Mood = .awake
    var spark = false
    var eyeColor = Color(hex: 0x2a1408)
    /// Seconds since the splash began. Non-nil makes the blocks fall into place and the eyes and spark wake on cue.
    var splashTime: Double?
    /// Room above the golem for blocks that are still falling.
    var overflowTop: CGFloat = 0
    /// Room below it, for blocks that overshoot as they land.
    var overflowBottom: CGFloat = 0

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var animates: Bool { !reduceMotion && splashTime == nil && (mood == .awake || mood == .looking || spark) }

    var body: some View {
        let height = width * GolemDrawing.viewHeight / GolemDrawing.viewWidth
        Group {
            if animates {
                TimelineView(.animation) { timeline in
                    canvas(time: timeline.date.timeIntervalSinceReferenceDate, height: height)
                }
            } else {
                canvas(time: splashTime ?? 0, height: height)
            }
        }
        .frame(width: width, height: height + overflowTop + overflowBottom)
        .padding(.top, -overflowTop)
        .padding(.bottom, -overflowBottom)
        .accessibilityHidden(true)
    }

    private func canvas(time: Double, height: CGFloat) -> some View {
        let drawing = GolemDrawing(
            mood: mood, spark: spark, eyeColor: eyeColor, time: time, splash: splashTime != nil,
            reduceMotion: reduceMotion)
        return Canvas { context, size in
            let scale = width / GolemDrawing.viewWidth
            context.translateBy(x: 0, y: overflowTop)
            context.scaleBy(x: scale, y: scale)
            context.translateBy(x: 2, y: 2)
            drawing.draw(into: &context)
        }
    }
}

/// The picture itself, in the mock's units: ten per block, in a 94 by 64 box that starts at -2.
struct GolemDrawing {
    static let viewWidth: CGFloat = 94
    static let viewHeight: CGFloat = 64
    static let cell: CGFloat = 10
    static let bevel: CGFloat = 1.6

    let mood: GolemArt.Mood
    let spark: Bool
    let eyeColor: Color
    let time: Double
    let splash: Bool
    let reduceMotion: Bool

    private static let face = Color(hex: 0x9c6b3c)
    private static let highlight = Color(hex: 0xc08e5b)
    private static let shadow = Color(hex: 0x6b4322)
    private static let edge = Color(hex: 0x8e5e33)
    private static let sparkColor = Color(hex: 0xffd36b)
    private static let glow = Color(hex: 0xffb347)

    func draw(into context: inout GraphicsContext) {
        let layout = GolemArt.layout(for: mood)
        let s = Self.cell
        for socket in layout.flatSockets {
            context.fill(
                Path(CGRect(x: CGFloat(socket.x) * s, y: CGFloat(socket.y) * s, width: s, height: s)),
                with: .color(Self.face))
        }
        for block in layout.blocks { drawBlock(block, in: &context) }
        drawEyes(layout.eyes, in: &context)
        if spark { drawSpark(in: &context) }
    }

    // MARK: Blocks

    private func drawBlock(_ cell: GolemArt.Cell, in context: inout GraphicsContext) {
        let s = Self.cell, b = Self.bevel
        let x = CGFloat(cell.x) * s, y = CGFloat(cell.y) * s
        var inner = context
        if splash {
            let p: Double = (time - Self.fallDelay(x: Int(x), y: Int(y))) / 0.62
            guard p > 0 else { return }
            let eased: Double = Self.fallCurve(min(p, 1.0))
            let remaining: Double = 1.0 - eased
            let cx: CGFloat = x + s / 2, cy: CGFloat = y + s / 2
            inner.opacity = min(1.0, p / 0.7)
            inner.translateBy(x: cx, y: cy)
            inner.rotate(by: .degrees(-14.0 * remaining))
            inner.translateBy(x: 0, y: CGFloat(-160.0 * remaining))
            inner.translateBy(x: -cx, y: -cy)
        }
        let x1: CGFloat = x + b, x2: CGFloat = x + s - b, x3: CGFloat = x + s
        let y1: CGFloat = y + b, y2: CGFloat = y + s - b, y3: CGFloat = y + s
        let light: [CGPoint] = [
            CGPoint(x: x, y: y), CGPoint(x: x3, y: y), CGPoint(x: x2, y: y1),
            CGPoint(x: x1, y: y1), CGPoint(x: x1, y: y2), CGPoint(x: x, y: y3),
        ]
        let dark: [CGPoint] = [
            CGPoint(x: x3, y: y), CGPoint(x: x3, y: y3), CGPoint(x: x, y: y3),
            CGPoint(x: x1, y: y2), CGPoint(x: x2, y: y2), CGPoint(x: x2, y: y1),
        ]
        let whole = CGRect(x: x, y: y, width: s, height: s)
        let inset = CGRect(x: x1, y: y1, width: s - 2 * b, height: s - 2 * b)
        inner.fill(Path(whole), with: .color(Self.edge))
        inner.fill(polygon(light), with: .color(Self.highlight))
        inner.fill(polygon(dark), with: .color(Self.shadow))
        inner.fill(Path(inset), with: .color(Self.face))
    }

    private func polygon(_ points: [CGPoint]) -> Path {
        var path = Path()
        path.move(to: points[0])
        for point in points.dropFirst() { path.addLine(to: point) }
        path.closeSubpath()
        return path
    }

    /// The mock's stagger: the same scramble, so the blocks land in the same order.
    static func fallDelay(x: Int, y: Int) -> Double {
        0.08 + Double((y * 9 + x) * 37 % 23) * 0.045
    }

    /// `cubic-bezier(.25, 1.4, .5, 1)`: it overshoots, then settles.
    static func fallCurve(_ t: Double) -> Double {
        let x1 = 0.25, y1 = 1.4, x2 = 0.5, y2 = 1.0
        func bezier(_ u: Double, _ a: Double, _ b: Double) -> Double {
            let v = 1 - u
            return 3 * v * v * u * a + 3 * v * u * u * b + u * u * u
        }
        var low = 0.0, high = 1.0
        for _ in 0..<24 {
            let mid = (low + high) / 2
            if bezier(mid, x1, x2) < t { low = mid } else { high = mid }
        }
        return bezier((low + high) / 2, y1, y2)
    }

    // MARK: Eyes

    private func drawEyes(_ eyes: [GolemArt.Cell], in context: inout GraphicsContext) {
        let s = Self.cell
        var inner = context
        var color = eyeColor
        if splash {
            let wake = min(1, max(0, (time - 1.45) / 0.5))
            guard wake > 0 else { return }
            inner.opacity = min(1, wake / 0.6)
            color = Color(hex: 0xffc56b)
        }
        if mood == .looking, !reduceMotion {
            inner.translateBy(x: Self.lookOffset(time), y: 0)
        }
        let squash = (mood == .awake || mood == .looking) && !reduceMotion && !splash ? Self.blink(time) : 1
        for eye in eyes {
            let x = CGFloat(eye.x) * s, y = CGFloat(eye.y) * s
            switch mood {
            case .sleeping:
                inner.fill(Path(roundedRect: CGRect(x: x + 1.5, y: y + 6, width: s - 3, height: 2), cornerRadius: 1), with: .color(color))
            case .happy:
                var caret = Path()
                caret.move(to: CGPoint(x: x + 1.5, y: y + 7))
                caret.addLine(to: CGPoint(x: x + 1.5 + (s - 3) / 2, y: y + 3))
                caret.addLine(to: CGPoint(x: x + s - 1.5, y: y + 7))
                inner.stroke(caret, with: .color(color), style: StrokeStyle(lineWidth: 2.2, lineCap: .round, lineJoin: .miter))
            case .awake, .looking:
                var blinking = inner
                blinking.translateBy(x: x + s / 2, y: y + s / 2)
                blinking.scaleBy(x: 1, y: squash)
                blinking.translateBy(x: -(x + s / 2), y: -(y + s / 2))
                blinking.fill(Path(CGRect(x: x, y: y, width: s, height: s)), with: .color(color))
            }
        }
    }

    /// A slow blink every 4.6 s: shut at 95 percent of the cycle, open again by the end.
    static func blink(_ time: Double) -> CGFloat {
        let phase: Double = time.truncatingRemainder(dividingBy: 4.6) / 4.6
        if phase < 0.92 { return 1 }
        if phase < 0.95 { return CGFloat(1.0 - 0.88 * (phase - 0.92) / 0.03) }
        return CGFloat(0.12 + 0.88 * (phase - 0.95) / 0.05)
    }

    /// Left, right, back to the middle, every 2.4 s.
    static func lookOffset(_ time: Double) -> CGFloat {
        let phase: Double = time.truncatingRemainder(dividingBy: 2.4) / 2.4
        func ease(_ t: Double) -> Double { t * t * (3.0 - 2.0 * t) }
        var offset: Double
        if phase < 0.3 {
            offset = -2.2 * ease(phase / 0.3)
        } else if phase < 0.65 {
            offset = -2.2 + 4.4 * ease((phase - 0.3) / 0.35)
        } else {
            offset = 2.2 * (1.0 - ease((phase - 0.65) / 0.35))
        }
        return CGFloat(offset)
    }

    // MARK: Spark

    private func drawSpark(in context: inout GraphicsContext) {
        let s = Self.cell
        let rect = CGRect(x: 4 * s + 2, y: 3 * s + 2, width: s - 4, height: s - 4)
        var layer = context
        var radius: CGFloat = 0
        if splash {
            let p: Double = min(1.0, max(0.0, (time - 1.75) / 1.1))
            guard p > 0 else { return }
            layer.opacity = min(1.0, p / 0.4)
            radius = p < 0.4 ? 8 : CGFloat(8.0 - 4.0 * (p - 0.4) / 0.6)
        } else if !reduceMotion {
            layer.opacity = 0.725 + 0.275 * cos(time * 2.0 * Double.pi / 2.2)
        }
        if radius > 0 {
            layer.addFilter(.shadow(color: Self.glow.opacity(0.8), radius: radius, x: 0, y: 0))
        }
        layer.fill(Path(roundedRect: rect, cornerRadius: 1), with: .color(Self.sparkColor))
    }
}

#Preview("Moods") {
    VStack(spacing: 24) {
        GolemMark(mood: .awake, spark: true)
        GolemMark(mood: .sleeping, spark: true)
        GolemMark(mood: .happy, spark: true)
        GolemMark(mood: .looking)
    }
    .padding()
    .background(Theme.paper)
}
