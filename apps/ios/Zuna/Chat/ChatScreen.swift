import SwiftUI
import ZunaModels

/// A chat, laid out like Telegram's: who it's with and their status in the
/// middle of the bar, their picture on the right for the details, which hold
/// calls, search and pins, then the messages with a button back to the newest
/// one, and the composer. Pinned messages have a screen of their own, as on the desktop.
struct ChatScreen: View {
    let conversationKey: String

    @Environment(AppModel.self) private var model
    @Environment(ImageStore.self) private var images
    @Environment(\.scenePhase) private var scenePhase
    @State private var atBottom = true
    @State private var highlighted: String?
    @State private var bridge = MessageListBridge()
    @State private var emoteCard: EmoteCardInfo?
    @State private var sheet: ChatSheet?
    /// The emoji panel under the message box, which the chat makes room for as it does for the keyboard.
    @State private var panel = ComposerPanel()
    /// Messages picked to act on together, in the order picked, or nil when not picking.
    @State private var selection: [String]?
    @State private var confirmingDelete = false
    /// One message to delete for everyone, from its menu, which can't be undone, so it's asked first.
    @State private var deletingOne: MessageView?
    /// How Telegram lets the message being deleted go, once asked.
    @State private var deleteChoices: TelegramDeleteChoices?
    /// On Telegram, the reactions each message shown takes, once asked, by its ID.
    @State private var telegramReactions: [String: [String]] = [:]
    /// How wide the chat is, for whether a channel's member list fits beside it.
    @State private var width: CGFloat = 0
    @AppStorage(AppSettings.memberListHiddenKey) private var memberListHidden = false

    private enum ChatSheet: Identifiable {
        case search
        case react(messageId: String)
        case verify(userId: String)
        case forward([MessageView])
        case editChannel(String)

        var id: String {
            switch self {
            case .search: "search"
            case let .editChannel(id): "edit-channel-\(id)"
            case let .react(id): "react-\(id)"
            case let .verify(userId): "verify-\(userId)"
            case let .forward(messages): "forward-\(messages.map(\.id).joined(separator: ","))"
            }
        }
    }

