import XCTest

/// The splash at launch (`-uiTestSplash`; the other UI tests run without it).
final class SplashUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-uiTestFakePairing", "-uiTestSplash", "-uiTestScenario", "empty"]
        app.launch()
        return app
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    func testTheSplashShowsAtLaunchAndIsGoneOnceTheInboxShows() {
        let app = launch()
        let splash = app.descendants(matching: .any)["splash"]
        XCTAssertTrue(splash.waitForExistence(timeout: 5))
        sleep(2)
        attach(app, "splash-waking")
        sleep(1)
        attach(app, "splash-connected")
        XCTAssertTrue(app.descendants(matching: .any)["inbox.empty"].firstMatch.waitForExistence(timeout: 10))
        XCTAssertFalse(splash.exists)
        XCTAssertTrue(app.tabBars.buttons["Home"].isHittable)
    }

    func testATapSkipsTheSplash() {
        let app = launch()
        let splash = app.descendants(matching: .any)["splash"]
        XCTAssertTrue(splash.waitForExistence(timeout: 5))
        splash.tap()
        let gone = NSPredicate(format: "exists == false")
        expectation(for: gone, evaluatedWith: splash)
        waitForExpectations(timeout: 1.5)
        XCTAssertTrue(app.tabBars.buttons["Home"].isHittable)
    }
}
