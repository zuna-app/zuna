import SwiftUI
import ZunaModels

/// A message found by search or pinned: sender, time and text; a tap shows it in the chat.
/// A pinned one shows its first photo in the text's place, with its caption under it.
private struct ResultRow<Action: View>: View {
    let message: MessageView
    let server: AppModel.ServerState
    var photo = false
    @ViewBuilder var action: Action

    var body: some View {
        let sender = server.users[message.senderId]
        let picture = photo ? message.attachments.first { $0.mediaKind == .photo } : nil
        let text = plainText(message.text)
        // At the top, as a message in the chat, once a photo makes the row tall.
        HStack(alignment: picture == nil ? .center : .top, spacing: 10) {
            AvatarView(name: sender?.displayName ?? "?", seed: message.senderId, source: sender?.avatar.map { .avatar($0, serverId: server.entry.id) } ?? .none, size: 34)
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text(sender?.displayName ?? t("chat.unknown")).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.nameColor(message.senderId))
                    Text(Format.listTime(message.createdAt)).font(.caption).foregroundStyle(Theme.text3)
                }
                if let picture {
                    PinnedPhoto(attachment: picture, serverId: server.entry.id)
                }
                if picture == nil || !text.isEmpty {
                    Text(text.isEmpty ? Format.attachmentName(message.attachments.first) : text)
                        .font(.subheadline)
                        .foregroundStyle(Theme.text1)
                        .lineLimit(3)
                }
            }
            Spacer(minLength: 0)
            action
        }
        .contentShape(.rect)
    }
}

/// A pinned photo at its own shape, up to 220 by 180 points, as the web's and the native app's:
/// its tiny preview, then the photo itself once it's here, loaded by itself only if it's small
/// enough to be.
private struct PinnedPhoto: View {
    @Environment(ImageStore.self) private var images
    let attachment: Attachment
    let serverId: String
    @State private var image: UIImage?

    private static let most = (width: 220.0, height: 180.0)

    var body: some View {
        let width = max(1, attachment.width ?? 1), height = max(1, attachment.height ?? 1)
        let scale = min(Self.most.width / width, Self.most.height / height)
        let shown = image ?? images.cachedAttachment(attachment)
        Theme.bg3
            .frame(width: max(60, width * scale), height: max(60, height * scale))
            .overlay {
                if let shown {
                    PictureView(image: shown, mode: .fill)
                } else if let thumb = attachment.thumb.flatMap(ImageStore.thumbnail) {
                    Image(uiImage: thumb).resizable().scaledToFill().blur(radius: 8)
                }
            }
            .clipShape(.rect(cornerRadius: 10))
            .accessibilityHidden(true)
            .task(id: attachment.fileId) {
                guard image == nil, attachment.loadsByItself else { return }
                image = await images.attachment(attachment, serverId: serverId, size: Self.most.width)
            }
    }
}

/// Searching one chat, in the index on this device, as the desktop's side panel does.
struct ChatSearchSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let serverId: String
    let conversation: ConversationView
    let server: AppModel.ServerState

    @State private var query = ""
    @State private var results: [SearchResult] = []
    @State private var coverage: SearchCoverage?
    /// From a key press until its results are in, so "No messages found." waits for them.
    @State private var searching = false

    var body: some View {
        let needle = query.trimmingCharacters(in: .whitespaces)
        NavigationStack {
            List {
                if let coverage, coverage.total > 0, coverage.done < coverage.total {
                    Text(t("details.search.partial"))
                        .font(.footnote).foregroundStyle(Theme.text3).listRowBackground(Color.clear)
                }
                if needle.count < 2 {
                    Text(t("details.search.private"))
                        .font(.footnote).foregroundStyle(Theme.text3).frame(maxWidth: .infinity).listRowBackground(Color.clear)
                } else if results.isEmpty, !searching {
                    Text(t("details.search.none")).foregroundStyle(Theme.text2).frame(maxWidth: .infinity).listRowBackground(Color.clear)
                }
                ForEach(results, id: \.message.id) { result in
                    Button {
                        open(result.message)
                    } label: {
                        ResultRow(message: result.message, server: server) { EmptyView() }
                    }
                    .buttonStyle(.plain)
                    .listRowBackground(Theme.bg2)
                    .accessibilityIdentifier(A11y.Chat.result(result.message.id))
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.bg1)
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: t("details.search.placeholder"))
            .navigationTitle(t("chat.header.search"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(t("common.close")) { dismiss() } } }
            .task(id: needle) {
                guard needle.count >= 2, let groupId = conversation.groupId else {
                    results = []
                    searching = false
                    return
                }
                searching = true
                try? await Task.sleep(for: .milliseconds(140))
                guard !Task.isCancelled else { return }
                let session = model.core.session(serverId)
                results = (try? await session.search(needle, groupId: groupId)) ?? []
                coverage = try? await session.searchCoverage()
                searching = false
            }
        }
    }

    /// Back to the chat, at the message, also from the details, where the search is too.
    private func open(_ message: MessageView) {
        dismiss()
        if let index = model.chatPath.firstIndex(of: .chat(conversation.key)) {
            model.chatPath = Array(model.chatPath.prefix(through: index))
        }
        Task { await model.jumpToMessage(serverId, groupId: message.groupId, messageId: message.id, seq: message.seq) }
    }
}

