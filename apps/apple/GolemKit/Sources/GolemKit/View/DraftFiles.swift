import Foundation
import Observation

// The pictures and files of a message being written. Each is a tile above the field: it is shrunk (a picture),
// uploaded with progress, and ready with the id the Mac gave it. A failed one says why and can be tried again or
// taken away; the message can be sent without it. Nothing here blocks the person.

/// One tile of the draft.
public struct DraftFile: Identifiable, Equatable, Sendable {
    public enum Phase: Equatable, Sendable {
        case shrinking
        case uploading(Double)
        case ready(fileID: String)
        case failed(String)
    }

    public let id: String
    public var name: String
    public var size: Int
    public var isPicture: Bool
    /// A small JPEG of a picture for the tile.
    public var thumbnail: Data?
    public var phase: Phase

    public var detail: String {
        switch phase {
        case .shrinking: "Getting it ready\u{2026}"
        case .uploading(let value): "Sending \(Int((value * 100).rounded()))%"
        case .ready: ChatFile.sizeText(size)
        case .failed(let reason): reason
        }
    }
}

@MainActor @Observable
public final class DraftFiles {
    /// As many as the web composer holds in one message.
    public static let maxFiles = 10

    public private(set) var files: [DraftFile] = []
    /// A calm line when something could not be added, such as too many files.
    public private(set) var notice: String?

    @ObservationIgnored private let makeUploader: @MainActor () -> FileUploader?
    @ObservationIgnored private var tasks: [String: Task<Void, Never>] = [:]
    /// What a failed file needs to be sent again: its prepared bytes.
    @ObservationIgnored private var bytes: [String: Data] = [:]

    /// `uploader` is asked for each upload, so a link that was made later is used. Nil means no link.
    public init(uploader: @escaping @MainActor () -> FileUploader?) {
        makeUploader = uploader
    }

    /// The ids of the files the Mac holds, in the order they were added.
    public var readyIDs: [String] {
        files.compactMap { if case .ready(let id) = $0.phase { id } else { nil } }
    }

    /// Whether a file is still being got ready or sent.
    public var isBusy: Bool {
        files.contains { if case .ready = $0.phase { false } else if case .failed = $0.phase { false } else { true } }
    }

    public var isEmpty: Bool { files.isEmpty }

    /// Adds a file the person chose. A picture is shrunk first; HEIC becomes JPEG.
    public func add(data: Data, name: String, isPicture: Bool) {
        notice = nil
        guard files.count < Self.maxFiles else {
            notice = "At most \(Self.maxFiles) pictures and files go in one message."
            return
        }
        let id = UUID().uuidString
        let label = name.isEmpty ? (isPicture ? "picture" : "file") : name
        files.append(DraftFile(id: id, name: label, size: data.count, isPicture: isPicture, thumbnail: nil, phase: isPicture ? .shrinking : .uploading(0)))
        if isPicture {
            tasks[id] = Task { [weak self] in
                // Shrinking is work for another thread; the tile shows "Getting it ready" meanwhile.
                let prepared = await Task.detached(priority: .userInitiated) { PicturePrep.prepare(data, name: label) }.value
                guard !Task.isCancelled, let self else { return }
                guard let prepared else {
                    self.update(id) { $0.phase = .failed("This is not a picture golem can read.") }
                    self.bytes[id] = nil
                    return
                }
                let thumb = await Task.detached { PictureService.shrink(prepared.data, longest: PictureService.tilePixels) }.value
                guard !Task.isCancelled else { return }
                self.update(id) {
                    $0.name = prepared.name
                    $0.size = prepared.data.count
                    $0.thumbnail = thumb
                }
                self.bytes[id] = prepared.data
                await self.send(id, prepared.data, name: prepared.name)
            }
        } else {
            bytes[id] = data
            tasks[id] = Task { [weak self] in await self?.send(id, data, name: label) }
        }
    }

    /// Notes that something the person chose could not be read, as a failed tile that can only be taken away.
    public func addFailure(name: String, reason: String) {
        notice = nil
        guard files.count < Self.maxFiles else { return }
        files.append(DraftFile(id: UUID().uuidString, name: name, size: 0, isPicture: false, thumbnail: nil, phase: .failed(reason)))
    }

    /// Sends a failed file again.
    public func retry(_ id: String) {
        guard let file = files.first(where: { $0.id == id }), case .failed = file.phase, let data = bytes[id] else { return }
        update(id) { $0.phase = .uploading(0) }
        let name = file.name
        tasks[id] = Task { [weak self] in await self?.send(id, data, name: name) }
    }

    /// Takes a file out of the draft. An upload that runs stops, and the Mac drops what it holds.
    public func remove(_ id: String) {
        tasks[id]?.cancel()
        tasks[id] = nil
        bytes[id] = nil
        files.removeAll { $0.id == id }
    }

    /// The message went out: the files go with it.
    public func clear() {
        for task in tasks.values { task.cancel() }
        tasks = [:]
        bytes = [:]
        files = []
        notice = nil
    }

    /// Waits until every file is ready or failed. For tests and for a send that waits.
    public func settle() async {
        for task in Array(tasks.values) { await task.value }
    }

    private func send(_ id: String, _ data: Data, name: String) async {
        guard let uploader = makeUploader() else {
            update(id) { $0.phase = .failed("Your Mac is not reachable.") }
            tasks[id] = nil
            return
        }
        update(id) { $0.phase = .uploading(0) }
        do {
            let file = try await uploader.upload(data, name: name) { sent, total in
                Task { @MainActor [weak self] in self?.progress(id, Double(sent) / Double(max(total, 1))) }
            }
            update(id) { $0.phase = .ready(fileID: file.id) }
        } catch is CancellationError {
            return
        } catch let failure as UploadFailure {
            update(id) { $0.phase = .failed(failure.reason) }
        } catch {
            update(id) { $0.phase = .failed("The file could not be sent.") }
        }
        tasks[id] = nil
    }

    private func progress(_ id: String, _ value: Double) {
        update(id) { if case .uploading = $0.phase { $0.phase = .uploading(value) } }
    }

    private func update(_ id: String, _ change: (inout DraftFile) -> Void) {
        guard let index = files.firstIndex(where: { $0.id == id }) else { return }
        change(&files[index])
    }
}
