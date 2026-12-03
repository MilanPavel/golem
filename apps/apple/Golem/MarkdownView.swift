import GolemKit
import SwiftUI

/// A message with its blocks: headings, lists, code blocks and quotes. Inline bold, code and links come
/// from `markdownText`. Headings scale from the font the caller sets.
struct MarkdownView: View {
    let text: String

    private static let clay = Color(red: 194 / 255, green: 101 / 255, blue: 42 / 255)

    var body: some View {
        let blocks = markdownBlocks(text)
        Group {
            if blocks.count == 1, case .paragraph(let only) = blocks[0] {
                inline(only)  // the common case stays one Text
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                        view(for: block)
                    }
                }
            }
        }
        .tint(Self.clay)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func inline(_ text: String) -> Text { Text(markdownText(text)) }

    @ViewBuilder
    private func view(for block: MarkdownBlock) -> some View {
        switch block {
        case .heading(let level, let text):
            inline(text)
                .font(headingFont(level))
                .fontWeight(.semibold)
                .padding(.top, 4)
                .accessibilityAddTraits(.isHeader)
        case .bullets(let items):
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    row(marker: "\u{2022}", item)
                }
            }
        case .numbered(let start, let items):
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(items.enumerated()), id: \.offset) { offset, item in
                    row(marker: "\(start + offset).", item)
                }
            }
        case .code(_, let text):
            ScrollView(.horizontal, showsIndicators: true) {
                Text(verbatim: text)
                    .font(.system(.footnote, design: .monospaced))
                    .fixedSize(horizontal: true, vertical: true)
                    .padding(10)
            }
            .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 8))
        case .quote(let text):
            HStack(alignment: .top, spacing: 8) {
                RoundedRectangle(cornerRadius: 1.5).fill(Self.clay.opacity(0.6)).frame(width: 3)
                inline(text).foregroundStyle(.secondary)
            }
            .fixedSize(horizontal: false, vertical: true)
        case .paragraph(let text):
            inline(text)
        }
    }

    private func row(marker: String, _ item: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(marker).frame(minWidth: 18, alignment: .trailing)
            inline(item)
        }
    }

    private func headingFont(_ level: Int) -> Font {
        switch level {
        case 1: return .title2
        case 2: return .title3
        case 3: return .headline
        default: return .subheadline
        }
    }
}
