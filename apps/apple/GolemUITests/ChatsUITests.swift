import XCTest

/// The Chats tab against the fake Mac's `folders` scenario: five chats in three folders.
final class ChatsUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-uiTestFakePairing", "-uiTestScenario", "folders"]
        app.launch()
        XCTAssertTrue(app.tabBars.buttons["Chats"].waitForExistence(timeout: 10))
        app.tabBars.buttons["Chats"].tap()
        XCTAssertTrue(app.buttons["chats.row.f1"].waitForExistence(timeout: 10))
        return app
    }

    private func row(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.buttons["chats.row.\(id)"] }

    func testSectionsFollowTheFoldersAndRowsAreSortedByStatus() {
        let app = launch()
        for name in ["golem", "golem-docs", "notes"] {
            XCTAssertTrue(app.otherElements["chats.section.\(name)"].exists || app.staticTexts["chats.section.\(name)"].exists, name)
        }
        // golem: Running (f2) comes before Idle (f1).
        XCTAssertLessThan(row(app, "f2").frame.minY, row(app, "f1").frame.minY)
        XCTAssertTrue(row(app, "f4").label.contains("Needs you"))
        XCTAssertTrue(row(app, "f2").label.contains("Running"))
        XCTAssertTrue(row(app, "f5").label.contains("Idle"))
    }

    func testChipsFilter() {
        let app = launch()
        app.buttons["chats.chip.needs"].tap()
        XCTAssertTrue(row(app, "f4").exists)
        XCTAssertFalse(row(app, "f1").exists)
        XCTAssertFalse(row(app, "f2").exists)

        app.buttons["chats.chip.running"].tap()
        XCTAssertTrue(row(app, "f2").waitForExistence(timeout: 5))
        XCTAssertFalse(row(app, "f4").exists)

        app.buttons["chats.chip.folder.notes"].tap()
        XCTAssertTrue(row(app, "f5").waitForExistence(timeout: 5))
        XCTAssertFalse(row(app, "f2").exists)
        XCTAssertFalse(row(app, "f3").exists)

        app.buttons["chats.chip.all"].tap()
        XCTAssertTrue(row(app, "f1").waitForExistence(timeout: 5))
        XCTAssertTrue(row(app, "f5").exists)
    }

    func testSearchFiltersTitles() {
        let app = launch()
        let search = app.textFields["chats.search"]
        search.tap()
        search.typeText("httpx")
        XCTAssertTrue(row(app, "f2").exists)
        XCTAssertFalse(row(app, "f1").exists)
        XCTAssertFalse(row(app, "f5").exists)
    }

    func testRenameCallsSessionRename() {
        let app = launch()
        row(app, "f5").swipeLeft()
        app.buttons["Rename"].tap()
        let field = app.textFields["chats.rename.field"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.typeText(" today")
        app.buttons["chats.rename.save"].tap()
        XCTAssertTrue(row(app, "f5").waitForExistence(timeout: 5))
        let renamed = NSPredicate(format: "label CONTAINS 'Plan the week today'")
        expectation(for: renamed, evaluatedWith: row(app, "f5"))
        waitForExpectations(timeout: 5)
            }

    func testArchiveCallsSessionClose() {
        let app = launch()
        row(app, "f5").swipeLeft()
        app.buttons["Archive"].tap()
        let gone = NSPredicate(format: "exists == false")
        expectation(for: gone, evaluatedWith: row(app, "f5"))
        waitForExpectations(timeout: 5)
        XCTAssertTrue(row(app, "f1").exists, "the other chats stay")
    }
}
