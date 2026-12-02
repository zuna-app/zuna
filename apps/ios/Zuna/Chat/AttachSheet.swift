import AVFoundation
import Photos
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers
import ZunaModels

/// Something picked in the attach menu's grid: a photo or video in the library, or one just taken.
enum AttachPick: Hashable {
    case asset(String)
    case taken(URL)
}

/// The attach menu, laid out as Telegram's: the camera, then this phone's photos and
/// videos, newest first, numbered in the order they're picked, with a caption and Send
/// once some are, and tabs below for files and this device's location. What Telegram
/// has there and Zuna doesn't, such as polls and contacts, isn't. Where this person's
/// role may not send files, only the location.
struct AttachSheet: View {
    let serverId: String
    let conversation: ConversationView
    /// What's written in the message box, which goes as the caption, as in Telegram.
    @Binding var caption: String
    /// How many more files the message can take, as some may wait in the message box already.
    let room: Int
    /// This person's role may send files here: otherwise there's only the location to send.
    var files = true
    /// Puts files in the message box and sends it, as its Send does.
    let send: ([URL]) async -> Void
    /// Puts files in the message box, to send from there; scoped for ones from Files.
    let stage: (_ urls: [URL], _ scoped: Bool) async -> Void
    let paste: () -> Void

    enum Page: Hashable { case gallery, file, location }

    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Namespace private var tabs
    @State private var page = Page.gallery
    @State private var library = PhotoLibrary()
    /// The photos and videos picked, in the order they were.
    @State private var picked: [AttachPick] = []
    /// What the camera took here, newest first, shown after it in the grid.
    @State private var taken: [URL] = []
    @State private var feed = CameraFeed()
    @State private var shooting = false
    @State private var cameraProblem: String?
    @State private var sending = false
    /// Copying what's picked out of the library, which can take a while for what's only in iCloud, and can be let go.
    @State private var sendTask: Task<Void, Never>?
    @State private var choosingPhotos = false
    @State private var photos: [PhotosPickerItem] = []
    @State private var choosingFiles = false

    #if DEBUG
    /// UI tests take a made-up picture instead: the simulator has no camera.
    private var fakeCamera: Bool { VoiceTesting.fakeCamera }
    #else
    private var fakeCamera: Bool { false }
    #endif

    /// A phone without a camera, such as the simulator, shows no tile for it, as Telegram doesn't.
    private var hasCamera: Bool { fakeCamera || UIImagePickerController.isSourceTypeAvailable(.camera) }

    /// The page on show: the one picked, or the location alone where no files may go.
    private var shown: Page { files ? page : .location }

    /// The camera's tile shows what it sees, unless something else has the camera.
    private var previewing: Bool { hasCamera && !fakeCamera && shown == .gallery && !shooting && !model.voice.inCall }

