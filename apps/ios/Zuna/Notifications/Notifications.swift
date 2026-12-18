import Foundation
import os
import UIKit
import UserNotifications
import ZunaHost
import ZunaModels

/// Notifications on this device: asking for them, registering with the push
/// relay and every server, showing them while the app is open, and acting on
/// them. The notification extension (ZunaNotifications) fills in the text.
@MainActor
@Observable
final class Notifications {
    /// The category of message notifications, with Reply and Mark as read.
    static let messageCategory = PushStore.messageCategory
    static let replyAction = "reply"
    static let markReadAction = "markRead"
    /// The category of a call ringing where the system doesn't ring it, with Answer and Decline.
    static let callCategory = PushStore.callCategory
    static let answerCallAction = "answerCall"
    static let declineCallAction = "declineCall"

    var settings = NotificationSettings.load() {
        didSet {
            guard settings != oldValue else { return }
            settings.save()
            Task { await refresh() }
        }
    }
    private(set) var authorization: UNAuthorizationStatus = .notDetermined
    /// Servers that don't send notifications through this app's relay.
    private(set) var unsupported: Set<String> = []
    /// The device's APNs token, as hex.
    var token: String? {
        didSet { if token != oldValue { Task { await refresh() } } }
    }
    /// The device's VoIP token, as hex, where CallKit is allowed: calls ring through it as phone calls.
    var callToken: String? {
        didSet { if callToken != oldValue { Task { await refresh() } } }
    }

    /// Fetches and decrypts a message, or a reaction to the person's own, as the extension does, with pictures;
    /// set by the core controller.
    @ObservationIgnored var preview: ((String, String, String, String?) async throws -> PushPreview)?
    /// Makes sure a Telegram chat's picture is kept for its notifications, by its chat ID; set by the core controller.
    @ObservationIgnored var keepTelegramPicture: ((String) async -> Void)?

    private let model: AppModel
    private let logger = Logger(subsystem: "chat.zuna", category: "notifications")
    private var refreshing = false
    /// What was last written to the badge, so that a change elsewhere in the model writes nothing.
    @ObservationIgnored private var countsWritten: [String: BadgeLedger.Count]?
    private var refreshAgain = false

    init(model: AppModel) {
        self.model = model
        #if DEBUG
        // UI tests stand in for APNs, which the simulator can't use without the app's push key.
        if let token = UserDefaults.standard.string(forKey: "ZunaPushToken") { self.token = token }
        #endif
        observeUnread()
    }

    static var categories: Set<UNNotificationCategory> {
        let reply = UNTextInputNotificationAction(
            identifier: replyAction,
            title: t("notifications.action.reply"),
            options: [.authenticationRequired],
            textInputButtonTitle: t("common.send"),
            textInputPlaceholder: t("notifications.action.replyPlaceholder")
        )
        let read = UNNotificationAction(identifier: markReadAction, title: t("notifications.action.markRead"), options: [.authenticationRequired])
        let answer = UNNotificationAction(identifier: answerCallAction, title: t("notifications.action.answer"), options: [.foreground])
        let decline = UNNotificationAction(identifier: declineCallAction, title: t("notifications.action.decline"), options: [.destructive, .authenticationRequired])
        return [
            UNNotificationCategory(identifier: messageCategory, actions: [reply, read], intentIdentifiers: [], options: []),
            UNNotificationCategory(identifier: callCategory, actions: [answer, decline], intentIdentifiers: [], options: []),
        ]
    }

    /// The relay the app registers with: the build's, or a test's.
    static var relay: String? {
        #if DEBUG
        // UI tests name the test relay, or none, so they never reach the real one.
        if let relay = UserDefaults.standard.string(forKey: "ZunaPushRelay") { return relay.isEmpty ? nil : relay }
        #endif
        let relay = Bundle.main.object(forInfoDictionaryKey: "ZunaPushRelay") as? String ?? ""
        return relay.isEmpty ? nil : relay
    }

    // MARK: Asking and registering

    /// Asks for notifications once a server's chats first show, as Telegram does after signing in.
    func askOnce() async {
        #if DEBUG
        // UI tests keep the system's question out of the way unless they're about notifications.
        let defaults = UserDefaults.standard
        if defaults.object(forKey: "ZunaAskForNotifications") != nil, !defaults.bool(forKey: "ZunaAskForNotifications") {
            await updateAuthorization()
            return
        }
        #endif
        let center = UNUserNotificationCenter.current()
        if await center.notificationSettings().authorizationStatus == .notDetermined, settings.enabled {
            _ = try? await center.requestAuthorization(options: [.alert, .sound, .badge])
        }
        await updateAuthorization()
    }

