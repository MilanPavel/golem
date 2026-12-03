import XCTest

/// The Mac tab against the fake Mac (`-uiTestScenario`): no relay, no network.
final class MacTabUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(_ scenario: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-uiTestFakePairing", "-uiTestScenario", scenario]
        app.launch()
        return app
    }

    func testFourTabsInOrder() {
        let app = launch("empty")
        XCTAssertTrue(app.tabBars.buttons["Home"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.tabBars.buttons.allElementsBoundByIndex.map(\.label), ["Home", "Chats", "Automations", "Mac"])
    }

    func testAnAwakeMacShowsItsStateVersionAndModel() {
        let app = launch("empty")
        app.tabBars.buttons["Mac"].tap()
        let state = app.staticTexts["mac.state"]
        XCTAssertTrue(state.waitForExistence(timeout: 10))
        XCTAssertTrue(state.label.contains("Awake"))
        XCTAssertTrue(state.label.contains("answered"))
        XCTAssertTrue(app.staticTexts["mac.detail"].label.contains("golem 0.24.0"))
        XCTAssertTrue(app.staticTexts["mac.detail"].label.contains("relay.example.com"))
        XCTAssertEqual(app.staticTexts["mac.model"].label, "Sonnet 5.5")
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.lifetime = .keepAlways
        add(shot)
    }

    func testAnAsleepMacSaysSoWithTheLastTime() {
        let app = launch("asleep")
        app.tabBars.buttons["Mac"].tap()
        let state = app.staticTexts["mac.state"]
        XCTAssertTrue(state.waitForExistence(timeout: 10))
        let asleep = NSPredicate(format: "label CONTAINS 'Asleep or unreachable'")
        let wait = XCTNSPredicateExpectation(predicate: asleep, object: state)
        XCTAssertEqual(XCTWaiter().wait(for: [wait], timeout: 10), .completed)
        XCTAssertTrue(state.label.contains("last answered"))
    }

    func testUnpairAsksThenShowsThePairingScreen() {
        let app = launch("empty")
        app.tabBars.buttons["Mac"].tap()
        let unpair = app.buttons["mac.unpair"]
        XCTAssertTrue(unpair.waitForExistence(timeout: 10))
        unpair.tap()
        let confirm = app.buttons.matching(NSPredicate(format: "label == 'Unpair'")).firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["This iPhone forgets Studio Mac. To remove it on the Mac too, open Settings \u{203A} Devices there."].exists)
        confirm.tap()
        XCTAssertTrue(app.buttons["pair.paste"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.tabBars.buttons["Mac"].exists)
    }
}
