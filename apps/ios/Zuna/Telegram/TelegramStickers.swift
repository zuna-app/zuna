import SwiftUI
import ZunaModels

/// The linked Telegram account's own sticker sets, in the picker's Stickers tab, as the desktop's
/// picker has them: a set at a time, its stickers in a grid, one sent as it's tapped. Still
/// stickers show as they are, and animated ones as their still picture. While something is
/// typed in the picker's search, what Telegram finds for it once typing stops (`searchStickers`).
struct TelegramStickers: View {
    @Environment(AppModel.self) private var model
    /// What's typed in the picker's search, trimmed and in lower case.
    let query: String
    let onPick: (TelegramSticker) -> Void
    @State private var sets: [TelegramStickerSet]?
    @State private var shown: String?
    @State private var stickers: [String: [TelegramSticker]] = [:]
    /// What Telegram found, and for what.
    @State private var found: [TelegramSticker] = []
    @State private var foundFor: String?

    /// How long typing has to stop before what's typed goes to Telegram.
    private static let searchAfter: Duration = .milliseconds(300)

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if !query.isEmpty {
                if foundFor != query {
                    ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
                        .accessibilityLabel(t("emoji.searchingStickers"))
                } else if found.isEmpty {
                    ContentUnavailableView(t("emoji.noStickerMatches"), systemImage: "magnifyingglass")
                        .padding(.top, 40)
                } else {
                    grid(found)
                }
            } else if let sets, sets.isEmpty {
                ContentUnavailableView(t("telegram.stickers.none"), systemImage: "face.smiling", description: Text(t("telegram.stickers.noneHint")))
                    .padding(.top, 40)
            } else if let sets {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(sets) { set in
                            Button(set.title) { shown = set.id }
                                .buttonStyle(.bordered)
                                .tint(shown == set.id ? model.settings.accent.color : Theme.text2)
                                .accessibilityIdentifier("telegram.stickers.set.\(set.id)")
                        }
                    }
                    .padding(.horizontal)
                }
                if let shown {
                    if let list = stickers[shown] {
                        grid(list)
                    } else {
                        ProgressView().frame(maxWidth: .infinity).padding(.top, 30)
                    }
                }
            } else {
                ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
            }
        }
        .task {
            let found = (try? await model.core.session(ServerEntry.telegram).getStickerSets()) ?? []
            sets = found
            if shown == nil { shown = found.first?.id }
        }
        .task(id: shown) {
            guard let shown, stickers[shown] == nil else { return }
            stickers[shown] = (try? await model.core.session(ServerEntry.telegram).getStickers(shown)) ?? []
        }
        // A new query cancels the one before, so only what's typed last goes, once typing stops.
        .task(id: query) {
            let asked = query
            guard !asked.isEmpty, foundFor != asked else { return }
            try? await Task.sleep(for: Self.searchAfter)
            guard !Task.isCancelled else { return }
            let list = (try? await model.core.session(ServerEntry.telegram).searchStickers(asked)) ?? []
            guard !Task.isCancelled else { return }
            found = list
            foundFor = asked
        }
    }

    /// Stickers in a grid, each sent as it's tapped.
    private func grid(_ list: [TelegramSticker]) -> some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 76), spacing: 8)], spacing: 8) {
            ForEach(list, id: \.file) { sticker in
                Button { onPick(sticker) } label: {
                    StickerPicture(fileId: sticker.picture)
                        .frame(width: 72, height: 72)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(sticker.emoji.isEmpty ? t("telegram.sticker") : t("telegram.stickers.emoji", ["emoji": sticker.emoji]))
                .accessibilityIdentifier("telegram.stickers.sticker.\(sticker.file)")
            }
        }
        .padding(.horizontal)
    }
}

/// A sticker's picture, downloaded by Telegram's engine and read where it keeps it.
private struct StickerPicture: View {
    @Environment(ImageStore.self) private var images
    let fileId: String
    @State private var image: UIImage?

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image).resizable().scaledToFit()
            } else {
                RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Theme.bg3)
            }
        }
        .task(id: fileId) {
            guard let attachment = Self.attachment(fileId) else { return }
            image = await images.attachment(attachment, serverId: ServerEntry.telegram, size: 144)
        }
    }

    /// A sticker's picture as the attachment the image store loads, by its `tg:` reference.
    static func attachment(_ fileId: String) -> Attachment? {
        let json: [String: Any] = ["fileId": fileId, "key": "", "prefix": "", "chunks": 0, "name": "sticker.webp", "mime": "image/webp", "size": 0, "sticker": true]
        guard let data = try? JSONSerialization.data(withJSONObject: json) else { return nil }
        return try? JSONDecoder().decode(Attachment.self, from: data)
    }
}