    /// Picks up a change made in iOS Settings, and registers for pushes when allowed, or
    /// again once the relay's handles are a week old.
    func updateAuthorization() async {
        let status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        let changed = status != authorization
        authorization = status
        if allowed { UIApplication.shared.registerForRemoteNotifications() }
        if changed || !handlesFit { await refresh() }
    }

    private var allowed: Bool {
        [.authorized, .provisional, .ephemeral].contains(authorization)
    }

    /// Registers this device with the relay and every server, or stops pushes
    /// when notifications are off. Runs again after the servers change.
    func refresh() async {
        guard !refreshing else {
            refreshAgain = true
            return
        }
        refreshing = true
        defer {
            refreshing = false
            if refreshAgain {
                refreshAgain = false
                Task { await refresh() }
            }
        }
        // By where it's signed in, not what's loaded: a server that couldn't be loaded for a moment
        // would lose its key, and its pushes, which nothing here could open, would show without a word.
        PushStore.keep(servers: model.signedIn)
        guard let relay = Self.relay else { return }
        let wanted = settings.enabled && allowed
        var handles: [String: RelayHandles.ForServer] = [:]
        if wanted, let token, !model.order.isEmpty {
            handles = await relayHandles(relay: relay, token: token, callToken: callToken, servers: model.order) ?? [:]
        }
        for serverId in model.order {
            let session = model.core.session(serverId)
            do {
                if !wanted {
                    try await session.setPush(nil)
                } else if let handle = handles[serverId], let (id, registration) = PushStore.registration(for: serverId) {
                    try await session.setPush(PushSettings(relay: relay, handle: handle.handle, callHandle: handle.callHandle, key: registration.key, registration: id))
                }
                unsupported.remove(serverId)
            } catch let error as CoreCallError where error.code == "relay_not_allowed" {
                unsupported.insert(serverId)
            } catch {
                logger.warning("Couldn't update notifications for a server: \(String(describing: error), privacy: .public)")
            }
        }
    }

    /// Whether the server pushes this chat's new messages to this device: it's registered there, and
    /// is pushed every message, as it hides what it shouldn't show itself.
    private func pushes(serverId: String) -> Bool {
        Self.relay != nil && settings.enabled && allowed && token != nil && !unsupported.contains(serverId)
    }

    /// Whether the relay's handles are still the ones to give the servers.
    private var handlesFit: Bool {
        guard let relay = Self.relay, let token, settings.enabled, allowed, !model.order.isEmpty else { return true }
        return RelayHandles.stored?.fit(relay: relay, token: token, callToken: callToken, servers: model.order) ?? false
    }

    /// The relay's handles for this device's push token and VoIP token, one of each for every server, so that
    /// servers can't tell they wake the same phone. They're made again for every server at once each week, as the
    /// relay's stop working after 60 days, so a server this device left can't wake it for longer than that.
    /// The push relay is reached through the proxy too, when one is set.
    private static let relaySession = ProxiedSession(configuration: .ephemeral)

    private func relayHandles(relay: String, token: String, callToken: String?, servers: [String]) async -> [String: RelayHandles.ForServer]? {
        if let stored = RelayHandles.stored, stored.fit(relay: relay, token: token, callToken: callToken, servers: servers) {
            return stored.servers
        }
        #if DEBUG
        let environment = "sandbox"
        #else
        let environment = "production"
        #endif
        guard let url = URL(string: "\(relay)/v1/register") else { return nil }
        let wanted = Array(servers.prefix(RelayHandles.most))
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONEncoder().encode(RelayHandles.Request(token: token, voipToken: callToken, environment: environment, count: wanted.count))
        do {
            let (data, response) = try await Self.relaySession.session.data(for: request)
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
            let reply = try JSONDecoder().decode(RelayHandles.Reply.self, from: data)
            guard reply.handles.count == wanted.count else { return nil }
            var made: [String: RelayHandles.ForServer] = [:]
            for (index, serverId) in wanted.enumerated() {
                let calls = reply.callHandles ?? []
                made[serverId] = RelayHandles.ForServer(handle: reply.handles[index], callHandle: index < calls.count ? calls[index] : nil)
            }
            RelayHandles.stored = RelayHandles(relay: relay, token: token, callToken: callToken, made: Date(), servers: made)
            return made
        } catch {
            logger.warning("The push relay couldn't be reached: \(String(describing: error), privacy: .public)")
            return nil
        }
    }

