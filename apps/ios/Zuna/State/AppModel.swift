import Foundation
import UIKit
import Observation
import ZunaHost
import ZunaModels

/// All UI state, kept in step with the core through its events. The iOS
/// counterpart of the desktop's packages/ui/src/state/store.ts.
@MainActor
@Observable
final class AppModel {
    struct ServerState: Equatable {
        var entry: ServerEntry
        var info: ServerInfo?
        var connection: ConnectionState
        var me: SelfInfo?
        var conversations: [ConversationView] = []
        /// The server's channels, in order, apart from the conversations, as the core gives them.
        var channels: [ChannelView] = []
        /// Who's in the voice channels and the calls, by device.
        var voice: [String: VoiceMember] = [:]
        /// The calls going on in this person's conversations, by group.
        var calls: [String: CallView] = [:]
        /// Changed through setUsers, which also works out who can be mentioned. Their presence
        /// here is as it was when they were loaded: what's come since is in `LiveState`.
        private(set) var users: [String: UserView]
        /// Lowercased username to user ID, for highlighting mentions.
        private(set) var mentionable: [String: String]
        var emotes: EmoteSet
        /// The server's soundboard, for its voice channels and calls.
        var sounds: [SoundView]
        var prefs: Preferences
        /// Devices that signed in to this account after this one, which the person has to answer for.
        var newDevices: [NewDevice] = []
        /// Where the server's disk stands, which only its admins are told.
        var storage: StorageStatus?
        /// The server's roles in their order, the highest first, as the core gives them, read again
        /// when it says they changed. An opened backup has none.
        var roles: [RoleView] = []

        init(entry: ServerEntry, info: ServerInfo?, connection: ConnectionState, me: SelfInfo?, conversations: [ConversationView], channels: [ChannelView], voice: [VoiceMember], calls: [CallView] = [], users: [String: UserView], emotes: EmoteSet, sounds: [SoundView] = [], prefs: Preferences) {
            self.entry = entry
            self.info = info
            self.connection = connection
            self.me = me
            self.conversations = conversations
            self.channels = channels
            self.voice = Dictionary(voice.map { ($0.deviceId, $0) }, uniquingKeysWith: { $1 })
            self.calls = Dictionary(calls.map { ($0.groupId, $0) }, uniquingKeysWith: { $1 })
            self.users = users
            self.mentionable = Self.mentionable(users)
            self.emotes = emotes
            self.sounds = sounds
            self.prefs = prefs
        }

        /// The people, as the core gives them, and who of them can be mentioned.
        mutating func setUsers(_ users: [String: UserView]) {
            self.users = users
            mentionable = Self.mentionable(users)
        }

        private static func mentionable(_ users: [String: UserView]) -> [String: String] {
            Dictionary(users.values.map { ($0.username.lowercased(), $0.id) }, uniquingKeysWith: { first, _ in first })
        }

        /// Unread messages outside muted conversations, for the list of servers.
        /// A chat only marked as unread counts as one, and in a channel only
        /// what mentions you or answers you counts, as on the desktop.
        var unread: Int {
            chatsUnread + channelMentions
        }

        /// What's unread in the conversations, for the Chats tab.
        var chatsUnread: Int {
            conversations.reduce(0) { $0 + ($1.muted ? 0 : $1.unread > 0 ? $1.unread : $1.markedUnread ? 1 : 0) }
        }

        /// What mentions you or answers you in channels that aren't muted, for the Channels tab.
        var channelMentions: Int {
            channels.reduce(0) { total, channel in
                guard let conversation = channel.conversation, !conversation.muted else { return total }
                return total + conversation.unreadMentions
            }
        }

        /// Anything new at all, even what doesn't count, such as a text channel's
        /// messages that don't mention you, for the desktop rail's pill.
        var hasNew: Bool {
            unread > 0 || channels.contains { $0.type == .text && ($0.conversation.map { !$0.muted && $0.unread > 0 } ?? false) }
        }

        /// The server has channels to show: some, or none yet for someone whose role may make them.
        var showsChannels: Bool {
            !channels.isEmpty || may(.channelsManage)
        }

        /// Whether this person may do something on the server, as its core says: what each role may
        /// do is the server's word, and the app works none of it out for itself.
        func may(_ permission: SelfPermission) -> Bool {
            me?.may.contains(permission) ?? false
        }

        /// What of the server's own settings a role may be let change, each a part of Server settings.
        static let settingsPermissions: [SelfPermission] = [
            .serverManage, .channelsManage, .soundsManage, .emotesManage, .invitesManage, .membersBan, .reportsView, .rolesManage,
        ]

        /// Whether any of the server's settings are this person's to change, which opens Server settings.
        var managesServer: Bool {
            Self.settingsPermissions.contains { may($0) }
        }

        /// A conversation by its key, whether it's in the list or is a channel's.
        func conversation(_ key: String) -> ConversationView? {
            conversations.first { $0.key == key } ?? channels.first { $0.key == key }?.conversation
        }

        func conversation(groupId: String) -> ConversationView? {
            conversations.first { $0.groupId == groupId } ?? channels.first { $0.id == groupId }?.conversation
        }

        /// The conversations and the channels this device has joined, for what goes through all of them.
        var allConversations: [ConversationView] {
            conversations + channels.compactMap(\.conversation)
        }

        /// The channel a conversation is, if it's one.
        func channel(_ key: String) -> ChannelView? {
            channels.first { $0.key == key }
        }

        var selfUser: UserView? {
            me.flatMap { users[$0.userId] }
        }

