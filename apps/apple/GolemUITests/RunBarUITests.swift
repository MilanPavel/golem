import XCTest

/// The running-task bar and its sheet, against the fake Mac: the `runbar` scenario has a task running with
/// todos and two helpers, and a task the phone starts finishes a moment after.
final class RunBarUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(_ scenario: String = "runbar") -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-uiTestFakePairing", "-uiTestScenario", scenario]
        app.launch()
        return app
    }

    private func waitForBar(_ app: XCUIApplication) {
        XCTAssertTrue(app.buttons["runbar.open"].waitForExistence(timeout: 10))
    }

    private func waitUntilGone(_ element: XCUIElement) {
        expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: element)
        waitForExpectations(timeout: 10)
    }

    func testTheBarShowsTheTaskAndSurvivesATabSwitch() {
        let app = launch()
        waitForBar(app)
        XCTAssertEqual(app.staticTexts["runbar.title"].label, "Release notes for Sunday")
        XCTAssertTrue(app.staticTexts["runbar.step"].label.hasPrefix("Step 2 of 4"), app.staticTexts["runbar.step"].label)
        for tab in ["Chats", "Automations", "Mac", "Home"] {
            app.tabBars.buttons[tab].tap()
            XCTAssertTrue(app.buttons["runbar.open"].waitForExistence(timeout: 5), "the bar on \(tab)")
            XCTAssertEqual(app.staticTexts["runbar.title"].label, "Release notes for Sunday")
        }
    }

    func testTheBarSitsAboveTheTabBarAndTheHomeListEndsAboveIt() {
        let app = launch()
        waitForBar(app)
        let bar = app.buttons["runbar.open"].frame
        XCTAssertLessThanOrEqual(bar.maxY, app.tabBars.firstMatch.frame.minY + 1)
        // The Home content ends above the bar, not under it.
        let last = app.staticTexts["inbox.today.empty"]
        XCTAssertTrue(last.exists)
        XCTAssertLessThanOrEqual(last.frame.maxY, bar.minY)
    }

    func testStopCallsRunCancelAndTheBarGoes() {
        let app = launch()
        waitForBar(app)
        app.buttons["runbar.stop"].tap()
        // The fake Mac answers `run.cancel` with a `run.cancelled` event, which takes the bar away.
        waitUntilGone(app.buttons["runbar.open"])
    }

    func testTheSheetShowsALanePerHelperAndStops() {
        let app = launch()
        waitForBar(app)
        app.buttons["runbar.open"].tap()
        XCTAssertTrue(app.staticTexts["runsheet.title"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["runsheet.title"].label, "Release notes for Sunday")
        XCTAssertEqual(app.staticTexts["runsheet.percent"].label, "25%")
        for lane in ["main", "d1#0", "d1#1"] {
            XCTAssertTrue(app.descendants(matching: .any)["runsheet.lane.\(lane)"].waitForExistence(timeout: 5), lane)
        }
        XCTAssertTrue(app.descendants(matching: .any)["runsheet.lane.d1#0"].label.contains("grouping 9 fixes"))
        app.buttons["runsheet.stop"].tap()
        waitUntilGone(app.buttons["runbar.open"])
        XCTAssertFalse(app.buttons["runsheet.open"].exists, "the sheet goes with the bar")
    }

    func testTheSheetOpensTheChat() {
        let app = launch()
        waitForBar(app)
        app.buttons["runbar.open"].tap()
        XCTAssertTrue(app.buttons["runsheet.open"].waitForExistence(timeout: 5), app.debugDescription)
        app.buttons["runsheet.open"].tap()
        // Chats is selected and the chat of the task is open.
        XCTAssertTrue(app.staticTexts["Write the release notes"].waitForExistence(timeout: 10))
    }

    func testATaskStartedOnThePhoneTurnsGreenAndTheBarOpensTheChat() {
        let app = launch("empty")
        XCTAssertTrue(app.tabBars.buttons["Chats"].waitForExistence(timeout: 10))
        app.tabBars.buttons["Chats"].tap()
        app.buttons["chats.new"].tap()
        let text = app.textFields["newtask.text"]
        XCTAssertTrue(text.waitForExistence(timeout: 5))
        text.tap()
        text.typeText("Plan the week")
        app.buttons["newtask.start"].tap()
        XCTAssertTrue(app.staticTexts["Got it: Plan the week"].waitForExistence(timeout: 10))
        // Back on Home, the green bar says the work is done.
        app.tabBars.buttons["Home"].tap()
        let step = app.staticTexts["runbar.step"]
        XCTAssertTrue(step.waitForExistence(timeout: 10))
        XCTAssertEqual(step.label, "Done \u{b7} tap to read the result")
        app.buttons["runbar.open"].tap()
        // The chat is open on the task: its text is the user's message (the reply may sit in a folded turn).
        XCTAssertTrue(app.staticTexts["session.msg.reply-2-u"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Back"].exists)
        waitUntilGone(app.buttons["runbar.open"])
    }
}