    // MARK: Showing and acting

    /// Where a notification leads: the server and the chat, as the extension
    /// filled them in, or from the push itself.
    private func target(of userInfo: [AnyHashable: Any]) -> (serverId: String, groupId: String?, key: String?)? {
        // Telegram's push, as iOS showed it by itself where the extension didn't word it.
        if userInfo["serverId"] == nil, let telegram = TelegramPush(userInfo), let key = telegram.conversationKey {
            return (TelegramPush.serverId, telegram.groupId, key)
        }
        let opened = PushStore.open(userInfo)
        guard let serverId = userInfo["serverId"] as? String ?? opened?.serverId else { return nil }
        let groupId = opened?.groupId
        let key = userInfo["conversationKey"] as? String
            ?? groupId.flatMap { id in model.servers[serverId]?.conversation(groupId: id)?.key }
        return (serverId, groupId, key)
    }

    /// While the app is open, notifications show as banners, except for the chat on screen.
    func presentation(for notification: UNNotification) async -> UNNotificationPresentationOptions {
        // Telegram pushed it while the app, connected to Telegram, showed it itself already (`showTelegram`),
        // which in turn shows nothing a push showed: whichever comes first shows.
        if let message = Self.telegramMessage(notification.request.content.userInfo), await Self.telegramShownByApp(message) {
            return []
        }
        // A message edited since its notification showed, which only takes the new words in its place.
        if notification.request.content.userInfo["edited"] as? Bool == true { return [.list] }
        if let target = target(of: notification.request.content.userInfo), let key = target.key,
           model.activeServerId == target.serverId, model.tab != .settings, model.chatPath.last == .chat(key) {
            return []
        }
        return settings.sound ? [.banner, .list, .sound] : [.banner, .list]
    }

    /// A tap opens the chat; Reply sends, and Mark as read marks it, both as the desktop would.
    func respond(to response: UNNotificationResponse) async {
        let userInfo = response.notification.request.content.userInfo
        guard let target = target(of: userInfo) else {
            logger.warning("A notification's push couldn't be opened")
            return
        }
        logger.info("Acting on a notification: \(response.actionIdentifier, privacy: .public)")
        switch response.actionIdentifier {
        case Self.replyAction:
            guard let text = (response as? UNTextInputNotificationResponse)?.userText.trimmingCharacters(in: .whitespacesAndNewlines),
                  !text.isEmpty else { return }
            await reply(text, to: target)
        case Self.markReadAction:
            await markRead(target)
        case Self.answerCallAction:
            // A call pushed while the app wasn't running is one it hears of once it has caught up.
            let groupId = target.groupId ?? userInfo["groupId"] as? String
            for _ in 0..<50 {
                if let call = (userInfo["call"] as? String).flatMap(model.voice.incomingCall)
                    ?? model.voice.incoming.first(where: { $0.serverId == target.serverId && $0.groupId == groupId }) {
                    await model.voice.answer(call, camera: false)
                    return
                }
                try? await Task.sleep(for: .milliseconds(200))
            }
            if let key = await conversationKey(target) {
                // It stopped ringing meanwhile: the chat says whether the call goes on.
                model.selectServer(target.serverId)
                model.openChat(key)
            }
        case Self.declineCallAction:
            if let id = userInfo["call"] as? String, let call = model.voice.incomingCall(id) {
                model.voice.decline(call)
            } else if let groupId = target.groupId ?? userInfo["groupId"] as? String {
                try? await model.core.session(target.serverId).declineCall(groupId)
            }
        default:
            model.selectServer(target.serverId)
            if let key = await conversationKey(target) {
                model.openChat(key)
            } else if target.serverId != ServerEntry.telegram {
                // A Telegram chat it can't find leaves Telegram's tab on show, which selecting it opened.
                model.tab = .chats
            }
        }
    }

