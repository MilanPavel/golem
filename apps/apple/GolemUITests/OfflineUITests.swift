import XCTest

/// The Inbox while the Mac cannot be reached (`-uiTestScenario asleep` and `offline`): no relay, no network.
final class OfflineUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(_ scenario: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-uiTestFakePairing", "-uiTestScenario", scenario]
        app.launch()
        return app
    }

    private func waitFor(_ element: XCUIElement, _ format: String, _ value: String, timeout: TimeInterval = 15) {
        let predicate = NSPredicate(format: format, value)
        expectation(for: predicate, evaluatedWith: element)
        waitForExpectations(timeout: timeout)
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    func testAnAsleepMacShowsTheSublineAndKeepsTheInboxAsStale() {
        let app = launch("asleep")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label ==[c] %@", "Needs you \u{b7} 2")).firstMatch.waitForExistence(timeout: 10))
        // The drop shows after 2 s, in the pill under the greeting. There is no banner.
        let pill = app.staticTexts["connection.state"]
        waitFor(pill, "label BEGINSWITH %@", "Offline \u{b7} updated")
        XCTAssertFalse(app.descendants(matching: .any)["connection.banner"].exists)
        // What was read stays.
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label ==[c] %@", "Needs you \u{b7} 2")).firstMatch.exists)
        // The Mac tab says why.
        app.tabBars.buttons["Mac"].tap()
        let why = app.staticTexts["mac.why"]
        XCTAssertTrue(why.waitForExistence(timeout: 5))
        XCTAssertTrue(why.label.contains("Can't reach your Mac"))
        XCTAssertTrue(why.label.contains("Your Mac is asleep or offline. Answers will be sent when it is back."))
    }

    func testALostLinkNeverMovesTheChat() {
        let app = XCUIApplication()
        // The capsule stays 12 s, so a slow test still sees it; the app's own wait is 3 s.
        app.launchArguments += ["-uiTestFakePairing", "-uiTestScenario", "asleep", "-uiTestCapsuleSeconds", "12"]
        app.launch()
        app.tabBars.buttons["Chats"].tap()
        let row = app.buttons["chats.row.s2"]
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        let message = app.staticTexts["session.msg.u1"]
        XCTAssertTrue(message.waitForExistence(timeout: 10))
        let top = message.frame.minY
        // The Mac goes away 1.5 s after launch; the line and the capsule come 2 s later.
        let header = app.descendants(matching: .any)["session.header"]
        let capsule = app.staticTexts["Reconnecting to your Mac"]
        XCTAssertTrue(capsule.waitForExistence(timeout: 15))
        XCTAssertEqual(message.frame.minY, top, accuracy: 0.5, "with the capsule up")
        XCTAssertTrue(header.label.contains("Offline \u{b7} updated"), header.label)
        attach(app, "disconnected")
        // The capsule fades after 3 s; the line stays; nothing moved.
        expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: capsule)
        waitForExpectations(timeout: 20)
        XCTAssertEqual(message.frame.minY, top, accuracy: 0.5, "after the capsule")
        XCTAssertTrue(header.label.contains("Offline"))
    }

    /// `-uiTestScenario stored`: no link from the start, a saved copy of the lists, and one chat kept on the phone.
    func testStartingOfflineShowsTheSavedListHomeAndAChat() {
        let app = launch("stored")
        // Home draws from the saved copy: the approval that waited, and the line says how old it is.
        XCTAssertTrue(app.descendants(matching: .any)["deck.top"].firstMatch.waitForExistence(timeout: 10))
        waitFor(app.staticTexts["connection.state"], "label BEGINSWITH %@", "Offline \u{b7} updated")
        attach(app, "home offline")

        app.tabBars.buttons["Chats"].tap()
        let kept = app.buttons["chats.row.s2"]
        let unsaved = app.buttons["chats.row.s9"]
        XCTAssertTrue(kept.waitForExistence(timeout: 10))
        XCTAssertTrue(unsaved.exists)
        XCTAssertFalse(kept.label.contains("Not saved on this iPhone"), kept.label)
        XCTAssertTrue(unsaved.label.contains("Not saved on this iPhone"), unsaved.label)
        waitFor(app.staticTexts["link.subline"], "label BEGINSWITH %@", "Offline \u{b7} updated")
        attach(app, "chats offline")

        // New task stays on screen and says why nothing opens.
        app.buttons["chats.new"].tap()
        XCTAssertTrue(app.staticTexts["Your Mac is offline"].waitForExistence(timeout: 5))

        // The saved chat reads without the Mac.
        kept.tap()
        XCTAssertTrue(app.staticTexts["session.msg.u1"].waitForExistence(timeout: 10))
        attach(app, "saved chat offline")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // One that is not saved says so.
        XCTAssertTrue(unsaved.waitForExistence(timeout: 5))
        unsaved.tap()
        XCTAssertTrue(app.descendants(matching: .any)["session.notSaved"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Not saved on this iPhone"].exists)
    }

    func testNoNetworkIsOfflineToo() {
        let app = launch("offline")
        waitFor(app.staticTexts["connection.state"], "label BEGINSWITH %@", "Offline \u{b7} updated")
        app.tabBars.buttons["Mac"].tap()
        let why = app.staticTexts["mac.why"]
        XCTAssertTrue(why.waitForExistence(timeout: 5))
        XCTAssertTrue(why.label.contains("No network"))
        attach(app, "offline")
    }

    func testAnAnswerGivenWhileAwayWaitsToBeSent() {
        let app = launch("asleep")
        waitFor(app.staticTexts["connection.state"], "label BEGINSWITH %@", "Offline \u{b7} updated")
        let row = app.descendants(matching: .any)["deck.top"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.tap()
        XCTAssertTrue(app.buttons["approval.deny"].waitForExistence(timeout: 10))
        app.buttons["approval.deny"].tap()
        XCTAssertTrue(app.staticTexts["approval.closing"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["approval.closing"].label, "Waiting to send")
        // The sheet closes on its own and the row says what is waiting.
        let waiting = app.descendants(matching: .any)["deck.top"].firstMatch
        XCTAssertTrue(waiting.waitForExistence(timeout: 10))
        XCTAssertTrue(waiting.label.contains("Waiting to send"))
        app.tabBars.buttons["Mac"].tap()
        XCTAssertTrue(app.staticTexts["mac.why"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["mac.why"].label.contains("1 answer waits."))
    }
}
