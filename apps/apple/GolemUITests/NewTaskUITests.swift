import XCTest

/// The new-task sheet: tiles from the fixtures, Start with a folder and a model, and the fake mic.
final class NewTaskUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(_ scenario: String, hears sentence: String? = nil) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-uiTestFakePairing", "-uiTestScenario", scenario]
        if let sentence { app.launchArguments += ["-uiTestSpeech", sentence] }
        app.launch()
        return app
    }

    private func openSheet(_ app: XCUIApplication) {
        XCTAssertTrue(app.tabBars.buttons["Chats"].waitForExistence(timeout: 10))
        app.tabBars.buttons["Chats"].tap()
        let new = app.buttons["chats.new"]
        XCTAssertTrue(new.waitForExistence(timeout: 10))
        new.tap()
        XCTAssertTrue(app.navigationBars["New task"].waitForExistence(timeout: 5))
    }

    private func tile(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.buttons[id] }

    func testTilesComeFromTheFixtures() {
        let app = launch("folders")
        openSheet(app)
        for name in ["golem", "golem-docs", "notes", "other"] {
            XCTAssertTrue(tile(app, "newtask.folder.\(name)").waitForExistence(timeout: 5), name)
        }
        XCTAssertTrue(tile(app, "newtask.folder.golem").isSelected, "the newest folder is picked first")
        XCTAssertTrue(tile(app, "newtask.model.anthropic/sonnet-5.5").waitForExistence(timeout: 5))
        XCTAssertTrue(tile(app, "newtask.model.anthropic/sonnet-5.5").isSelected, "the default model is picked first")
        XCTAssertTrue(tile(app, "newtask.model.ollama/qwen3.8").exists)
        XCTAssertFalse(app.buttons["newtask.start"].isEnabled, "nothing typed yet")
    }

    func testStartMakesTheSessionWithTheChosenFolderAndModel() {
        let app = launch("folders")
        openSheet(app)
        tile(app, "newtask.folder.notes").tap()
        XCTAssertTrue(tile(app, "newtask.folder.notes").isSelected)
        XCTAssertFalse(tile(app, "newtask.folder.golem").isSelected)
        let qwen = tile(app, "newtask.model.ollama/qwen3.8")
        XCTAssertTrue(qwen.waitForExistence(timeout: 5))
        qwen.tap()
        XCTAssertTrue(qwen.isSelected)
        let text = app.textFields["newtask.text"]
        text.tap()
        text.typeText("Plan the week")
        app.buttons["newtask.start"].tap()
        let reply = app.staticTexts["Got it: Plan the week (in /Users/me/notes with ollama/qwen3.8)"]
        XCTAssertTrue(reply.waitForExistence(timeout: 10))
    }

    func testTheMicFillsTheAskFieldAndPicksTheFolder() {
        let sentence = "Check the notes for next week"
        let app = launch("folders", hears: sentence)
        openSheet(app)
        app.buttons["newtask.mic"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["voice.orb"].waitForExistence(timeout: 5))
        let words = app.staticTexts["voice.words"]
        XCTAssertTrue(words.waitForExistence(timeout: 5))
        let heard = NSPredicate(format: "label == %@", sentence)
        expectation(for: heard, evaluatedWith: words)
        waitForExpectations(timeout: 10)
        app.buttons["voice.done"].tap()
        let ask = app.textFields["newtask.text"]
        XCTAssertTrue(ask.waitForExistence(timeout: 5))
        XCTAssertEqual(ask.value as? String, sentence)
        XCTAssertTrue(tile(app, "newtask.folder.notes").isSelected)
        XCTAssertEqual(app.staticTexts["newtask.pickedFrom"].label, "picked from \"notes\"")
        XCTAssertTrue(app.buttons["newtask.start"].isEnabled)
    }

    func testCancelOnTheVoiceSheetLeavesTheAskFieldEmpty() {
        let app = launch("folders", hears: "Check the notes for next week")
        openSheet(app)
        app.buttons["newtask.mic"].tap()
        XCTAssertTrue(app.buttons["voice.cancel"].waitForExistence(timeout: 5))
        app.buttons["voice.cancel"].tap()
        XCTAssertTrue(app.textFields["newtask.text"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["newtask.start"].isEnabled)
        XCTAssertFalse(app.staticTexts["newtask.pickedFrom"].exists)
    }
}
