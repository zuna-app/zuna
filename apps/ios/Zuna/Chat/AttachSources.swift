import AVFoundation
import Photos
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers
import ZunaModels

// Where the attach sheet's photos and videos come from: the camera live in its tile, the system's
// camera, and the phone's library, for AttachSheet.swift's grid.

// MARK: The camera

/// What the back camera sees, live in its tile, as Telegram shows it. It only starts where Zuna
/// may use the camera already: the menu doesn't ask for it until the tile's tapped.
@MainActor
@Observable
final class CameraFeed {
    private(set) var running = false

    /// Made when first used: the sheet makes a CameraFeed each time it's drawn again, and keeps the first.
    @ObservationIgnored private lazy var session = AVCaptureSession()
    @ObservationIgnored private(set) lazy var preview: AVCaptureVideoPreviewLayer = {
        let layer = AVCaptureVideoPreviewLayer(session: session)
        layer.videoGravity = .resizeAspectFill
        return layer
    }()
    @ObservationIgnored private let queue = DispatchQueue(label: "chat.zuna.camera-tile")
    /// Keeps the picture level with the screen as the phone turns.
    @ObservationIgnored private var rotation: AVCaptureDevice.RotationCoordinator?
    @ObservationIgnored private var rotationWatch: NSKeyValueObservation?

    func start() {
        guard !running, AVCaptureDevice.authorizationStatus(for: .video) == .authorized else { return }
        if session.inputs.isEmpty {
            guard let camera = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
                  let input = try? AVCaptureDeviceInput(device: camera), session.canAddInput(input) else { return }
            session.beginConfiguration()
            session.sessionPreset = .medium
            session.addInput(input)
            session.commitConfiguration()
            let rotation = AVCaptureDevice.RotationCoordinator(device: camera, previewLayer: preview)
            self.rotation = rotation
            preview.connection?.videoRotationAngle = rotation.videoRotationAngleForHorizonLevelPreview
            rotationWatch = rotation.observe(\.videoRotationAngleForHorizonLevelPreview, options: [.new]) { [weak self] coordinator, _ in
                let angle = coordinator.videoRotationAngleForHorizonLevelPreview
                Task { @MainActor in self?.preview.connection?.videoRotationAngle = angle }
            }
        }
        running = true
        // Starting and stopping take a while, so they're done off the main thread, as Apple says.
        nonisolated(unsafe) let session = session
        queue.async { session.startRunning() }
    }

    func stop() {
        guard running else { return }
        running = false
        nonisolated(unsafe) let session = session
        queue.async { session.stopRunning() }
    }
}

/// The system's camera, for a photo or a video, handing back a file of what it took, or nil.
struct CameraPicker: UIViewControllerRepresentable {
    let done: (URL?) -> Void

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.mediaTypes = [UTType.image.identifier, UTType.movie.identifier]
        picker.videoQuality = .typeHigh
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ picker: UIImagePickerController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(done: done) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let done: (URL?) -> Void

        init(done: @escaping (URL?) -> Void) {
            self.done = done
        }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            done(CameraPicker.save(info))
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            done(nil)
        }
    }

    /// What was taken, in a file named for when: a photo drawn upright, as not every app reads
    /// which way a photo's turned from its tags, or the video as it is.
    static func save(_ info: [UIImagePickerController.InfoKey: Any]) -> URL? {
        if let movie = info[.mediaURL] as? URL {
            guard let target = file("Video", movie.pathExtension.isEmpty ? "mov" : movie.pathExtension.lowercased()),
                  (try? FileManager.default.copyItem(at: movie, to: target)) != nil else { return nil }
            return target
        }
        guard let image = info[.originalImage] as? UIImage else { return nil }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let jpeg = UIGraphicsImageRenderer(size: image.size, format: format).jpegData(withCompressionQuality: 0.9) { _ in
            image.draw(in: CGRect(origin: .zero, size: image.size))
        }
        return write(jpeg)
    }

    #if DEBUG
    /// Coloured bars in place of a photo, as the simulator has no camera.
    static func fakePhoto() -> URL? {
        let size = CGSize(width: 1200, height: 900)
        let colors: [UIColor] = [.systemRed, .systemOrange, .systemYellow, .systemGreen, .systemTeal, .systemBlue, .systemPurple]
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let jpeg = UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.9) { context in
            let width = size.width / CGFloat(colors.count)
            for (index, color) in colors.enumerated() {
                color.setFill()
                context.fill(CGRect(x: CGFloat(index) * width, y: 0, width: width + 1, height: size.height))
            }
        }
        return write(jpeg)
    }
    #endif

    private static func write(_ jpeg: Data) -> URL? {
        guard let target = file("Photo", "jpg"), (try? jpeg.write(to: target)) != nil else { return nil }
        return target
    }

    /// "Photo 2026-11-07 at 16.05.12.jpg", in a folder of its own.
    private static func file(_ kind: String, _ type: String) -> URL? {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        guard (try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)) != nil else { return nil }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd 'at' HH.mm.ss"
        return folder.appendingPathComponent("\(kind) \(formatter.string(from: .now)).\(type)")
    }
}

