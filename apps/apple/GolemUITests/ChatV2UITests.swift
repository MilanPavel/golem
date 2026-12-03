import XCTest

/// The chat, v2: folded work, answers in place, the diff, Branch from here and Stop, on the fake Mac's chats
/// `f1` (a folded log and an edit), `f2` (waits on a read), `f4` (waits on a shell command).
final class ChatV2UITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func open(_ id: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-uiTestFakePairing", "-uiTestScenario", "folders"]
        app.launch()
        XCTAssertTrue(app.tabBars.buttons["Chats"].waitForExistence(timeout: 10))
        app.tabBars.buttons["Chats"].tap()
        let row = app.buttons["chats.row.\(id)"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id]
    }

    func testTheWorkIsOneLogThatExpandsToItsSteps() {
        let app = open("f1")
        let log = app.buttons["session.log.c1"]
        XCTAssertTrue(log.waitForExistence(timeout: 10))
        XCTAssertTrue(log.label.hasPrefix("Read 5 files, ran 2 searches"), log.label)
        XCTAssertFalse(element(app, "session.tool.c1").exists, "folded")
        log.tap()
        let step = element(app, "session.tool.c1")
        XCTAssertTrue(step.waitForExistence(timeout: 5))
        XCTAssertTrue(step.label.contains("packages/relay/src/bun/server.ts"), step.label)
        XCTAssertTrue(step.label.hasSuffix("done"), step.label)
        log.tap()
        let gone = NSPredicate(format: "exists == false")
        expectation(for: gone, evaluatedWith: element(app, "session.tool.c1"))
        waitForExpectations(timeout: 5)
    }

    func testTheHeaderAndTheContextRowShowTheChat() {
        let app = open("f1")
        XCTAssertTrue(element(app, "session.header").waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "session.header").label.contains("golem"), element(app, "session.header").label)
        XCTAssertTrue(element(app, "session.context.model").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "session.context.model").label.contains("qwen3.8"))
        XCTAssertTrue(element(app, "session.context.folder").label.contains("code/golem"))
        XCTAssertFalse(app.buttons["session.cancel"].exists, "nothing runs")
    }

    func testAnEditShowsADiffCardThatOpensTheWholeChange() {
        let app = open("f1")
        let card = app.buttons["session.diff.c8"]
        XCTAssertTrue(card.waitForExistence(timeout: 10))
        XCTAssertTrue(card.label.contains("server.test.ts"), card.label)
        XCTAssertTrue(card.label.contains("3 added, 1 removed"), card.label)
        card.tap()
        XCTAssertTrue(element(app, "diff.title").waitForExistence(timeout: 5))
        XCTAssertEqual(element(app, "diff.title").label, "server.test.ts")
        XCTAssertTrue(app.staticTexts["+  await next(mac.inbox, 2);"].exists)
        XCTAssertTrue(app.staticTexts["-  await new Promise((r) => setTimeout(r, 30));"].exists)
        app.buttons["diff.done"].tap()
        XCTAssertTrue(app.buttons["session.diff.c8"].waitForExistence(timeout: 5))
    }

    func testAllowOnceAnswersInPlaceAndLeavesAQuietLine() {
        let app = open("f2")
        let allow = app.buttons["session.approval.allow"]
        XCTAssertTrue(allow.waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "session.approval.risk").exists)
        XCTAssertFalse(app.buttons["session.approval.review"].exists, "reading is not risky")
        allow.tap()
        let result = element(app, "session.approval.result")
        XCTAssertTrue(result.waitForExistence(timeout: 5))
        XCTAssertEqual(result.label, "Allowed once from the iPhone")
        XCTAssertFalse(allow.exists)
    }

    func testARiskyCommandAsksForReviewNotAllowOnce() {
        let app = open("f4")
        XCTAssertTrue(app.buttons["session.approval.review"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["session.approval.allow"].exists)
        XCTAssertTrue(app.buttons["session.approval.deny"].exists)
        app.buttons["session.approval.review"].tap()
        XCTAssertTrue(app.staticTexts["approval.title"].waitForExistence(timeout: 5), "the approval sheet opens")
    }

    func testDenyAnswersInPlace() {
        let app = open("f4")
        app.buttons["session.approval.deny"].tap()
        let result = element(app, "session.approval.result")
        XCTAssertTrue(result.waitForExistence(timeout: 5))
        XCTAssertEqual(result.label, "Denied from the iPhone")
    }

    func testBranchFromHereOpensANewChat() {
        let app = open("f1")
        let answer = app.staticTexts["session.msg.a3"]
        XCTAssertTrue(answer.waitForExistence(timeout: 10))
        answer.press(forDuration: 1.2)
        XCTAssertTrue(app.buttons["Copy"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Read aloud"].exists)
        app.buttons["Branch from here"].tap()
        XCTAssertTrue(app.staticTexts["Branched from here."].waitForExistence(timeout: 10), "the new chat is open")
        XCTAssertTrue(app.textFields["session.composer"].exists)
    }

    func testStopCancelsTheRunFromTheContextRow() {
        let app = open("f2")
        let stop = app.buttons["session.cancel"]
        XCTAssertTrue(stop.waitForExistence(timeout: 10))
        stop.tap()
        let gone = NSPredicate(format: "exists == false")
        expectation(for: gone, evaluatedWith: stop)
        waitForExpectations(timeout: 10)
    }
}
