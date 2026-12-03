import Foundation
import Testing

@testable import GolemKit

@Suite struct DayTimelineTests {
    private var utc: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }
    private var plus2: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 7200)!
        return calendar
    }
    private let now = parseTime("2026-12-03T12:00:00Z")!

    private func run(
        _ id: String, _ name: String?, _ start: String?, _ status: RunStatus, kind: String = "routine"
    ) -> RunLike {
        RunLike(sessionId: id, kind: kind, routine: name, status: status, startedAt: start)
    }

    @Test func noonIsHalfWayAndMidnightIsZero() {
        #expect(dayPosition(of: parseTime("2026-12-03T12:00:00Z")!, now: now, calendar: utc) == 0.5)
        #expect(dayPosition(of: parseTime("2026-12-03T00:00:00Z")!, now: now, calendar: utc) == 0)
        #expect(dayPosition(of: parseTime("2026-12-03T06:00:00Z")!, now: now, calendar: utc) == 0.25)
    }

    @Test func otherDaysAreLeftOut() {
        #expect(dayPosition(of: parseTime("2026-12-02T23:59:59Z")!, now: now, calendar: utc) == nil)
        #expect(dayPosition(of: parseTime("2026-12-04T00:00:00Z")!, now: now, calendar: utc) == nil)
    }

    @Test func theLocalDayDecidesNotUTC() {
        // 23:00Z on the 2nd is 01:00 on the 3rd at +02:00.
        let start = parseTime("2026-12-02T23:00:00Z")!
        #expect(dayPosition(of: start, now: now, calendar: utc) == nil)
        #expect(dayPosition(of: start, now: now, calendar: plus2) == 1.0 / 24)
    }

    @Test func dotsComeInStartOrderAndSkipAsksAndOldRuns() {
        let runs = [
            run("late", "a", "2026-12-03T10:00:00Z", .failed),
            run("early", "b", "2026-12-03T03:00:00Z", .succeeded),
            run("old", "a", "2026-12-02T10:00:00Z", .succeeded),
            run("ask", nil, "2026-12-03T05:00:00Z", .succeeded, kind: "ask"),
            run("flow", "wf", "2026-12-03T07:00:00Z", .running, kind: "workflow"),
            run("nostart", "a", nil, .succeeded),
        ]
        let dots = dayDots(runs, now: now, calendar: utc)
        #expect(dots.map(\.id) == ["early", "flow", "late"])
        #expect(dots.map(\.position) == [0.125, 7.0 / 24, 10.0 / 24])
    }

    @Test func countsAndWords() {
        let runs = [
            run("1", "a", "2026-12-03T01:00:00Z", .succeeded),
            run("2", "a", "2026-12-03T02:00:00Z", .succeeded),
            run("3", "b", "2026-12-03T03:00:00Z", .failed),
            run("4", "b", "2026-12-03T04:00:00Z", .running),
            run("5", "b", "2026-12-03T05:00:00Z", .skipped),
        ]
        let counts = dayCounts(dayDots(runs, now: now, calendar: utc))
        #expect(counts == DayCounts(ok: 2, failed: 1, running: 1))
        #expect(dayCountsWords(counts) == "2 ok \u{b7} 1 failed \u{b7} 1 running")
        #expect(dayCountsWords(DayCounts(ok: 3)) == "3 ok")
        #expect(dayCountsWords(DayCounts()) == "")
    }

    @Test func rowsGroupByNameWithTheLastRunFirst() {
        let runs = [
            run("1", "brief", "2026-12-03T01:00:00Z", .failed),
            run("2", "triage", "2026-12-03T02:00:00Z", .succeeded),
            run("3", "brief", "2026-12-03T03:00:00Z", .succeeded),
            run("4", "brief", "2026-12-03T04:00:00Z", .succeeded, kind: "workflow"),
        ]
        let rows = automationRows(dayDots(runs, now: now, calendar: utc))
        #expect(rows.map(\.id) == ["workflow:brief", "routine:brief", "routine:triage"])
        #expect(rows[1].runs.map(\.sessionId) == ["3", "1"])
        #expect(rows[1].last.sessionId == "3")
    }
}
