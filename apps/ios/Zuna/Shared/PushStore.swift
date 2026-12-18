import CryptoKit
import Foundation
import Security
import UserNotifications
import ZunaHost
import ZunaModels

/// What the app and its notification extension share about pushes: each
/// server's registration, what the badge is made of and the keys a linked
/// Telegram account's pushes are encrypted with, in the Keychain, and in the
/// App Group the notification settings.
enum PushStore {
    /// One server's registration: the app's ID for it is what a push names,
    /// and the key is what the push is sealed with.
    struct Registration: Codable, Equatable {
        var serverId: String
        var key: Data
    }

    /// The category of message notifications, which the relay gives a message's push too.
    static let messageCategory = "message"
    /// The category the relay gives a push that takes notifications back, which shows nothing.
    static let clearCategory = "clear"

    static var defaults: UserDefaults {
        UserDefaults(suiteName: SharedStorage.appGroup) ?? .standard
    }

    /// Registrations by their ID, or none when they can't be read, as before the phone is first unlocked.
    static func registrations() -> [String: Registration] {
        (try? kept()) ?? [:]
    }

    /// A server's registration, made the first time it's asked for, or nil when the Keychain
    /// can't be read or written: a server is never given a key this device didn't keep.
    static func registration(for serverId: String) -> (id: String, registration: Registration)? {
        guard var all = try? kept() else { return nil }
        if let existing = all.first(where: { $0.value.serverId == serverId }) {
            return (existing.key, existing.value)
        }
        let id = random(16).map { String(format: "%02x", $0) }.joined()
        let registration = Registration(serverId: serverId, key: random(32))
        all[id] = registration
        guard save(all) else { return nil }
        return (id, registration)
    }

    /// Drops the registrations of servers this device is no longer on.
    static func keep(servers: [String]) {
        // Where they were kept before, a file of the App Group's.
        defaults.removeObject(forKey: "zuna-push-registrations")
        guard let all = try? kept() else { return }
        let left = all.filter { servers.contains($0.value.serverId) }
        if left != all { save(left) }
    }

