import GolemKit
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

// Pictures and files in the composer. The "+" opens a sheet with three choices: take a photo, pick from the
// photo library, choose a file. What is chosen shows as a tile above the field with its progress and a cross.
// A tile that failed says why and can be tried again; the message goes without it.

/// The "+" at the left of the field and the sheet it opens.
struct AddFilesButton: View {
    let draft: DraftFiles
    @State private var showSheet = false
    @State private var next: Choice?
    @State private var showCamera = false
    @State private var showLibrary = false
    @State private var showFiles = false
    @State private var picked: [PhotosPickerItem] = []

    enum Choice { case camera, library, files }

    private var room: Int { max(1, DraftFiles.maxFiles - draft.files.count) }

    var body: some View {
        Button {
            showSheet = true
        } label: {
            Image(systemName: "plus").font(.system(size: 17, weight: .semibold)).foregroundStyle(Theme.muted)
                .frame(width: 36, height: 36)
        }
        .accessibilityLabel("Add a picture or file")
        .accessibilityIdentifier("composer.add")
        .sheet(isPresented: $showSheet, onDismiss: openChoice) {
            AddSheet { choice in
                next = choice
                showSheet = false
            }
            .presentationDetents([.height(250)])
        }
        .fullScreenCover(isPresented: $showCamera) {
            CameraPicker { data in
                if let data { draft.add(data: data, name: "Photo \(Self.stamp()).jpg", isPicture: true) }
                showCamera = false
            }
            .ignoresSafeArea()
        }
        .photosPicker(isPresented: $showLibrary, selection: $picked, maxSelectionCount: room, matching: .images)
        .onChange(of: picked) { _, items in
            guard !items.isEmpty else { return }
            picked = []
            Task { await load(items) }
        }
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            if case .success(let urls) = result { Task { await load(urls) } }
        }
    }

    /// The sheet is gone; the picker the person chose comes up now, so two never fight for the screen.
    private func openChoice() {
        guard let choice = next else { return }
        next = nil
        switch choice {
        case .camera: showCamera = true
        case .library: showLibrary = true
        case .files: showFiles = true
        }
    }

    private func load(_ items: [PhotosPickerItem]) async {
        for (index, item) in items.enumerated() {
            if let data = try? await item.loadTransferable(type: Data.self) {
                draft.add(data: data, name: "Photo \(Self.stamp()) \(index + 1)", isPicture: true)
            } else {
                draft.addFailure(name: "Picture", reason: "The picture could not be read.")
            }
        }
    }

    private func load(_ urls: [URL]) async {
        for url in urls {
            let name = url.lastPathComponent
            let opened = url.startAccessingSecurityScopedResource()
            let data = await Task.detached { try? Data(contentsOf: url) }.value
            if opened { url.stopAccessingSecurityScopedResource() }
            guard let data else {
                draft.addFailure(name: name, reason: "The file could not be read.")
                continue
            }
            let isPicture = UTType(filenameExtension: url.pathExtension)?.conforms(to: .image) ?? false
            draft.add(data: data, name: name, isPicture: isPicture)
        }
    }

    private static func stamp() -> String {
        let formatter = DateFormatter()
        formatter.dateFormat = "yyyy-MM-dd HH.mm.ss"
        return formatter.string(from: Date())
    }
}

