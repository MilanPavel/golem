import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers
@testable import GolemKit

// Pictures in the transcript: a tile loads when it comes on screen, a big picture waits for a tap, a
// failure is calm and can be tried again, a kept tile is not fetched twice, and the large view reads the
// whole file in pieces with progress. The Mac is a fake that holds files in memory.

/// A noisy PNG, `side` pixels square. Noise keeps it from compressing, so a big side is many bytes.
private func png(side: Int) -> Data {
    var pixels = [UInt8](repeating: 0, count: side * side * 4)
    var seed: UInt64 = 12345
    for index in pixels.indices {
        seed = seed &* 6364136223846793005 &+ 1442695040888963407
        pixels[index] = index % 4 == 3 ? 255 : UInt8(truncatingIfNeeded: seed >> 33)
    }
    let space = CGColorSpaceCreateDeviceRGB()
    let context = pixels.withUnsafeMutableBytes { raw in
        CGContext(
            data: raw.baseAddress, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4,
            space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    }
    let image = context!.makeImage()!
    let out = NSMutableData()
    let destination = CGImageDestinationCreateWithData(out, UTType.png.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(destination, image, nil)
    CGImageDestinationFinalize(destination)
    return out as Data
}

private func pixelSize(_ data: Data) -> (width: Int, height: Int)? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
          let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = props[kCGImagePropertyPixelWidth] as? Int, let height = props[kCGImagePropertyPixelHeight] as? Int
    else { return nil }
    return (width, height)
}

/// A Mac that keeps files in memory and counts what it is asked.
private actor FakeFiles: FileSource {
    var files: [String: Data] = [:]
    var failing = false
    private(set) var calls: [(id: String, offset: Int, length: Int)] = []

    func put(_ id: String, _ data: Data) { files[id] = data }
    func setFailing(_ value: Bool) { failing = value }

    func fetch(fileId: String, offset: Int, length: Int) async throws -> (data: Data, eof: Bool) {
        calls.append((fileId, offset, length))
        guard !failing, let data = files[fileId] else { throw PictureError.unreachable }
        let end = min(data.count, offset + length)
        return (data.subdata(in: offset..<end), end >= data.count)
    }
}

private func file(_ id: String, size: Int, name: String = "photo.png", mime: String = "image/png") -> ChatFile {
    ChatFile(id: id, name: name, mime: mime, size: size, width: 800, height: 600)
}

@MainActor
private func settle(_ what: String, _ check: () -> Bool) async {
    let deadline = Date().addingTimeInterval(10)
    while Date() < deadline {
        if check() { return }
        try? await Task.sleep(nanoseconds: 10_000_000)
    }
    Issue.record("timed out waiting for \(what)")
}

@MainActor @Test func aTileLoadsOnlyWhenItAppearsAndIsSmall() async throws {
    let bytes = png(side: 450)
    let fake = FakeFiles()
    await fake.put("f1", bytes)
    let service = PictureService(source: fake)
    let tile = PictureTileModel(file: file("f1", size: bytes.count), service: service)

    try await Task.sleep(nanoseconds: 50_000_000)
    #expect(await fake.calls.isEmpty)
    tile.appear()
    await settle("the tile") { if case .loaded = tile.state { true } else { false } }
    guard case .loaded(let small) = tile.state, let size = pixelSize(small) else {
        Issue.record("no tile")
        return
    }
    #expect(max(size.width, size.height) <= PictureService.tilePixels)
    #expect(small.count < bytes.count)
}

@MainActor @Test func aBigPictureWaitsForATapAndShowsProgress() async throws {
    let bytes = png(side: 64)
    let fake = FakeFiles()
    await fake.put("big", bytes)
    let service = PictureService(source: fake)
    // The row says 5 MB; the bytes the fake holds are few, which is all the test needs.
    let tile = PictureTileModel(file: file("big", size: 5_000_000), service: service)
    #expect(tile.state == .waiting)
    tile.appear()
    try await Task.sleep(nanoseconds: 50_000_000)
    #expect(tile.state == .waiting)
    #expect(await fake.calls.isEmpty)

    tile.tap()
    await settle("the tile") { if case .loaded = tile.state { true } else { false } }
    #expect(await fake.calls.count == 1)
}

@MainActor @Test func aFailedTileSaysSoAndATapTriesAgain() async throws {
    let bytes = png(side: 64)
    let fake = FakeFiles()
    await fake.put("f2", bytes)
    await fake.setFailing(true)
    let tile = PictureTileModel(file: file("f2", size: bytes.count), service: PictureService(source: fake))
    tile.appear()
    await settle("the failure") { tile.state == .failed }

    await fake.setFailing(false)
    tile.tap()
    await settle("the tile") { if case .loaded = tile.state { true } else { false } }
}

@MainActor @Test func bytesThatAreNotAPictureFailTheTile() async {
    let fake = FakeFiles()
    await fake.put("t", Data("not a picture".utf8))
    let tile = PictureTileModel(file: file("t", size: 13), service: PictureService(source: fake))
    tile.appear()
    await settle("the failure") { tile.state == .failed }
}

@Test func aKeptTileIsNotFetchedAgain() async throws {
    let bytes = png(side: 200)
    let fake = FakeFiles()
    await fake.put("f3", bytes)
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("golem-pictures-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: folder) }
    let item = file("f3", size: bytes.count)

    let first = PictureService(source: fake, folder: folder)
    let a = try await first.tile(item)
    let b = try await first.tile(item)
    #expect(a == b)
    #expect(await fake.calls.count == 1)

    // A new run of the app has an empty memory, and the folder answers.
    let second = PictureService(source: fake, folder: folder)
    #expect(await second.hasTile(item))
    let c = try await second.tile(item)
    #expect(c == a)
    #expect(await fake.calls.count == 1)
}

@Test func theFolderOfTilesStaysWithinItsLimit() async throws {
    let fake = FakeFiles()
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("golem-pictures-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: folder) }
    let service = PictureService(source: fake, folder: folder, diskLimit: 1)
    for index in 0..<3 {
        let bytes = png(side: 120)
        await fake.put("p\(index)", bytes)
        _ = try await service.tile(file("p\(index)", size: bytes.count))
    }
    let kept = try FileManager.default.contentsOfDirectory(atPath: folder.path)
    #expect(kept.count <= 1)
}

@MainActor @Test func theLargeViewReadsTheWholeFileInPiecesWithProgress() async throws {
    let bytes = png(side: 700)
    #expect(bytes.count > PictureService.chunkBytes)
    let fake = FakeFiles()
    await fake.put("f4", bytes)
    let seen = LockedValues()
    let service = PictureService(source: fake)
    let item = file("f4", size: bytes.count)

    let data = try await service.whole(item) { seen.add($0) }
    #expect(data == bytes)
    let calls = await fake.calls
    #expect(calls.count >= 2)
    #expect(calls.map(\.offset) == calls.indices.map { min($0 * PictureService.chunkBytes, bytes.count) })
    let values = seen.values
    #expect(values.first == 0 && values.last == 1)
    #expect(values == values.sorted())

    let view = PictureViewModel(file: item, service: service)
    await view.run()
    #expect(view.state == .loaded(bytes))
    // The whole file was held after the read, so the view asked the Mac for nothing more.
    #expect(await fake.calls.count == calls.count)
}

@MainActor @Test func theLargeViewSaysWhenTheFileCannotBeRead() async {
    let view = PictureViewModel(file: file("gone", size: 10), service: PictureService(source: FakeFiles()))
    await view.run()
    #expect(view.state == .failed)
}

@Test func aFileThatIsNotAPictureIsARowWithMarkAndSize() {
    let table = ChatFile(id: "f", name: "sales.csv", mime: "text/csv", size: 12_400)
    #expect(!table.isPicture)
    #expect(table.mark == "CSV")
    #expect(table.detail == "table \u{b7} 12 KB")
    #expect(ChatFile(id: "g", name: "main.rs", mime: "text/x-rust", size: 900).detail == "Rust code \u{b7} 900 B")
    #expect(ChatFile(id: "h", name: "logo.svg", mime: "image/svg+xml", size: 10).isPicture == false)
    #expect(ChatFile(id: "i", name: "a.jpg", mime: "image/jpeg", size: 10).isPicture)
    #expect(ChatFile.sizeText(2_400_000) == "2.4 MB")
}

@Test func aMessageCarriesItsFilesFromTheEvent() throws {
    let json = """
    {"v": 2, "seq": 1, "ts": "2026-12-13T10:00:00Z", "session_id": "s1", "run_id": "r1", "type": "message.completed",
     "data": {"message_id": "u1", "role": "user", "text": "look", "interrupted": false,
              "files": [{"id": "f1", "name": "a.png", "mime": "image/png", "size": 100, "width": 4, "height": 3},
                        {"id": "f2", "name": "b.csv", "mime": "text/csv", "size": 20}]}}
    """
    let event = try JSONDecoder().decode(GolemEvent.self, from: Data(json.utf8))
    var chat = ChatState()
    chat.apply(event)
    #expect(chat.messages.first?.files?.map(\.id) == ["f1", "f2"])
    #expect(chat.messages.first?.files?.first?.isPicture == true)
}

/// A list a `@Sendable` progress callback can add to.
private final class LockedValues: @unchecked Sendable {
    private let lock = NSLock()
    private var storage: [Double] = []
    func add(_ value: Double) { lock.lock(); storage.append(value); lock.unlock() }
    var values: [Double] { lock.lock(); defer { lock.unlock() }; return storage }
}