    /// The registrations are in the Keychain, in the group the app and its extensions share, and never in
    /// the App Group's settings, a file whose every reader would have the keys pushes are sealed with. They're
    /// readable from the first unlock since the phone started, as a push comes to a locked phone too, and
    /// on this device alone: they aren't synced to iCloud Keychain, and a backup's copy opens nowhere else.
    private static var item: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "chat.zuna.push-registrations",
            kSecAttrAccount as String: "registrations",
            kSecAttrAccessGroup as String: DeviceKeyStore.accessGroup,
            kSecAttrSynchronizable as String: false,
            kSecUseDataProtectionKeychain as String: true,
        ]
    }

    private struct Unreadable: Error {}

    /// What's kept: nothing when nothing was, and an error when the Keychain wouldn't say, which isn't
    /// taken for nothing, as writing then would lose every server's key.
    private static func kept() throws -> [String: Registration] {
        var query = item
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return [:] }
        guard status == errSecSuccess, let data = result as? Data else { throw Unreadable() }
        return (try? JSONDecoder().decode([String: Registration].self, from: data)) ?? [:]
    }

    @discardableResult
    private static func save(_ registrations: [String: Registration]) -> Bool {
        guard let data = try? JSONEncoder().encode(registrations) else { return false }
        // Changed in place, so the extension never finds none between an old list and a new one.
        var status = SecItemUpdate(item as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if status == errSecItemNotFound {
            var added = item
            added[kSecValueData as String] = data
            added[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            status = SecItemAdd(added as CFDictionary, nil)
        }
        return status == errSecSuccess
    }

    #if DEBUG
    /// For tests that start from a fresh install.
    static func forgetRegistrations() {
        SecItemDelete(item as CFDictionary)
    }
    #endif

    // MARK: Telegram's keys

    /// The keys a linked Telegram account's pushes are encrypted with (`TelegramPushCrypto`), which the
    /// app keeps as TDLib hands them over and the notification extension opens those pushes with. None
    /// when none are kept, or they can't be read, as before the phone is first unlocked, when a push of
    /// Telegram's can say only that something came.
    static func telegramKeys() -> [TelegramPushCrypto.Key] {
        var query = telegramKeysItem
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return [] }
        return (try? JSONDecoder().decode([TelegramPushCrypto.Key].self, from: data)) ?? []
    }

    /// Keeps the keys TDLib gave, in place of those before; none forgets them, as the account goes.
    static func keepTelegramKeys(_ keys: [TelegramPushCrypto.Key]) {
        guard !keys.isEmpty, let data = try? JSONEncoder().encode(keys) else {
            SecItemDelete(telegramKeysItem as CFDictionary)
            return
        }
        if SecItemUpdate(telegramKeysItem as CFDictionary, [kSecValueData as String: data] as CFDictionary) == errSecItemNotFound {
            var added = telegramKeysItem
            added[kSecValueData as String] = data
            added[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            SecItemAdd(added as CFDictionary, nil)
        }
    }

    /// In the Keychain as the registrations are, and for the same reasons: whoever holds them reads
    /// the account's pushes.
    private static var telegramKeysItem: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "chat.zuna.telegram-push-keys",
            kSecAttrAccount as String: "keys",
            kSecAttrAccessGroup as String: DeviceKeyStore.accessGroup,
            kSecAttrSynchronizable as String: false,
            kSecUseDataProtectionKeychain as String: true,
        ]
    }

    private static func random(_ count: Int) -> Data {
        Data(SymmetricKey(size: SymmetricKeySize(bitCount: count * 8)).withUnsafeBytes { Array($0) })
    }

    /// What a push is about, opened with the registration's key: a new
    /// message, or, in a silent push, a chat read or a message deleted elsewhere;
    /// or a call ringing this person, and, silently, that it stopped.
    struct Message: Equatable {
        enum Kind: String {
            case message, read, delete
            /// A message edited, whose notification, if one shows, takes the new words.
            case edit
            /// Someone's reaction to a message, which shows only on the phone of the person who wrote it.
            case react
            case call
            case callEnd = "call_end"
        }

        let kind: Kind
        let serverId: String
        let groupId: String
        /// The message, or for messages deleted, or disappeared, all of them, separated by commas.
        let messageId: String?
        /// For a call: who started it, and when, which says which call it is.
        var callerId: String? = nil
        var startedAt: Int? = nil
        /// For a chat read elsewhere: when, by the server's clock (ms), as its messages' times are.
        var readAt: Int? = nil
        /// For a reaction: which.
        var reactionId: String? = nil

        /// The messages it names.
        var messageIds: Set<String> {
            Set(messageId?.split(separator: ",").map(String.init) ?? [])
        }

        /// The chat's part in the badge.
        var chat: String { BadgeLedger.key(serverId: serverId, groupId: groupId) }
    }

    static func open(_ userInfo: [AnyHashable: Any]) -> Message? {
        guard let zuna = userInfo["zuna"] as? [String: Any],
              let id = zuna["r"] as? String,
              let sealed = (zuna["p"] as? String).flatMap({ Data(base64Encoded: $0) }),
              let registration = registrations()[id],
              let box = try? AES.GCM.SealedBox(combined: sealed),
              let plaintext = try? AES.GCM.open(box, using: SymmetricKey(data: registration.key), authenticating: Data("zuna/push/v1|\(id)".utf8)),
              let fields = try? JSONDecoder().decode([String: String].self, from: plaintext),
              let kind = Message.Kind(rawValue: fields["t"] ?? "message"),
              let groupId = fields["g"] else { return nil }
        return Message(
            kind: kind, serverId: registration.serverId, groupId: groupId, messageId: fields["m"],
            callerId: fields["c"], startedAt: fields["s"].flatMap { Int($0) }, readAt: fields["a"].flatMap { Int($0) },
            reactionId: fields["r"]
        )
    }

    /// Clears a server's message notifications for the chats it no longer counts this device as showing one
    /// for, which were read on another device since, and says how many went. The push that says a chat was
    /// read is silent, and iOS hands those over late, or never, as to an app its person closed or a phone
    /// saving power, so whatever does wake the app or its extension asks the server and clears the rest. Only
    /// what the server counts is looked at: what it pushed, and what the app showed itself while in use. What
    /// was shown since the server was asked stays, as it may not have counted it yet. A chat read elsewhere
    /// and written in again since is one it still counts, with when it was read: what's shown there from
    /// before then goes too, as that silent push would have had it (`Notifications.clear`).
    static func clearRead(serverId: String, stillNotified: StillNotified, shownBefore: Date) async -> Int {
        let center = UNUserNotificationCenter.current()
        let stale = await center.deliveredNotifications().filter { notification in
            let content = notification.request.content
            let info = content.userInfo
            let pushed = open(info)
            guard content.categoryIdentifier == messageCategory, notification.date < shownBefore,
                  pushed?.kind == .message || info["counted"] as? Bool == true,
                  (info["serverId"] as? String ?? pushed?.serverId) == serverId,
                  let groupId = info["groupId"] as? String ?? pushed?.groupId else { return false }
            return stillNotified.hasRead(groupId: groupId, sentAt: info["sentAt"] as? Int)
        }.map(\.request.identifier)
        if !stale.isEmpty { center.removeDeliveredNotifications(withIdentifiers: stale) }
        // What the extension counted there goes as its notifications do, shown or not. What the app counted
        // is left for a read's own push, as the server only counts what it pushed or the app showed.
        let uncounted = changeBadge { ledger in
            ledger.groups(of: serverId).reduce(0) { sum, groupId in
                sum + ledger.readAdded(chat: BadgeLedger.key(serverId: serverId, groupId: groupId)) { stillNotified.hasRead(groupId: groupId, sentAt: $0) }
            }
        } ?? 0
        if uncounted > 0 { await showBadge() }
        return stale.count
    }

    /// The category of a call ringing where the system doesn't ring it.
    static let callCategory = "call"

    // MARK: The badge

    /// The badge on the app's icon, as what it's made of says, or nil when that can't be read, as before
    /// the phone is first unlocked, when it's best left as it is.
    static var badge: Int? {
        (try? keptLedger())?.total
    }

    /// What the badge is made of, or nil when it can't be read.
    static func readBadge() -> BadgeLedger? {
        try? keptLedger()
    }

    /// Shows the badge as what it's made of says, unless that can't be read.
    static func showBadge() async {
        guard let badge else { return }
        try? await UNUserNotificationCenter.current().setBadgeCount(badge)
    }

    /// Changes what the badge is made of, and returns what the change says, or nil when it can't be read
    /// or written, which changes nothing.
    @discardableResult
    static func changeBadge<T>(_ change: (inout BadgeLedger) -> T) -> T? {
        guard var ledger = try? keptLedger() else { return nil }
        let result = change(&ledger)
        return saveLedger(ledger) ? result : nil
    }

    /// The app's own count, which what the extension counted gives way to.
    static func rebaseBadge(_ counts: [String: BadgeLedger.Count]) {
        changeBadge { $0.rebase(counts) }
    }

    /// What the badge is made of names chats and when their messages came, so it's in the Keychain, as the
    /// registrations are, and never in the App Group's settings: readable from the first unlock since the
    /// phone started, and on this device alone.
    private static var ledgerItem: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "chat.zuna.badge",
            kSecAttrAccount as String: "ledger",
            kSecAttrAccessGroup as String: DeviceKeyStore.accessGroup,
            kSecAttrSynchronizable as String: false,
            kSecUseDataProtectionKeychain as String: true,
        ]
    }

    private static func keptLedger() throws -> BadgeLedger {
        var query = ledgerItem
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return BadgeLedger() }
        guard status == errSecSuccess, let data = result as? Data else { throw Unreadable() }
        return (try? JSONDecoder().decode(BadgeLedger.self, from: data)) ?? BadgeLedger()
    }

    private static func saveLedger(_ ledger: BadgeLedger) -> Bool {
        guard let data = try? JSONEncoder().encode(ledger) else { return false }
        var status = SecItemUpdate(ledgerItem as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if status == errSecItemNotFound {
            var added = ledgerItem
            added[kSecValueData as String] = data
            added[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            status = SecItemAdd(added as CFDictionary, nil)
        }
        return status == errSecSuccess
    }

    #if DEBUG
    /// For tests that start from a fresh install.
    static func forgetBadge() {
        SecItemDelete(ledgerItem as CFDictionary)
    }
    #endif
}

/// A task's value if it comes within a while, and nil if it doesn't, when the task is left to finish by itself.
/// What wakes for a push has only so long, and what it asks a server may take longer.
func result<T: Sendable>(of task: Task<T, Never>, within seconds: Double) async -> T? {
    let once = Once()
    return await withCheckedContinuation { (continuation: CheckedContinuation<T?, Never>) in
        Task {
            let value = await task.value
            if once.take() { continuation.resume(returning: value) }
        }
        Task {
            try? await Task.sleep(for: .seconds(seconds))
            if once.take() { continuation.resume(returning: nil) }
        }
    }
}

/// Something only the first to ask may do.
private final class Once: @unchecked Sendable {
    private let lock = NSLock()
    private var taken = false

    func take() -> Bool {
        lock.withLock {
            defer { taken = true }
            return !taken
        }
    }
}

/// Notification settings for this device, as on the desktop (state/settings.ts).
/// They're in the App Group, so the extension follows them too.
struct NotificationSettings: Codable, Equatable, Sendable {
    enum Preview: String, Codable, CaseIterable, Sendable {
        /// The sender and the message.
        case full
        /// Only who it's from.
        case sender
        /// Only that something arrived.
        case none
    }

    var enabled = true
    var sound = true
    var preview = Preview.full

    static func load() -> NotificationSettings {
        guard let data = PushStore.defaults.data(forKey: "zuna-notification-settings"),
              let settings = try? JSONDecoder().decode(NotificationSettings.self, from: data) else { return NotificationSettings() }
        return settings
    }

    func save() {
        PushStore.defaults.set(try? JSONEncoder().encode(self), forKey: "zuna-notification-settings")
    }

    #if DEBUG
    /// For tests that start from a fresh install.
    static func reset() {
        PushStore.defaults.removeObject(forKey: "zuna-notification-settings")
        PushStore.forgetRegistrations()
        PushStore.forgetBadge()
        PushStore.defaults.removeObject(forKey: "zuna-relay-handles")
    }
    #endif
}
