import GolemKit
import SwiftUI
import UIKit

// The pictures and files of a message. A picture is a small tile that loads when it is on screen; a file
// is a row with its kind mark, name and size. A tap on a loaded tile opens the picture large.

/// The pictures of a message as tiles, then its other files as rows.
struct MessageFiles: View {
    let files: [ChatFile]
    let service: PictureService?
    @State private var opened: ChatFile?

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            ForEach(files) { file in
                if file.isPicture, let service {
                    PictureTile(file: file, service: service) { opened = file }
                } else {
                    FileRow(file: file)
                }
            }
        }
        .fullScreenCover(item: $opened) { file in
            if let service { PictureLarge(file: file, service: service) { opened = nil } }
        }
    }
}

/// A file that is not a picture: the kind mark, the name cut in the middle, and "table · 12 KB".
private struct FileRow: View {
    let file: ChatFile

    var body: some View {
        HStack(spacing: 10) {
            Text(file.mark)
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(Theme.muted)
                .frame(width: 40, height: 40)
                .background(Theme.paper, in: RoundedRectangle(cornerRadius: 8))
                .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.line))
            VStack(alignment: .leading, spacing: 1) {
                Text(file.name).font(.system(size: 14)).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
                Text(file.detail).font(.system(size: 12)).foregroundStyle(Theme.muted)
            }
        }
        .padding(8)
        .frame(maxWidth: 280, alignment: .leading)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.line))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(file.name), \(file.detail)")
        .accessibilityIdentifier("file.row.\(file.id)")
    }
}

/// A tile at most 240 by 160 points, the size of the web tile, in the picture's own shape.
private func tileSize(_ file: ChatFile) -> CGSize {
    let width = Double(file.width ?? 0), height = Double(file.height ?? 0)
    guard width > 0, height > 0 else { return CGSize(width: 240, height: 150) }
    let scale = min(240 / width, 160 / height, 1)
    return CGSize(width: max(60, width * scale), height: max(60, height * scale))
}

private struct PictureTile: View {
    let file: ChatFile
    let open: () -> Void
    @State private var model: PictureTileModel

    init(file: ChatFile, service: PictureService, open: @escaping () -> Void) {
        self.file = file
        self.open = open
        _model = State(initialValue: PictureTileModel(file: file, service: service))
    }

    var body: some View {
        let size = tileSize(file)
        content
            .frame(width: size.width, height: size.height)
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.line))
            .contentShape(RoundedRectangle(cornerRadius: 12))
            .onTapGesture {
                if case .loaded = model.state { open() } else { model.tap() }
            }
            .onAppear { model.appear() }
            .onDisappear { model.disappear() }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(label)
            .accessibilityAddTraits(.isButton)
            .accessibilityIdentifier("picture.tile.\(file.id)")
    }

    @ViewBuilder
    private var content: some View {
        switch model.state {
        case .loaded(let data):
            if let image = UIImage(data: data) {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                note("could not be shown")
            }
        case .loading(let progress):
            ZStack {
                Theme.line.opacity(0.5)
                if progress > 0 { ProgressView(value: progress).padding(.horizontal, 24) }
            }
        case .waiting:
            note("\(file.name)\n\(ChatFile.sizeText(file.size)) \u{b7} Tap to load")
        case .failed:
            note("Could not be loaded \u{b7} Tap to try again")
        }
    }

    private func note(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 12)).foregroundStyle(Theme.muted)
            .multilineTextAlignment(.center).lineLimit(3).padding(8)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.paper)
    }

    private var label: String {
        switch model.state {
        case .loaded: "\(file.name), open"
        case .loading: "\(file.name), loading"
        case .waiting: "\(file.name), \(ChatFile.sizeText(file.size)), tap to load"
        case .failed: "\(file.name), could not be loaded, tap to try again"
        }
    }
}

/// The picture large: fetched when opened, with progress, then fitted to the screen. Pinch zooms it.
private struct PictureLarge: View {
    let file: ChatFile
    let close: () -> Void
    @State private var model: PictureViewModel
    @State private var zoom: CGFloat = 1
    @State private var base: CGFloat = 1

    init(file: ChatFile, service: PictureService, close: @escaping () -> Void) {
        self.file = file
        self.close = close
        _model = State(initialValue: PictureViewModel(file: file, service: service))
    }

    var body: some View {
        ZStack(alignment: .topTrailing) {
            Color.black.ignoresSafeArea()
            switch model.state {
            case .loaded(let data):
                if let image = UIImage(data: data) {
                    ScrollView([.horizontal, .vertical], showsIndicators: false) {
                        Image(uiImage: image).resizable().scaledToFit()
                            .containerRelativeFrame([.horizontal, .vertical]) { length, _ in length * zoom }
                    }
                    .gesture(MagnifyGesture()
                        .onChanged { zoom = min(5, max(1, base * $0.magnification)) }
                        .onEnded { _ in base = zoom })
                } else {
                    message("This picture could not be shown.")
                }
            case .loading(let progress):
                VStack(spacing: 12) {
                    ProgressView(value: progress).tint(.white).frame(width: 160)
                    Text("\(file.name) \u{b7} \(ChatFile.sizeText(file.size))").font(.footnote).foregroundStyle(.white.opacity(0.7))
                }
            case .failed:
                VStack(spacing: 12) {
                    message("This picture could not be loaded.")
                    Button("Try again") { Task { await model.run() } }.buttonStyle(.bordered).tint(.white)
                }
            }
            Button(action: close) {
                Image(systemName: "xmark.circle.fill").font(.title).foregroundStyle(.white.opacity(0.85)).padding()
            }
            .accessibilityLabel("Close")
            .accessibilityIdentifier("picture.close")
        }
        .task { await model.run() }
    }

    private func message(_ text: String) -> some View {
        Text(text).foregroundStyle(.white.opacity(0.8))
    }
}