    var body: some View {
        NavigationStack {
            Group {
                switch shown {
                case .gallery:
                    GalleryPage(
                        library: library,
                        picked: $picked,
                        taken: taken,
                        room: room,
                        camera: hasCamera ? (previewing ? .live(feed) : .still) : nil,
                        openCamera: { Task { await openCamera() } },
                        choosePhotos: choosePhotos
                    )
                case .file:
                    filePage
                case .location:
                    AttachLocationPage(serverId: serverId, conversationKey: conversation.key)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Theme.bg1)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                // No tabs where there's only the location.
                if files {
                    if picked.isEmpty { tabBar } else { captionBar }
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    // Also while copying from iCloud, which without a network could wait for good.
                    Button(t("common.cancel")) {
                        sendTask?.cancel()
                        dismiss()
                    }
                }
                ToolbarItem(placement: .principal) { title }.withoutSharedBackground()
            }
        }
        .presentationDetents([.medium, .large])
        .presentationContentInteraction(.resizes)
        .presentationBackground(Theme.bg1)
        .interactiveDismissDisabled(sending)
        .onDisappear { sendTask?.cancel() }
        .animation(.snappy(duration: 0.25), value: picked.isEmpty)
        // Asking for the photos only where they may be sent.
        .task { if files { await library.start() } }
        // The camera only runs while its tile can be seen, and lets go of it for the camera itself.
        .task(id: previewing) {
            if previewing { feed.start() } else { feed.stop() }
        }
        .onDisappear { feed.stop() }
        .fullScreenCover(isPresented: $shooting) {
            CameraPicker { url in
                shooting = false
                if let url { add(url) }
            }
            .ignoresSafeArea()
        }
        .alert(cameraProblem ?? "", isPresented: $cameraProblem.isPresent()) {
            Button(t("common.ok"), role: .cancel) {}
        }
        .photosPicker(isPresented: $choosingPhotos, selection: $photos, maxSelectionCount: max(1, room), matching: .any(of: [.images, .videos]))
        .onChange(of: photos) { _, items in
            guard !items.isEmpty else { return }
            photos = []
            dismiss()
            Task {
                var urls: [URL] = []
                for item in items {
                    if let media = try? await item.loadTransferable(type: PickedMedia.self) { urls.append(media.url) }
                }
                await stage(urls, false)
            }
        }
        .fileImporter(isPresented: $choosingFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            guard case let .success(urls) = result else { return }
            dismiss()
            Task { await stage(urls, true) }
        }
        .accessibilityIdentifier(A11y.Attach.sheet)
    }

    // MARK: Title

    @ViewBuilder
    private var title: some View {
        switch shown {
        case .gallery where library.allowed && !library.albums.isEmpty:
            // Which album the grid shows, as Telegram's Recents.
            Menu {
                Button(t("media.library.recents")) { library.album = nil }
                ForEach(library.albums) { album in
                    Button(album.title) { library.album = album }
                }
            } label: {
                HStack(spacing: 4) {
                    Text(library.album?.title ?? t("media.library.recents")).font(.headline).lineLimit(1)
                    Image(systemName: "chevron.down").font(.system(size: 11, weight: .bold))
                }
                .foregroundStyle(Theme.text1)
            }
            .accessibilityIdentifier(A11y.Attach.albums)
        case .gallery:
            Text(t("composer.attach.gallery")).font(.headline).foregroundStyle(Theme.text1)
        case .file:
            Text(t("composer.attach.file")).font(.headline).foregroundStyle(Theme.text1)
        case .location:
            Text(t("composer.attach.location")).font(.headline).foregroundStyle(Theme.text1)
        }
    }

    // MARK: Tabs

    private var tabBar: some View {
        HStack(spacing: 0) {
            tab(.gallery, t("composer.attach.gallery"), "photo.fill", id: "Gallery")
            tab(.file, t("composer.attach.file"), "doc.fill", id: "File")
            tab(.location, t("composer.attach.location"), "location.fill", id: "Location")
        }
        .padding(4)
        .glassCapsule(interactive: false)
        .padding(.horizontal, 40)
        .padding(.bottom, 8)
        .transition(.move(edge: .bottom).combined(with: .opacity))
    }

