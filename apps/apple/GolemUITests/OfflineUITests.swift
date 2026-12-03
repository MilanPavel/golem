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

    func testAnAsleepMacShowsTheBannerAndKeepsTheInboxAsStale() {
        let app = launch("asleep")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label ==[c] %@", "Needs you \u{b7} 2")).firstMatch.waitForExistence(timeout: 10))
        let banner = app.descendants(matching: .any)["connection.banner"]
        XCTAssertTrue(banner.waitForExistence(timeout: 10))
        XCTAssertTrue(banner.label.contains("Can't reach your Mac"))
        XCTAssertTrue(banner.label.contains("Your Mac is asleep or offline. Answers will be sent when it is back."))
        // What was read stays, marked as last known.
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label ==[c] %@", "Needs you \u{b7} 2")).firstMatch.exists)
        let stale = app.staticTexts["inbox.stale"]
        XCTAssertTrue(stale.waitForExistence(timeout: 5))
        XCTAssertTrue(stale.label.contains("Updated"))
    }

    func testTheBannerDoesNotCoverTheTitleBar() {
        let app = launch("asleep")
        let banner = app.descendants(matching: .any)["connection.banner"]
        XCTAssertTrue(banner.waitForExistence(timeout: 10))
        // Home has no navigation bar: its first line is the date, and the Mac pill comes after it.
        let pill = app.staticTexts["connection.state"]
        XCTAssertTrue(pill.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(pill.frame.minY, banner.frame.maxY - 1, "Home")

        // Inside a chat too, where the title and the back button are.
        app.tabBars.buttons["Chats"].tap()
        let row = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'chats.row.'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.tap()
        let back = app.navigationBars.buttons.firstMatch
        XCTAssertTrue(back.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(back.frame.minY, banner.frame.maxY - 1, "Chat")
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.lifetime = .keepAlways
        add(shot)
    }

    func testNoNetworkHasItsOwnBanner() {
        let app = launch("offline")
        let banner = app.descendants(matching: .any)["connection.banner"]
        XCTAssertTrue(banner.waitForExistence(timeout: 10))
        XCTAssertTrue(banner.label.contains("No network"))
        XCTAssertEqual(app.staticTexts["connection.state"].label, "No network")
    }

    func testAnAnswerGivenWhileAwayWaitsToBeSent() {
        let app = launch("asleep")
        XCTAssertTrue(app.descendants(matching: .any)["connection.banner"].waitForExistence(timeout: 10))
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
        XCTAssertTrue(app.descendants(matching: .any)["connection.banner"].label.contains("1 answer waits."))
    }
}