    var body: some View {
        ZStack {
            if let server = model.activeServer, let conversation = server.conversation(conversationKey) {
                content(server, conversation)
            } else if let channel = model.activeServer?.channel(conversationKey) {
                JoiningChannel(channel: channel)
            } else {
                ContentUnavailableView(t("chat.unavailable"), systemImage: "bubble.left.and.exclamationmark.bubble.right")
            }
        }
        .background(Theme.bg0)
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Theme.bg0, for: .navigationBar)
        // A container, so the screen's identifier doesn't replace its elements' own.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(A11y.Chat.screen)
    }

    private func content(_ server: AppModel.ServerState, _ conversation: ConversationView) -> some View {
        let serverId = server.entry.id
        let listId = AppModel.listId(for: conversation)
        let list = model.list(serverId, listId)
        let peer = conversation.peerId.flatMap { server.users[$0] }
        let isSaved = conversation.peerId != nil && conversation.peerId == server.me?.userId
        let channel = server.channel(conversation.key)
        // As the desktop's, which goes when the chat is narrower than 780 points: on an iPad, with the chat wide enough.
        let roomForMembers = channel != nil && UIDevice.current.userInterfaceIdiom == .pad && width >= 780
        return HStack(spacing: 0) {
            chat(server, conversation, list: list, listId: listId, peer: peer, isSaved: isSaved, channel: channel)
            if roomForMembers, !memberListHidden {
                ChannelMemberList(server: server, only: channel?.restricted == true ? Set(conversation.members.map(\.userId)) : nil, bots: Bots.inChat(conversation, server)) { sheet = .verify(userId: $0) }
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .toolbar {
            ToolbarItem(placement: .principal) {
                Button {
                    openDetails(conversation.key)
                } label: {
                    Group {
                        if let channel {
                            ChannelHeader(channel: channel, muted: conversation.muted)
                        } else {
                            ChatHeader(conversation: conversation, server: server, peer: peer, isSaved: isSaved)
                        }
                    }
                    // In a bubble of its own, as Telegram's title, the bar's buttons' height.
                    .padding(.horizontal, 18)
                    .frame(minHeight: 44)
                    .glassCapsule()
                    .contentShape(.capsule)
                }
                .buttonStyle(.plain)
            }
            if channel != nil {
                if roomForMembers {
                    ToolbarItem(placement: .topBarTrailing) {
                        // Shown or hidden in every channel, as on the desktop.
                        Button {
                            memberListHidden.toggle()
                        } label: {
                            Image(systemName: memberListHidden ? "person.2" : "person.2.fill")
                        }
                        .accessibilityLabel(memberListHidden ? t("channels.header.showMembers") : t("channels.header.hideMembers"))
                        .accessibilityIdentifier(A11y.Channels.memberListToggle)
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        sheet = .search
                    } label: {
                        Image(systemName: "magnifyingglass")
                    }
                    .accessibilityLabel(t("channels.header.search"))
                    .accessibilityIdentifier(A11y.Channels.search)
                }
            } else {
                ToolbarItem(placement: .topBarTrailing) {
                    // The picture opens the details, as Telegram's, where calls, search and pins are.
                    Button {
                        openDetails(conversation.key)
                    } label: {
                        if isSaved {
                            Image(systemName: "bookmark.fill")
                                .frame(width: 36, height: 36)
                                .background(Theme.bg4, in: .circle)
                        } else {
                            WithPresence(serverId: serverId, user: peer) { online in
                                AvatarView(name: conversation.title, seed: conversation.peerId ?? conversation.groupId ?? conversation.key, source: conversation.avatar.map { .avatar($0, serverId: serverId) } ?? .none, size: 36, online: online)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(conversation.kind == .group ? t("details.groupTitle") : t("chat.header.details"))
                    .accessibilityIdentifier(A11y.Chat.menu)
                }
                // The avatar is a picture of its own, without the bar's gray glass behind it.
                .withoutSharedBackground()
            }
        }
        .task(id: listId) {
            if server.entry.isTelegram {
                // The draft Telegram keeps for it, written on another of the account's devices.
                await model.loadTelegramDraft(conversation.key)
            } else if !server.entry.isArchive, let groupId = conversation.groupId {
                model.catchUpFirst(serverId: serverId, groupId: groupId)
            }
            await model.loadList(serverId, listId, groupId: conversation.groupId)
        }
        .onDisappear {
            if server.entry.isTelegram { model.saveTelegramDraft(conversation.key) }
        }
        // Files dragged onto the chat go into the composer, as on the desktop.
        .dropDestination(for: DroppedFile.self) { files, _ in
            guard !server.entry.isArchive, !((peer?.banned == true || peer?.deleted == true) && !isSaved), !conversation.removed, !conversation.blocked else { return false }
            // Nor where this person's role may not send files, or write at all.
            guard conversation.allows(.messagesSend), conversation.allows(.messagesFiles) else { return false }
            model.pendingAttachments += files.map(\.url)
            return true
        }
        .sheet(item: $emoteCard) { info in
            EmoteCard(info: info, server: server)
                .presentationDetents([.height(150)])
                .presentationBackground(Theme.bg2)
        }
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case .search:
                ChatSearchSheet(serverId: serverId, conversation: conversation, server: server)
            case let .verify(userId):
                VerifyView(serverId: serverId, userId: userId)
            case let .forward(messages):
                ForwardSheet(serverId: serverId, messages: messages) { selection = nil }
            case let .editChannel(id):
                ChannelEditor(serverId: serverId, target: .edit(channelId: id))
            case let .react(messageId):
                EmojiPicker(server: server, reacting: true, offered: offeredReactions(messageId)) { pick in
                    self.sheet = nil
                    guard let groupId = conversation.groupId else { return }
                    let (key, emote): (String, EmoteRef?) = switch pick {
                    case let .emoji(value): (value, nil)
                    case let .emote(emote): (emote.name, EmoteRef(id: emote.id, animated: emote.animated, zeroWidth: emote.zeroWidth, owner: emote.owner))
                    case let .sticker(sticker): (sticker.emoji, nil)
                    }
                    model.run { try await model.core.session(serverId).toggleReaction(groupId, messageId: messageId, key: key, emote: emote) }
                }
                .task { prepareReactions(messageId) }
                .presentationDetents([.medium, .large])
            }
        }
        .confirmationDialog(
            server.entry.isTelegram ? t("message.delete.confirmTelegram") : t("message.delete.confirm"),
            isPresented: Binding(get: { deletingOne != nil && (!server.entry.isTelegram || deleteChoices != nil) }, set: { if !$0 { deletingOne = nil; deleteChoices = nil } }),
            titleVisibility: .visible,
            presenting: deletingOne
        ) { message in
            if server.entry.isTelegram {
                // As Telegram allows it: for everyone, or for this account alone, saying which.
                if deleteChoices?.forEveryone == true {
                    Button(t("message.action.deleteForEveryone"), role: .destructive) {
                        model.run { try await model.core.session(serverId).deleteMessages(message.groupId, ids: [message.id], forEveryone: true) }
                    }
                }
                if deleteChoices?.forSelf == true || deleteChoices?.forEveryone == false {
                    Button(t("message.delete.forMe"), role: .destructive) {
                        model.run { try await model.core.session(serverId).deleteMessages(message.groupId, ids: [message.id], forEveryone: false) }
                    }
                }
            } else {
                Button(t("message.action.deleteForEveryone"), role: .destructive) {
                    model.run { try await model.core.session(serverId).deleteMessage(message.groupId, id: message.id) }
                }
            }
        }
        .task(id: deletingOne?.id) {
            guard server.entry.isTelegram, let message = deletingOne else { return }
            deleteChoices = (try? await model.core.session(serverId).deleteChoices(message.groupId, id: message.id)) ?? TelegramDeleteChoices(forEveryone: false, forSelf: true)
        }
        .onChange(of: conversation.ownRead) {
            markRead(serverId, conversation)
        }
        .onChange(of: scenePhase) {
            markRead(serverId, conversation)
            if scenePhase != .active, server.entry.isTelegram { model.saveTelegramDraft(conversation.key) }
        }
    }

    /// The chat's details, with the keyboard put away first. Left up, UIKit gives the
    /// message box its focus back on the way back, and the keyboard comes up over the
    /// chat before the chat has made room for it.
    private func openDetails(_ key: String) {
        Keyboard.dismiss()
        model.chatPath.append(.details(key))
    }

    /// Whether a call can be started here: a direct message with someone else, or a group still had, on a server with calls.
    static func canCall(_ server: AppModel.ServerState, _ conversation: ConversationView, peer: UserView?, isSaved: Bool) -> Bool {
        // A Telegram chat with a person can be called on Telegram, as Telegram says when it's tried (docs/TELEGRAM_CALLS_PLAN.md).
        if server.entry.isTelegram {
            return conversation.kind == .dm && !isSaved && conversation.peerId != nil && peer?.bot == nil && !conversation.removed
        }
        guard server.hasCalls, !conversation.removed else { return false }
        // A bot stays out of calls.
        if conversation.kind == .dm { return !isSaved && conversation.peerId != nil && peer?.bot == nil && !conversation.blocked && peer?.banned != true && peer?.deleted != true }
        return conversation.kind == .group
    }

    /// The chat itself: the key's banner, the messages, who's typing, and the composer or what stands in for it.
    private func chat(_ server: AppModel.ServerState, _ conversation: ConversationView, list: MessageList?, listId: String, peer: UserView?, isSaved: Bool, channel: ChannelView?) -> some View {
        let serverId = server.entry.id
        return VStack(spacing: 0) {
            if channel == nil, let groupId = conversation.groupId, server.calls[groupId] != nil {
                CallBanner(server: server, groupId: groupId)
            }
            if let peer, peer.trust == .changed, !isSaved {
                HStack(spacing: 10) {
                    Label {
                        Text("\(Text(t("chat.keyChanged.title", ["name": conversation.title])).bold()) \(t("chat.keyChanged.text"))")
                    } icon: {
                        Image(systemName: "exclamationmark.shield.fill").foregroundStyle(Theme.amber)
                    }
                    Button(t("chat.keyChanged.verify")) { sheet = .verify(userId: peer.id) }
                        .buttonStyle(.bordered)
                        .accessibilityIdentifier(A11y.Chat.bannerVerify)
                }
                .font(.footnote)
                .foregroundStyle(Theme.text1)
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.amber.opacity(0.12))
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier(A11y.Chat.banner)
            }
            ZStack(alignment: .bottomTrailing) {
                // Messages that came while the first page couldn't be loaded aren't the chat: it says
                // it couldn't, with Try again, rather than showing them as all there is.
                if let list, list.loaded || (!list.items.isEmpty && list.failed == nil) {
                    if list.items.isEmpty, let channel {
                        // At the bottom, where the first message will be, as in Discord.
                        ChannelWelcome(channel: channel, edit: editChannel(server, channel))
                            .frame(maxHeight: .infinity, alignment: .bottom)
                    } else if list.items.isEmpty {
                        EmptyChat(conversation: conversation, isSaved: isSaved, telegram: server.entry.isTelegram, archive: server.entry.isArchive)
                    } else {
                        messages(server, conversation, list, listId: listId)
                    }
                } else if let failed = list?.failed {
                    // Opening it again would be the only way otherwise.
                    VStack(spacing: 10) {
                        Text(t("chat.loadFailed"))
                            .font(.headline)
                            .foregroundStyle(Theme.text1)
                        Text(failed)
                            .font(.subheadline)
                            .foregroundStyle(Theme.text2)
                            .multilineTextAlignment(.center)
                        Button(t("common.tryAgain")) {
                            Task { await model.loadList(serverId, listId, groupId: conversation.groupId) }
                        }
                        .buttonStyle(.bordered)
                        .accessibilityIdentifier(A11y.Chat.retryLoad)
                    }
                    .padding(24)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                }
                VStack(alignment: .trailing, spacing: 0) {
                    if let groupId = conversation.groupId, conversation.kind != .dm {
                        MentionButton(serverId: serverId, groupId: groupId, conversation: conversation, hidden: atBottom && list?.detached != true)
                            .id(listId)
                    }
                    if let list, !atBottom || list.detached {
                        let action = {
                            if list.detached {
                                bridge.toNewest = true
                                Task { await model.returnToLatest(serverId, listId) }
                            } else {
                                bridge.scrollToBottom()
                            }
                        }
                        if channel != nil {
                            jumpToPresent(unread: atBottom ? 0 : conversation.unread, list: list, server: server, conversation: conversation, action: action)
                        } else {
                            toBottom(unread: atBottom ? 0 : conversation.unread, action: action)
                        }
                    }
                }
            }
            if channel != nil, !conversation.removed, selection == nil, !server.entry.isArchive {
                ChannelTypingLine(server: server, groupId: conversation.groupId)
            }
            if let archive = server.entry.archive {
                // An opened backup is read and never written to: a banner where the message box would be.
                Label(t("backups.banner", ["date": Format.fullDay(archive.createdAt)]), systemImage: "externaldrive")
                    .font(.subheadline)
                    .foregroundStyle(Theme.text2)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 14)
                    .background(Theme.bg0)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier(A11y.Composer.archive)
            } else if conversation.removed {
                VStack(spacing: 8) {
                    Text(t("composer.disabled.left"))
                        .font(.subheadline)
                        .foregroundStyle(Theme.text2)
                        .multilineTextAlignment(.center)
                    Button(t("composer.disabled.removeNow"), role: .destructive) {
                        guard let groupId = conversation.groupId else { return }
                        model.chatPath = []
                        Task { try? await model.core.session(serverId).forgetConversation(groupId) }
                    }
                }
                .frame(maxWidth: .infinity)
                .padding(14)
                .background(Theme.bg0)
                .accessibilityIdentifier(A11y.Composer.disabled)
            } else if peer?.banned == true || peer?.deleted == true, !isSaved {
                Label(peer?.deleted == true ? t("composer.disabled.deleted") : t("composer.disabled.removed"), systemImage: "xmark")
                    .font(.subheadline)
                    .foregroundStyle(Theme.text2)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 14)
                    .background(Theme.bg0)
                    .accessibilityIdentifier(A11y.Composer.disabled)
            } else if conversation.blocked, let peer {
                HStack(spacing: 10) {
                    Label(t("composer.disabled.blocked", ["name": peer.displayName]), systemImage: "nosign")
                        .font(.subheadline)
                        .foregroundStyle(Theme.text2)
                    Button(t("composer.disabled.unblock")) { model.setBlocked(peer.id, false, on: serverId) }
                        .font(.subheadline.weight(.semibold))
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 14)
                .background(Theme.bg0)
                .accessibilityIdentifier(A11y.Composer.disabled)
            } else if let selection, let list {
                selectionBar(selection, server: server, conversation: conversation, list: list)
            } else if !conversation.allows(.messagesSend) {
                // Where this person may not write, a line says so in place of the message box: in a
                // channel by their role, and in a group by what its roster lets members do.
                Label(conversation.kind == .channel ? t("composer.disabled.readOnly") : t("composer.disabled.groupAdmins"), systemImage: "lock")
                    .font(.subheadline)
                    .foregroundStyle(Theme.text2)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 14)
                    .background(Theme.bg0)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier(A11y.Composer.disabled)
            } else {
                Composer(serverId: serverId, conversation: conversation, server: server, panel: panel)
            }
        }
        // The panel stands where the keyboard does, as tall, so the chat keeps out of the panel's way
        // alone: a keyboard coming up over it or going from over it then moves nothing.
        .ignoresSafeArea(panel.inKeyboardsPlace ? .keyboard : [], edges: .bottom)
    }

    private func messages(_ server: AppModel.ServerState, _ conversation: ConversationView, _ list: MessageList, listId: String) -> some View {
        let serverId = server.entry.id
        let jump = model.jumpTarget.flatMap { $0.listKey == AppModel.listKey(serverId, listId) ? $0 : nil }
        let actions = ChatActions(
            jump: { id in Task { await model.jumpToMessage(serverId, groupId: listId, messageId: id) } },
            open: { attachment, message in
                // Pictures and videos open in a viewer that goes between the chat's pictures and videos and
                // closes with a drag, as in Telegram; other files in QuickLook.
                if PhotoViewer.shows(attachment) {
                    let gallery = PhotoViewer.Item.media(in: list.items, showing: attachment, of: message, server: model.servers[serverId], images: images)
                    PhotoViewer.show(gallery.items, at: gallery.index)
                    return
                }
                Task {
                    do {
                        try await FilePreview.open { try await images.openable(attachment, serverId: serverId) }
                    } catch {
                        model.toast(t("media.openFailed", ["name": attachment.name, "error": ErrorText.describe(error)]), .error)
                    }
                }
            },
            react: { messageId, key, emote in
                guard !server.entry.isArchive, let groupId = conversation.groupId else { return }
                model.run {
                    try await model.core.session(serverId).toggleReaction(groupId, messageId: messageId, key: key, emote: emote)
                }
            },
            retry: { id in model.run { try await model.core.session(serverId).retryMessage(listId, id: id) } },
            mention: { sheet = .verify(userId: $0) },
            emoteCard: { name, emote, note in emoteCard = EmoteCardInfo(name: name, emote: emote, note: note) },
            reply: { model.reply(serverId, conversation.key, to: $0) },
            forward: { sheet = .forward([$0]) },
            select: { message in
                var picked = selection ?? []
                if let index = picked.firstIndex(of: message.id) { picked.remove(at: index) } else { picked.append(message.id) }
                selection = picked.isEmpty ? nil : picked
            },
            // A channel's message is edited where it is, as on the desktop; elsewhere in the composer.
            edit: { message in
                if conversation.kind == .channel {
                    model.editInPlace(serverId, message, in: message.groupId)
                } else {
                    model.edit(serverId, conversation.key, message)
                }
            },
            pin: { message, pinned in model.run { try await model.core.session(serverId).setPinned(message.groupId, id: message.id, pinned: pinned) } },
            delete: { deletingOne = $0 },
            discard: { id in model.run { try await model.core.session(serverId).discardMessage(listId, id: id) } },
            // Goes to the whole chat, as its messages do, and shows nowhere: the bot answers as it likes.
            press: { message, row, column in
                guard !server.entry.isArchive else { return }
                model.run { try await model.core.session(serverId).pressButton(message.groupId, messageId: message.id, row: row, column: column) }
            },
            pickReaction: { sheet = .react(messageId: $0) },
            prepareReactions: { messageId in prepareReactions(messageId) },
            readers: { message in
                guard let seq = message.seq else { return [] }
                return conversation.members
                    .filter { $0.userId != server.me?.userId && (conversation.readBy[$0.userId] ?? 0) >= seq }
                    .compactMap { server.users[$0.userId] }
                    .sorted { $0.displayName.localizedCompare($1.displayName) == .orderedAscending }
            },
            reactedBy: { ids in
                ids.map { $0 == server.me?.userId ? t("common.you") : server.users[$0]?.displayName ?? t("common.someone") }.joined(separator: ", ")
            },
            openChat: { model.openChat($0) },
            moderates: conversation.may.contains(.messagesModerate),
            deletesAny: server.entry.isTelegram,
            editChannel: server.channel(conversation.key).flatMap { editChannel(server, $0) },
            readOnly: server.entry.isArchive,
            reacts: conversation.allows(.messagesReact),
            pins: conversation.allows(.messagesPin),
            writes: conversation.allows(.messagesSend)
        )
        return MessageListView(
            input: MessageListController.Input(
                listKey: AppModel.listKey(serverId, listId),
                detached: list.detached,
                items: list.items,
                hasMore: list.hasMore,
                server: server,
                conversation: conversation,
                highlighted: highlighted,
                selection: selection,
                editing: conversation.kind == .channel ? model.editingInPlace[AppModel.listKey(serverId, listId)]?.id : nil,
                jump: jump,
                actions: actions,
                reactions: server.entry.isTelegram ? telegramReactions : nil
            ),
            bridge: bridge,
            onAtBottomChange: { atBottom = $0 },
            onNearOldest: {
                // In a window around an old message too, which reads on both ways.
                guard list.hasMore, !list.loading else { return }
                Task { await model.loadOlder(serverId, listId) }
            },
            onNearNewest: {
                guard list.detached, !list.loading else { return }
                Task { await model.loadNewer(serverId, listId) }
            },
            onJumpHandled: { id in
                highlighted = id
                Task {
                    try? await Task.sleep(for: .seconds(1.2))
                    if highlighted == id { highlighted = nil }
                }
            },
            onSeen: { seen in
                bridge.seen = seen
                markRead(serverId, conversation)
            }
        )
    }

    /// What can be done with the picked messages, in place of the composer, as in Telegram.
    private func selectionBar(_ ids: [String], server: AppModel.ServerState, conversation: ConversationView, list: MessageList) -> some View {
        // In the chat's order, whatever order they were picked in, without any deleted meanwhile.
        let picked = list.items.filter { ids.contains($0.id) && $0.deletedAt == nil }
        let selfId = server.me?.userId
        // Someone else's goes only where this person moderates: a group's admins, or whoever's role may in a channel.
        let moderates = conversation.may.contains(.messagesModerate)
        // Telegram lets anything go for this account alone, and decides what goes for everyone.
        let canDelete = !picked.isEmpty && (server.entry.isTelegram || picked.allSatisfy { $0.senderId == selfId || (conversation.kind != .dm && moderates) })
        return HStack(spacing: 4) {
            Button(t("common.cancel")) { selection = nil }
                .padding(.horizontal, 8)
            Text(t("chat.selection.selected", ["count": picked.count]))
                .font(.subheadline.weight(.medium))
                .foregroundStyle(Theme.text1)
                .frame(maxWidth: .infinity)
                .accessibilityIdentifier(A11y.Chat.selectionCount)
            Button {
                copy(picked, server: server)
            } label: {
                Image(systemName: "doc.on.doc").frame(width: 40, height: 40)
            }
            .disabled(picked.isEmpty)
            .accessibilityLabel(t("common.copy"))
            Button {
                sheet = .forward(picked)
            } label: {
                Image(systemName: "arrowshape.turn.up.right").frame(width: 40, height: 40)
            }
            .disabled(picked.isEmpty)
            .accessibilityLabel(t("message.action.forward"))
            if canDelete {
                Button(role: .destructive) {
                    confirmingDelete = true
                } label: {
                    Image(systemName: "trash").frame(width: 40, height: 40)
                }
                .tint(Theme.red)
                .accessibilityLabel(t("common.delete"))
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity)
        .background(Theme.bg0)
        .overlay(alignment: .top) { Divider().overlay(Theme.line) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(A11y.Chat.selectionBar)
        // Everything picked went, deleted or gone with the time it had: picking is over.
        .onChange(of: picked.isEmpty) { _, empty in
            if empty { selection = nil }
        }
        .confirmationDialog(deleteQuestion(picked.count, telegram: server.entry.isTelegram), isPresented: $confirmingDelete, titleVisibility: .visible) {
            if server.entry.isTelegram {
                // What Telegram lets go for everyone does; the rest goes for this account alone.
                Button(t("message.action.deleteForEveryone"), role: .destructive) {
                    guard let groupId = conversation.groupId else { return }
                    selection = nil
                    model.run { try await model.core.session(ServerEntry.telegram).deleteMessages(groupId, ids: picked.map(\.id), forEveryone: true) }
                }
                Button(t("message.delete.forMe"), role: .destructive) {
                    guard let groupId = conversation.groupId else { return }
                    selection = nil
                    model.run { try await model.core.session(ServerEntry.telegram).deleteMessages(groupId, ids: picked.map(\.id), forEveryone: false) }
                }
            } else {
                Button(t("message.action.deleteForEveryone"), role: .destructive) {
                    guard let groupId = conversation.groupId else { return }
                    let serverId = server.entry.id
                    selection = nil
                    model.run { try await model.core.session(serverId).deleteMessages(groupId, ids: picked.map(\.id)) }
                }
            }
        }
    }

    /// Whether to delete the picked messages, for everyone outside Telegram.
    private func deleteQuestion(_ count: Int, telegram: Bool) -> String {
        if telegram { return count == 1 ? t("message.delete.confirmTelegram") : t("message.delete.confirmManyTelegram", ["count": count]) }
        return count == 1 ? t("message.delete.confirm") : t("message.delete.confirmMany", ["count": count])
    }

    /// One message's text, or several with who wrote each and when, as Telegram copies them.
    private func copy(_ picked: [MessageView], server: AppModel.ServerState) {
        let name = { (id: String) in id == server.me?.userId ? t("common.you") : server.users[id]?.displayName ?? t("chat.unknown") }
        // A message of only files is copied as their names, rather than as nothing.
        let text = { (message: MessageView) in message.text.isEmpty ? message.attachments.map(\.name).joined(separator: ", ") : message.text }
        UIPasteboard.general.string = picked.count == 1
            ? text(picked[0])
            : picked.map { "\(name($0.senderId)), [\(Format.full($0.createdAt))]\n\(text($0))" }.joined(separator: "\n\n")
        model.toast(picked.count == 1 ? t("common.copied") : t("chat.selection.copied", ["count": picked.count]))
        selection = nil
    }

    /// Editing the channel from its welcome, for whoever's role may.
    private func editChannel(_ server: AppModel.ServerState, _ channel: ChannelView) -> (() -> Void)? {
        server.may(.channelsManage) ? { sheet = .editChannel(channel.id) } : nil
    }

    /// On Telegram, asks once which reactions a message takes, for its menu and the picker.
    private func prepareReactions(_ messageId: String) {
        guard let server = model.activeServer, server.entry.isTelegram, telegramReactions[messageId] == nil,
              let groupId = server.conversation(conversationKey)?.groupId else { return }
        let serverId = server.entry.id
        Task {
            guard let offered = try? await model.core.session(serverId).reactionsFor(groupId, messageId: messageId) else { return }
            telegramReactions[messageId] = offered
        }
    }

    /// Which reactions the picker offers for a message: on Telegram, only those it takes on it.
    private func offeredReactions(_ messageId: String) -> OfferedReactions {
        guard model.activeServer?.entry.isTelegram == true else { return .any }
        return telegramReactions[messageId].map { .only($0) } ?? .asking
    }

    private func toBottom(unread: Int, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: "chevron.down")
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(Theme.text1)
                .frame(width: 42, height: 42)
                .background(Theme.bg3, in: .circle)
                .overlay(Circle().stroke(Theme.lineStrong))
                .overlay(alignment: .top) {
                    if unread > 0 {
                        Text(unread > 99 ? "99+" : "\(unread)")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(model.settings.accent.onAccent)
                            .padding(.horizontal, 5)
                            .frame(minHeight: 18)
                            .background(model.settings.accent.color, in: .capsule)
                            .offset(y: -9)
                    }
                }
        }
        .buttonStyle(.plain)
        .padding(12)
        .accessibilityLabel(t("chat.toNewest"))
        .accessibilityIdentifier(A11y.Chat.toBottom)
    }

    /// A channel's way back down, as Discord's: a bar along the bottom of the list
    /// saying how many new messages are below, and since when.
    private func jumpToPresent(unread: Int, list: MessageList, server: AppModel.ServerState, conversation: ConversationView, action: @escaping () -> Void) -> some View {
        let since = unread > 0
            ? list.items.first { AppModel.isUnread($0, ownRead: conversation.ownRead, selfId: server.me?.userId, blocked: server.prefs.blocked ?? []) }?.createdAt
            : nil
        // Over 99 as "99+", which takes the form many do.
        let count: Any = unread > 99 ? "99+" : unread
        let what: String
        if unread <= 0 {
            what = t("chat.viewingOlder")
        } else if let since {
            let (yesterday, time) = Format.since(since)
            what = yesterday ? t("chat.newMessagesSinceYesterday", ["count": count, "time": time]) : t("chat.newMessagesSince", ["count": count, "time": time])
        } else {
            what = t("chat.newMessages", ["count": count])
        }
        return Button(action: action) {
            HStack(spacing: 12) {
                Text(what)
                    .foregroundStyle(Theme.text2)
                    .lineLimit(1)
                Spacer(minLength: 0)
                HStack(spacing: 4) {
                    Text(t("chat.jumpToPresent"))
                    Image(systemName: "arrow.down").font(.footnote.weight(.bold))
                }
                .fontWeight(.semibold)
                .foregroundStyle(Theme.text1)
                .fixedSize()
            }
            // Smaller than the desktop's, so a phone has room for the time.
            .font(.footnote.weight(.medium))
            .padding(.horizontal, 12)
            .frame(height: 34)
            .background(Theme.bg3, in: UnevenRoundedRectangle(topLeadingRadius: 8, topTrailingRadius: 8))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(t("chat.jumpToPresentLabel", ["what": what]))
        .accessibilityIdentifier(A11y.Channels.jumpToPresent)
    }

    // MARK: Read receipts

    /// Reads as far as has been on screen in the open app, as on the desktop. The list
    /// says how far, which at the newest message is everything.
    private func markRead(_ serverId: String, _ conversation: ConversationView) {
        guard scenePhase == .active, let groupId = conversation.groupId, bridge.seen > conversation.ownRead else { return }
        model.markRead(serverId, groupId: groupId, seq: bridge.seen)
    }
}