    /// The chat's key, waiting for the server to catch up if the chat is new to this device.
    private func conversationKey(_ target: (serverId: String, groupId: String?, key: String?)) async -> String? {
        if let key = target.key { return key }
        guard let groupId = target.groupId else { return nil }
        for _ in 0..<50 {
            if let key = model.servers[target.serverId]?.conversation(groupId: groupId)?.key { return key }
            try? await Task.sleep(for: .milliseconds(200))
        }
        return nil
    }

    private func reply(_ text: String, to target: (serverId: String, groupId: String?, key: String?)) async {
        guard let key = await conversationKey(target) else { return }
        let session = model.core.session(target.serverId)
        do {
            let sent = try await session.sendMessage(key, MessageBody(text: text))
            if let conversation = model.servers[target.serverId]?.conversation(key) { await model.sentTo(target.serverId, conversation) }
            // Wait for it to leave the outbox before the app may be suspended again.
            for _ in 0..<75 {
                let page = try await session.loadMessages(sent.groupId)
                if page.messages.contains(where: { $0.id == sent.id && $0.status == .sent }) { break }
                try await Task.sleep(for: .milliseconds(200))
            }
        } catch {
            logger.error("A reply from a notification couldn't be sent: \(String(describing: error), privacy: .public)")
        }
        await markRead(target)
    }

    private func markRead(_ target: (serverId: String, groupId: String?, key: String?)) async {
        guard let key = await conversationKey(target) else { return }
        // Up to the newest message the server has, once this device has caught up.
        for _ in 0..<50 {
            if model.servers[target.serverId]?.connection == .online { break }
            try? await Task.sleep(for: .milliseconds(200))
        }
        guard let conversation = model.servers[target.serverId]?.conversation(key),
              let groupId = conversation.groupId, let seq = conversation.lastMessage?.seq else { return }
        try? await model.core.session(target.serverId).markRead(groupId, seq: seq)
    }

    // MARK: While the app runs

