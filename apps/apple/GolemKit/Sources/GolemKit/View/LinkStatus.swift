import Foundation
import Observation

/// How the link to the Mac reads on screen: nothing while it is fine or only briefly down, then the subline's
/// state, then a short "Connected". The screens only show it; nothing here moves a layout.
@MainActor @Observable
public final class LinkStatus {
    /// What the link is doing now, as the app model sees it.
    public enum Link: Equatable, Sendable {
        case up
        case reconnecting
        case offline
    }

    /// What the subline says.
    public enum Display: Equatable, Sendable {
        case none
        case reconnecting
        case offline(asOf: Date)
        case restored
    }

    /// A line for VoiceOver. `id` changes with every line, so an observer sees each one once.
    public struct Announcement: Equatable, Sendable {
        public var id: Int
        public var text: String
    }

    public static let defaultDelay: Duration = .seconds(2)
    public static let capsuleTime: Duration = .seconds(3)
    public static let restoredTime: Duration = .seconds(2)

    public private(set) var display: Display = .none
    /// The floating capsule: shown 3 s after a drop is shown, or after an action that needs the Mac.
    public private(set) var capsuleVisible = false
    public private(set) var announcement: Announcement?
    /// Why the capsule is up: the link just dropped, or the person tried something that needs the Mac.
    public private(set) var capsuleReason: CapsuleReason = .drop

    public enum CapsuleReason: Equatable, Sendable {
        case drop, action
    }

    @ObservationIgnored private let delay: Duration
    @ObservationIgnored private let capsuleTime: Duration
    @ObservationIgnored private let restoredTime: Duration
    @ObservationIgnored private let now: @Sendable () -> Date
    @ObservationIgnored private var link: Link = .up
    @ObservationIgnored private var lastUp: Date?
    /// Whether the link was up before the drop now in progress, so `lastUp` is the time it went.
    @ObservationIgnored private var wasUp = false
    @ObservationIgnored private var showTask: Task<Void, Never>?
    @ObservationIgnored private var capsuleTask: Task<Void, Never>?
    @ObservationIgnored private var restoredTask: Task<Void, Never>?
    @ObservationIgnored private var announced = 0

    public init(
        delay: Duration = LinkStatus.defaultDelay, capsuleTime: Duration = LinkStatus.capsuleTime,
        restoredTime: Duration = LinkStatus.restoredTime, now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.delay = delay
        self.capsuleTime = capsuleTime
        self.restoredTime = restoredTime
        self.now = now
    }

    /// Whether the line (and the Mac tab's dot) shows a drop.
    public var isDown: Bool {
        switch display {
        case .reconnecting, .offline: true
        case .none, .restored: false
        }
    }

    /// The link changed. A drop shows nothing until it has lasted `delay`.
    public func update(_ next: Link) {
        link = next
        if next != .up, wasUp {
            // The last time the Mac was there is the moment it went.
            wasUp = false
            lastUp = now()
        }
        if next == .up {
            wasUp = true
            lastUp = now()
            showTask?.cancel()
            showTask = nil
            if isDown { restore() }
            return
        }
        if isDown {
            display = shown(next)
            return
        }
        guard showTask == nil else { return }
        restoredTask?.cancel()
        let delay = delay
        showTask = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            self?.show()
        }
    }

    /// The user tried something that needs the Mac. The capsule shows again while the link is down.
    public func noteActionNeedsMac() {
        guard isDown else { return }
        showCapsule(.action)
    }

    /// The words of the capsule. A tapped action says why it cannot go on; a drop says the link is being retried.
    public var capsuleText: String {
        if capsuleReason == .action, case .offline = display { return "Your Mac is offline" }
        return "Reconnecting to your Mac"
    }

    /// Sets when the Mac was last seen, for a launch that starts without a link: the time the phone's saved
    /// copy was taken. A time seen live this run is never replaced.
    public func seedLastUp(_ date: Date?) {
        guard lastUp == nil, let date else { return }
        lastUp = date
        if case .offline = display { display = .offline(asOf: date) }
    }

    private func shown(_ link: Link) -> Display {
        link == .offline ? .offline(asOf: lastUp ?? now()) : .reconnecting
    }

    private func show() {
        showTask = nil
        guard link != .up else { return }
        display = shown(link)
        announce("Connection to your Mac lost")
        showCapsule(.drop)
    }

    private func restore() {
        display = .restored
        capsuleTask?.cancel()
        capsuleVisible = false
        announce("Connected to your Mac again")
        let time = restoredTime
        restoredTask?.cancel()
        restoredTask = Task { [weak self] in
            try? await Task.sleep(for: time)
            guard !Task.isCancelled else { return }
            self?.display = .none
        }
    }

    private func showCapsule(_ reason: CapsuleReason) {
        capsuleReason = reason
        capsuleVisible = true
        capsuleTask?.cancel()
        let time = capsuleTime
        capsuleTask = Task { [weak self] in
            try? await Task.sleep(for: time)
            guard !Task.isCancelled else { return }
            self?.capsuleVisible = false
        }
    }

    private func announce(_ text: String) {
        announced += 1
        announcement = Announcement(id: announced, text: text)
    }
}
