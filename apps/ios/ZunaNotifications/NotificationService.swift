import Foundation
import os
import UserNotifications
import ZunaHost
import ZunaModels

/// Shows what a push announces, with the message's text, as the desktop words
/// it. The server only says which message arrived, sealed with this device's
/// key; it's fetched and decrypted here with the device's keys, by the same
/// core the app runs. Until the phone has been unlocked with the Zuna password
/// since it started, the push's own generic text shows instead. A call ringing
/// comes here only where CallKit is left out, as on China's App Store, which
/// otherwise has it ring as a phone call through PushKit.
final class NotificationService: UNNotificationServiceExtension, @unchecked Sendable {
    private let logger = Logger(subsystem: "chat.zuna", category: "notifications")
    private var deliver: ((UNNotificationContent) -> Void)?
    private var fallback: UNNotificationContent?

    /// One core per process: iOS may keep the extension for several pushes.
    nonisolated(unsafe) private static var runtime: CoreRuntime?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        deliver = contentHandler
        // One that takes notifications back shows nothing, even when it can't be opened, as before the
        // phone is first unlocked, or the extension runs out of time.
        let clearing = request.content.categoryIdentifier == PushStore.clearCategory
        fallback = clearing ? UNNotificationContent() : request.content
        let settings = NotificationSettings.load()
        guard let mutable = request.content.mutableCopy() as? UNMutableNotificationContent else {
            finish(request.content)
            return
        }
        // Telegram's own, for an account linked on this phone (docs/TELEGRAM_PLAN.md): opened with the
        // keys TDLib gave the app and worded here from the push alone, as nothing on the phone can
        // fetch the message.
        if let telegram = TelegramPush(request.content.userInfo) {
            if telegram.unreadable {
                logger.notice("A Telegram push no key here opens, as before the phone is first unlocked")
            } else if telegram.kind != .quiet, telegram.groupId == nil || telegram.key.isEmpty {
                // Then it has no picture, or a tap can't open its chat: the names of what it carries, never what they hold.
                let shape = Self.shape(request.content.userInfo)
                logger.warning("A Telegram push names \(telegram.key.isEmpty ? "no kind" : "no chat for \(telegram.key)", privacy: .public), read from \(telegram.keyFrom, privacy: .public); it carries \(shape, privacy: .public)")
            } else {
                logger.notice("A Telegram push, \(telegram.key.isEmpty ? "of no kind" : telegram.key, privacy: .public), its kind named in \(telegram.keyFrom, privacy: .public)")
            }
            nonisolated(unsafe) let content = mutable
            Task {
                finish(await Self.telegram(telegram, content, settings: settings))
            }
            return
        }
        let opened = PushStore.open(request.content.userInfo)
        // A chat read, or messages deleted or disappeared, on another device: an alert, which iOS always
        // hands over, unlike a silent push, so their notifications go at once, and what they counted.
        if let push = opened, push.kind == .read || push.kind == .delete {
            Task {
                await PushStore.clear(push)
                finish(UNNotificationContent())
            }
            return
        }
        // Someone's reaction, which every phone that sees the message is woken for: only its author's shows it.
        if let push = opened, push.kind == .react, let messageId = push.messageId, let reactionId = push.reactionId {
            nonisolated(unsafe) let content = mutable
            Task {
                finish(await reacted(content, for: push, messageId: messageId, reactionId: reactionId, settings: settings))
            }
            return
        }
        // A message edited: the notification shown for it takes the new words, under the same identifier,
        // as the push has the collapse ID of the message's own.
        if let push = opened, push.kind == .edit, let messageId = push.messageId {
            let identifier = request.identifier
            Task {
                finish(await Self.edited(push, messageId: messageId, identifier: identifier, settings: settings))
            }
            return
        }
        if clearing {
            finish(UNNotificationContent())
            return
        }
        if opened == nil, request.content.userInfo["zuna"] == nil {
            // Neither a server's nor one of Telegram's that it knows: what it carries, by name alone.
            logger.warning("A push that isn't a server's names no kind of Telegram's; it carries \(Self.shape(request.content.userInfo), privacy: .public)")
        }
        if opened == nil, !PushStore.registrations().isEmpty {
            // Not sealed for a server this device is on, such as one it left, which can push until its handle
            // stops working: a server's shows nothing. One of a shape it doesn't know, which may be Telegram's,
            // shows quietly and doesn't count. With no registrations to read, as before the phone is first
            // unlocked, it can't tell.
            if request.content.userInfo["zuna"] != nil {
                finish(UNNotificationContent())
                return
            }
            mutable.sound = nil
            finish(mutable)
            return
        }
        mutable.sound = settings.sound ? .default : nil
        if let push = opened, push.kind == .call, let callerId = push.callerId {
            mutable.userInfo["serverId"] = push.serverId
            mutable.userInfo["groupId"] = push.groupId
            nonisolated(unsafe) let content = mutable
            Task {
                finish(await ring(content, for: push, callerId: callerId, settings: settings))
            }
            return
        }
        guard let push = opened, push.kind == .message, let messageId = push.messageId else {
            finish(mutable)
            return
        }
        mutable.userInfo["serverId"] = push.serverId
        // Only this task touches it until it's delivered.
        nonisolated(unsafe) let content = mutable
        Task {
            let clearing = Self.clearRead(serverId: push.serverId)
            nonisolated(unsafe) let filled = await fill(content, for: push, messageId: messageId, settings: settings)
            finish(await Self.counted(filled, after: clearing))
        }
    }

    /// While the message is fetched, the server is asked which chats it still counts this phone as showing a
    /// notification for, and what it shows for any other goes: they were read on another device, and the
    /// silent push that says so came late or not at all, as it never does to an app its person closed. The
    /// extension runs for every message pushed, whatever state the app is in.
    private static func clearRead(serverId: String) -> Task<Int, Never>? {
        guard let runtime = makeRuntime() else { return nil }
        let asked = Date()
        return Task {
            guard let notified = try? await runtime.stillNotified(serverId: serverId) else { return 0 }
            return await PushStore.clearRead(serverId: serverId, stillNotified: notified, shownBefore: asked)
        }
    }

    /// The notification with the badge as it is once the read chats' notifications have gone, which the
    /// message isn't kept waiting for long.
    private static func counted(_ content: UNNotificationContent, after clearing: Task<Int, Never>?) async -> UNNotificationContent {
        guard let clearing, await result(of: clearing, within: 1) != nil, content.badge != nil, let badge = PushStore.badge,
              let counted = content.mutableCopy() as? UNMutableNotificationContent else { return content }
        counted.badge = NSNumber(value: badge)
        return counted
    }

    /// Counts a message in the badge, once, and gives the notification the badge's new count, which a
    /// notification without one leaves as it is.
    private static func count(_ content: UNMutableNotificationContent, chat: String, id: String, at: Int?) {
        PushStore.changeBadge { $0.add(chat: chat, id: id, at: at) }
        content.badge = PushStore.badge.map { NSNumber(value: $0) }
    }

    /// Telegram's push as the app words Telegram's notifications, with the chat's picture, counted
    /// in the app's own badge rather than Telegram's. What shows nothing in Telegram's app shows
    /// nothing here either, and a chat read or messages deleted elsewhere take their notifications
    /// with them.
    private static func telegram(_ push: TelegramPush, _ content: UNMutableNotificationContent, settings: NotificationSettings) async -> UNNotificationContent {
        // All it can say is that something came, which may be a chat read elsewhere: shown, but
        // counted nowhere and without a sound, and kept as Telegram sent it, so that the app,
        // reading it later with the keys, can open its chat from it and take it away once the chat
        // is read.
        if push.unreadable {
            let worded = push.content(base: content, settings: settings)
            worded.badge = nil
            worded.sound = nil
            worded.userInfo.removeValue(forKey: "serverId")
            worded.userInfo.removeValue(forKey: "telegramPush")
            return worded
        }
        guard push.kind == .message else {
            content.sound = nil
            content.badge = nil
            // Which sets the badge itself.
            if push.kind == .read || push.kind == .deleted { await TelegramPush.clear(push) }
            return UNNotificationContent()
        }
        // A Telegram message's ID is its place in its chat, which a read says how far it went by.
        let chat = BadgeLedger.key(serverId: TelegramPush.serverId, groupId: push.groupId ?? "")
        let id = push.messageIds.first
        if PushStore.readBadge()?.wasRead(chat: chat, at: id.flatMap { Int($0) }) == true {
            return UNNotificationContent()
        }
        let worded = push.content(base: content, settings: settings)
        count(worded, chat: chat, id: id ?? UUID().uuidString, at: id.flatMap { Int($0) })
        // So the app, catching up as it opens, doesn't show it again (`TelegramPush.shown`).
        if let chatId = push.groupId, let messageId = push.messageIds.first { TelegramPush.remember(groupId: chatId, messageId: messageId) }
        guard let chatId = push.groupId, let name = push.name else { return worded }
        return await MessageNotification.telegram(worded, chatId: chatId, name: name, conversationKey: push.conversationKey, settings: settings)
    }

    /// The names in a push, two levels down, as `aps{alert{body,title},sound},custom{msg_id}`: never what they hold.
    private static func shape(_ fields: [AnyHashable: Any], depth: Int = 0) -> String {
        fields.map { name, value in
            let named = String(describing: name).prefix(32)
            guard depth < 2, let inner = value as? [AnyHashable: Any] else { return String(named) }
            return "\(named){\(shape(inner, depth: depth + 1))}"
        }.sorted().joined(separator: ",")
    }

    override func serviceExtensionTimeWillExpire() {
        logger.warning("Ran out of time for a notification")
        if let fallback { finish(fallback) }
    }

    private func finish(_ content: UNNotificationContent) {
        guard let deliver else { return }
        self.deliver = nil
        deliver(content)
    }

    /// The message's notification. Empty when it shouldn't show at all, which
    /// Apple's filtering entitlement lets the extension do.
    private func fill(_ content: UNMutableNotificationContent, for push: PushStore.Message, messageId: String, settings: NotificationSettings) async -> UNNotificationContent {
        guard let runtime = Self.makeRuntime() else {
            logger.info("The device key is locked; showing the push's own text")
            Self.count(content, chat: push.chat, id: messageId, at: nil)
            return content
        }
        let started = Date()
        do {
            let preview = try await runtime.pushPreview(
                serverId: push.serverId,
                groupId: push.groupId,
                messageId: messageId,
                pictures: settings.preview != .none
            )
            logger.info("Previewed a push in \(Int(Date().timeIntervalSince(started) * 1000)) ms, using \(Self.footprint(), format: .fixed(precision: 1)) MB")
            // Kept in the log, as it's what someone asks about later: a notification that only said a message came.
            if !preview.decrypted, !preview.hidden { logger.notice("A pushed message couldn't be read with what this device holds") }
            // Read on another device already, as when the read's push was handled before this one.
            if PushStore.readBadge()?.wasRead(chat: push.chat, at: preview.sentAt) == true {
                return UNNotificationContent()
            }
            // What the app counts unread, whether it shows or not: a mentions-only group's message that
            // doesn't mention you counts, and a mention in a muted chat doesn't.
            if preview.counts { Self.count(content, chat: push.chat, id: messageId, at: preview.sentAt) }
            if preview.hidden || preview.muted {
                if preview.counts { await PushStore.showBadge() }
                return UNNotificationContent()
            }
            return await MessageNotification.content(for: preview, settings: settings, base: content)
        } catch {
            logger.error("A push couldn't be previewed: \(String(describing: error), privacy: .public)")
            Self.count(content, chat: push.chat, id: messageId, at: nil)
            return content
        }
    }

    /// The notification shown for a message edited since, with the new words in place of the old, quietly: no
    /// sound, no banner and the badge as it was. Nothing shows for one with no notification, as when it was
    /// read, or with only the sender's name or nothing at all shown, which an edit doesn't change.
    private static func edited(_ push: PushStore.Message, messageId: String, identifier: String, settings: NotificationSettings) async -> UNNotificationContent {
        guard settings.preview == .full else { return UNNotificationContent() }
        let center = UNUserNotificationCenter.current()
        let shown = await center.deliveredNotifications().first { notification in
            let content = notification.request.content
            let info = content.userInfo
            let opened = PushStore.open(info)
            guard content.categoryIdentifier == PushStore.messageCategory, info["reactionId"] == nil else { return false }
            return (info["messageId"] as? String ?? opened?.messageId) == messageId
                && (info["groupId"] as? String ?? opened?.groupId) == push.groupId
                && (info["serverId"] as? String ?? opened?.serverId) == push.serverId
        }
        guard let shown, let author = shown.request.content.userInfo["senderId"] as? String, let runtime = makeRuntime(),
              let preview = try? await runtime.pushPreview(serverId: push.serverId, groupId: push.groupId, messageId: messageId, pictures: true),
              // Only its author changes a message: anyone else's words under its ID aren't taken for it.
              preview.decrypted, !preview.hidden, !preview.muted, preview.sender?.id == author else { return UNNotificationContent() }
        let content = UNMutableNotificationContent()
        content.title = "Zuna"
        content.body = t("notify.newMessage")
        content.categoryIdentifier = PushStore.messageCategory
        // What its chat being read, or the message deleted, clears it by, and a tap opens it with.
        content.userInfo = shown.request.content.userInfo
        content.userInfo["serverId"] = push.serverId
        content.userInfo["groupId"] = push.groupId
        content.userInfo["messageId"] = messageId
        content.userInfo["edited"] = true
        content.sound = nil
        content.badge = nil
        content.interruptionLevel = .passive
        // One the app showed itself has an identifier of its own, which this one doesn't take the place of.
        if shown.request.identifier != identifier { center.removeDeliveredNotifications(withIdentifiers: [shown.request.identifier]) }
        return await MessageNotification.content(for: preview, settings: settings, base: content)
    }

    /// Someone's reaction to the person's own message, worded as the app words it, with a message's sound and
    /// counted nowhere in the badge. Nothing shows for anyone else's message, a reaction taken back since, one
    /// in a chat muted or notifying only about mentions, or one that can't be checked.
    private func reacted(_ content: UNMutableNotificationContent, for push: PushStore.Message, messageId: String, reactionId: String, settings: NotificationSettings) async -> UNNotificationContent {
        guard let runtime = Self.makeRuntime() else { return UNNotificationContent() }
        do {
            let preview = try await runtime.pushPreview(serverId: push.serverId, groupId: push.groupId, messageId: messageId, reactionId: reactionId, pictures: settings.preview != .none)
            guard preview.decrypted, !preview.hidden, !preview.muted, PushStore.readBadge()?.wasRead(chat: push.chat, at: preview.sentAt) != true else {
                return UNNotificationContent()
            }
            content.title = "Zuna"
            content.body = t("notify.newReaction")
            content.categoryIdentifier = PushStore.messageCategory
            content.sound = settings.sound ? .default : nil
            content.badge = nil
            content.userInfo["serverId"] = push.serverId
            content.userInfo["groupId"] = push.groupId
            // A reply to it answers in the chat, and the message deleted takes it away.
            content.userInfo["messageId"] = messageId
            content.userInfo["reactionId"] = reactionId
            return await MessageNotification.content(for: preview, settings: settings, base: content, reaction: true)
        } catch {
            logger.error("A reaction's push couldn't be previewed: \(String(describing: error), privacy: .public)")
            return UNNotificationContent()
        }
    }

    /// A call ringing, worded as the app would, with a ringtone unless the conversation is muted.
    private func ring(_ content: UNMutableNotificationContent, for push: PushStore.Message, callerId: String, settings: NotificationSettings) async -> UNNotificationContent {
        content.sound = settings.sound ? .defaultRingtone : nil
        content.categoryIdentifier = "call"
        guard let runtime = Self.makeRuntime() else { return content }
        do {
            let call = try await runtime.callPreview(serverId: push.serverId, groupId: push.groupId, callerId: callerId)
            if call.hidden { return UNNotificationContent() }
            if settings.preview != .none {
                content.title = call.title
                content.body = call.body
            }
            if let key = call.conversationKey { content.userInfo["conversationKey"] = key }
            if call.muted { content.sound = nil }
            return content
        } catch {
            logger.error("A call's push couldn't be worded: \(String(describing: error), privacy: .public)")
            return content
        }
    }

    private static func makeRuntime() -> CoreRuntime? {
        // The proxy set in Privacy, read again for each push, as it may have changed since the last.
        if ProxyStore.apply() { runtime?.networkChanged() }
        // And the language the app shows, which a preview is worded in.
        I18n.useAppGroup(SharedStorage.appGroup)
        let language = I18n.forCore
        if let runtime {
            runtime.setLanguage(language.tag, catalog: language.catalog)
            return runtime
        }
        guard let key = DeviceKeyStore.unlockedKey(), let directory = try? SharedStorage.dataDirectory() else { return nil }
        let created = try? CoreRuntime(options: CoreRuntime.Options(dataDirectory: directory, deviceKey: key, deviceName: ""))
        created?.setLanguage(language.tag, catalog: language.catalog)
        runtime = created
        return created
    }

    /// The extension's memory footprint in MB; iOS caps it at about 24.
    private static func footprint() -> Double {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let result = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        return result == KERN_SUCCESS ? Double(info.phys_footprint) / 1_048_576 : 0
    }
}
