import Foundation
import Testing
@testable import GolemKit

@MainActor
struct LinkStatusTests {
    private func status(delay: Duration = .milliseconds(150)) -> LinkStatus {
        LinkStatus(delay: delay, capsuleTime: .milliseconds(150), restoredTime: .milliseconds(150))
    }

    @Test func theDefaultWaitIsTwoSeconds() {
        #expect(LinkStatus.defaultDelay == .seconds(2))
    }

    @Test func aDropShowsNothingUntilTheDelayHasPassed() async throws {
        let status = status()
        status.update(.reconnecting)
        #expect(status.display == .none)
        #expect(!status.capsuleVisible)
        try await Task.sleep(for: .milliseconds(60))
        #expect(status.display == .none)
        try await Task.sleep(for: .milliseconds(200))
        #expect(status.display == .reconnecting)
        #expect(status.capsuleVisible)
        #expect(status.announcement?.text == "Connection to your Mac lost")
    }

    @Test func aShorterDropShowsAndSaysNothing() async throws {
        let status = status()
        status.update(.offline)
        try await Task.sleep(for: .milliseconds(60))
        status.update(.up)
        try await Task.sleep(for: .milliseconds(250))
        #expect(status.display == .none)
        #expect(status.announcement == nil)
    }

    @Test func theCapsuleFadesAndTheLineStays() async throws {
        let status = status()
        status.update(.offline)
        try await Task.sleep(for: .milliseconds(220))
        #expect(status.capsuleVisible)
        try await Task.sleep(for: .milliseconds(220))
        #expect(!status.capsuleVisible)
        #expect(status.isDown)
    }

    @Test func anActionBringsTheCapsuleBackOnlyWhileDown() async throws {
        let status = status()
        status.noteActionNeedsMac()
        #expect(!status.capsuleVisible)
        status.update(.offline)
        try await Task.sleep(for: .milliseconds(450))
        #expect(!status.capsuleVisible)
        status.noteActionNeedsMac()
        #expect(status.capsuleVisible)
    }

    @Test func comingBackSaysConnectedOnceThenClears() async throws {
        let status = status()
        status.update(.reconnecting)
        try await Task.sleep(for: .milliseconds(220))
        status.update(.up)
        #expect(status.display == .restored)
        #expect(!status.capsuleVisible)
        #expect(status.announcement?.text == "Connected to your Mac again")
        #expect(status.announcement?.id == 2)
        status.update(.up)
        #expect(status.announcement?.id == 2)
        try await Task.sleep(for: .milliseconds(250))
        #expect(status.display == .none)
    }

    @Test func offlineKeepsTheTimeTheLinkWasLastUp() async throws {
        let moment = Date(timeIntervalSince1970: 1_000)
        let status = LinkStatus(delay: .milliseconds(50), now: { moment })
        status.update(.up)
        status.update(.offline)
        try await Task.sleep(for: .milliseconds(150))
        #expect(status.display == .offline(asOf: moment))
    }
}