    /// A tab, named in the person's language, and for the tests by its id, which stays in English.
    private func tab(_ which: Page, _ label: String, _ icon: String, id: String) -> some View {
        let selected = page == which
        return Button {
            withAnimation(.snappy(duration: 0.25)) { page = which }
        } label: {
            VStack(spacing: 2) {
                Image(systemName: icon).font(.system(size: 18)).frame(height: 24)
                Text(label).font(.system(size: 10, weight: .semibold))
            }
            .foregroundStyle(selected ? model.settings.accent.text : Theme.text2)
            .frame(maxWidth: .infinity, minHeight: 46)
            .background {
                if selected {
                    Capsule().fill(Color.white.opacity(0.1)).matchedGeometryEffect(id: "tab", in: tabs)
                }
            }
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier(A11y.Attach.tab(id))
    }

    // MARK: Caption and Send

    /// In place of the tabs once something's picked, as in Telegram.
    private var captionBar: some View {
        HStack(alignment: .bottom, spacing: 8) {
            TextField(t("composer.attach.captionPlaceholder"), text: $caption, axis: .vertical)
                .lineLimit(1...5)
                .font(.body)
                .foregroundStyle(Theme.text1)
                .padding(.vertical, 8)
                .padding(.horizontal, 14)
                .background(Theme.bg2, in: .rect(cornerRadius: 19, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 19, style: .continuous).stroke(Theme.line))
                .accessibilityLabel(t("composer.attach.caption"))
                .accessibilityIdentifier(A11y.Attach.caption)
            Button(action: sendPicked) {
                ZStack {
                    if sending {
                        ProgressView().tint(model.settings.accent.onAccent)
                    } else {
                        Image(systemName: "arrow.up").font(.system(size: 17, weight: .bold))
                    }
                }
                .foregroundStyle(model.settings.accent.onAccent)
                .frame(width: 36, height: 36)
                .background(model.settings.accent.color, in: .circle)
                .overlay(alignment: .topTrailing) {
                    Text("\(picked.count)")
                        .font(.system(size: 11, weight: .bold))
                        .monospacedDigit()
                        .foregroundStyle(model.settings.accent.onAccent)
                        .padding(.horizontal, 4)
                        .frame(minWidth: 18, minHeight: 18)
                        .background(model.settings.accent.color, in: .capsule)
                        .overlay(Capsule().stroke(Theme.bg1, lineWidth: 2))
                        .offset(x: 6, y: -6)
                        .contentTransition(.numericText())
                }
            }
            .buttonStyle(.plain)
            .disabled(sending)
            .padding(.bottom, 1)
            .accessibilityLabel(t("composer.attach.send", ["count": picked.count]))
            .accessibilityIdentifier(A11y.Attach.send)
        }
        .padding(.leading, 8)
        // Room for the count, which stands out past Send.
        .padding(.trailing, 14)
        .padding(.vertical, 6)
        .background(Theme.bg1)
        .overlay(alignment: .top) { Divider().overlay(Theme.line) }
        .transition(.move(edge: .bottom).combined(with: .opacity))
    }

    /// Copies what's picked out of the library and sends it with the caption, which may take a moment for what's only in iCloud.
    private func sendPicked() {
        sending = true
        let picks = picked
        sendTask = Task {
            var urls: [URL] = []
            for pick in picks {
                switch pick {
                case let .asset(id):
                    do {
                        urls.append(try await PhotoLibrary.export(id))
                    } catch {
                        if !Task.isCancelled { model.toast(t("composer.attach.addFailed", ["error": error.localizedDescription]), .error) }
                    }
                case let .taken(url):
                    urls.append(url)
                }
                if Task.isCancelled { return }
            }
            guard !urls.isEmpty, !Task.isCancelled else {
                sending = false
                return
            }
            await send(urls)
            dismiss()
        }
    }

    /// Photos' own picker, once there's room for what it picks.
    private func choosePhotos() {
        if roomLeft() { choosingPhotos = true }
    }

    /// Whether the message can take another file, saying why not when it can't.
    private func roomLeft() -> Bool {
        guard room <= 0 else { return true }
        model.toast(t("composer.attach.full", ["count": OutgoingFiles.limit]))
        return false
    }

    // MARK: Camera

    /// The system's camera, for a photo or a video, asking for it the first time.
    private func openCamera() async {
        // A call has the camera and the microphone, as for video messages.
        if model.voice.inCall {
            cameraProblem = t("composer.attach.cameraInCall")
            return
        }
        #if DEBUG
        if fakeCamera {
            if let url = CameraPicker.fakePhoto() { add(url) }
            return
        }
        #endif
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .notDetermined:
            guard await AVCaptureDevice.requestAccess(for: .video) else { return }
        case .denied, .restricted:
            cameraProblem = RoundRecorder.Failure.camera.errorDescription
            return
        default:
            break
        }
        shooting = true
    }