/// As Telegram's "@": goes to the oldest unread message here that mentions you or
/// replies to you, then the next. Those read by scrolling past them drop out, and it
/// goes at the newest message, where everything is read, as on the desktop.
private struct MentionButton: View {
    let serverId: String
    let groupId: String
    let conversation: ConversationView
    let hidden: Bool
    @Environment(AppModel.self) private var model
    @State private var mentions: [MessagePlace] = []

    private struct Ask: Equatable {
        let ownRead: Int
        let waiting: Int
    }

    var body: some View {
        // A stack rather than a Group, which would pass the task to children it doesn't have yet.
        VStack(spacing: 0) {
            if let next = mentions.first, !hidden {
                Button {
                    mentions.removeFirst()
                    Task {
                        try? await model.core.session(serverId).markMentionSeen(groupId, id: next.id)
                        await model.jumpToMessage(serverId, groupId: groupId, messageId: next.id, seq: next.seq)
                    }
                } label: {
                    Image(systemName: "at")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(Theme.text1)
                        .frame(width: 42, height: 42)
                        .background(Theme.bg3, in: .circle)
                        .overlay(Circle().stroke(Theme.lineStrong))
                        .overlay(alignment: .top) {
                            Text(mentions.count > 99 ? "99+" : "\(mentions.count)")
                                .font(.caption2.weight(.bold))
                                .foregroundStyle(model.settings.accent.onAccent)
                                .padding(.horizontal, 5)
                                .frame(minHeight: 18)
                                .background(model.settings.accent.color, in: .capsule)
                                .offset(y: -9)
                        }
                }
                .buttonStyle(.plain)
                .padding([.horizontal, .top], 12)
                .accessibilityLabel(t("chat.nextMention", ["count": mentions.count]))
                .accessibilityIdentifier(A11y.Chat.toMention)
            }
        }
        .task(id: Ask(ownRead: conversation.ownRead, waiting: conversation.unreadMentions)) {
            let found = try? await model.core.session(serverId).unreadMentions(groupId, after: conversation.ownRead)
            if let found, !Task.isCancelled { mentions = found }
        }
    }
}

