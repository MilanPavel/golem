import XCTest

/// The Automations tab against the fake Mac (`-uiTestScenario automations`): no relay, no network.
final class AutomationsUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(_ scenario: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-uiTestFakePairing", "-uiTestScenario", scenario]
        app.launch()
        app.tabBars.buttons["Automations"].tap()
        return app
    }

    private func any(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    func testDotsAreInOrderWithTheRightColors() {
        let app = launch("automations")
        XCTAssertTrue(any(app, "automations.dot.a1").waitForExistence(timeout: 10))
        let expected = [("a1", "ok"), ("a2", "ok"), ("a3", "failed"), ("a4", "ok"), ("a5", "running")]
        var last = -Double.infinity
        for (id, value) in expected {
            let dot = any(app, "automations.dot.\(id)")
            XCTAssertTrue(dot.exists, id)
            XCTAssertEqual(dot.value as? String, value, id)
            XCTAssertGreaterThan(Double(dot.frame.midX), last, id)
            last = Double(dot.frame.midX)
        }
        // Yesterday's run and a detached ask are not on the line.
        XCTAssertFalse(any(app, "automations.dot.a6").exists)
        XCTAssertFalse(any(app, "automations.dot.a7").exists)
        XCTAssertEqual(any(app, "automations.counts").label, "3 ok \u{b7} 1 failed \u{b7} 1 running")
        XCTAssertTrue(app.staticTexts["To change a schedule or a step, open golem on your Mac."].exists)
        XCTAssertFalse(app.buttons["Run"].exists)
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.lifetime = .keepAlways
        add(shot)
    }

    func testOneRowPerRoutineOrWorkflowWithItsLastResult() {
        let app = launch("automations")
        let triage = any(app, "automations.row.sentry-triage")
        XCTAssertTrue(triage.waitForExistence(timeout: 10))
        // The later run of the two is the failed one.
        XCTAssertTrue(triage.label.contains("Sentry token expired."))
        XCTAssertTrue(triage.label.contains("2 runs today"))
        XCTAssertTrue(any(app, "automations.row.morning-brief").label.contains("Six PRs, two failing builds."))
        XCTAssertTrue(any(app, "automations.row.upgrade-dependencies").label.contains("4 steps"))
        XCTAssertTrue(any(app, "automations.row.pr-digest").exists)
        XCTAssertFalse(any(app, "automations.row.dep-report").exists)
        XCTAssertFalse(any(app, "automations.row.golem ask").exists)
    }

    func testARowOpensItsRun() {
        let app = launch("automations")
        let row = any(app, "automations.row.pr-digest")
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        // The running routine's chat, with its banner.
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Routine pr-digest'")).firstMatch
            .waitForExistence(timeout: 10))
    }

    func testAQuietDaySaysSo() {
        let app = launch("empty")
        XCTAssertTrue(any(app, "automations.empty").waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["automations.footnote"].exists)
    }
}