    /// A new message while the app runs, once the core's wait is over (as
    /// Telegram's, while the person is on another device). The server doesn't
    /// push to a phone it takes to be in use, so the app shows it itself, laid
    /// out as the extension would; a banner, unless that chat is on screen.
    /// What the server does push here is left to the push. Which it was is the
    /// server's word (`inUse`), not where the app is now: the two differ for a
    /// moment as the app leaves the screen, when going by the app would show
    /// nothing at all, and while another server's chats are open, when it would
    /// show the message twice. With `reactionId`, it's someone's reaction to the
    /// person's message, which counts nowhere in the badge.
    @discardableResult
    func showLive(serverId: String, groupId: String, messageId: String, reactionId: String? = nil, inUse: Bool) async -> Bool {
        guard settings.enabled, allowed, let preview else { return false }
        let pushed = pushes(serverId: serverId)
        if pushed, !inUse { return false }
        do {
            let message = try await preview(serverId, groupId, messageId, reactionId)
            guard !message.hidden, !message.muted else { return false }
            let base = UNMutableNotificationContent()
            base.title = "Zuna"
            base.body = t(reactionId == nil ? "notify.newMessage" : "notify.newReaction")
            base.sound = settings.sound ? .default : nil
            base.categoryIdentifier = Self.messageCategory
            base.userInfo["groupId"] = groupId
            base.userInfo["messageId"] = messageId
            if let reactionId {
                base.userInfo["reactionId"] = reactionId
            } else if pushed {
                // The server counts this device as showing it, as it would one it pushed (`PushStore.clearRead`).
                base.userInfo["counted"] = true
            }
            let content = await MessageNotification.content(for: message, settings: settings, base: base, reaction: reactionId != nil)
            try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: reactionId ?? messageId, content: content, trigger: nil))
            return true
        } catch {
            logger.warning("A message's notification couldn't be shown: \(String(describing: error), privacy: .public)")
            return false
        }
    }

    /// The Telegram message a push is about, worded by the extension or as iOS showed it.
    private static func telegramMessage(_ info: [AnyHashable: Any]) -> (groupId: String, messageId: String)? {
        if info["telegramPush"] as? Bool == true, let groupId = info["groupId"] as? String, let messageId = info["messageId"] as? String {
            return (groupId, messageId)
        }
        guard info["serverId"] == nil, let push = TelegramPush(info), let groupId = push.groupId, let messageId = push.messageIds.first else { return nil }
        return (groupId, messageId)
    }

    /// Whether the app shows a Telegram message itself already, as `showTelegram` names it.
    private static func telegramShownByApp(_ message: (groupId: String, messageId: String)) async -> Bool {
        let id = "telegram/\(message.groupId)/\(message.messageId)"
        return await UNUserNotificationCenter.current().deliveredNotifications().contains { $0.request.identifier == id }
    }

    /// A new message on the linked Telegram account, while the app runs: Telegram decided it
    /// notifies, as for its own apps, and the core said its title and text. With "(Telegram)" after
    /// the chat's name, so it's never taken for one of Zuna's (docs/TELEGRAM_PLAN.md, Notifications),
    /// and the chat's picture, as a push of Telegram's has it. Not what a push showed already.
    @discardableResult
    func showTelegram(title: String, body: String, conversationKey: String, groupId: String, messageId: String) async -> Bool {
        guard settings.enabled, allowed else { return false }
        // What came while the app was away, which the engine hears of as it catches up, Telegram pushed already.
        if await TelegramPush.shown(groupId: groupId, messageId: messageId) { return false }
        let content = UNMutableNotificationContent()
        // As the setting has it for a server's: the sender and the message, who it's from, or only that something came.
        switch settings.preview {
        case .full:
            content.title = TelegramPush.titled(title)
            content.body = body
        case .sender:
            content.title = TelegramPush.titled(title)
            content.body = t("notify.newMessage")
        case .none:
            content.title = "Zuna"
            content.subtitle = "Telegram"
            content.body = t("notify.newMessage")
        }
        content.sound = settings.sound ? .default : nil
        content.categoryIdentifier = Self.messageCategory
        content.threadIdentifier = "telegram/\(groupId)"
        content.userInfo["serverId"] = ServerEntry.telegram
        content.userInfo["conversationKey"] = conversationKey
        content.userInfo["groupId"] = groupId
        content.userInfo["messageId"] = messageId
        // A picture not kept yet is fetched first, waited for a second at most, as the desktop waits for one.
        if settings.preview != .none, let keep = keepTelegramPicture {
            _ = await result(of: Task { await keep(groupId) }, within: 1)
        }
        let shown = await MessageNotification.telegram(content, chatId: groupId, name: title, conversationKey: conversationKey, settings: settings)
        do {
            try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "telegram/\(groupId)/\(messageId)", content: shown, trigger: nil))
            return true
        } catch {
            logger.warning("A Telegram message's notification couldn't be shown: \(String(describing: error), privacy: .public)")
            return false
        }
    }

    /// A chat read, or a message deleted, on another device: its notifications
    /// go, and what it counted in the badge. From what the app hears itself once
    /// it runs, or a silent push, as for a call that stopped ringing.
    static func clear(_ push: PushStore.Message) async {
        await PushStore.clear(push)
    }

    // MARK: Badge and clearing

    /// Keeps the icon's badge at the unread count.
    private func observeUnread() {
        withObservationTracking {
            _ = model.totalUnread
        } onChange: { [weak self] in
            Task { @MainActor in
                guard let self else { return }
                self.syncUnread()
                self.observeUnread()
            }
        }
        syncUnread()
    }

    /// Writes the app's unread count to the badge, chat by chat, so that a chat read on another device
    /// while the app is away takes its part with it (`BadgeLedger`). Only when it changed, or, with
    /// `checked`, when what the extension counted since makes the badge differ, as once back on screen.
    func syncUnread(checked: Bool = false) {
        let counts = badgeCounts()
        let total = counts.values.reduce(0) { $0 + $1.count }
        if countsWritten == counts, !checked || PushStore.badge == total { return }
        countsWritten = counts
        PushStore.rebaseBadge(counts)
        UNUserNotificationCenter.current().setBadgeCount(total)
    }

    /// What the app counts unread, by chat, as `AppModel.totalUnread` adds it up: nothing in a muted chat,
    /// one for a chat only marked unread, and in a channel what mentions you or replies to you. Each up
    /// to its newest message's place, as a read on another device says how far it read: when the server
    /// took it, or on the linked Telegram account its ID.
    private func badgeCounts() -> [String: BadgeLedger.Count] {
        var counts: [String: BadgeLedger.Count] = [:]
        for server in model.servers.values {
            let serverId = server.entry.id
            let telegram = serverId == ServerEntry.telegram
            func count(_ chat: ConversationView, _ unread: Int) {
                guard unread > 0, !chat.muted else { return }
                let upTo = telegram ? chat.lastMessage.flatMap { Int($0.id) } : chat.lastMessage?.createdAt
                counts[BadgeLedger.key(serverId: serverId, groupId: chat.groupId ?? chat.key)] = BadgeLedger.Count(count: unread, upTo: upTo)
            }
            for chat in server.conversations {
                count(chat, chat.unread > 0 ? chat.unread : chat.markedUnread ? 1 : 0)
            }
            for channel in server.channels {
                if let chat = channel.conversation { count(chat, chat.unreadMentions) }
            }
        }
        return counts
    }

    /// Clears the notifications of a server's chats that have nothing unread,
    /// once its conversations are up to date, so a message the app hasn't
    /// heard of yet keeps its notification. On the linked Telegram account also
    /// those of the messages read in a chat that has newer ones: nothing tells
    /// a phone that a chat of Telegram's was read elsewhere while its app is
    /// away, so they all wait for the engine to catch up here, and a Telegram
    /// message's ID is its place in its chat, which is read up to one.
    func clearRead(serverId: String) async {
        guard let server = model.servers[serverId] else { return }
        let read = Set(server.allConversations.filter { $0.unread == 0 }.compactMap(\.groupId))
        let readTo: [String: Int] = serverId == ServerEntry.telegram
            ? Dictionary(server.allConversations.compactMap { chat in chat.groupId.map { ($0, chat.ownRead) } }, uniquingKeysWith: max)
            : [:]
        let center = UNUserNotificationCenter.current()
        let delivered = await center.deliveredNotifications()
        let keys = TelegramPush.keys(for: delivered)
        let stale = delivered.filter { notification in
            let info = notification.request.content.userInfo
            let opened = PushStore.open(info)
            // Telegram's as iOS showed it by itself carries only Telegram's own fields.
            let telegram = info["serverId"] == nil && opened == nil ? TelegramPush(info, keys: keys) : nil
            guard (info["serverId"] as? String ?? opened?.serverId ?? telegram.map { _ in TelegramPush.serverId }) == serverId,
                  let groupId = info["groupId"] as? String ?? opened?.groupId ?? telegram?.groupId else { return false }
            if read.contains(groupId) { return true }
            guard let to = readTo[groupId], let id = (info["messageId"] as? String ?? telegram?.messageIds.first).flatMap({ Int($0) }) else { return false }
            return id <= to
        }.map(\.request.identifier)
        if !stale.isEmpty { center.removeDeliveredNotifications(withIdentifiers: stale) }
    }
}

