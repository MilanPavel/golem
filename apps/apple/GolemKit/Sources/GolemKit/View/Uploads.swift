import Foundation
import ImageIO
import UniformTypeIdentifiers

// A file goes from the phone to the Mac in 256 KiB chunks (`file.begin`, `file.chunk`, `file.commit`). The Mac
// keeps an upload by its id for ten minutes, not by the connection, so a dropped link is not the end: the phone
// waits for the link, sends the chunk again that had no answer, and goes on. This is `uploadFile` of
// `packages/client/src/connect.ts`, in Swift. Pictures are shrunk first, as the web composer does.

/// The calls an upload makes on the Mac.
public protocol UploadLink: Sendable {
    func begin(name: String, size: Int) async throws -> String
    /// `data` is the chunk as base64.
    func chunk(uploadId: String, seq: Int, data: String) async throws
    func commit(uploadId: String) async throws -> ChatFile
    /// `file.abort`. Never throws: an upload that is gone is not an error.
    func abort(uploadId: String) async
    func isConnected() async -> Bool
    /// Waits until the link is up. False when `seconds` pass first.
    func waitConnected(seconds: Double) async -> Bool
}

/// The upload calls over the connection.
public struct ConnectionUploadLink: UploadLink {
    private let connection: Connection

    public init(connection: Connection) {
        self.connection = connection
    }

    public func begin(name: String, size: Int) async throws -> String {
        try await connection.call("file.begin", FileBeginParams(name: name, sessionID: nil, size: size), as: FileBeginResult.self).uploadID
    }

    public func chunk(uploadId: String, seq: Int, data: String) async throws {
        _ = try await connection.call("file.chunk", FileChunkParams(data: data, seq: seq, uploadID: uploadId), as: FileChunkResult.self)
    }

    public func commit(uploadId: String) async throws -> ChatFile {
        let result = try await connection.call("file.commit", FileCommitParams(uploadID: uploadId), as: FileCommitResult.self)
        let file = result.file
        return ChatFile(id: file.id, name: file.name, mime: file.mime, size: file.size, width: file.width, height: file.height)
    }

    public func abort(uploadId: String) async {
        _ = try? await connection.call("file.abort", FileAbortParams(uploadID: uploadId), as: FileAbortResult.self)
    }

    public func isConnected() async -> Bool { await connection.state == .connected }

    public func waitConnected(seconds: Double) async -> Bool {
        let connection = connection
        return await withTaskGroup(of: Bool.self) { group in
            group.addTask {
                for await state in await connection.states() where state == .connected { return true }
                return false
            }
            group.addTask {
                try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
                return false
            }
            let first = await group.next() ?? false
            group.cancelAll()
            return first
        }
    }
}

/// Why an upload did not finish, in words for the person.
public struct UploadFailure: Error, Equatable, Sendable {
    public var reason: String
    public init(_ reason: String) { self.reason = reason }

    static func of(_ error: Error) -> UploadFailure {
        switch error {
        case let failure as UploadFailure: return failure
        case ConnectionError.rpc(_, let message): return UploadFailure(message.isEmpty ? "Your Mac did not take the file." : message)
        case ConnectionError.notConnected, ConnectionError.timedOut: return UploadFailure("Your Mac is not reachable.")
        default: return UploadFailure("The file could not be sent.")
        }
    }
}

public struct FileUploader: Sendable {
    /// One `file.chunk`: 256 KiB, about 350 KB as base64, under the 1 MiB line.
    public static let chunkBytes = 256 * 1024
    /// After a drop the upload waits for the link this many times, each up to `resumeWait` seconds.
    public static let maxResumes = 5
    public static let resumeWaitSeconds = 30.0
    /// The relay lets a socket send about 1 MiB a second; the phone keeps a little under it.
    public static let relayBytesPerSecond = 900_000

    private let link: any UploadLink
    private let chunkBytes: Int
    private let maxResumes: Int
    private let resumeWait: Double
    private let bytesPerSecond: Int?

    /// `bytesPerSecond` nil sends as fast as the Mac answers.
    public init(
        link: any UploadLink, chunkBytes: Int = FileUploader.chunkBytes, maxResumes: Int = FileUploader.maxResumes,
        resumeWait: Double = FileUploader.resumeWaitSeconds, bytesPerSecond: Int? = FileUploader.relayBytesPerSecond
    ) {
        self.link = link
        self.chunkBytes = chunkBytes
        self.maxResumes = maxResumes
        self.resumeWait = resumeWait
        self.bytesPerSecond = bytesPerSecond
    }

