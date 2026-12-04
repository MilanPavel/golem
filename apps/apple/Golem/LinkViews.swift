import GolemKit
import SwiftUI

/// What a subline says about the link, and the color of its dot.
struct LinkLine: Equatable {
    var text: String
    var color: Color

    init?(_ display: LinkStatus.Display) {
        switch display {
        case .none: return nil
        case .reconnecting: self = LinkLine(text: "Reconnecting\u{2026}", color: Theme.warn)
        case .offline(let date): self = LinkLine(text: "Offline \u{b7} as of \(MacState.clock(date))", color: Theme.muted)
        case .restored: self = LinkLine(text: "Connected", color: Theme.ok)
        }
    }

    private init(text: String, color: Color) {
        self.text = text
        self.color = color
    }
}

/// The dot and words for a link line. Used inline where a subline already is.
struct LinkLineView: View {
    let line: LinkLine

    var body: some View {
        HStack(spacing: 4) {
            Circle().fill(line.color).frame(width: 7, height: 7)
            Text(line.text)
        }
    }
}

/// The subline under a screen's title. The slot keeps its height, so a lost link moves nothing.
struct LinkSubline: View {
    let status: LinkStatus

    var body: some View {
        HStack(spacing: 5) {
            if let line = LinkLine(status.display) {
                Circle().fill(line.color).frame(width: 7, height: 7)
                Text(line.text).accessibilityIdentifier("link.subline")
            }
        }
        .font(.caption)
        .foregroundStyle(Theme.muted)
        .frame(maxWidth: .infinity, minHeight: 16, alignment: .leading)
    }
}

/// "Reconnecting to your Mac", over the content and above the tab bar. It takes no room and fades.
struct LinkCapsule: View {
    let status: LinkStatus
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack {
            Spacer()
            if status.capsuleVisible { capsule.transition(.opacity) }
        }
        .padding(.bottom, 64)
        .allowsHitTesting(false)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.25), value: status.capsuleVisible)
    }

    private var capsule: some View {
        HStack(spacing: 8) {
            if !reduceMotion { ProgressView().controlSize(.mini).tint(.white) }
            Text("Reconnecting to your Mac").font(.footnote.weight(.semibold))
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .background(Color.black.opacity(0.82), in: Capsule())
        .overlay(Capsule().stroke(Color.white.opacity(0.18)))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Reconnecting to your Mac")
    }
}

/// A small dot over the Mac tab's icon while the link is down: amber while it retries, grey once offline.
struct LinkTabDot: View {
    let status: LinkStatus

    var body: some View {
        GeometryReader { proxy in
            if status.isDown, let line = LinkLine(status.display) {
                Circle().fill(line.color)
                    .frame(width: 8, height: 8)
                    .position(x: proxy.size.width * 0.81 + 18, y: proxy.size.height - 68)
                    .accessibilityHidden(true)
                    .accessibilityIdentifier("link.tabdot")
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
    }
}
