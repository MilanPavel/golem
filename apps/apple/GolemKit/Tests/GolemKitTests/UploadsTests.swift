import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers
@testable import GolemKit

// Sending pictures and files from the phone: chunk order and sizes, progress, resume after a drop, commit
// retry, abort, the shrink of a big picture, and the draft that carries the ids to `message.send`.

/// A Mac that holds uploads in memory and can be told to fail.
private actor FakeMac: UploadLink {
    struct Call: Equatable { var method: String; var seq: Int? = nil }
    private(set) var calls: [Call] = []
    private(set) var held = Data()
    private(set) var aborted: [String] = []
    private var connected = true
    private var nextSeq = 0
    /// Chunks (by seq) that fail once with a drop of the link; the chunk is kept when `keepOnDrop`.
    var dropAt: Set<Int> = []
    var keepOnDrop = false
    var refuseAt: Int?
    var commitDrops = 0
    var commitRefusal: String?
    var linkComesBack = true

    func configure(
        dropAt: Set<Int> = [], keepOnDrop: Bool = false, refuseAt: Int? = nil, commitDrops: Int = 0,
        commitRefusal: String? = nil, linkComesBack: Bool = true
    ) {
        self.dropAt = dropAt
        self.keepOnDrop = keepOnDrop
        self.refuseAt = refuseAt
        self.commitDrops = commitDrops
        self.commitRefusal = commitRefusal
        self.linkComesBack = linkComesBack
    }

    func begin(name: String, size: Int) async throws -> String {
        calls.append(Call(method: "begin"))
        held = Data()
        nextSeq = 0
        return "u1"
    }

    func chunk(uploadId: String, seq: Int, data: String) async throws {
        calls.append(Call(method: "chunk", seq: seq))
        if refuseAt == seq { throw ConnectionError.rpc(code: -32602, message: "the chunk is not base64") }
        if dropAt.contains(seq) {
            dropAt.remove(seq)
            connected = false
            if keepOnDrop { store(seq, data) }
            throw ConnectionError.notConnected
        }
        if seq != nextSeq {
            throw ConnectionError.rpc(code: -32602, message: "chunk \(seq) is out of order; the next chunk is \(nextSeq)")
        }
        store(seq, data)
    }

    private func store(_ seq: Int, _ data: String) {
        guard seq == nextSeq else { return }
        held.append(Data(base64Encoded: data)!)
        nextSeq += 1
    }

    func commit(uploadId: String) async throws -> ChatFile {
        calls.append(Call(method: "commit"))
        if commitDrops > 0 {
            commitDrops -= 1
            connected = false
            throw ConnectionError.notConnected
        }
        if let commitRefusal { throw ConnectionError.rpc(code: -32602, message: commitRefusal) }
        return ChatFile(id: "f1", name: "x", mime: "application/octet-stream", size: held.count)
    }

    func abort(uploadId: String) async { aborted.append(uploadId) }
    func isConnected() async -> Bool { connected }
    func waitConnected(seconds: Double) async -> Bool {
        calls.append(Call(method: "wait"))
        if linkComesBack { connected = true }
        return linkComesBack
    }

    var chunkSeqs: [Int] { calls.compactMap { $0.method == "chunk" ? $0.seq : nil } }
    var methods: [String] { calls.map(\.method) }
}

private func bytes(_ count: Int) -> Data { Data((0..<count).map { UInt8(truncatingIfNeeded: $0 &* 7) }) }

private func uploader(_ mac: FakeMac, chunk: Int = 10) -> FileUploader {
    FileUploader(link: mac, chunkBytes: chunk, maxResumes: 2, resumeWait: 0.01, bytesPerSecond: nil)
}

private final class Progress: @unchecked Sendable {
    private let lock = NSLock()
    private var values: [(Int, Int)] = []
    func add(_ sent: Int, _ total: Int) { lock.withLock { values.append((sent, total)) } }
    var all: [(Int, Int)] { lock.withLock { values } }
}

@Suite("Uploads")
struct UploadsTests {
    @Test func chunksGoInOrderWithTheRightSizesAndProgress() async throws {
        let mac = FakeMac()
        let data = bytes(25)
        let progress = Progress()
        let file = try await uploader(mac).upload(data, name: "a.txt") { progress.add($0, $1) }
        #expect(file.id == "f1")
        #expect(await mac.chunkSeqs == [0, 1, 2])
        #expect(await mac.held == data)
        #expect(await mac.methods == ["begin", "chunk", "chunk", "chunk", "commit"])
        #expect(progress.all.map(\.0) == [10, 20, 25])
        #expect(progress.all.allSatisfy { $0.1 == 25 })
    }

