import Foundation

// Today's routine and workflow runs as a timeline: where each run sits on a 24 h line, how many
// went well, and one row per routine or workflow. The day is the device's local calendar day; runs
// from earlier days are left out, and so are detached asks (they are not automations).

/// One run on the 24 h axis.
public struct DayDot: Sendable, Equatable, Identifiable {
    public var run: RunLike
    /// Where the run started on the day: 0 is midnight, 1 the next midnight.
    public var position: Double
    public var id: String { run.sessionId }
}

/// How the day went, for the line under the axis.
public struct DayCounts: Sendable, Equatable {
    public var ok = 0
    public var failed = 0
    public var running = 0

    public init(ok: Int = 0, failed: Int = 0, running: Int = 0) {
        self.ok = ok
        self.failed = failed
        self.running = running
    }
}

/// A routine or workflow with the runs it had today, newest first.
public struct AutomationRow: Sendable, Equatable, Identifiable {
    public var name: String
    public var isWorkflow: Bool
    public var runs: [RunLike]
    public var id: String { (isWorkflow ? "workflow:" : "routine:") + name }
    /// The newest run: the row's result and the chat a tap opens.
    public var last: RunLike { runs[0] }
}

public func isAutomationRun(_ run: RunLike) -> Bool {
    run.kind == "workflow" || (run.kind != "ask" && run.routine != nil)
}

private func isOpen(_ status: RunStatus) -> Bool {
    status == .running || status == .queued || status == .waiting
}

/// Where a start falls on the local day of `now`, from 0 to 1, or nil when it is another day.
public func dayPosition(of start: Double, now: Double, calendar: Calendar = .current) -> Double? {
    let begin = calendar.startOfDay(for: Date(timeIntervalSince1970: now / 1000))
    guard let end = calendar.date(byAdding: .day, value: 1, to: begin) else { return nil }
    let from = begin.timeIntervalSince1970 * 1000, to = end.timeIntervalSince1970 * 1000
    guard start >= from, start < to else { return nil }
    return (start - from) / (to - from)
}

/// Today's automation runs in the order they started (equal starts keep their order).
public func dayDots(_ runs: [RunLike], now: Double, calendar: Calendar = .current) -> [DayDot] {
    let dots: [DayDot] = runs.filter(isAutomationRun).compactMap { run in
        guard let start = run.startedAt.flatMap(parseTime), let at = dayPosition(of: start, now: now, calendar: calendar)
        else { return nil }
        return DayDot(run: run, position: at)
    }
    return dots.enumerated().sorted { left, right in
        left.element.position == right.element.position
            ? left.offset < right.offset : left.element.position < right.element.position
    }.map(\.element)
}

/// Finished well, failed, and still going. Skipped and stopped runs are in none of them.
public func dayCounts(_ dots: [DayDot]) -> DayCounts {
    var counts = DayCounts()
    for dot in dots {
        switch dot.run.status {
        case .succeeded: counts.ok += 1
        case .failed: counts.failed += 1
        default: if isOpen(dot.run.status) { counts.running += 1 }
        }
    }
    return counts
}

/// `4 ok · 1 failed · 1 running`, leaving out what is zero; empty for a day with none of them.
public func dayCountsWords(_ counts: DayCounts) -> String {
    [(counts.ok, "ok"), (counts.failed, "failed"), (counts.running, "running")]
        .filter { $0.0 > 0 }.map { "\($0.0) \($0.1)" }.joined(separator: " \u{b7} ")
}

/// One row per routine or workflow seen today, the one that ran last first.
public func automationRows(_ dots: [DayDot]) -> [AutomationRow] {
    var rows: [AutomationRow] = []
    for dot in dots.reversed() {
        let workflow = dot.run.kind == "workflow"
        let name = runName(dot.run)
        if let index = rows.firstIndex(where: { $0.name == name && $0.isWorkflow == workflow }) {
            rows[index].runs.append(dot.run)
        } else {
            rows.append(AutomationRow(name: name, isWorkflow: workflow, runs: [dot.run]))
        }
    }
    return rows
}
