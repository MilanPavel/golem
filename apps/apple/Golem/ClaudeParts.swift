import GolemKit
import SwiftUI

/// Claude's mark, in its own color, for a session that comes from Claude Code.
struct ClaudeMarkView: View {
    var size: CGFloat = 16

    var body: some View {
        Image("ClaudeMark")
            .renderingMode(.template)
            .resizable()
            .scaledToFit()
            .foregroundStyle(Color(hex: 0xd97757))
            .frame(width: size, height: size)
            .accessibilityLabel("Claude Code")
            .accessibilityIdentifier("claude.mark")
    }
}

/// The mark in a small rounded square, as the deck card and the chat row show it.
struct ClaudeBadge: View {
    var side: CGFloat = 24

    var body: some View {
        ClaudeMarkView(size: side * 0.62)
            .frame(width: side, height: side)
            .background(Theme.claySoft, in: RoundedRectangle(cornerRadius: side * 0.3))
    }
}

/// Where the composer would be in a Claude Code chat: golem only reads it, and a reply goes on the Mac.
struct ReadOnlyBar: View {
    var body: some View {
        HStack(spacing: 8) {
            ClaudeMarkView(size: 14)
            Text("Continue on your Mac")
                .font(.subheadline)
                .foregroundStyle(Theme.muted)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 14)
        .background(Theme.paper)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("session.readonly")
    }
}
