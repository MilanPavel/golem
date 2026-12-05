import XCTest

/// `-uiTestScenario outbox`: no link, a chat kept on the phone, and the Mac comes back some seconds after the
/// first message is queued.
final class OutboxUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    /// Polls until `condition` holds, so a slow runner does not fail a timing check.
    private func waitUntil(timeout: TimeInterval = 40, _ message: String, _ condition: () -> Bool) {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition(), Date() < deadline { Thread.sleep(forTimeInterval: 0.2) }
        XCTAssertTrue(condition(), message)
    }

    func testAMessageTypedOfflineIsPendingThenSentWhenTheMacIsBack() {
        let app = XCUIApplication()
        // The Mac comes back 12 s after the message is queued, so a slow runner still sees it pending.
        app.launchArguments += ["-uiTestFakePairing", "-uiTestScenario", "outbox", "-uiTestOnlineAfterQueue", "12"]
        app.launch()
        app.tabBars.buttons["Chats"].tap()
        let row = app.buttons["chats.row.s2"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.staticTexts["session.msg.u1"].waitForExistence(timeout: 10))

        let composer = app.textFields["session.composer"]
        composer.tap()
        composer.typeText("hello later")
        app.buttons["session.send"].tap()

        // The message is in the chat as pending, and says what is to happen to it. No capsule, no error.
        let saved = app.staticTexts["session.outgoing.saved"]
        XCTAssertTrue(saved.waitForExistence(timeout: 10))
        XCTAssertEqual(saved.label, "Saved \u{2014} sends when your Mac is back")
        XCTAssertTrue(app.staticTexts["hello later"].exists)
        XCTAssertFalse(app.staticTexts["session.actionError"].exists)
        XCTAssertEqual(composer.value as? String, "Reply\u{2026}", "the composer is empty again")

        // The link comes back: the pending line goes, the Mac has the message once, and it answers.
        waitUntil("the pending line goes") { !saved.exists }
        XCTAssertTrue(app.staticTexts["Got it: hello later"].waitForExistence(timeout: 20))
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label == %@", "hello later")).count, 1)
        XCTAssertFalse(app.staticTexts["session.outgoing.failed"].exists)
    }
}