/// Every pinned message on a screen of its own, with Unpin, as the desktop's
/// side panel lists them. A tap goes back to the chat and shows the message.
struct PinnedMessagesView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let conversationKey: String

    @State private var pins: [MessageView]?
    /// Why the pins couldn't be loaded, rather than saying there are none.
    @State private var failed: String?
    @State private var attempt = 0

    var body: some View {
        ZStack {
            if let server = model.activeServer, let conversation = server.conversation(conversationKey) {
                list(server, conversation)
            } else {
                ContentUnavailableView(t("chat.unavailable"), systemImage: "bubble.left.and.exclamationmark.bubble.right")
            }
        }
        .background(Theme.bg0)
        .navigationTitle(t("chat.pinned"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Theme.bg0, for: .navigationBar)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(A11y.Chat.pinsScreen)
    }

    private func list(_ server: AppModel.ServerState, _ conversation: ConversationView) -> some View {
        let serverId = server.entry.id
        // Pinning or unpinning in the chat, here or elsewhere, shows up straight away.
        let signature = conversation.groupId.flatMap { model.list(serverId, $0)?.items.filter { $0.pinnedAt != nil }.map(\.id).joined(separator: ",") } ?? ""
        return List {
            if let failed {
                ContentUnavailableView {
                    Label(t("chat.pins.loadFailed"), systemImage: "pin.slash")
                } description: {
                    Text(failed)
                } actions: {
                    Button(t("common.tryAgain")) { attempt += 1 }
                }
                .listRowBackground(Color.clear)
            } else if pins == nil {
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .listRowBackground(Color.clear)
            } else if pins?.isEmpty == true {
                ContentUnavailableView(t("chat.pins.empty"), systemImage: "pin", description: Text(t("chat.pins.emptyHint")))
                    .listRowBackground(Color.clear)
            }
            ForEach(pins ?? []) { message in
                Button {
                    // Back to the chat itself, past the details this was opened from.
                    if let index = model.chatPath.firstIndex(of: .chat(conversationKey)) {
                        model.chatPath = Array(model.chatPath.prefix(through: index))
                    } else {
                        dismiss()
                    }
                    Task { await model.jumpToMessage(serverId, groupId: message.groupId, messageId: message.id, seq: message.seq) }
                } label: {
                    ResultRow(message: message, server: server, photo: true) {
                        Button {
                            Task {
                                do {
                                    try await model.core.session(serverId).setPinned(message.groupId, id: message.id, pinned: false)
                                    pins?.removeAll { $0.id == message.id }
                                } catch {
                                    model.toast(ErrorText.describe(error), .error)
                                }
                            }
                        } label: {
                            Image(systemName: "pin.slash").foregroundStyle(Theme.text2).frame(width: 32, height: 32)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(t("message.action.unpin"))
                    }
                }
                .buttonStyle(.plain)
                .listRowBackground(Theme.bg1)
                .accessibilityIdentifier(A11y.Chat.result(message.id))
            }
        }
        .scrollContentBackground(.hidden)
        .task(id: "\(conversation.groupId ?? "")|\(signature)|\(attempt)") {
            guard let groupId = conversation.groupId else {
                pins = []
                return
            }
            do {
                pins = try await model.core.session(serverId).loadPins(groupId)
                failed = nil
            } catch {
                if !Task.isCancelled { failed = ErrorText.describe(error) }
            }
        }
    }
}
