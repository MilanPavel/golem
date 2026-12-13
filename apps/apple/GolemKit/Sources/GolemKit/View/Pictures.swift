import Foundation
import ImageIO
import Observation
import UniformTypeIdentifiers

// The pictures and files of a message on the phone. A picture is fetched when its tile comes on screen,
// shrunk to a tile here, and kept (in memory and in a bounded folder), so the Mac sends it once. A big
// picture waits for a tap, because bytes over the relay are dear. The Mac keeps no small form, so the
// phone makes it.

/// A picture or file a message holds, as `message.completed` names it.
public struct ChatFile: Identifiable, Sendable, Equatable {
    public var id: String
    public var name: String
    public var mime: String
    public var size: Int
    public var width: Int?
    public var height: Int?

    public init(id: String, name: String, mime: String, size: Int, width: Int? = nil, height: Int? = nil) {
        self.id = id
        self.name = name
        self.mime = mime
        self.size = size
        self.width = width
        self.height = height
    }

    init(_ file: DataFile) {
        self.init(id: file.id, name: file.name, mime: file.mime, size: file.size, width: file.width, height: file.height)
    }

    /// Whether the phone can draw it: a PNG, JPEG, GIF or WebP. An SVG is text and is never drawn.
    public var isPicture: Bool {
        ["image/png", "image/jpeg", "image/gif", "image/webp"].contains(mime.lowercased())
    }

    /// The mark on a file row: `CSV`, `PDF`, `rs`. As in the web transcript.
    public var mark: String { FileKind.of(name).mark }

    /// "table · 12 KB".
    public var detail: String { "\(FileKind.of(name).kind) \u{b7} \(Self.sizeText(size))" }

    /// "340 KB", "2.4 MB".
    public static func sizeText(_ bytes: Int) -> String {
        if bytes < 1_000 { return "\(bytes) B" }
        if bytes < 1_000_000 { return "\(Int((Double(bytes) / 1_000).rounded())) KB" }
        return String(format: "%.1f MB", Double(bytes) / 1_000_000)
    }
}

/// What kind a file is, from its name: one small table, as in the web transcript.
struct FileKind: Equatable {
    var mark: String
    var kind: String

    private static let code: [String: String] = [
        "rs": "Rust", "py": "Python", "ts": "TypeScript", "tsx": "TypeScript", "js": "JavaScript",
        "jsx": "JavaScript", "go": "Go", "java": "Java", "kt": "Kotlin", "swift": "Swift", "c": "C", "h": "C",
        "cpp": "C++", "hpp": "C++", "cs": "C#", "rb": "Ruby", "php": "PHP", "sh": "Shell", "zsh": "Shell",
        "sql": "SQL", "html": "HTML", "css": "CSS", "lua": "Lua",
    ]
    private static let other: [String: FileKind] = [
        "txt": FileKind(mark: "TXT", kind: "text"), "md": FileKind(mark: "MD", kind: "markdown"),
        "markdown": FileKind(mark: "MD", kind: "markdown"), "json": FileKind(mark: "JSON", kind: "data"),
        "yaml": FileKind(mark: "YAML", kind: "data"), "yml": FileKind(mark: "YAML", kind: "data"),
        "toml": FileKind(mark: "TOML", kind: "data"), "csv": FileKind(mark: "CSV", kind: "table"),
        "tsv": FileKind(mark: "TSV", kind: "table"), "log": FileKind(mark: "LOG", kind: "log"),
        "pdf": FileKind(mark: "PDF", kind: "PDF"), "mp3": FileKind(mark: "MP3", kind: "sound"),
        "wav": FileKind(mark: "WAV", kind: "sound"),
    ]

    static func of(_ name: String) -> FileKind {
        guard let dot = name.lastIndex(of: "."), dot != name.startIndex else { return FileKind(mark: "FILE", kind: "file") }
        let ext = name[name.index(after: dot)...].lowercased()
        if let language = code[ext] { return FileKind(mark: ext, kind: "\(language) code") }
        return other[ext] ?? FileKind(mark: "FILE", kind: "file")
    }
}

/// `file.fetch`: the bytes of a kept file, a piece at a time.
public protocol FileSource: Sendable {
    func fetch(fileId: String, offset: Int, length: Int) async throws -> (data: Data, eof: Bool)
}