        func isBlocked(_ userId: String) -> Bool {
            prefs.blocked?.contains(userId) ?? false
        }

        /// Whether direct messages and groups can have calls here.
        var hasCalls: Bool { (info?.calls ?? 0) > 0 }

        /// Another of this person's devices in a voice channel or a call here, where only their latest stays in.
        var voiceElsewhere: VoiceMember? {
            guard let me else { return nil }
            return voice.values.first { $0.userId == me.userId && $0.deviceId != me.deviceId }
        }

        /// Who's in a conversation's call, or a voice channel, by user, in the order they came.
        func inRoom(_ roomId: String) -> [String] {
            var seen = Set<String>()
            return voice.values.filter { $0.channelId == roomId }.sorted { $0.since < $1.since }.map(\.userId).filter { seen.insert($0).inserted }
        }
    }

    struct Toast: Identifiable, Equatable {
        enum Kind { case info, error, security }
        let id: Int
        let kind: Kind
        let message: String
    }

    /// The bottom bar's tabs on a phone. Telegram's is there while an account is linked, so its
    /// chats are a tap away rather than in the list of servers.
    enum Tab: Hashable { case chats, channels, telegram, settings }

    private(set) var servers: [String: ServerState] = [:]
    private(set) var order: [String] = []
    /// Every server this device is signed in to, whether or not it could be loaded just now.
    @ObservationIgnored private(set) var signedIn: [String] = []
    /// The server whose chats are open, remembered for the next launch, as Mail remembers its mailbox.
    var activeServerId: String? {
        didSet {
            AppSettings.lastServer = activeServerId
            if activeServerId != oldValue { onActiveServerChanged?() }
        }
    }
    /// The person is online on the server shown alone, as Telegram is only in the account shown.
    @ObservationIgnored var onActiveServerChanged: (() -> Void)?
    var tab: Tab = .chats {
        didSet {
            guard tab != oldValue else { return }
            let telegram = ServerEntry.telegram
            if tab == .telegram, servers[telegram] != nil, activeServerId != telegram {
                // The server shown before stays the one Chats and Channels come back to.
                lastServer = activeServerId
                activeServerId = telegram
            } else if tab == .chats || tab == .channels, activeServerId == telegram {
                activeServerId = lastServer.flatMap { servers[$0] == nil ? nil : $0 } ?? order.first { $0 != telegram }
            }
        }
    }
    /// The server Chats and Channels show while Telegram's tab is open.
    @ObservationIgnored private var lastServer: String?
    /// Telegram's chats and their details, opened from its tab.
    var telegramPath: [ChatRoute] = []

    /// The server Chats and Channels show: the one open, or the one before Telegram's tab was.
    var chatsServer: ServerState? {
        if activeServerId == ServerEntry.telegram { return lastServer.flatMap { servers[$0] } ?? order.first { $0 != ServerEntry.telegram }.flatMap { servers[$0] } }
        return activeServer
    }

    /// Whether any server is joined, beside a Telegram account, for Chats and Channels to show.
    var hasServers: Bool { order.contains { $0 != ServerEntry.telegram } }
    /// The welcome screens: until the first server is joined, and again if none are left.
    private(set) var onboarding = false
    /// While the join screens are signing up or in. They decide when they're
    /// done, since a new account still has its recovery key to show.
    var accountFlowActive = false
    /// The join screens over the app, for another server.
    var joining = false
    /// The address signing in again starts from, for a server that ended this device's session.
    var signInAgain: String?
    /// An invite link opened from outside the app, for the join screens to pick up.
    var pendingLink: String?
    /// The screens opened from the conversation list: chats and their details.
    /// On an iPad, which has no tabs, also the channels beside them.
    var chatsPath: [ChatRoute] = []
    /// The screens opened from the Channels tab, apart, so each tab keeps its place.
    var channelsPath: [ChatRoute] = []

    /// The screens opened from the tab on show: chats or channels, and their details.
    var chatPath: [ChatRoute] {
        get { tab == .channels ? channelsPath : tab == .telegram ? telegramPath : chatsPath }
        set {
            switch tab {
            case .channels: channelsPath = newValue
            case .telegram: telegramPath = newValue
            default: chatsPath = newValue
            }
        }
    }

    /// Opens a conversation from anywhere, like the desktop's selectConversation.
    /// A channel opens on the Channels tab, anything else on Chats; `channel` says
    /// which where the model may not know yet, as for a channel just made.
    func openChat(_ conversationKey: String, channel: Bool? = nil) {
        tab = activeServerId == ServerEntry.telegram ? .telegram : (channel ?? (activeServer?.channel(conversationKey) != nil)) ? .channels : .chats
        chatPath = [.chat(conversationKey)]
        // Opening a chat marked as unread takes the mark off, as in Telegram.
        if let serverId = activeServerId, servers[serverId]?.conversation(conversationKey)?.markedUnread == true {
            setMarkedUnread(conversationKey, false, on: serverId)
        }
    }

    /// While the app catches up, as it comes back from the background, a chat that opens fetches its
    /// new messages first, rather than after the account's keys and who everyone is: from the list, from
    /// a notification, or the one on screen as the app comes back. Once caught up, the core asks nothing.
    func catchUpFirst(serverId: String, groupId: String) {
        Task { try? await core.session(serverId).catchUpFirst(groupId) }
    }

    func catchUpChatOnScreen() {
        guard let serverId = activeServerId, tab != .settings, case let .chat(key)? = chatPath.last,
              let groupId = servers[serverId]?.conversation(key)?.groupId else { return }
        catchUpFirst(serverId: serverId, groupId: groupId)
    }

