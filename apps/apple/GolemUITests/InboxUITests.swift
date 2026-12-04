import XCTest

/// The Inbox with a fake Mac in each state (`-uiTestScenario`): no relay, no network.
final class InboxUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(_ scenario: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-uiTestFakePairing", "-uiTestScenario", scenario]
        app.launch()
        return app
    }

    func testTheTabsAreHomeChatsAutomationsMacAndHomeIsFirst() {
        let app = launch("empty")
        XCTAssertTrue(app.tabBars.buttons["Home"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.tabBars.buttons.allElementsBoundByIndex.map(\.label), ["Home", "Chats", "Automations", "Mac"])
        XCTAssertTrue(app.tabBars.buttons["Home"].isSelected)
        app.tabBars.buttons["Automations"].tap()
        XCTAssertTrue(app.staticTexts["automations.footnote"].waitForExistence(timeout: 5))
        app.tabBars.buttons["Chats"].tap()
        XCTAssertTrue(app.buttons["chats.row.s1"].waitForExistence(timeout: 5))
    }

    private func any(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    func testWhenNothingWaitsHomeSaysAllClear() {
        let app = launch("empty")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Good '")).firstMatch
            .waitForExistence(timeout: 10))
        XCTAssertTrue(any(app, "inbox.empty").waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["All clear"].exists)
        XCTAssertFalse(any(app, "deck.top").exists)
        XCTAssertEqual(app.staticTexts["connection.state"].label, "Connected to Studio Mac")
    }

    func testTheMascotSaysHowManyThingsWait() {
        let app = launch("needs")
        XCTAssertTrue(any(app, "deck.top").waitForExistence(timeout: 10))
        app.buttons["home.mascot"].tap()
        XCTAssertTrue(app.staticTexts["2 things wait for you"].waitForExistence(timeout: 5))
    }

    func testTheAskFieldOpensTheNewTaskSheet() {
        let app = launch("empty")
        XCTAssertTrue(app.buttons["home.ask"].waitForExistence(timeout: 10))
        app.buttons["home.ask"].tap()
        XCTAssertTrue(app.textFields["newtask.text"].waitForExistence(timeout: 5))
    }

    func testTwoItemsNeedYouAndATapOpensTheSheet() {
        let app = launch("needs")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label ==[c] %@", "Needs you \u{b7} 2")).firstMatch.waitForExistence(timeout: 10))
        XCTAssertFalse(any(app, "inbox.empty").exists)
        let top = any(app, "deck.top")
        XCTAssertTrue(top.exists)
        XCTAssertTrue(top.label.contains("rm -rf build"))
        // A shell command offers Review, not Allow.
        XCTAssertTrue(app.buttons["deck.review"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.buttons["deck.review"].label, "Review")
        XCTAssertFalse(app.buttons["deck.allow"].exists)
        top.tap()
        XCTAssertTrue(app.staticTexts["approval.title"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["approval.origin"].label.contains("Fix the flaky test"))
        XCTAssertTrue(app.buttons["approval.allow"].exists)
        XCTAssertTrue(app.buttons["approval.deny"].exists)
    }

    func testASwipeRightAllowsASafeRequestAndTheDeckShrinks() {
        let app = launch("safe")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label ==[c] %@", "Needs you \u{b7} 2")).firstMatch.waitForExistence(timeout: 10))
        let top = any(app, "deck.top")
        XCTAssertTrue(top.label.contains("README.md"))
        // A safe read offers Allow once its request is read.
        XCTAssertTrue(app.buttons["deck.allow"].waitForExistence(timeout: 5))
        top.swipeRight()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label ==[c] %@", "Needs you \u{b7} 1")).firstMatch.waitForExistence(timeout: 10))
        XCTAssertTrue(any(app, "deck.top").label.contains("rm -rf build"))
        XCTAssertFalse(app.staticTexts["approval.title"].exists)
    }

    func testAClaudeCodeQuestionShowsItsMarkAndAFolderAndAllows() {
        let app = launch("claude")
        let top = any(app, "deck.top")
        XCTAssertTrue(top.waitForExistence(timeout: 10))
        XCTAssertTrue(top.label.contains("Claude Code"))
        XCTAssertTrue(top.label.contains("Claude Code \u{b7} golem"))
        XCTAssertTrue(top.label.contains("README.md"))
        XCTAssertTrue(app.buttons["deck.allow"].waitForExistence(timeout: 5))
        top.swipeRight()
        XCTAssertTrue(any(app, "inbox.empty").waitForExistence(timeout: 10))
    }

    func testAClaudeCodeChatCarriesTheMarkAndOpensWithoutAComposer() {
        let app = launch("claude")
        XCTAssertTrue(app.tabBars.buttons["Chats"].waitForExistence(timeout: 10))
        app.tabBars.buttons["Chats"].tap()
        let row = app.buttons["chats.row.cc2"]
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        XCTAssertTrue(row.label.contains("Claude Code"))
        row.tap()
        XCTAssertTrue(any(app, "session.readonly").waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Continue on your Mac"].exists)
        XCTAssertFalse(app.textFields["session.composer"].exists)
    }

    func testASwipeLeftDeniesTheTopCard() {
        let app = launch("needs")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label ==[c] %@", "Needs you \u{b7} 2")).firstMatch.waitForExistence(timeout: 10))
        any(app, "deck.top").swipeLeft()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label ==[c] %@", "Needs you \u{b7} 1")).firstMatch.waitForExistence(timeout: 10))
        XCTAssertTrue(any(app, "deck.top").label.contains("uv lock --upgrade"))
    }

    func testASwipeRightOnAShellCommandIsRefusedAndOpensTheSheet() {
        let app = launch("needs")
        XCTAssertTrue(any(app, "deck.top").waitForExistence(timeout: 10))
        any(app, "deck.top").swipeRight()
        XCTAssertTrue(app.staticTexts["approval.title"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["approval.risky"].exists)
    }

    func testTodayListsTheRunningRunBeforeTheFinishedOne() {
        let app = launch("activity")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label ==[c] %@", "Today")).firstMatch.waitForExistence(timeout: 10))
        let running = any(app, "inbox.running.run1")
        let done = any(app, "inbox.today.run2")
        XCTAssertTrue(running.exists)
        XCTAssertTrue(done.exists)
        XCTAssertTrue(running.label.contains("pr-digest"))
        XCTAssertTrue(done.label.contains("Three PRs need a look."))
        XCTAssertLessThan(running.frame.minY, done.frame.minY)
        XCTAssertTrue(any(app, "inbox.empty").exists)
    }

    func testWhenTheMacIsUnreachableTheHeaderSaysSo() {
        let app = launch("disconnected")
        let state = app.staticTexts["connection.state"]
        XCTAssertTrue(state.waitForExistence(timeout: 10))
        // Nothing shows for the first 2 s; then the line says Offline, with when it was last up.
        expectation(for: NSPredicate(format: "label BEGINSWITH %@", "Offline \u{b7} updated"), evaluatedWith: state)
        waitForExpectations(timeout: 10)
    }

    func testAnApprovalThatArrivesLaterAppearsWithoutARefresh() {
        let app = launch("live")
        XCTAssertTrue(any(app, "inbox.empty").waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label ==[c] %@", "Needs you \u{b7} 1")).firstMatch.waitForExistence(timeout: 15))
        XCTAssertFalse(any(app, "inbox.empty").exists)
    }
}