/// The title and, under it, who's typing, members and online, or last seen, as on the desktop.
/// A call going on in this conversation that this device isn't in: who's there, and a way in.
private struct CallBanner: View {
    @Environment(VoiceModel.self) private var voice
    let server: AppModel.ServerState
    let groupId: String

    var body: some View {
        let people = server.inRoom(groupId)
        let me = server.me?.userId
        let here = voice.serverId == server.entry.id && voice.channelId == groupId && voice.inCall
        if !here, !people.isEmpty {
            let elsewhere = people.contains { $0 == me }
            let names = people.filter { $0 != me }.map { server.users[$0]?.displayName.split(separator: " ").first.map(String.init) ?? t("common.someone") }
            HStack(spacing: 10) {
                Image(systemName: "phone.fill").foregroundStyle(Theme.green)
                Text(elsewhere ? t("voice.call.elsewhere") : Self.inCall(names))
                    .font(.footnote)
                    .foregroundStyle(Theme.text1)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button(elsewhere ? t("voice.call.moveHere") : t("voice.call.join")) {
                    let serverId = server.entry.id
                    Task { await voice.join(serverId: serverId, channelId: groupId) }
                }
                .buttonStyle(.borderedProminent)
                .tint(Theme.green)
                .controlSize(.small)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .background(Theme.green.opacity(0.1))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(A11y.Chat.callBanner)
        }
    }

    /// Who's in the call: one or two by name, or the first two and how many more.
    private static func inCall(_ names: [String]) -> String {
        switch names.count {
        case 0: ""
        case 1: t("voice.call.bannerOne", ["name": names[0]])
        case 2: t("voice.call.bannerTwo", ["first": names[0], "second": names[1]])
        default: t("voice.call.bannerMany", ["first": names[0], "second": names[1], "count": names.count - 2])
        }
    }
}

/// Who's typing in a channel, by name, apart from you: a view of its own, so that only it
/// draws again as that changes.
private struct ChannelTypingLine: View {
    @Environment(AppModel.self) private var model
    let server: AppModel.ServerState
    let groupId: String?