    @Test func aWholeChunkIsAQuarterMegabyte() {
        #expect(FileUploader.chunkBytes == 256 * 1024)
    }

    @Test func aDropSendsTheUnansweredChunkAgain() async throws {
        let mac = FakeMac()
        await mac.configure(dropAt: [1])
        let data = bytes(25)
        _ = try await uploader(mac).upload(data, name: "a.bin")
        #expect(await mac.chunkSeqs == [0, 1, 1, 2])
        #expect(await mac.held == data)
        #expect(await mac.aborted.isEmpty)
    }

    @Test func aChunkTheMacAlreadyHoldsCountsAsSent() async throws {
        let mac = FakeMac()
        // The chunk arrived, the answer did not: the Mac says "the next chunk is 2" to the second try.
        await mac.configure(dropAt: [1], keepOnDrop: true)
        let data = bytes(25)
        _ = try await uploader(mac).upload(data, name: "a.bin")
        #expect(await mac.chunkSeqs == [0, 1, 1, 2])
        #expect(await mac.held == data)
    }

    @Test func aDroppedCommitIsTriedAgain() async throws {
        let mac = FakeMac()
        await mac.configure(commitDrops: 1)
        _ = try await uploader(mac).upload(bytes(5), name: "a.bin")
        #expect(await mac.methods.filter { $0 == "commit" }.count == 2)
    }

    @Test func aRefusedChunkAbortsTheUploadWithTheMacsReason() async throws {
        let mac = FakeMac()
        await mac.configure(refuseAt: 1)
        do {
            _ = try await uploader(mac).upload(bytes(25), name: "a.bin")
            Issue.record("should have failed")
        } catch let failure as UploadFailure {
            #expect(failure.reason == "the chunk is not base64")
        }
        #expect(await mac.aborted == ["u1"])
        #expect(await mac.chunkSeqs == [0, 1])
    }

    @Test func aRefusedCommitSaysWhy() async throws {
        let mac = FakeMac()
        await mac.configure(commitRefusal: "this file is too large")
        do {
            _ = try await uploader(mac).upload(bytes(5), name: "a.bin")
            Issue.record("should have failed")
        } catch let failure as UploadFailure {
            #expect(failure.reason == "this file is too large")
        }
        #expect(await mac.aborted == ["u1"])
    }

    @Test func aLinkThatDoesNotComeBackEndsTheUpload() async throws {
        let mac = FakeMac()
        await mac.configure(dropAt: [0], linkComesBack: false)
        do {
            _ = try await uploader(mac).upload(bytes(25), name: "a.bin")
            Issue.record("should have failed")
        } catch let failure as UploadFailure {
            #expect(failure.reason == "Your Mac is not reachable.")
        }
        #expect(await mac.aborted == ["u1"])
    }

    @Test func pacingKeepsChunksUnderTheRelayRate() async throws {
        let mac = FakeMac()
        // 20 bytes a second on the wire: two base64 chunks of 16 characters each wait about 0.8 s between them.
        let slow = FileUploader(link: mac, chunkBytes: 10, bytesPerSecond: 40)
        let start = ContinuousClock.now
        _ = try await slow.upload(bytes(20), name: "a.bin")
        #expect(ContinuousClock.now - start >= .milliseconds(300))
    }
}

// MARK: - Pictures