    /// More than one server: an iPad lists them beside the chats, as Mail lists
    /// its mailboxes, and Settings asks which one it's for.
    var hasServerList: Bool {
        order.count > 1
    }
    /// Who's typing and who's online on each server, apart from `servers` (see LiveState.swift).
    private(set) var liveStates: [String: LiveState] = [:]

    /// A server's typing and presence, which a view reads only where it shows them.
    func live(_ serverId: String) -> LiveState {
        liveStates[serverId] ?? .none
    }

    private func liveState(_ serverId: String) -> LiveState {
        if let state = liveStates[serverId] { return state }
        let state = LiveState()
        liveStates[serverId] = state
        return state
    }

    /// Loaded messages, by `listKey(serverId, listId)` (see MessageLists.swift).
    var lists: [String: MessageList] = [:]
    /// When each list was last opened, to let go of those not opened for longest (`keepRecentLists`).
    @ObservationIgnored var listOpened: [String: Int] = [:]
    @ObservationIgnored var listOpenings = 0
    var jumpTarget: JumpTarget?
    var nextJump = 0
    /// Files on their way into the open chat's composer: dropped on an iPad, or added by a UI test.
    var pendingAttachments: [URL] = []
    /// Drafts, replies, edits and files being written, by `composerKey(serverId, conversationKey)`.
    var composers: [String: ComposerState] = [:]
    /// A channel's message being edited where it is, by `listKey`, which leaves the composer's draft alone.
    var editingInPlace: [String: MessageView] = [:]
    /// What those edits say so far: apart, so typing in one draws only the editor, not the whole chat.
    var inPlaceText: [String: String] = [:]
    /// Where each chat was scrolled to, when it wasn't at the newest message: the message at the top of the screen.
    @ObservationIgnored var savedPositions: [String: String] = [:]
    /// The furthest read position waiting to be sent for each chat, by `listKey`, while one is on its way.
    @ObservationIgnored var readsWanted: [String: Int] = [:]
    private(set) var toasts: [Toast] = []
    var settings = AppSettings.load() {
        didSet { settings.save() }
    }
    /// App lock is waiting for Face ID, Touch ID or the passcode; nothing under it shows or is read out.
    var appLocked = AppSettings.load().appLock

    let core: CoreConnection
    /// The voice channel this device is in, if any. It's there from launch, before this is, for calls pushed meanwhile.
    let voice: VoiceModel
    /// Called when servers are added or removed, so notifications can follow.
    @ObservationIgnored var onServersChanged: (() -> Void)?
    /// Called for a new message the person should hear about while the app runs: server, group and message,
    /// and whether the server took this device to be in use when it came, when it pushes it nothing.
    @ObservationIgnored var onNotify: ((String, String, String, String?, Bool) -> Void)?
    /// Called when a message was deleted, so its notification goes too: server, group and message.
    @ObservationIgnored var onMessageGone: ((String, String, String) -> Void)?
    /// Called when a server's conversations are up to date: caught up with the server, and no refresh on its way.
    @ObservationIgnored var onCaughtUp: ((String) -> Void)?
    @ObservationIgnored private var refreshesInFlight: Set<Refresh> = []
    private var pendingRefreshes: Set<Refresh> = []
    private var nextToast = 1
    @ObservationIgnored private var emotePrefetch: Task<Void, Never>?
    /// By server: the set last fetched ahead, so it's fetched again only when it changes.
    @ObservationIgnored private var prefetchedEmotes: [String: String] = [:]

    /// What's wrong with the proxy set in Privacy while it can't be had, said where "Connecting…" would be:
    /// its key, looked up as it's shown.
    private(set) var proxyTrouble: String?
    @ObservationIgnored private var proxyProbe: Task<Void, Never>?
    /// Tells the core the proxy changed, so it closes everything and opens it again the new way.
    @ObservationIgnored var onNetworkChanged: (() -> Void)?

    /// This app can link a Telegram account (docs/TELEGRAM_PLAN.md): in a build given Telegram's api_id.
    var telegramAvailable = false
    /// Where linking the Telegram account stands, as the core last said, while the linking screens show it.
    var telegramLink: TelegramLink?
    /// The linking screens are up.
    var linkingTelegram = false
    /// Called for a new message on the linked Telegram account: its title, its text, the chat's key, its group and the message.
    /// Telegram decides what notifies, as for its own apps, and the core says it whole, as nothing pushes it.
    @ObservationIgnored var onTelegramNotify: ((String, String, String, String, String) -> Void)?
    /// Called with the Telegram account's chats each time they're listed, and with none once it's
    /// unlinked, for the pictures its notifications show (`TelegramPictureKeeper`).
    @ObservationIgnored var onTelegramChats: (([ConversationView]) -> Void)?

    init(core: CoreConnection, voice: VoiceModel) {
        self.core = core
        self.voice = voice
        voice.attach(self)
    }

    var activeServer: ServerState? {
        activeServerId.flatMap { servers[$0] }
    }

    /// Unread messages on every server, like the desktop's dock badge.
    var totalUnread: Int {
        servers.values.reduce(0) { $0 + $1.unread }
    }

    /// What's unread on the servers that aren't open, for the server button, as the desktop's rail counts them.
    /// Telegram's counts on its own tab.
    var otherServersUnread: Int {
        servers.values.reduce(0) { $0 + ($1.entry.id == activeServerId || $1.entry.isTelegram ? 0 : $1.unread) }
    }