    var body: some View {
        let ids = model.live(server.entry.id).typists(in: groupId)
        ChannelTyping(names: ids.filter { $0 != server.me?.userId }.sorted().map { server.users[$0]?.displayName ?? t("common.someone") })
    }
}

private struct ChatHeader: View {
    @Environment(AppModel.self) private var model
    let conversation: ConversationView
    let server: AppModel.ServerState
    let peer: UserView?
    let isSaved: Bool

    var body: some View {
        VStack(spacing: 1) {
            HStack(spacing: 4) {
                Text(conversation.title)
                    .font(.headline)
                    .foregroundStyle(Theme.text1)
                    .lineLimit(1)
                if peer?.bot != nil, !isSaved { BotBadge() }
                if peer?.trust == .verified, !isSaved {
                    Image(systemName: "checkmark.seal.fill").font(.caption).foregroundStyle(Theme.text2).accessibilityLabel(t("chat.header.verifiedMark"))
                }
                if conversation.disappearAfter > 0 {
                    Image(systemName: "timer").font(.caption).foregroundStyle(Theme.text2)
                        .accessibilityLabel(t("chat.header.disappearAfter", ["time": Format.timer(conversation.disappearAfter)]))
                }
            }
            .accessibilityIdentifier(A11y.Chat.title)
            // Drawn again as the minutes pass, so a last seen stays true.
            TimelineView(.periodic(from: Format.lastSeenTurn(peer.flatMap { live.lastSeenAt($0) }), by: 60)) { _ in
                HStack(spacing: 5) {
                    // Every Telegram chat says where it is, and that it isn't end-to-end encrypted.
                    if server.entry.isTelegram {
                        Image(systemName: "lock.open")
                            .font(.system(size: 9, weight: .semibold))
                            .accessibilityHidden(true)
                    }
                    Text(server.entry.isTelegram ? t("chat.header.telegramStatus", ["status": status]) : status)
                        .font(.caption)
                        .lineLimit(1)
                        .accessibilityLabel(server.entry.isTelegram ? t("chat.header.telegramStatusLabel", ["status": status]) : status)
                        .accessibilityIdentifier(A11y.Chat.status)
                    if !typingNames.isEmpty {
                        TypingDots()
                    }
                }
                .foregroundStyle(online ? Theme.green : Theme.text2)
            }
        }
    }