/// A Mac whose files cannot be read: every fetch fails.
public struct NoFiles: FileSource {
    public init() {}
    public func fetch(fileId: String, offset: Int, length: Int) async throws -> (data: Data, eof: Bool) {
        throw PictureError.unreachable
    }
}

public enum PictureError: Error, Equatable {
    /// The Mac gave nothing back: no link, or the file is gone.
    case unreachable
    /// The bytes are not a picture the phone can read.
    case unreadable
}

/// `file.fetch` over the connection.
public struct ConnectionFileSource: FileSource {
    private let connection: Connection

    public init(connection: Connection) {
        self.connection = connection
    }

    public func fetch(fileId: String, offset: Int, length: Int) async throws -> (data: Data, eof: Bool) {
        let params = FileFetchParams(fileID: fileId, length: length, offset: offset)
        let result = try await connection.call("file.fetch", params, as: FileFetchResult.self)
        guard let data = Data(base64Encoded: result.data) else { throw PictureError.unreadable }
        return (data, result.eof)
    }
}

/// How the phone gets pictures: tiles are small and kept, a large picture is read whole and held a short while.
public actor PictureService {
    /// A picture over this many bytes waits for a tap before its tile is fetched.
    public static let autoLoadLimit = 1_000_000
    /// One `file.fetch`: 256 KiB is 350 KB as base64, under the 1 MiB line.
    public static let chunkBytes = 256 * 1024
    /// The longest side of a tile, in pixels (a 3x screen shows about 100 points).
    public static let tilePixels = 300
    /// The folder of tiles may hold this many bytes; the oldest go first.
    public static let diskLimit = 40_000_000

    private let source: any FileSource
    private let folder: URL?
    private let diskLimit: Int
    private var tiles: [String: Data] = [:]
    private var tileOrder: [String] = []
    private var wholes: [String: Data] = [:]
    private var inFlight: [String: Task<Data, Error>] = [:]
    /// How many times bytes were asked of the Mac, for tests.
    public private(set) var fetchCount = 0

    public init(source: any FileSource, folder: URL? = nil, diskLimit: Int = PictureService.diskLimit) {
        self.source = source
        self.folder = folder
        self.diskLimit = diskLimit
    }

    /// Whether a tile for this picture is already kept, so no fetch is needed.
    public func hasTile(_ file: ChatFile) -> Bool {
        tiles[file.id] != nil || diskTile(file.id) != nil
    }

    /// The tile of a picture as JPEG data: from memory, from the folder, or fetched and shrunk.
    public func tile(_ file: ChatFile, progress: (@Sendable (Double) -> Void)? = nil) async throws -> Data {
        if let kept = tiles[file.id] { return kept }
        if let kept = diskTile(file.id) {
            remember(tile: kept, for: file.id)
            return kept
        }
        if let running = inFlight[file.id] { return try await running.value }
        let task = Task { [self] in
            let whole = try await whole(file, progress: progress)
            guard let small = Self.shrink(whole, longest: Self.tilePixels) else { throw PictureError.unreadable }
            return small
        }
        inFlight[file.id] = task
        defer { inFlight[file.id] = nil }
        let small = try await task.value
        remember(tile: small, for: file.id)
        store(tile: small, for: file.id)
        return small
    }

    /// The whole file, read in pieces. A picture read for its tile is held for the large view.
    public func whole(_ file: ChatFile, progress: (@Sendable (Double) -> Void)? = nil) async throws -> Data {
        if let kept = wholes[file.id] {
            progress?(1)
            return kept
        }
        var data = Data()
        var eof = false
        progress?(0)
        while !eof {
            try Task.checkCancellation()
            fetchCount += 1
            let piece = try await source.fetch(fileId: file.id, offset: data.count, length: Self.chunkBytes)
            data.append(piece.data)
            eof = piece.eof || piece.data.isEmpty
            if file.size > 0 { progress?(min(1, Double(data.count) / Double(file.size))) }
        }
        progress?(1)
        wholes = [file.id: data]
        return data
    }

    private func remember(tile: Data, for id: String) {
        tiles[id] = tile
        tileOrder.removeAll { $0 == id }
        tileOrder.append(id)
        if tileOrder.count > 200, let oldest = tileOrder.first {
            tileOrder.removeFirst()
            tiles[oldest] = nil
        }
    }

    // MARK: The folder

    private func path(_ id: String) -> URL? {
        // A file id is made of letters, digits and an underscore; anything else is not kept.
        guard let folder, id.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "_" || $0 == "-" }) else { return nil }
        return folder.appendingPathComponent("\(id).jpg")
    }

    private func diskTile(_ id: String) -> Data? {
        guard let url = path(id), let data = try? Data(contentsOf: url) else { return nil }
        try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: url.path)
        return data
    }

    private func store(tile: Data, for id: String) {
        guard let folder, let url = path(id) else { return }
        let manager = FileManager.default
        try? manager.createDirectory(at: folder, withIntermediateDirectories: true)
        try? tile.write(to: url, options: .atomic)
        trimFolder(folder)
    }

    /// Drops the oldest tiles until the folder is within its limit.
    private func trimFolder(_ folder: URL) {
        let keys: [URLResourceKey] = [.contentModificationDateKey, .fileSizeKey]
        guard let urls = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: keys) else { return }
        var rows: [(url: URL, at: Date, size: Int)] = urls.compactMap { url in
            guard let values = try? url.resourceValues(forKeys: Set(keys)) else { return nil }
            return (url, values.contentModificationDate ?? .distantPast, values.fileSize ?? 0)
        }
        var total = rows.reduce(0) { $0 + $1.size }
        rows.sort { $0.at < $1.at }
        for row in rows where total > diskLimit {
            try? FileManager.default.removeItem(at: row.url)
            total -= row.size
        }
    }

    // MARK: Shrinking

    /// A JPEG of the picture no longer than `longest` pixels on a side, or nil when the bytes are not a picture.
    static func shrink(_ data: Data, longest: Int) -> Data? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: longest,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        let out = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { return nil }
        return out as Data
    }
}

