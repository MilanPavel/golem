import Foundation

/// One block of a Markdown message. The text of each block is still Markdown, for its inline parts.
public enum MarkdownBlock: Equatable, Sendable {
    case heading(level: Int, text: String)
    case bullets([String])
    /// `start` is the number the first item carries.
    case numbered(start: Int, items: [String])
    case code(language: String?, text: String)
    case quote(String)
    case paragraph(String)
}

/// Splits a message into headings, lists, fenced code blocks, quotes and paragraphs.
/// Never fails: anything it does not know is a paragraph. An unclosed fence runs to the end.
public func markdownBlocks(_ text: String) -> [MarkdownBlock] {
    let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
    var blocks: [MarkdownBlock] = []
    var paragraph: [String] = []
    var index = 0

    func flush() {
        if !paragraph.isEmpty { blocks.append(.paragraph(paragraph.joined(separator: "\n"))) }
        paragraph = []
    }

    while index < lines.count {
        let line = lines[index]
        let trimmed = line.trimmingCharacters(in: .whitespaces)

        if trimmed.isEmpty {
            flush()
            index += 1
            continue
        }
        if let fence = fenceOpening(trimmed) {
            flush()
            var body: [String] = []
            index += 1
            while index < lines.count {
                let inner = lines[index].trimmingCharacters(in: .whitespaces)
                if inner.hasPrefix(fence.marker) && inner.allSatisfy({ $0 == fence.marker.first! }) {
                    index += 1
                    break
                }
                body.append(lines[index])
                index += 1
            }
            blocks.append(.code(language: fence.language, text: body.joined(separator: "\n")))
            continue
        }
        if let heading = headingLine(trimmed) {
            flush()
            blocks.append(heading)
            index += 1
            continue
        }
        if trimmed.hasPrefix(">") {
            flush()
            var quoted: [String] = []
            while index < lines.count {
                let current = lines[index].trimmingCharacters(in: .whitespaces)
                guard current.hasPrefix(">") else { break }
                var rest = current.dropFirst()
                if rest.hasPrefix(" ") { rest = rest.dropFirst() }
                quoted.append(String(rest))
                index += 1
            }
            blocks.append(.quote(quoted.joined(separator: "\n")))
            continue
        }
        if bulletItem(trimmed) != nil {
            flush()
            var items: [String] = []
            collectItems(lines, &index, &items) { bulletItem($0) }
            blocks.append(.bullets(items))
            continue
        }
        if let first = numberedItem(trimmed) {
            flush()
            var items: [String] = []
            collectItems(lines, &index, &items) { numberedItem($0)?.text }
            blocks.append(.numbered(start: first.number, items: items))
            continue
        }
        paragraph.append(line)
        index += 1
    }
    flush()
    return blocks
}

/// Reads list items from `index`; an indented line that starts nothing else wraps the item above.
private func collectItems(_ lines: [String], _ index: inout Int, _ items: inout [String], _ item: (String) -> String?) {
    while index < lines.count {
        let current = lines[index].trimmingCharacters(in: .whitespaces)
        if let text = item(current) {
            items.append(text)
        } else if !current.isEmpty, !items.isEmpty, !startsNewBlock(current), lines[index].hasPrefix(" ") {
            items[items.count - 1] += "\n" + current
        } else {
            break
        }
        index += 1
    }
}

private func startsNewBlock(_ trimmed: String) -> Bool {
    fenceOpening(trimmed) != nil || headingLine(trimmed) != nil || trimmed.hasPrefix(">")
}

private func fenceOpening(_ trimmed: String) -> (marker: String, language: String?)? {
    for marker in ["```", "~~~"] where trimmed.hasPrefix(marker) {
        let fence = trimmed.prefix { $0 == marker.first! }
        let info = trimmed.dropFirst(fence.count).trimmingCharacters(in: .whitespaces)
        if marker == "```" && info.contains("`") { return nil }  // inline code, not a fence
        return (String(fence), info.isEmpty ? nil : info)
    }
    return nil
}

private func headingLine(_ trimmed: String) -> MarkdownBlock? {
    let hashes = trimmed.prefix { $0 == "#" }
    guard (1...6).contains(hashes.count) else { return nil }
    let rest = trimmed.dropFirst(hashes.count)
    guard rest.isEmpty || rest.hasPrefix(" ") else { return nil }
    var title = rest.trimmingCharacters(in: .whitespaces)
    while title.hasSuffix("#") { title.removeLast() }  // closing hashes
    return .heading(level: hashes.count, text: title.trimmingCharacters(in: .whitespaces))
}

private func bulletItem(_ trimmed: String) -> String? {
    guard let first = trimmed.first, "-*+".contains(first), trimmed.dropFirst().hasPrefix(" ") else { return nil }
    return trimmed.dropFirst(2).trimmingCharacters(in: .whitespaces)
}

private func numberedItem(_ trimmed: String) -> (number: Int, text: String)? {
    let digits = trimmed.prefix { $0.isASCII && $0.isNumber }
    guard !digits.isEmpty, digits.count <= 9, let number = Int(digits) else { return nil }
    let rest = trimmed.dropFirst(digits.count)
    guard let mark = rest.first, mark == "." || mark == ")", rest.dropFirst().hasPrefix(" ") else { return nil }
    return (number, rest.dropFirst(2).trimmingCharacters(in: .whitespaces))
}