// MARK: The library

/// This phone's photos and videos, for the grid, once Zuna may see them.
@MainActor
@Observable
final class PhotoLibrary: NSObject, PHPhotoLibraryChangeObserver {
    struct Album: Identifiable {
        let id: String
        let title: String
        let collection: PHAssetCollection
    }

    private(set) var status = PHPhotoLibrary.authorizationStatus(for: .readWrite)
    private(set) var assets = PHFetchResult<PHAsset>()
    private(set) var albums: [Album] = []
    /// The album shown, or nil for Recents: everything, newest first.
    var album: Album? {
        didSet { fetch() }
    }
    private var observing = false

    var allowed: Bool { status == .authorized || status == .limited }

    /// Asks to see the library the first time, as Telegram does when its menu opens.
    func start() async {
        if status == .notDetermined {
            status = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
        }
        guard allowed else { return }
        if !observing {
            PHPhotoLibrary.shared().register(self)
            observing = true
        }
        loadAlbums()
        fetch()
    }

    deinit {
        PHPhotoLibrary.shared().unregisterChangeObserver(self)
    }

    nonisolated func photoLibraryDidChange(_ changeInstance: PHChange) {
        Task { @MainActor in
            self.loadAlbums()
            self.fetch()
        }
    }

    /// Where only some photos are shared, lets the person change which.
    func manage() {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first { $0.activationState == .foregroundActive }
        var top = scene?.windows.first(where: \.isKeyWindow)?.rootViewController
        while let presented = top?.presentedViewController { top = presented }
        if let top { PHPhotoLibrary.shared().presentLimitedLibraryPicker(from: top) }
    }

    private static var mediaOptions: PHFetchOptions {
        let options = PHFetchOptions()
        options.predicate = NSPredicate(format: "mediaType == %d || mediaType == %d", PHAssetMediaType.image.rawValue, PHAssetMediaType.video.rawValue)
        options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
        return options
    }

    private func fetch() {
        guard allowed else { return }
        if let album {
            assets = PHAsset.fetchAssets(in: album.collection, options: Self.mediaOptions)
        } else {
            assets = PHAsset.fetchAssets(with: Self.mediaOptions)
        }
    }

    /// Favorites, the kinds Photos sorts out, and the person's own albums, leaving out empty ones.
    private func loadAlbums() {
        var collections: [PHAssetCollection] = []
        for subtype: PHAssetCollectionSubtype in [.smartAlbumFavorites, .smartAlbumVideos, .smartAlbumSelfPortraits, .smartAlbumScreenshots] {
            PHAssetCollection.fetchAssetCollections(with: .smartAlbum, subtype: subtype, options: nil).enumerateObjects { collection, _, _ in
                collections.append(collection)
            }
        }
        PHAssetCollection.fetchAssetCollections(with: .album, subtype: .albumRegular, options: nil).enumerateObjects { collection, _, _ in
            collections.append(collection)
        }
        let any = Self.mediaOptions
        any.fetchLimit = 1
        albums = collections
            .filter { PHAsset.fetchAssets(in: $0, options: any).count > 0 }
            .map { Album(id: $0.localIdentifier, title: $0.localizedTitle ?? t("media.library.album"), collection: $0) }
        if let album, !albums.contains(where: { $0.id == album.id }) { self.album = nil }
    }

    /// Copies a photo or video out of the library as its file, edited if it was, from iCloud if it's only there.
    nonisolated static func export(_ id: String) async throws -> URL {
        guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject else {
            throw CocoaError(.fileNoSuchFile)
        }
        let video = asset.mediaType == .video
        let resources = PHAssetResource.assetResources(for: asset)
        let original = resources.first { $0.type == (video ? .video : .photo) }
        guard let resource = resources.first(where: { $0.type == (video ? .fullSizeVideo : .fullSizePhoto) }) ?? original else {
            throw CocoaError(.fileNoSuchFile)
        }
        // An edit's file is called FullSizeRender, so it takes the original's name.
        let base = ((original ?? resource).originalFilename as NSString).deletingPathExtension
        let name = base + "." + (resource.originalFilename as NSString).pathExtension
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let target = folder.appendingPathComponent(name)
        let options = PHAssetResourceRequestOptions()
        options.isNetworkAccessAllowed = true
        try await PHAssetResourceManager.default().writeData(for: resource, toFile: target, options: options)
        return target
    }
}