/// The three choices.
private struct AddSheet: View {
    let choose: (AddFilesButton.Choice) -> Void
    private let hasCamera = UIImagePickerController.isSourceTypeAvailable(.camera)

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Add to your message").font(.headline).padding(.horizontal, 20).padding(.top, 20).padding(.bottom, 8)
            row("Take a photo", hasCamera ? nil : "No camera on this device", "camera", .camera, enabled: hasCamera, id: "composer.add.camera")
            row("Photo library", nil, "photo.on.rectangle", .library, enabled: true, id: "composer.add.library")
            row("Choose a file", nil, "doc", .files, enabled: true, id: "composer.add.file")
            Spacer(minLength: 0)
        }
    }

    private func row(_ title: String, _ note: String?, _ icon: String, _ choice: AddFilesButton.Choice, enabled: Bool, id: String) -> some View {
        Button {
            choose(choice)
        } label: {
            HStack(spacing: 14) {
                Image(systemName: icon).frame(width: 26).foregroundStyle(Theme.clay)
                VStack(alignment: .leading, spacing: 1) {
                    Text(title).foregroundStyle(Theme.ink)
                    if let note { Text(note).font(.footnote).foregroundStyle(Theme.muted) }
                }
                Spacer()
            }
            .padding(.horizontal, 20).padding(.vertical, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .opacity(enabled ? 1 : 0.5)
        .accessibilityIdentifier(id)
    }
}

/// The system camera. It gives back a JPEG, or nil when the person cancels.
private struct CameraPicker: UIViewControllerRepresentable {
    let done: (Data?) -> Void

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(done: done) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let done: (Data?) -> Void
        init(done: @escaping (Data?) -> Void) { self.done = done }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            let image = info[.originalImage] as? UIImage
            done(image?.jpegData(compressionQuality: 0.9))
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { done(nil) }
    }
}

// MARK: - The tiles

/// The tiles of a draft, in a row above the field, with a calm line when something could not be added.
struct DraftFileTiles: View {
    let draft: DraftFiles

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !draft.files.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(draft.files) { file in
                            DraftTile(file: file, remove: { draft.remove(file.id) }, retry: { draft.retry(file.id) })
                        }
                    }
                    .padding(.horizontal, 12)
                }
                .accessibilityIdentifier("composer.files")
            }
            if let notice = draft.notice {
                Text(notice).font(.footnote).foregroundStyle(Theme.muted).padding(.horizontal, 16)
                    .accessibilityIdentifier("composer.files.notice")
            }
        }
    }
}

private struct DraftTile: View {
    let file: DraftFile
    let remove: () -> Void
    let retry: () -> Void

    private var failed: Bool { if case .failed = file.phase { true } else { false } }

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 8) {
                thumb
                VStack(alignment: .leading, spacing: 1) {
                    Text(file.name).font(.system(size: 13)).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
                    Text(file.detail).font(.system(size: 11)).foregroundStyle(failed ? Theme.bad : Theme.muted).lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(width: 112, alignment: .leading)
            }
            if case .uploading(let value) = file.phase {
                ProgressView(value: value).tint(Theme.clay)
            } else if case .shrinking = file.phase {
                ProgressView().controlSize(.mini)
            } else if failed {
                Button("Retry", action: retry).font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.clay)
                    .accessibilityIdentifier("composer.file.retry.\(file.id)")
            }
        }
        .padding(8)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(failed ? Theme.bad.opacity(0.5) : Theme.line))
        .overlay(alignment: .topTrailing) {
            Button(action: remove) {
                Image(systemName: "xmark.circle.fill").font(.system(size: 18)).foregroundStyle(Theme.muted)
                    .background(Circle().fill(Theme.card))
            }
            .offset(x: 6, y: -6)
            .accessibilityLabel("Remove \(file.name)")
            .accessibilityIdentifier("composer.file.remove.\(file.id)")
        }
        .padding(.top, 6)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("composer.file.\(file.id)")
    }

    @ViewBuilder private var thumb: some View {
        if let data = file.thumbnail, let image = UIImage(data: data) {
            Image(uiImage: image).resizable().scaledToFill().frame(width: 44, height: 44).clipShape(RoundedRectangle(cornerRadius: 8))
        } else {
            Text(file.isPicture ? "IMG" : ChatFile(id: "", name: file.name, mime: "", size: 0).mark)
                .font(.system(size: 10, weight: .semibold)).foregroundStyle(Theme.muted)
                .frame(width: 44, height: 44)
                .background(Theme.paper, in: RoundedRectangle(cornerRadius: 8))
                .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.line))
        }
    }
}
