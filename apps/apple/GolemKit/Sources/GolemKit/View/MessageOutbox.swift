import Foundation
import Observation

// Messages typed while the Mac cannot be reached. They wait in the local store and go out, in order, when the
// link is back. Approvals never come here: an answer from the phone must be fresh (see `PendingAnswers`).
//
// `message.send` has no idempotency key, so the outbox never sends a message twice on its own:
// - a message is removed only when the Mac answers the send;
// - it is marked `sending` on disk before the call, so a crash or a drop mid-send leaves it `failed`
//   ("Not sent", with Retry and Delete) instead of `pending`, and the person decides;
// - a message that never left the phone (the link was already down) goes back to `pending`.

/// The words the screens use for the outbox.
public enum OutboxWords {
    /// The line under a message that waits.
    public static let saved = "Saved \u{2014} sends when your Mac is back"
    public static let sending = "Sending\u{2026}"
    public static let notSent = "Not sent"
    /// Why a message that was on its way is not sent again by itself.
    public static let interrupted = "The link dropped while it was sending. Check the chat before you retry."
    /// What a tap on an approval says while the Mac is offline.
    public static let approvalNeedsMac = "Your Mac must be online to answer an approval"
}

@MainActor @Observable
public final class MessageOutbox {
    /// Every message waiting, sending or failed, oldest first.
    public private(set) var messages: [OutgoingMessage] = []
    /// Whether the link is up, as the app model last said.
    public private(set) var isOnline = false

    @ObservationIgnored private let store: EventStore?
    @ObservationIgnored private let channel: any SessionChannel
    @ObservationIgnored private var draining = false
    @ObservationIgnored private var drainAgain = false

    public init(store: EventStore?, channel: any SessionChannel) {
        self.store = store
        self.channel = channel
    }

    /// Reads the outbox from the store. A message that was on its way when the app stopped becomes `failed`.
    public func load() async {
        guard let store else { return }
        await store.outboxInterrupt(error: OutboxWords.interrupted)
        let saved = await store.outbox()
        // Anything queued while the read was in flight stays after what was saved.
        let known = Set(saved.map(\.id))
        messages = saved + messages.filter { !known.contains($0.id) }
        if isOnline { await drain() }
    }

    /// The messages of one chat, oldest first.
    public func messages(for sessionID: String) -> [OutgoingMessage] {
        messages.filter { $0.sessionID == sessionID }
    }

    /// Saves a message to send when the Mac is back.
    @discardableResult
    public func enqueue(sessionID: String, text: String) async -> OutgoingMessage {
        let message = OutgoingMessage(sessionID: sessionID, text: text)
        messages.append(message)
        await store?.outboxAdd(message)
        if isOnline { await drain() }
        return message
    }

    /// The link went up or down. Up sends what waits.
    public func linkChanged(up: Bool) async {
        isOnline = up
        if up { await drain() }
    }

    /// Sends a failed message once more, as the person asked.
    public func retry(id: String) async {
        guard let index = messages.firstIndex(where: { $0.id == id }), messages[index].state == .failed else { return }
        await set(id, .pending)
        await drain()
    }

    /// Forgets a message the person does not want sent.
    public func delete(id: String) async {
        messages.removeAll { $0.id == id }
        await store?.outboxRemove(id: id)
        if isOnline { await drain() }
    }

    /// Sends each message that waits, oldest first, one at a time. A failed message holds back the later ones of
    /// its chat, so a chat never gets its messages out of order.
    public func drain() async {
        guard isOnline else { return }
        if draining {
            drainAgain = true
            return
        }
        draining = true
        defer { draining = false }
        repeat {
            drainAgain = false
            while isOnline, let next = nextReady() {
                await set(next.id, .sending)
                do {
                    try await channel.send(sessionId: next.sessionID, text: next.text)
                    messages.removeAll { $0.id == next.id }
                    await store?.outboxRemove(id: next.id)
                } catch let failure as SessionFailure where failure.isNotSent {
                    // It never left the phone: it waits for the next time the link is up.
                    await set(next.id, .pending)
                    break
                } catch let failure as SessionFailure {
                    await set(next.id, .failed, failure.isUnreachable ? OutboxWords.interrupted : failure.message)
                } catch {
                    await set(next.id, .failed, OutboxWords.interrupted)
                }
            }
        } while drainAgain && isOnline
    }

    private func nextReady() -> OutgoingMessage? {
        var held = Set<String>()
        for message in messages {
            switch message.state {
            case .pending:
                if !held.contains(message.sessionID) { return message }
            case .failed, .sending:
                held.insert(message.sessionID)
            }
        }
        return nil
    }

    private func set(_ id: String, _ state: OutgoingState, _ error: String? = nil) async {
        if let index = messages.firstIndex(where: { $0.id == id }) {
            messages[index].state = state
            messages[index].error = error
        }
        await store?.outboxSet(id: id, state: state, error: error)
    }
}