    /// What the camera took goes first after it in the grid, picked, as Telegram's does.
    private func add(_ url: URL) {
        withAnimation(.snappy(duration: 0.25)) {
            taken.insert(url, at: 0)
            if picked.count < room { picked.append(.taken(url)) }
        }
    }

    // MARK: File

    private var filePage: some View {
        ScrollView {
            VStack(spacing: 0) {
                fileRow(t("composer.attach.choosePhotos"), "photo.on.rectangle", A11y.Attach.photos, action: choosePhotos)
                Divider().overlay(Theme.line).padding(.leading, 60)
                fileRow(t("composer.attach.chooseFiles"), "folder", A11y.Attach.files) {
                    if roomLeft() { choosingFiles = true }
                }
                if UIPasteboard.general.hasImages {
                    Divider().overlay(Theme.line).padding(.leading, 60)
                    fileRow(t("composer.attach.pasteImage"), "doc.on.clipboard", A11y.Attach.paste) {
                        paste()
                        dismiss()
                    }
                }
            }
            .background(Theme.bg2, in: .rect(cornerRadius: 12))
            .padding(16)
        }
    }

    private func fileRow(_ label: String, _ icon: String, _ id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 14) {
                Image(systemName: icon)
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(model.settings.accent.onAccent)
                    .frame(width: 32, height: 32)
                    .background(model.settings.accent.color, in: .rect(cornerRadius: 8, style: .continuous))
                Text(label).foregroundStyle(model.settings.accent.text)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 52)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(id)
    }
}

// MARK: Gallery

/// The camera's tile: what it sees, or only its icon while something else has it.
private enum CameraShown {
    case live(CameraFeed)
    case still

    var feed: CameraFeed? {
        if case let .live(feed) = self { feed } else { nil }
    }
}

/// The grid: the camera, what it took, then the library's photos and videos, or why there are none.
private struct GalleryPage: View {
    let library: PhotoLibrary
    @Binding var picked: [AttachPick]
    let taken: [URL]
    let room: Int
    /// The camera's tile, where the phone has a camera.
    let camera: CameraShown?
    let openCamera: () -> Void
    /// The system's photo picker, which needs no access to the library.
    let choosePhotos: () -> Void

    /// Three across on a phone, as Telegram's, and more on an iPad.
    private let columns = [GridItem(.adaptive(minimum: 110), spacing: 2)]

    var body: some View {
        if library.status == .notDetermined {
            Color.clear
        } else {
            grid
        }
    }

