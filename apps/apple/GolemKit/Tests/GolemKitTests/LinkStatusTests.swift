import Foundation
import Testing
@testable import GolemKit

/// Waits until `condition` holds, for up to five seconds, so a slow runner does not fail a timing test.
@MainActor
func waitUntil(_ condition: @MainActor () -> Bool) async {
    let deadline = Date().addingTimeInterval(5)
    while !condition(), Date() < deadline { try? await Task.sleep(for: .milliseconds(5)) }
}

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
        await waitUntil { status.display == .reconnecting }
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
        await waitUntil { status.capsuleVisible }
        #expect(status.capsuleVisible)
        await waitUntil { !status.capsuleVisible }
        #expect(!status.capsuleVisible)
        #expect(status.isDown)
    }

    @Test func anActionBringsTheCapsuleBackOnlyWhileDown() async throws {
        let status = status()
        status.noteActionNeedsMac()
        #expect(!status.capsuleVisible)
        status.update(.offline)
        await waitUntil { status.isDown }
        await waitUntil { !status.capsuleVisible }
        #expect(!status.capsuleVisible)
        status.noteActionNeedsMac()
        #expect(status.capsuleVisible)
    }

    @Test func comingBackSaysConnectedOnceThenClears() async throws {
        let status = status()
        status.update(.reconnecting)
        await waitUntil { status.isDown }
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
        await waitUntil { status.isDown }
        #expect(status.display == .offline(asOf: moment))
    }
}