    /// Something new on a server that isn't open, though nothing that counts, for the server button's dot.
    var otherServersHaveNew: Bool {
        servers.values.contains { $0.entry.id != activeServerId && !$0.entry.isTelegram && $0.hasNew }
    }


    // MARK: Loading

    /// Loads every server's state. Also used when a server appears that the
    /// model doesn't know yet; a sign-in replaces any earlier account on the
    /// same server, so servers that are gone are dropped.
    func load() async {
        do {
            telegramAvailable = (try? await core.telegramAvailable()) ?? false
            let entries = try await core.listServers()
            // All at once, not one after another, so each server joined adds nothing to the wait.
            let loaded = await withTaskGroup(of: (String, ServerState?).self) { group in
                for entry in entries {
                    group.addTask { (entry.id, await self.loadServer(entry)) }
                }
                var loaded: [String: ServerState] = [:]
                for await (id, state) in group {
                    if let state { loaded[id] = state }
                }
                return loaded
            }
            servers = loaded
            // The people came with their presence as it is now.
            liveStates = liveStates.filter { loaded[$0.key] != nil }
            for state in liveStates.values { state.forgetPresence() }
            prefetchEmotesSoon()
            let previous = order
            signedIn = entries.map(\.id)
            order = entries.map(\.id).filter { loaded[$0] != nil }
            if order != previous { onServersChanged?() }
            if activeServerId.map({ servers[$0] == nil }) ?? true {
                activeServerId = AppSettings.lastServer.flatMap { servers[$0] == nil ? nil : $0 } ?? order.first
            }
            // Telegram's chats show on its own tab, which is where the app opens when they were shown last.
            if activeServerId == ServerEntry.telegram, tab == .chats || tab == .channels { tab = .telegram }
            if order.isEmpty {
                onboarding = true
            } else if !accountFlowActive {
                onboarding = false
            }
        } catch {
            toast(t("servers.couldntLoad", ["error": ErrorText.describe(error)]), .error)
        }
    }

    private func loadServer(_ entry: ServerEntry) async -> ServerState? {
        let session = core.session(entry.id)
        // An opened backup never connects, and has nothing to wait for: it's shown as it is, never as connecting.
        if entry.isArchive {
            do {
                async let conversations = session.getConversations()
                async let channels = session.getChannels()
                async let users = session.getUsers()
                async let emotes = session.getEmotes()
                async let prefs = session.getPreferences()
                async let me = session.getSelf()
                return ServerState(
                    entry: entry, info: nil, connection: .online, me: try await me,
                    conversations: try await conversations, channels: try await channels, voice: [],
                    users: Dictionary(uniqueKeysWithValues: try await users.map { ($0.id, $0) }),
                    emotes: try await emotes, prefs: try await prefs
                )
            } catch {
                toast(t("servers.couldntLoadOne", ["server": entry.name, "error": ErrorText.describe(error)]), .error)
                return nil
            }
        }
        do {
            async let conversations = session.getConversations()
            async let channels = session.getChannels()
            async let voice = session.getVoiceMembers()
            async let calls = session.getCalls()
            async let users = session.getUsers()
            async let emotes = session.getEmotes()
            async let sounds = session.getSounds()
            async let prefs = session.getPreferences()
            async let me = session.getSelf()
            async let connection = session.getConnectionState()
            async let info = session.getInfo()
            async let newDevices = session.getNewDevices()
            async let storage = session.getStorage()
            async let roles = session.getRoles()
            var server = ServerState(
                entry: entry,
                info: try await info,
                connection: try await connection,
                me: try await me,
                conversations: try await conversations,
                channels: try await channels,
                voice: try await voice,
                calls: try await calls,
                users: Dictionary(uniqueKeysWithValues: try await users.map { ($0.id, $0) }),
                emotes: try await emotes,
                sounds: try await sounds,
                prefs: try await prefs
            )
            server.newDevices = try await newDevices
            server.storage = try await storage
            server.roles = try await roles
            return server
        } catch {
            toast(t("servers.couldntLoadOne", ["server": entry.name, "error": ErrorText.describe(error)]), .error)
            return nil
        }
    }

    /// Each server's whole emote set onto disk once the app has settled, and again when a
    /// set changes, as the desktop's Shell does (useEmotePrefetch).
    private func prefetchEmotesSoon() {
        emotePrefetch?.cancel()
        emotePrefetch = Task { [weak self] in
            try? await Task.sleep(for: .seconds(3))
            guard let self, !Task.isCancelled else { return }
            for server in servers.values where !server.entry.isArchive {
                let set = "\(server.emotes.setId)/\(server.emotes.emotes.count)"
                guard prefetchedEmotes[server.entry.id] != set else { continue }
                prefetchedEmotes[server.entry.id] = set
                EmoteImages.shared.prefetch(server.emotes.emotes, serverUrl: server.entry.url)
            }
        }
    }

    /// After signing in or joining: the new server becomes the active one.
    func addServer(_ serverId: String) async {
        await load()
        selectServer(serverId)
    }

    /// Signs out of a server on this device and erases its local data, as the desktop's "Sign out" does.
    func signOut(_ serverId: String) async {
        do {
            try await core.leaveServer(serverId)
            removeServer(serverId)
        } catch {
            toast(ErrorText.describe(error), .error)
        }
    }

    /// Removes an opened backup from this device, as the desktop's "Remove backup" does. The file it was opened from isn't touched.
    func removeArchive(_ id: String) async {
        do {
            try await core.closeArchive(id)
            removeServer(id)
        } catch {
            toast(ErrorText.describe(error), .error)
        }
    }