    private var grid: some View {
        ScrollView {
            if room <= 0 {
                Text(t("composer.attach.full", ["count": OutgoingFiles.limit]))
                    .font(.footnote)
                    .foregroundStyle(Theme.text2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
            }
            if library.status == .limited {
                HStack(spacing: 12) {
                    Text(t("composer.attach.limitedAccess"))
                        .font(.footnote)
                        .foregroundStyle(Theme.text2)
                    Spacer(minLength: 0)
                    Button(t("composer.attach.manage")) { library.manage() }
                        .font(.footnote.weight(.semibold))
                        .accessibilityIdentifier(A11y.Attach.manage)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
            }
            LazyVGrid(columns: columns, spacing: 2) {
                if let camera {
                    CameraTile(feed: camera.feed, open: openCamera)
                }
                ForEach(Array(taken.enumerated()), id: \.element) { index, url in
                    let number = number(.taken(url))
                    TakenTile(url: url, number: number, full: number == nil && picked.count >= room) {
                        toggle(.taken(url))
                    }
                    .accessibilityIdentifier(A11y.Attach.taken(index))
                }
                if library.allowed {
                    ForEach(0..<library.assets.count, id: \.self) { index in
                        let asset = library.assets.object(at: index)
                        let number = number(.asset(asset.localIdentifier))
                        GalleryTile(asset: asset, number: number, full: number == nil && picked.count >= room) {
                            toggle(.asset(asset.localIdentifier))
                        }
                        .accessibilityIdentifier(A11y.Attach.tile(index))
                    }
                }
            }
            if !library.allowed {
                denied
            } else if library.assets.count == 0 {
                Text(library.status == .limited ? t("composer.attach.nonePicked") : t("composer.attach.empty"))
                    .font(.subheadline)
                    .foregroundStyle(Theme.text3)
                    .padding(.top, 24)
            }
        }
        .sensoryFeedback(.selection, trigger: picked)
    }

    private func number(_ pick: AttachPick) -> Int? {
        picked.firstIndex(of: pick).map { $0 + 1 }
    }

    private func toggle(_ pick: AttachPick) {
        if let index = picked.firstIndex(of: pick) {
            picked.remove(at: index)
        } else if picked.count < room {
            picked.append(pick)
        }
    }

    private var denied: some View {
        VStack(spacing: 12) {
            Image(systemName: "photo.on.rectangle.angled")
                .font(.system(size: 40))
                .foregroundStyle(Theme.text3)
            Text(t("composer.attach.deniedTitle"))
                .font(.headline)
                .foregroundStyle(Theme.text1)
            Text(t("composer.attach.deniedBody"))
                .font(.footnote)
                .multilineTextAlignment(.center)
                .foregroundStyle(Theme.text2)
            Button(t("common.openSettings")) {
                if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
            }
            .font(.subheadline.weight(.semibold))
            .padding(.top, 4)
            Button(t("composer.attach.choosePhotos"), action: choosePhotos)
                .font(.subheadline.weight(.semibold))
                .accessibilityIdentifier(A11y.Attach.photos)
        }
        .padding(32)
        .frame(maxWidth: .infinity)
    }
}

/// The grid's first square, as Telegram's: what the camera sees, once Zuna may use it, and a tap opens it.
private struct CameraTile: View {
    let feed: CameraFeed?
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            Theme.bg3
                .aspectRatio(1, contentMode: .fit)
                .overlay {
                    if let feed, feed.running {
                        CameraPreview(preview: feed.preview)
                    }
                }
                .clipped()
                .overlay {
                    Image(systemName: "camera.fill")
                        .font(.system(size: 24))
                        .foregroundStyle(.white)
                        .shadow(color: .black.opacity(0.5), radius: 3)
                }
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(t("composer.attach.camera"))
        .accessibilityHint(t("composer.attach.cameraHint"))
        .accessibilityIdentifier(A11y.Attach.camera)
    }
}

/// A square of the grid: a picture, a video's length, and the mark a tap toggles, numbered in the order picked.
private struct PickTile: View {
    let image: UIImage?
    /// A video's length, in its corner.
    let duration: Double?
    let number: Int?
    /// The message has all it can take, so this one can't be picked.
    let full: Bool
    let label: String
    let toggle: () -> Void

    @Environment(AppModel.self) private var model

    var body: some View {
        Button(action: toggle) {
            Theme.bg2
                .aspectRatio(1, contentMode: .fit)
                .overlay {
                    if let image {
                        Image(uiImage: image).resizable().scaledToFill()
                    }
                }
                .clipped()
                .overlay(alignment: .bottomTrailing) {
                    if let duration {
                        Text(Format.duration(duration))
                            .font(.caption2.weight(.semibold))
                            .monospacedDigit()
                            .foregroundStyle(.white)
                            .shadow(color: .black.opacity(0.6), radius: 2)
                            .padding(5)
                    }
                }
                .overlay(alignment: .topTrailing) { check.padding(5) }
                .opacity(full ? 0.45 : 1)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityValue(number.map { t("composer.attach.pickedNumber", ["number": $0]) } ?? "")
        .accessibilityAddTraits(number != nil ? .isSelected : [])
    }

    private var check: some View {
        ZStack {
            if let number {
                Circle().fill(model.settings.accent.color)
                Text("\(number)")
                    .font(.system(size: 13, weight: .bold))
                    .monospacedDigit()
                    .foregroundStyle(model.settings.accent.onAccent)
            } else {
                Circle().fill(Color.black.opacity(0.15))
            }
            Circle().stroke(Color.white, lineWidth: 1.5)
        }
        .frame(width: 24, height: 24)
        .shadow(color: .black.opacity(0.25), radius: 2)
        .scaleEffect(number != nil ? 1 : 0.92)
        .animation(.spring(duration: 0.25, bounce: 0.4), value: number)
    }
}

/// A photo or video in the library.
private struct GalleryTile: View {
    let asset: PHAsset
    let number: Int?
    let full: Bool
    let toggle: () -> Void

