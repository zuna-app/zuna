import Foundation
import os
import UserNotifications
import ZunaHost
import ZunaModels

/// Taking notifications back, which the app and its notification extension do, and the share extension,
/// which keeps the rest of `PushStore`, doesn't.
extension PushStore {
    /// A chat read, or messages deleted or disappeared, on another device: their notifications go, and
    /// what they counted in the badge. The extension does it for the push that says so, and the app for
    /// what it hears itself. Says how many notifications went.
    @discardableResult
    static func clear(_ push: Message) async -> Int {
        let center = UNUserNotificationCenter.current()
        let delivered = await center.deliveredNotifications()
        let ids = push.messageIds
        let keys = TelegramPush.keys(for: delivered)
        let stale = delivered.filter { notification in
            let info = notification.request.content.userInfo
            let opened = open(info)
            // Telegram's as iOS showed it by itself carries only Telegram's own fields.
            let telegram = info["groupId"] == nil ? TelegramPush(info, keys: keys) : nil
            let server = info["serverId"] as? String ?? opened?.serverId ?? telegram.map { _ in TelegramPush.serverId }
            guard (info["groupId"] as? String ?? opened?.groupId ?? telegram?.groupId) == push.groupId, server == nil || server == push.serverId else { return false }
            // A call that stopped ringing takes its notification away, and nothing else.
            if push.kind == .callEnd { return notification.request.content.categoryIdentifier == callCategory }
            guard push.kind == .read else { return (info["messageId"] as? String ?? opened?.messageId ?? telegram?.messageIds.first).map(ids.contains) ?? false }
            // A message that came after the chat was read keeps its notification.
            if let readAt = push.readAt, let sentAt = info["sentAt"] as? Int, sentAt > readAt { return false }
            return true
        }.map(\.request.identifier)
        let by = Bundle.main.bundleURL.pathExtension == "appex" ? "extension" : "app"
        Logger(subsystem: "chat.zuna", category: "notifications")
            .info("A chat was \(push.kind.rawValue, privacy: .public) elsewhere, to the \(by, privacy: .public): clearing \(stale.count) of \(delivered.count) notifications")
        if !stale.isEmpty { center.removeDeliveredNotifications(withIdentifiers: stale) }
        let uncounted: Int? = switch push.kind {
        case .read: changeBadge { $0.read(chat: push.chat, upTo: push.readAt) }
        case .delete: changeBadge { $0.remove(chat: push.chat, ids: ids) }
        default: 0
        }
        if let uncounted, uncounted > 0 { await showBadge() }
        return stale.count
    }
}