    // --- Backups ---

    /// How far a backup being made or opened is, by the job it was started as (docs/BACKUPS_PLAN.md).
    struct BackupProgress: Equatable {
        /// "catching_up", "messages", "files" or "reading".
        var stage: String
        var done: Int
        var total: Int

        /// How far along, from 0 to 1.
        var fraction: Double { total > 0 ? min(max(Double(done) / Double(total), 0), 1) : 0 }

        /// What's being done, in the person's language.
        var text: String {
            switch stage {
            case "catching_up": t("backups.progress.catchingUp")
            case "messages": t("backups.progress.messages")
            case "files": t("backups.progress.files")
            default: t("backups.progress.reading")
            }
        }
    }

    /// Each backup being made or opened, until the screen that started it lets it go.
    var backupProgress: [String: BackupProgress] = [:]
    /// A backup chosen in Files, for Connections to copy in and ask the key or password for.
    var pickedBackup: URL?

    /// Deletes the account on a server, and then this device's copy of it, as the desktop's "Delete account" does.
    func deleteAccount(_ serverId: String, password: String) async throws {
        try await core.deleteAccount(serverId, password: password)
        removeServer(serverId)
    }

    /// Fewer animations: the app's own setting, or the system's.
    var reduceMotion: Bool {
        settings.reduceMotion || UIAccessibility.isReduceMotionEnabled
    }

    /// The join screens are done: the new server opens on its chat list.
    func finishJoining(_ serverId: String) async {
        await addServer(serverId)
        accountFlowActive = false
        onboarding = order.isEmpty
        joining = false
        tab = .chats
    }

    /// A `zuna://join?link=…` link, or an invite link shared to the app.
    func open(link: String) {
        pendingLink = link
        if !onboarding { joining = true }
    }

    // --- New devices ---

    /// A new device the person said wasn't them was removed: where, and the secret it signed in
    /// with, which they're asked to change next.
    struct RemovedDevice: Equatable {
        let serverId: String
        let secret: String?
    }

    var deviceRemoved: RemovedDevice?
    /// The new device being answered for, while the core removes it or forgets it.
    private(set) var answeringDevice: String?

    /// The first device the person is asked about, on any server, in the order of the servers.
    var askedDevice: (serverId: String, device: NewDevice)? {
        for id in order {
            if let device = servers[id]?.newDevices.first { return (id, device) }
        }
        return nil
    }

    /// Whether a device that signed in after this one was the person. One that wasn't is removed,
    /// and they're asked next to change the secret it signed in with. Says what went wrong, if
    /// anything did, for the question to show, as it covers the toasts.
    func answerNewDevice(_ deviceId: String, on serverId: String, mine: Bool) async -> String? {
        guard answeringDevice == nil else { return nil }
        answeringDevice = deviceId
        defer { answeringDevice = nil }
        let secret = servers[serverId]?.newDevices.first { $0.id == deviceId }?.secret
        do {
            try await core.session(serverId).answerNewDevice(deviceId, mine: mine)
            servers[serverId]?.newDevices.removeAll { $0.id == deviceId }
            if !mine { deviceRemoved = RemovedDevice(serverId: serverId, secret: secret) }
            return nil
        } catch {
            return ErrorText.describe(error)
        }
    }

    /// Makes a server the active one, for its chats and its settings.
    func selectServer(_ serverId: String) {
        let telegram = ServerEntry.telegram
        if serverId == telegram {
            // Telegram's tab, which keeps its own place.
            if activeServerId != telegram { lastServer = activeServerId }
            activeServerId = telegram
            tab = .telegram
            return
        }
        if serverId != (activeServerId == telegram ? lastServer : activeServerId) { closeChats() }
        activeServerId = serverId
        if tab == .telegram { tab = .chats }
    }

    /// Back to the lists on both tabs, as when the server changes.
    private func closeChats() {
        chatsPath = []
        channelsPath = []
    }

    /// Reorders the list of servers, as dragging them on the desktop's rail does.
    func moveServers(from source: IndexSet, to destination: Int) {
        order.move(fromOffsets: source, toOffset: destination)
        let ids = order
        run { try await self.core.reorderServers(ids) }
    }

    // MARK: The proxy

    /// What a server that isn't online shows: the proxy's trouble, when there is some.
    func waitingText(_ connection: ConnectionState) -> String {
        if let proxyTrouble, connection == .connecting || connection == .offline { return t(proxyTrouble) }
        return connection == .offline ? t("servers.waitingForNetwork") : t("servers.connecting")
    }

    /// Takes up the proxy setting as it's now kept: everything closes and opens again the new
    /// way, and a call in progress ends, as its relays were the old proxy's.
    func proxyChanged() {
        guard ProxyStore.apply() else { return }
        voice.leave()
        proxyTrouble = nil
        onNetworkChanged?()
    }

    /// While servers can't be reached under a proxy, asks the proxy itself whether it can be had,
    /// so that what shows says so when it's the proxy. Never connects anything but the proxy.
    private func probeProxy() {
        guard let proxy = NetworkProxy.current else {
            proxyTrouble = nil
            return
        }
        guard proxyProbe == nil else { return }
        proxyProbe = Task { [weak self] in
            let failure = await Socks.probe(proxy)
            guard let self else { return }
            proxyProbe = nil
            // Only for the proxy that's still set, and while something still can't be reached.
            guard NetworkProxy.current == proxy, servers.values.contains(where: { $0.connection != .online }) else { return }
            switch failure {
            case .refused: proxyTrouble = mark("settings.proxy.refused")
            case .unreachable: proxyTrouble = mark("settings.proxy.unreachable")
            default: proxyTrouble = nil
            }
        }
    }

