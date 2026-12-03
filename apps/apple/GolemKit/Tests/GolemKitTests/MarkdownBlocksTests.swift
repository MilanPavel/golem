import XCTest
@testable import GolemKit

final class MarkdownBlocksTests: XCTestCase {
    func testHeadingsHaveALevelAndLoseTheirHashes() {
        XCTAssertEqual(markdownBlocks("# One\n### Three ##\n####### seven\n#tag"), [
            .heading(level: 1, text: "One"), .heading(level: 3, text: "Three"),
            .paragraph("####### seven\n#tag"),
        ])
    }

    func testBulletsAndNumbers() {
        XCTAssertEqual(markdownBlocks("- a\n* b\n+ c\n\n3. x\n4) y"), [
            .bullets(["a", "b", "c"]), .numbered(start: 3, items: ["x", "y"]),
        ])
    }

    func testAWrappedLineBelongsToItsItem() {
        XCTAssertEqual(markdownBlocks("- one\n  more\n- two"), [.bullets(["one\nmore", "two"])])
    }

    func testCodeKeepsItsLinesAndBlankLinesAndLanguage() {
        XCTAssertEqual(markdownBlocks("```swift\nlet a = 1\n\n  # not a heading\n```\nafter"), [
            .code(language: "swift", text: "let a = 1\n\n  # not a heading"), .paragraph("after"),
        ])
    }

    func testAnUnclosedFenceRunsToTheEnd() {
        XCTAssertEqual(markdownBlocks("```\nabc\n- d"), [.code(language: nil, text: "abc\n- d")])
    }

    func testInlineTripleTicksAreNotAFence() {
        XCTAssertEqual(markdownBlocks("```x``` here"), [.paragraph("```x``` here")])
    }

    func testQuotesJoinTheirLines() {
        XCTAssertEqual(markdownBlocks("> a\n> b\n>c"), [.quote("a\nb\nc")])
    }

    func testParagraphsSplitOnBlankLinesAndKeepLineBreaks() {
        XCTAssertEqual(markdownBlocks("a\nb\n\n\nc"), [.paragraph("a\nb"), .paragraph("c")])
    }

    func testABlockEndsAParagraph() {
        XCTAssertEqual(markdownBlocks("intro\n## H\n- x"), [
            .paragraph("intro"), .heading(level: 2, text: "H"), .bullets(["x"]),
        ])
    }

    func testEmptyTextHasNoBlocks() {
        XCTAssertEqual(markdownBlocks(""), [])
        XCTAssertEqual(markdownBlocks(" \n\r\n"), [])
    }
}