    @State private var image: UIImage?

    private var video: Bool { asset.mediaType == .video }

    var body: some View {
        PickTile(image: image, duration: video ? asset.duration : nil, number: number, full: full, label: label, toggle: toggle)
            .task(id: asset.localIdentifier) { await load() }
    }

    private var label: String {
        let length = Format.duration(asset.duration)
        guard let date = asset.creationDate else { return video ? t("composer.attach.video", ["duration": length]) : t("composer.attach.photo") }
        let when = date.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, locale: I18n.locale))
        return video ? t("composer.attach.videoDated", ["duration": length, "date": when]) : t("composer.attach.photoDated", ["date": when])
    }

    /// A blurry picture at once and a sharp one when it's ready, as Photos gives them.
    private func load() async {
        let asset = asset
        let images = AsyncStream<UIImage> { continuation in
            let options = PHImageRequestOptions()
            options.deliveryMode = .opportunistic
            options.resizeMode = .fast
            options.isNetworkAccessAllowed = true
            let request = PHImageManager.default().requestImage(for: asset, targetSize: CGSize(width: 360, height: 360), contentMode: .aspectFill, options: options) { @Sendable image, info in
                if let image { continuation.yield(image) }
                let degraded = info?[PHImageResultIsDegradedKey] as? Bool ?? false
                if !degraded || info?[PHImageErrorKey] != nil || info?[PHImageCancelledKey] as? Bool == true { continuation.finish() }
            }
            continuation.onTermination = { _ in PHImageManager.default().cancelImageRequest(request) }
        }
        for await next in images { image = next }
    }
}

/// A photo or video the camera just took, which goes only into the message, not the library.
private struct TakenTile: View {
    let url: URL
    let number: Int?
    let full: Bool
    let toggle: () -> Void

    @State private var image: UIImage?
    @State private var duration: Double?

    private var video: Bool { UTType(filenameExtension: url.pathExtension)?.conforms(to: .movie) == true }

    var body: some View {
        PickTile(image: image, duration: duration, number: number, full: full, label: label, toggle: toggle)
            .task(id: url) { (image, duration) = await Self.preview(url, video: video) }
    }

    private var label: String {
        guard video else { return t("composer.attach.takenPhoto") }
        return duration.map { t("composer.attach.takenVideoLength", ["duration": Format.duration($0)]) } ?? t("composer.attach.takenVideo")
    }

    nonisolated private static func preview(_ url: URL, video: Bool) async -> (UIImage?, Double?) {
        if !video {
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 360,
            ]
            let thumb = CGImageSourceCreateWithURL(url as CFURL, nil).flatMap { CGImageSourceCreateThumbnailAtIndex($0, 0, options as CFDictionary) }
            return (thumb.map { UIImage(cgImage: $0) }, nil)
        }
        let asset = AVURLAsset(url: url)
        let generator = AVAssetImageGenerator(asset: asset)
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 360, height: 360)
        let frame = try? await generator.image(at: .zero).image
        let duration = try? await asset.load(.duration)
        return (frame.map { UIImage(cgImage: $0) }, duration.map(\.seconds))
    }
}