    // MARK: Events

    func handle(_ event: CoreEvent) {
        // Linking comes before the account is a server here.
        if case let .telegram(_, link) = event {
            telegramChanged(link)
            return
        }
        // A backup being opened goes by an ID of its own until it's read, which no server has.
        if case let .backupProgress(_, job, stage, done, total) = event {
            backupProgress[job] = BackupProgress(stage: stage, done: done, total: total)
            return
        }
        if servers[event.serverId] == nil, !event.isSignedOut {
            // A server signed in to elsewhere, such as the onboarding screens or a test.
            reloadSoon()
            return
        }
        switch event {
        case let .connection(serverId, state):
            servers[serverId]?.connection = state
            if state == .online {
                if serverId == ServerEntry.telegram { voice.telegramOnline() }
                checkCaughtUp(serverId)
                proxyTrouble = nil
            } else {
                probeProxy()
            }
        case let .conversations(serverId):
            refresh(.conversations, serverId)
        case let .read(serverId, groupId, userId, seq):
            readMoved(serverId, groupId: groupId, userId: userId, seq: seq)
        case let .channels(serverId):
            refresh(.conversations, serverId)
            refresh(.voice, serverId)
        case let .voice(serverId, channelId, userId, deviceId, member):
            servers[serverId]?.voice[deviceId] = member
            if let member { voice.memberChanged(serverId: serverId, member) } else { voice.memberLeft(serverId: serverId, roomId: channelId, userId: userId) }
        case let .voiceKey(serverId, channelId):
            voice.keyChanged(serverId: serverId, channelId: channelId)
        case let .voiceEnded(serverId, channelId, reason):
            voice.ended(serverId: serverId, channelId: channelId, reason: reason)
        case let .screenEnded(serverId, channelId, reason):
            voice.screenEnded(serverId: serverId, channelId: channelId, reason: reason)
        case let .call(serverId, groupId, call):
            servers[serverId]?.calls[groupId] = call
            voice.callChanged(serverId: serverId, groupId: groupId, call: call)
        case let .calls(serverId):
            refresh(.calls, serverId)
        case let .users(serverId):
            refresh(.users, serverId)
            refresh(.conversations, serverId)
        case let .message(serverId, message, isNew, replaces):
            // A message sent to Telegram, under the number Telegram gave it: where it was.
            if let replaces { replace(serverId, replaces, with: message) } else { upsert(serverId, message) }
            if message.deletedAt != nil { onMessageGone?(serverId, message.groupId, message.id) }
            // A message from someone ends their typing, instead of leaving it up for seconds.
            if isNew { liveState(serverId).endTyping(message.senderId, in: message.groupId) }
        case let .messageRemoved(serverId, groupId, id):
            remove(serverId, groupId: groupId, id: id)
            onMessageGone?(serverId, groupId, id)
        case let .messageMoved(serverId, fromGroupId, message):
            move(serverId, from: fromGroupId, message)
        case let .presence(serverId, userId, online, lastSeenAt):
            liveState(serverId).setPresence(userId, online: online, lastSeenAt: lastSeenAt)
        case let .typing(serverId, groupId, userId):
            let live = liveState(serverId)
            live.startTyping(userId, in: groupId)
            Task { [weak live] in
                try? await Task.sleep(for: .milliseconds(5100))
                live?.stopTyping(userId, in: groupId)
            }
        case let .settings(serverId, info):
            servers[serverId]?.info = info
            servers[serverId]?.entry.name = info.name
            servers[serverId]?.entry.hasIcon = info.hasIcon
        case let .storage(serverId, storage):
            servers[serverId]?.storage = storage
        case let .roles(serverId):
            // The roles themselves, what this person may do, whose role is above whose, and what each chat and channel allows.
            refresh(.roles, serverId)
            refresh(.users, serverId)
            refresh(.conversations, serverId)
        case let .emotes(serverId):
            refresh(.emotes, serverId)
        case let .sounds(serverId):
            refresh(.sounds, serverId)
        case let .sound(serverId, channelId, userId, soundId):
            voice.soundPlayed(serverId: serverId, channelId: channelId, userId: userId, soundId: soundId)
        case let .watch(serverId, channelId, watch):
            voice.watchChanged(serverId: serverId, channelId: channelId, watch: watch)
        case let .preferences(serverId):
            refresh(.preferences, serverId)
        case let .signedOut(serverId, reason):
            voice.serverGone(serverId)
            let name = servers[serverId]?.entry.name
            // Nothing is erased on the server's word: what's here stays until the person decides.
            servers[serverId]?.entry.signedOut = reason
            toast(Self.signedOutText(reason, name))
        case let .signedIn(serverId):
            servers[serverId]?.entry.signedOut = nil
        case let .security(_, _, message):
            toast(message, .security)
        case let .newDevices(serverId, devices):
            servers[serverId]?.newDevices = devices
        case let .notify(serverId, title, body, conversationKey, groupId, messageId, inUse, reactionId):
            if servers[serverId]?.entry.isTelegram == true {
                onTelegramNotify?(title, body, conversationKey, groupId, messageId)
            } else {
                onNotify?(serverId, groupId, messageId, reactionId, inUse)
            }
        case .activity:
            // The core already holds notifications back while the person is on another device.
            break
        case .telegram:
            break
        case let .telegramCall(_, call):
            voice.telegramCallChanged(call)
        case let .telegramCallMedia(_, callId, media):
            voice.telegramCallMedia(callId, media)
        case .backupProgress:
            break
        }
    }