    private var live: LiveState { model.live(server.entry.id) }

    private var peerOnline: Bool {
        peer.map { live.isOnline($0) } ?? false
    }

    private var typingNames: [String] {
        live.typists(in: conversation.groupId).map { server.users[$0]?.displayName.split(separator: " ").first.map(String.init) ?? t("common.someone") }
    }

    private var online: Bool {
        typingNames.isEmpty && conversation.kind == .dm && !isSaved && peerOnline && peer?.banned != true && peer?.deleted != true
    }

    private var status: String {
        let typing = typingNames
        if !typing.isEmpty {
            if conversation.kind == .dm { return t("chat.typing.dm") }
            return typing.count == 1 ? t("chat.typing.one", ["name": typing[0]]) : t("chat.typing.many", ["count": typing.count])
        }
        // A chat of an opened backup says so where its person's presence would be: it has none.
        if server.entry.isArchive, conversation.kind != .group { return t("backups.header") }
        if conversation.kind == .group {
            let count = conversation.members.count
            let online = conversation.members.filter { live.isOnline($0.userId, in: server) }.count
            return online > 0 ? t("chat.header.membersOnline", ["count": count, "online": online]) : t("details.group.members", ["count": count])
        }
        if isSaved { return t("chat.header.notesToSelf") }
        if peer?.deleted == true { return t("chat.header.deleted") }
        if peer?.banned == true { return t("chat.header.removed") }
        // Nobody is using a bot, so it's never online, and was never last seen.
        if peer?.bot != nil { return t("chat.header.bot") }
        if peerOnline { return t("chat.header.online") }
        return Format.lastSeen(peer.flatMap { live.lastSeenAt($0) }, hidden: peer?.hidesLastSeen ?? false)
    }
}

/// A channel's name and topic in the bar, as Discord's phone app shows them.
private struct ChannelHeader: View {
    let channel: ChannelView
    let muted: Bool

