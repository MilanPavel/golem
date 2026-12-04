import XCTest

/// The four tabs, each selectable, with their labels.
final class TabBarUITests: XCTestCase {
    func testEachTabCanBeSelected() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments += ["-uiTestFakePairing", "-uiTestScenario", "empty"]
        app.launch()
        let bar = app.tabBars.firstMatch
        XCTAssertTrue(bar.buttons["Home"].waitForExistence(timeout: 10))
        for name in ["Chats", "Automations", "Mac", "Home"] {
            bar.buttons[name].tap()
            XCTAssertTrue(bar.buttons[name].isSelected, name)
        }
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.lifetime = .keepAlways
        add(shot)
    }
}