    /// Who's in the Telegram call this device is in, as a room's members are kept, so the stage draws
    /// them: this person, and the other once they've answered. Under keys of the call's own.
    func setTelegramCallMembers(_ members: [String: VoiceMember]) {
        let telegram = ServerEntry.telegram
        guard servers[telegram] != nil else { return }
        let next = servers[telegram]!.voice.filter { !$0.key.hasPrefix("telegram-") }.merging(members) { _, new in new }
        if servers[telegram]!.voice != next { servers[telegram]!.voice = next }
    }

    /// What a toast says when a server ended this device's session, and why.
    private static func signedOutText(_ reason: String, _ name: String?) -> String {
        guard let name else {
            switch reason {
            case "banned": return t("servers.signedOut.banned")
            case "account_deleted": return t("servers.signedOut.accountDeleted")
            default: return t("servers.signedOut.other")
            }
        }
        switch reason {
        case "banned": return t("servers.signedOut.bannedFrom", ["server": name])
        case "account_deleted": return t("servers.signedOut.deleted", ["server": name])
        default: return t("servers.signedOut.default", ["server": name])
        }
    }

    private var reloading = false

    private func reloadSoon() {
        guard !reloading else { return }
        reloading = true
        Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(60))
            await self?.load()
            self?.reloading = false
        }
    }

    func removeServer(_ serverId: String) {
        defer { onServersChanged?() }
        voice.serverGone(serverId)
        servers[serverId] = nil
        liveStates[serverId] = nil
        // What was kept for its chats goes with it: their messages, drafts and staged files.
        let prefix = "\(serverId)/"
        lists = lists.filter { !$0.key.hasPrefix(prefix) }
        listOpened = listOpened.filter { !$0.key.hasPrefix(prefix) }
        for (key, composer) in composers where key.hasPrefix(prefix) {
            for staged in composer.files { try? FileManager.default.removeItem(atPath: staged.file.blob.path) }
        }
        composers = composers.filter { !$0.key.hasPrefix(prefix) }
        editingInPlace = editingInPlace.filter { !$0.key.hasPrefix(prefix) }
        inPlaceText = inPlaceText.filter { !$0.key.hasPrefix(prefix) }
        savedPositions = savedPositions.filter { !$0.key.hasPrefix(prefix) }
        readsWanted = readsWanted.filter { !$0.key.hasPrefix(prefix) }
        order.removeAll { $0 == serverId }
        signedIn.removeAll { $0 == serverId }
        if serverId == ServerEntry.telegram {
            telegramPath = []
            if tab == .telegram { tab = .chats }
            onTelegramChats?([])
        }
        if activeServerId == serverId {
            closeChats()
            activeServerId = order.first
        }
        if order.isEmpty { onboarding = true }
    }

    /// Someone else reading on only moves the ticks in one conversation, so it's set there,
    /// rather than every conversation and channel fetched again for each receipt, as the web's
    /// and the native app's are. This person's own comes with `.conversations` too, for what's unread.
    private func readMoved(_ serverId: String, groupId: String, userId: String, seq: Int) {
        guard let server = servers[serverId], userId != server.me?.userId,
              let index = server.conversations.firstIndex(where: { $0.groupId == groupId }),
              server.conversations[index].readBy[userId] ?? 0 < seq else { return }
        servers[serverId]?.conversations[index].readBy[userId] = seq
    }

    /// Something the core said changed on a server, which is fetched again once a burst of such events is over.
    private struct Refresh: Hashable {
        enum Kind { case conversations, voice, calls, users, roles, emotes, sounds, preferences }
        let kind: Kind
        let serverId: String
    }

    /// Coalesces bursts of events into one refresh, like the desktop's `debounced`.
    private func refresh(_ kind: Refresh.Kind, _ serverId: String) {
        let key = Refresh(kind: kind, serverId: serverId)
        guard pendingRefreshes.insert(key).inserted else { return }
        Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(60))
            guard let self else { return }
            pendingRefreshes.remove(key)
            refreshesInFlight.insert(key)
            defer {
                refreshesInFlight.remove(key)
                if kind == .conversations { checkCaughtUp(serverId) }
            }
            let session = core.session(serverId)
            do {
                switch kind {
                case .conversations:
                    async let conversations = session.getConversations()
                    async let channels = session.getChannels()
                    let (listed, joined) = try await (conversations, channels)
                    servers[serverId]?.conversations = listed
                    servers[serverId]?.channels = joined
                    // What this person's role may do in the voice channel they're in may have changed.
                    voice.channelsChanged(serverId: serverId)
                    if serverId == ServerEntry.telegram, servers[serverId] != nil { onTelegramChats?(listed) }
                case .voice:
                    let members = try await session.getVoiceMembers()
                    servers[serverId]?.voice = Dictionary(members.map { ($0.deviceId, $0) }, uniquingKeysWith: { $1 })
                case .calls:
                    async let calls = session.getCalls()
                    async let members = session.getVoiceMembers()
                    let (listed, inRooms) = try await (calls, members)
                    servers[serverId]?.voice = Dictionary(inRooms.map { ($0.deviceId, $0) }, uniquingKeysWith: { $1 })
                    servers[serverId]?.calls = Dictionary(listed.map { ($0.groupId, $0) }, uniquingKeysWith: { $1 })
                    voice.callsChanged(serverId: serverId)
                case .users:
                    let users = try await session.getUsers()
                    let me = try await session.getSelf()
                    servers[serverId]?.setUsers(Dictionary(uniqueKeysWithValues: users.map { ($0.id, $0) }))
                    servers[serverId]?.me = me
                    liveStates[serverId]?.forgetPresence()
                case .roles:
                    let roles = try await session.getRoles()
                    servers[serverId]?.roles = roles
                case .emotes:
                    let emotes = try await session.getEmotes()
                    servers[serverId]?.emotes = emotes
                    prefetchEmotesSoon()
                case .sounds:
                    let sounds = try await session.getSounds()
                    servers[serverId]?.sounds = sounds
                case .preferences:
                    let prefs = try await session.getPreferences()
                    servers[serverId]?.prefs = prefs
                }
            } catch {
                // The server may have just been removed.
            }
        }
    }

    /// Tells `onCaughtUp` once a server's conversations reflect everything it said, and not before.
    private func checkCaughtUp(_ serverId: String) {
        let key = Refresh(kind: .conversations, serverId: serverId)
        guard servers[serverId]?.connection == .online, !pendingRefreshes.contains(key), !refreshesInFlight.contains(key) else { return }
        onCaughtUp?(serverId)
    }

    // MARK: Conversation preferences

    enum PreferenceList { case pinned, hidden }

    /// Pins, mutes or hides a conversation, or undoes it. Synced to the account's other devices through the vault.
    func toggle(_ list: PreferenceList, _ key: String, on serverId: String) {
        guard let prefs = servers[serverId]?.prefs else { return }
        func flipped(_ keys: [String]) -> [String] {
            keys.contains(key) ? keys.filter { $0 != key } : keys + [key]
        }
        let changes = switch list {
        case .pinned: PreferenceChanges(pinned: flipped(prefs.pinned))
        case .hidden: PreferenceChanges(hidden: flipped(prefs.hidden))
        }
        perform(serverId) { try await $0.updatePreferences(changes) }
    }

    /// Runs a call on a server's session in the background, saying in a toast if it failed: `failure`
    /// is the key of what it says, with the error as {error}.
    private func perform(_ serverId: String, failure: String = mark("common.saveFailed"), _ call: @escaping @MainActor (SessionCalls) async throws -> Void) {
        let session = core.session(serverId)
        Task {
            do {
                try await call(session)
            } catch {
                toast(t(failure, ["error": ErrorText.describe(error)]), .error)
            }
        }
    }

    /// Marks a chat as unread, or takes the mark off. Synced like the other preferences.
    func setMarkedUnread(_ key: String, _ marked: Bool, on serverId: String) {
        perform(serverId) { try await $0.setMarkedUnread(key, marked: marked) }
    }

    /// Blocks someone, or unblocks them. Synced like the other preferences, and nobody is told.
    func setBlocked(_ userId: String, _ blocked: Bool, on serverId: String) {
        perform(serverId) { try await $0.setBlocked(userId, blocked: blocked) }
    }

    /// Has a group notify only about messages that mention you or reply to you. Synced like the other preferences.
    func setMentionsOnly(_ key: String, _ on: Bool, on serverId: String) {
        perform(serverId) { try await $0.setMentionsOnly(key, on: on) }
    }

    /// Reads a chat to its newest message from the list, without opening it.
    func markChatRead(_ key: String, on serverId: String) {
        perform(serverId, failure: mark("conversations.couldntMarkRead")) { try await $0.markChatRead(key) }
    }

    /// Mutes a chat until a time, or (nil) until it's unmuted. Synced like the other preferences.
    func mute(_ key: String, until: Date?, on serverId: String) {
        let millis = until.map { $0.timeIntervalSince1970 * 1000 }
        perform(serverId) { try await $0.mute(key, until: millis) }
    }

    func unmute(_ key: String, on serverId: String) {
        perform(serverId) { try await $0.unmute(key) }
    }

    // MARK: Toasts

    /// Runs what a button asks of the core in the background, saying in a toast what went wrong if it fails.
    func run(_ action: @escaping @MainActor () async throws -> Void) {
        Task {
            do {
                try await action()
            } catch {
                toast(ErrorText.describe(error), .error)
            }
        }
    }

    func toast(_ message: String, _ kind: Toast.Kind = .info) {
        // The same again, as a failure repeated, shows once, from now.
        toasts.removeAll { $0.message == message && $0.kind == kind }
        let toast = Toast(id: nextToast, kind: kind, message: message)
        nextToast += 1
        toasts = Array(toasts.suffix(3)) + [toast]
        // VoiceOver says it, as a toast that only shows would go unheard: at once, over what
        // it's saying, for errors and security warnings.
        let priority: UIAccessibilityPriority = kind == .info ? .default : .high
        UIAccessibility.post(notification: .announcement, argument: NSAttributedString(string: message, attributes: [.accessibilitySpeechAnnouncementPriority: priority]))
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(kind == .security ? 12 : 4.5))
            self?.dismissToast(toast.id)
        }
    }

    func dismissToast(_ id: Int) {
        toasts.removeAll { $0.id == id }
    }
}

/// A screen on the Chats tab's stack: a server's chats, over the list of
/// servers, and the chats and details opened from them.
enum ChatRoute: Hashable {
    case chat(String)
    case details(String)
    case pins(String)
    /// One kind of thing from a chat's details, such as its photos.
    case media(String, SharedKind)
}