/// What one tile shows.
public enum PictureTileState: Equatable, Sendable {
    /// A big picture, not fetched until it is tapped.
    case waiting
    case loading(Double)
    case loaded(Data)
    case failed
}

/// One picture tile in the transcript. `appear()` loads it when it comes on screen.
@MainActor @Observable
public final class PictureTileModel {
    public let file: ChatFile
    public private(set) var state: PictureTileState
    @ObservationIgnored private let service: PictureService
    @ObservationIgnored private var task: Task<Void, Never>?

    public init(file: ChatFile, service: PictureService) {
        self.file = file
        self.service = service
        state = file.size > PictureService.autoLoadLimit ? .waiting : .loading(0)
    }

    /// The tile came on screen. A small picture loads; a big one waits for a tap.
    public func appear() {
        guard task == nil, state != .waiting else { return }
        start()
    }

    /// A tap: loads a waiting picture, tries a failed one again. A loaded tile is the caller's to open.
    public func tap() {
        switch state {
        case .waiting, .failed: start()
        case .loading, .loaded: break
        }
    }

    public func disappear() {
        // A fetch that has not finished stops, so a fast scroll does not queue the relay. It starts again on return.
        guard case .loading = state, file.size <= PictureService.autoLoadLimit else { return }
        task?.cancel()
        task = nil
    }

    private func start() {
        state = .loading(0)
        let file = file
        let service = service
        task = Task { [weak self] in
            do {
                let data = try await service.tile(file) { value in
                    Task { @MainActor [weak self] in self?.progress(value) }
                }
                self?.finish(.loaded(data))
            } catch is CancellationError {
                return
            } catch {
                self?.finish(.failed)
            }
        }
    }

    private func progress(_ value: Double) {
        if case .loading = state { state = .loading(value) }
    }

    private func finish(_ next: PictureTileState) {
        state = next
        task = nil
    }
}

/// What the large view shows.
public enum PictureViewState: Equatable, Sendable {
    case loading(Double)
    case loaded(Data)
    case failed
}

/// The large view of one picture: the whole file, fetched with progress.
@MainActor @Observable
public final class PictureViewModel {
    public let file: ChatFile
    public private(set) var state: PictureViewState = .loading(0)
    @ObservationIgnored private let service: PictureService

    public init(file: ChatFile, service: PictureService) {
        self.file = file
        self.service = service
    }

    /// Fetches the picture. Returns when it is loaded or has failed.
    public func run() async {
        state = .loading(0)
        let file = file
        do {
            let data = try await service.whole(file) { value in
                Task { @MainActor [weak self] in self?.progress(value) }
            }
            state = .loaded(data)
        } catch is CancellationError {
            return
        } catch {
            state = .failed
        }
    }

    private func progress(_ value: Double) {
        if case .loading = state { state = .loading(value) }
    }
}