/// A noisy picture of `width` by `height` pixels in `type`.
private func picture(width: Int, height: Int, type: UTType, alpha: Bool = false) -> Data {
    var pixels = [UInt8](repeating: 0, count: width * height * 4)
    var seed: UInt64 = 7
    for index in pixels.indices {
        seed = seed &* 6364136223846793005 &+ 1442695040888963407
        pixels[index] = index % 4 == 3 ? (alpha ? 128 : 255) : UInt8(truncatingIfNeeded: seed >> 33)
    }
    let context = pixels.withUnsafeMutableBytes { raw in
        CGContext(
            data: raw.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    }
    let out = NSMutableData()
    let destination = CGImageDestinationCreateWithData(out, type.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(destination, context!.makeImage()!, nil)
    CGImageDestinationFinalize(destination)
    return out as Data
}

private func typeAndSize(_ data: Data) -> (type: String?, width: Int, height: Int) {
    let source = CGImageSourceCreateWithData(data as CFData, nil)!
    let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as! [CFString: Any]
    return (CGImageSourceGetType(source) as String?, props[kCGImagePropertyPixelWidth] as! Int, props[kCGImagePropertyPixelHeight] as! Int)
}

@Suite("Picture shrinking")
struct PicturePrepTests {
    @Test func aBigPhotoIsShrunkToTheLongSideAndBecomesJpeg() throws {
        // A smaller limit keeps the test fast; the rule is the same. The real limit is checked below.
        let big = picture(width: 1200, height: 900, type: .png)
        let prepared = try #require(PicturePrep.prepare(big, name: "IMG_0001.png", maxSide: 600, keepPNGBytes: 50_000))
        let info = typeAndSize(prepared.data)
        #expect(info.type == UTType.jpeg.identifier)
        #expect(info.width == 600)
        #expect(info.height == 450)
        #expect(prepared.name == "IMG_0001.jpg")
        #expect(prepared.width == 600 && prepared.height == 450)
        #expect(prepared.data.count < big.count)
    }

    @Test func theLimitIsTheWebComposers() {
        #expect(PicturePrep.maxSide == 1568)
        #expect(PicturePrep.keepPNGBytes == 1_000_000)
        #expect(PicturePrep.jpegQuality == 0.85)
    }

    @Test func aSmallPictureKeepsItsSize() throws {
        let prepared = try #require(PicturePrep.prepare(picture(width: 200, height: 100, type: .jpeg), name: "a.jpeg"))
        let info = typeAndSize(prepared.data)
        #expect(info.width == 200 && info.height == 100)
        #expect(prepared.name == "a.jpg")
    }

    @Test func aSmallPngStaysAPng() throws {
        let prepared = try #require(PicturePrep.prepare(picture(width: 100, height: 100, type: .png, alpha: true), name: "shot.png"))
        #expect(typeAndSize(prepared.data).type == UTType.png.identifier)
        #expect(prepared.name == "shot.png")
    }

    @Test func aHeicBecomesJpeg() throws {
        let heic = picture(width: 400, height: 300, type: .heic)
        let prepared = try #require(PicturePrep.prepare(heic, name: "IMG_0002.HEIC"))
        #expect(typeAndSize(prepared.data).type == UTType.jpeg.identifier)
        #expect(prepared.name == "IMG_0002.jpg")
    }

    @Test func bytesThatAreNotAPictureGiveNothing() {
        #expect(PicturePrep.prepare(Data("hello".utf8), name: "a.txt") == nil)
    }
}

// MARK: - The draft and the send

private actor Sent: SessionChannel {
    var messages: [(text: String, files: [String])] = []
    func events() async -> AsyncStream<GolemEvent> { AsyncStream { _ in } }
    func attach(sessionId: String) async throws {}
    func attach(sessionId: String, afterSeq: Int) async throws -> SessionAttach { SessionAttach(lastSeq: 0) }
    func detach(sessionId: String) async {}
    func send(sessionId: String, text: String) async throws -> String { try await send(sessionId: sessionId, text: text, files: []) }
    func send(sessionId: String, text: String, files: [String]) async throws -> String {
        messages.append((text, files))
        return "run"
    }
    func cancel(runId: String) async throws {}
    func create(folder: String?) async throws -> String { "s" }
    func create(folder: String?, model: String?) async throws -> String { "s" }
    func models() async throws -> [ModelChoice] { [] }
    func rename(sessionId: String, title: String) async throws -> String { title }
    func close(sessionId: String) async throws {}
    func fork(sessionId: String, atMessageId: String) async throws -> String { "s" }
}

@MainActor
@Suite("Draft files")
struct DraftFilesTests {
    @Test func aFileGoesFromUploadingToReady() async {
        let mac = FakeMac()
        let draft = DraftFiles { uploader(mac) }
        draft.add(data: bytes(25), name: "notes.txt", isPicture: false)
        #expect(draft.files.count == 1)
        await draft.settle()
        #expect(draft.readyIDs == ["f1"])
        #expect(!draft.isBusy)
        #expect(draft.files[0].detail == "25 B")
    }

    @Test func aPictureIsPreparedThenUploadedWithAThumbnail() async {
        let mac = FakeMac()
        let draft = DraftFiles { uploader(mac, chunk: 256 * 1024) }
        draft.add(data: picture(width: 300, height: 200, type: .jpeg), name: "big.jpeg", isPicture: true)
        #expect(draft.files[0].phase == .shrinking)
        await draft.settle()
        #expect(draft.readyIDs == ["f1"])
        #expect(draft.files[0].name == "big.jpg")
        #expect(draft.files[0].thumbnail != nil)
        let held = await mac.held
        #expect(typeAndSize(held).width == 300)
    }

    @Test func aFailureSaysWhyAndRetryWorks() async {
        let mac = FakeMac()
        await mac.configure(commitRefusal: "this file is too large")
        let draft = DraftFiles { uploader(mac) }
        draft.add(data: bytes(5), name: "huge.bin", isPicture: false)
        await draft.settle()
        #expect(draft.files[0].phase == .failed("this file is too large"))
        #expect(draft.readyIDs.isEmpty)
        await mac.configure()
        draft.retry(draft.files[0].id)
        await draft.settle()
        #expect(draft.readyIDs == ["f1"])
    }

    @Test func aTextThatIsNotAPictureFailsCalmly() async {
        let draft = DraftFiles { uploader(FakeMac()) }
        draft.add(data: Data("hello".utf8), name: "a.png", isPicture: true)
        await draft.settle()
        #expect(draft.files[0].phase == .failed("This is not a picture golem can read."))
    }

    @Test func noLinkIsAFailureNotAWall() async {
        let draft = DraftFiles { nil }
        draft.add(data: bytes(5), name: "a.bin", isPicture: false)
        await draft.settle()
        #expect(draft.files[0].phase == .failed("Your Mac is not reachable."))
    }

    @Test func removeTakesATileOut() async {
        let draft = DraftFiles { uploader(FakeMac()) }
        draft.add(data: bytes(5), name: "a.bin", isPicture: false)
        draft.remove(draft.files[0].id)
        #expect(draft.isEmpty)
    }

    @Test func moreThanTenFilesGetANotice() async {
        let draft = DraftFiles { uploader(FakeMac()) }
        for index in 0..<11 { draft.add(data: bytes(3), name: "f\(index)", isPicture: false) }
        #expect(draft.files.count == DraftFiles.maxFiles)
        #expect(draft.notice != nil)
        draft.clear()
    }

    @Test func sendCarriesTheFileIdsAndClearsTheDraft() async {
        let mac = FakeMac()
        let channel = Sent()
        let draft = DraftFiles { uploader(mac) }
        let model = SessionDetailModel(sessionID: "s1", title: "Notes", channel: channel, files: draft)
        draft.add(data: bytes(25), name: "a.bin", isPicture: false)
        model.draft = "look at this"
        await model.send()
        let messages = await channel.messages
        #expect(messages.count == 1)
        #expect(messages[0].text == "look at this")
        #expect(messages[0].files == ["f1"])
        #expect(draft.isEmpty)
        #expect(model.draft.isEmpty)
    }

    @Test func aFailedFileIsLeftOutAndTheMessageStillGoes() async {
        let mac = FakeMac()
        await mac.configure(commitRefusal: "no")
        let channel = Sent()
        let draft = DraftFiles { uploader(mac) }
        let model = SessionDetailModel(sessionID: "s1", title: "Notes", channel: channel, files: draft)
        draft.add(data: bytes(5), name: "a.bin", isPicture: false)
        model.draft = "without it"
        await model.send()
        let messages = await channel.messages
        #expect(messages.map(\.text) == ["without it"])
        #expect(messages[0].files.isEmpty)
    }

    @Test func aPictureAloneCanBeSent() async {
        let mac = FakeMac()
        let channel = Sent()
        let draft = DraftFiles { uploader(mac) }
        let model = SessionDetailModel(sessionID: "s1", title: "Notes", channel: channel, files: draft)
        #expect(!model.canSend)
        draft.add(data: bytes(5), name: "a.bin", isPicture: false)
        await draft.settle()
        #expect(model.canSend)
        await model.send()
        #expect(await channel.messages.map(\.files) == [["f1"]])
    }
}