/// The relay's handles for this device, for every server, from one registration.
struct RelayHandles: Codable, Equatable {
    struct ForServer: Codable, Equatable {
        var handle: String
        /// For the VoIP token, where CallKit is allowed.
        var callHandle: String?
    }

    var relay: String
    var token: String
    var callToken: String?
    var made: Date
    var servers: [String: ForServer]

    /// The most one registration makes.
    static let most = 64
    /// They're made again well before the relay's stop working.
    static let renewAfter: TimeInterval = 7 * 24 * 3600

    /// Whether these are still the ones to use.
    func fit(relay: String, token: String, callToken: String?, servers: [String]) -> Bool {
        self.relay == relay && self.token == token && self.callToken == callToken
            && servers.prefix(Self.most).allSatisfy { self.servers[$0] != nil }
            && Date().timeIntervalSince(made) < Self.renewAfter
    }

    static var stored: RelayHandles? {
        get { PushStore.defaults.data(forKey: "zuna-relay-handles").flatMap { try? JSONDecoder().decode(RelayHandles.self, from: $0) } }
        set { PushStore.defaults.set(newValue.flatMap { try? JSONEncoder().encode($0) }, forKey: "zuna-relay-handles") }
    }

    struct Request: Encodable {
        var token: String
        var voipToken: String?
        var environment: String
        var count: Int

        enum CodingKeys: String, CodingKey {
            case token, environment, count
            case voipToken = "voip_token"
        }
    }

    struct Reply: Decodable {
        var handles: [String]
        var callHandles: [String]?

        enum CodingKeys: String, CodingKey {
            case handles
            case callHandles = "call_handles"
        }
    }
}