    /// Sends `bytes` and returns the file as the Mac keeps it. `progress` gets (sent, total).
    public func upload(_ bytes: Data, name: String, progress: @Sendable (Int, Int) -> Void = { _, _ in }) async throws -> ChatFile {
        let uploadId: String
        do {
            uploadId = try await link.begin(name: name, size: bytes.count)
        } catch {
            throw UploadFailure.of(error)
        }
        var drops = 0
        // Whether the failure was a drop of the link and the upload may go on: not an answer from the Mac.
        func afterDrop(_ error: Error) async -> Bool {
            if case ConnectionError.rpc = error { return false }
            if error is CancellationError { return false }
            if await link.isConnected() || drops >= maxResumes { return false }
            drops += 1
            return await link.waitConnected(seconds: resumeWait)
        }
        do {
            var seq = 0
            var at = 0
            var lastStart: ContinuousClock.Instant?
            while at < bytes.count {
                try Task.checkCancellation()
                let piece = bytes.subdata(in: at..<min(at + chunkBytes, bytes.count))
                let data = piece.base64EncodedString()
                try await pace(since: lastStart, wireBytes: data.utf8.count)
                lastStart = .now
                var resent = false
                while true {
                    do {
                        try await link.chunk(uploadId: uploadId, seq: seq, data: data)
                        break
                    } catch {
                        // The Mac already holds this chunk: it says the next one is seq + 1.
                        if resent, case ConnectionError.rpc(_, let message) = error, message.hasSuffix("next chunk is \(seq + 1)") { break }
                        guard await afterDrop(error) else { throw error }
                        resent = true
                    }
                }
                seq += 1
                at += piece.count
                progress(at, bytes.count)
            }
            while true {
                do {
                    return try await link.commit(uploadId: uploadId)
                } catch {
                    guard await afterDrop(error) else { throw error }
                }
            }
        } catch {
            await link.abort(uploadId: uploadId)
            if error is CancellationError { throw error }
            throw UploadFailure.of(error)
        }
    }

    /// Holds the next chunk back so the bytes on the wire stay under the relay's rate.
    private func pace(since last: ContinuousClock.Instant?, wireBytes: Int) async throws {
        guard let bytesPerSecond, let last else { return }
        let due = last.advanced(by: .milliseconds(wireBytes * 1000 / bytesPerSecond))
        if due > .now { try await Task.sleep(until: due, clock: .continuous) }
    }
}

// MARK: - Shrinking a picture

/// A picture ready to go: JPEG or small PNG bytes, the new name, and its pixel size.
public struct PreparedPicture: Sendable, Equatable {
    public var data: Data
    public var name: String
    public var width: Int
    public var height: Int
}

public enum PicturePrep {
    /// The longest side of a picture that goes to the Mac: the web composer's `MAX_SIDE`.
    public static let maxSide = 1568
    /// A PNG at or under this stays a PNG; anything else becomes a JPEG (`KEEP_PNG_BYTES` in the web composer).
    public static let keepPNGBytes = 1_000_000
    public static let jpegQuality = 0.85

    /// Shrinks to `maxSide`, applies the camera's orientation, drops what the file carried besides the pixels
    /// (the location), and encodes again. HEIC and everything but a small PNG become JPEG. Nil when the bytes
    /// are not a picture the phone can read.
    public static func prepare(_ data: Data, name: String, maxSide: Int = PicturePrep.maxSide, keepPNGBytes: Int = PicturePrep.keepPNGBytes) -> PreparedPicture? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) > 0,
              let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = props[kCGImagePropertyPixelWidth] as? Int, let height = props[kCGImagePropertyPixelHeight] as? Int,
              width > 0, height > 0
        else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: min(max(width, height), maxSide),
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        if CGImageSourceGetType(source) as String? == UTType.png.identifier,
           let png = encode(image, as: .png), png.count <= keepPNGBytes {
            return PreparedPicture(data: png, name: renamed(name, "png"), width: image.width, height: image.height)
        }
        guard let flat = flattened(image), let jpeg = encode(flat, as: .jpeg) else { return nil }
        return PreparedPicture(data: jpeg, name: renamed(name, "jpg"), width: flat.width, height: flat.height)
    }

    private static func encode(_ image: CGImage, as type: UTType) -> Data? {
        let out = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(out, type.identifier as CFString, 1, nil) else { return nil }
        let properties: [CFString: Any] = type == .jpeg ? [kCGImageDestinationLossyCompressionQuality: jpegQuality] : [:]
        CGImageDestinationAddImage(destination, image, properties as CFDictionary)
        return CGImageDestinationFinalize(destination) ? out as Data : nil
    }

    /// A JPEG has no transparency: the picture is drawn on white.
    private static func flattened(_ image: CGImage) -> CGImage? {
        guard let context = CGContext(
            data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        else { return nil }
        let rect = CGRect(x: 0, y: 0, width: image.width, height: image.height)
        context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        context.fill(rect)
        context.draw(image, in: rect)
        return context.makeImage()
    }

    private static func renamed(_ name: String, _ ext: String) -> String {
        let base = name.isEmpty ? "picture" : name
        guard let dot = base.lastIndex(of: "."), dot != base.startIndex else { return "\(base).\(ext)" }
        return "\(base[..<dot]).\(ext)"
    }
}
