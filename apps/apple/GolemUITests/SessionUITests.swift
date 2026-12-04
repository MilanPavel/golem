import XCTest

/// The session view, the result, the reply and the new task, with a fake Mac that keeps session logs.
final class SessionUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(_ scenario: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-uiTestFakePairing", "-uiTestScenario", scenario]
        app.launch()
        return app
    }

    private func openChat(_ app: XCUIApplication, _ id: String) {
        XCTAssertTrue(app.tabBars.buttons["Chats"].waitForExistence(timeout: 10))
        app.tabBars.buttons["Chats"].tap()
        let row = app.buttons["chats.row.\(id)"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
    }

    private func message(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.staticTexts["session.msg.\(id)"]
    }

    func testALongTranscriptOpensAtTheEndAndKeepsItsPlaceWhenAMessageArrives() {
        let app = launch("empty")
        openChat(app, "s1")
        XCTAssertTrue(message(app, "a40").waitForExistence(timeout: 10), "the newest answer is on screen")
        XCTAssertFalse(app.buttons["session.latest"].exists)

        let transcript = app.scrollViews["session.transcript"]
        for _ in 0..<4 { transcript.swipeDown() }
        XCTAssertTrue(app.buttons["session.latest"].waitForExistence(timeout: 5), "scrolled away from the end")
        let anyMessage = app.staticTexts.matching(NSPredicate(format: "identifier BEGINSWITH 'session.msg.'")).element(boundBy: 0)
        XCTAssertTrue(anyMessage.exists)
        let id = anyMessage.identifier
        let top = anyMessage.frame.minY

        // The fake Mac sends a new message six seconds after the session opens.
        sleep(8)
        XCTAssertFalse(message(app, "late").exists, "the new message is below, not scrolled into view")
        let same = app.staticTexts[id]
        XCTAssertTrue(same.exists)
        XCTAssertEqual(same.frame.minY, top, accuracy: 2, "the place did not move")

        app.buttons["session.latest"].tap()
        XCTAssertTrue(message(app, "late").waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["session.latest"].waitForExistence(timeout: 1))
    }

    func testAChatOpenedBeforeShowsAtOnceFromThePhoneWithoutALoadingState() {
        let app = launch("cached")
        openChat(app, "s7")
        XCTAssertTrue(app.otherElements["session.skeleton"].waitForExistence(timeout: 3), "the first open shows the skeleton")
        XCTAssertTrue(message(app, "ca12").exists || message(app, "cq12").waitForExistence(timeout: 10), "the replay draws")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        openChat(app, "s7")
        // The Mac takes three seconds to replay it from the start, so only the stored copy can show it now.
        XCTAssertTrue(message(app, "cq12").waitForExistence(timeout: 1.5), "the stored messages show at once")
        XCTAssertFalse(app.otherElements["session.skeleton"].exists, "no loading state")
    }

    func testAtTheEndANewMessageScrollsIntoView() {
        let app = launch("empty")
        openChat(app, "s1")
        XCTAssertTrue(message(app, "a40").waitForExistence(timeout: 10))
        XCTAssertTrue(message(app, "late").waitForExistence(timeout: 12))
    }

    func testToolStepsAndTodosShowAndAReplyAppears() {
        let app = launch("empty")
        openChat(app, "s2")
        XCTAssertTrue(message(app, "m1").waitForExistence(timeout: 10))
        let log = app.buttons["session.log.t1"]
        XCTAssertTrue(log.exists, "the step is folded into a log")
        XCTAssertTrue(log.label.hasPrefix("Ran 1 command, 1 failed"), log.label)
        log.tap()
        let tool = app.descendants(matching: .any)["session.tool.t1"]
        XCTAssertTrue(tool.waitForExistence(timeout: 5))
        XCTAssertTrue(tool.label.contains("failed"), tool.label)
        XCTAssertTrue(app.descendants(matching: .any)["session.todos"].exists)

        let composer = app.textFields["session.composer"]
        composer.tap()
        composer.typeText("thanks")
        app.buttons["session.send"].tap()
        XCTAssertTrue(app.staticTexts["Got it: thanks"].waitForExistence(timeout: 10))
        XCTAssertEqual(composer.value as? String, "Reply\u{2026}", "the composer is empty again")
    }

    func testARoutineRunShowsItsBannerAndItsResultReadsFullScreen() {
        let app = launch("activity")
        let row = app.buttons["inbox.today.run2"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        let banner = app.staticTexts["session.banner"]
        XCTAssertTrue(banner.waitForExistence(timeout: 10))
        XCTAssertTrue(banner.label.hasPrefix("Routine morning-brief \u{b7} started"), banner.label)
        XCTAssertTrue(banner.label.contains("by schedule"), banner.label)
        let result = app.buttons["session.result"]
        XCTAssertTrue(result.waitForExistence(timeout: 10))
        result.tap()
        let text = app.staticTexts["result.text"]
        XCTAssertTrue(text.waitForExistence(timeout: 5))
        XCTAssertTrue(text.label.contains("PRs: 6 open"), text.label)
        app.buttons["result.done"].tap()
        XCTAssertTrue(app.staticTexts["session.banner"].waitForExistence(timeout: 5))
    }

    func testAnAnswerShowsHeadingsListsQuotesAndACodeBlockThatScrollsSideways() {
        let app = launch("empty")
        openChat(app, "s3")
        let wide = NSPredicate(format: "label CONTAINS '--no-browser'")
        let line = app.staticTexts.containing(wide).element
        XCTAssertTrue(line.waitForExistence(timeout: 10), "the code block")
        let code = app.scrollViews["session.msg.m1"]
        XCTAssertTrue(code.exists, "the code block is its own scroll view")
        XCTAssertTrue(app.staticTexts["Release notes"].exists, "the heading")
        XCTAssertTrue(app.staticTexts["What changed"].exists)
        XCTAssertTrue(app.staticTexts["Pull the latest code"].exists, "a numbered item")
        XCTAssertTrue(app.staticTexts["The iPhone stays connected"].exists, "a bullet item")
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label BEGINSWITH 'Tip: run the update'")).element.exists, "the quote")
        let screen = app.windows.firstMatch.frame.width
        XCTAssertGreaterThan(line.frame.width, screen, "the long line is not wrapped")
        XCTAssertLessThanOrEqual(code.frame.width, screen, "the block itself stays on the screen")
        code.swipeLeft()
        XCTAssertTrue(app.staticTexts["That is all."].exists)
    }

    func testARunningTurnCanBeCancelled() {
        let app = launch("activity")
        let row = app.buttons["inbox.running.run1"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.descendants(matching: .any)["session.working"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["session.result"].exists)
        app.buttons["session.cancel"].tap()
        let gone = NSPredicate(format: "exists == false")
        expectation(for: gone, evaluatedWith: app.descendants(matching: .any)["session.working"])
        waitForExpectations(timeout: 10)
        XCTAssertFalse(app.buttons["session.cancel"].exists)
    }

    func testANewTaskOpensItsSession() {
        let app = launch("empty")
        XCTAssertTrue(app.tabBars.buttons["Chats"].waitForExistence(timeout: 10))
        app.tabBars.buttons["Chats"].tap()
        let new = app.buttons["chats.new"]
        XCTAssertTrue(new.waitForExistence(timeout: 10))
        new.tap()
        XCTAssertTrue(app.navigationBars["New task"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["newtask.start"].isEnabled, "nothing typed yet")
        let text = app.textFields["newtask.text"]
        text.tap()
        text.typeText("Fix the flaky checkout test")
        app.buttons["newtask.start"].tap()
        XCTAssertTrue(app.staticTexts["Got it: Fix the flaky checkout test"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.textFields["session.composer"].exists)
    }
}