    var body: some View {
        VStack(spacing: 1) {
            HStack(spacing: 4) {
                Image(systemName: channel.type.symbol)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(Theme.channelMuted)
                    .accessibilityHidden(true)
                Text(channel.title)
                    .font(.headline)
                    .foregroundStyle(Theme.text1)
                    .lineLimit(1)
                if muted {
                    Image(systemName: "bell.slash.fill").font(.caption2).foregroundStyle(Theme.text3).accessibilityLabel(t("chat.header.muted"))
                }
                Image(systemName: "chevron.right")
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(Theme.text3)
                    .accessibilityHidden(true)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(A11y.Chat.title)
            if !channel.topic.isEmpty {
                Text(channel.topic)
                    .font(.caption)
                    .foregroundStyle(Theme.text2)
                    .lineLimit(1)
                    .accessibilityIdentifier(A11y.Chat.status)
            }
        }
    }
}

/// A channel this device hasn't come into yet, which it does by itself, soon after it appears.
private struct JoiningChannel: View {
    let channel: ChannelView

    var body: some View {
        VStack(spacing: 10) {
            ProgressView()
            Text(t("channels.joining.title", ["name": channel.title]))
                .font(.headline)
                .foregroundStyle(Theme.text1)
            Text(t("channels.joining.body"))
                .font(.subheadline)
                .foregroundStyle(Theme.text2)
                .multilineTextAlignment(.center)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .navigationTitle("#\(channel.title)")
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(A11y.Channels.joining)
    }
}

/// A chat with no messages yet, as on the desktop.
private struct EmptyChat: View {
    let conversation: ConversationView
    let isSaved: Bool
    /// On the linked Telegram account, whose chats aren't end-to-end encrypted.
    var telegram = false
    /// In an opened backup, which holds only what it was made with.
    var archive = false

    var body: some View {
        VStack(spacing: 8) {
            Image(systemName: archive ? "externaldrive" : telegram ? "lock.open" : "lock.fill").font(.title3).foregroundStyle(Theme.text2)
            Text(title).font(.headline).foregroundStyle(Theme.text1)
            Text(message).font(.subheadline).foregroundStyle(Theme.text2).multilineTextAlignment(.center)
        }
        .padding(20)
        .frame(maxWidth: 300)
        .background(Theme.bg2, in: .rect(cornerRadius: 18, style: .continuous))
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(A11y.Chat.empty)
    }

    private var title: String {
        if isSaved { return t("chat.empty.savedTitle") }
        return conversation.kind == .group ? conversation.title : t("chat.empty.dmTitle", ["name": conversation.title])
    }

    private var message: String {
        if archive { return t("backups.emptyChat") }
        if telegram { return t("chat.empty.onTelegram") }
        if isSaved { return t("chat.empty.savedText") }
        return conversation.kind == .group ? t("chat.empty.groupText") : t("chat.empty.dmText")
    }
}
