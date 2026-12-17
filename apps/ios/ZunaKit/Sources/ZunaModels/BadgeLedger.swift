import Foundation

/// What the badge on the app's icon is made of, chat by chat: what the app last counted unread in each,
/// and each message the notification extension counted since. A chat read on another device takes away
/// all it counted from before then, whether its notifications still show, were swiped away or never
/// showed, which a count of notifications alone couldn't.
///
/// A message's place in its chat orders it against a read: for a server's chat, when the server took it
/// (ms, by its clock, as a read's time is), and for a Telegram chat, its ID, as Telegram says how far a chat
/// was read by one.
public struct BadgeLedger: Codable, Equatable, Sendable {
    /// What the app counts unread in a chat, up to the place of its newest message.
    public struct Count: Codable, Equatable, Sendable {
        public var count: Int
        public var upTo: Int?

        public init(count: Int, upTo: Int?) {
            self.count = count
            self.upTo = upTo
        }
    }

    /// One message the extension counted, by its ID, with its place when it was known.
    public struct Entry: Codable, Equatable, Sendable {
        public let id: String
        public let at: Int?
    }

    public struct Chat: Codable, Equatable, Sendable {
        public var base = Count(count: 0, upTo: nil)
        public var added: [Entry] = []
        /// Counted past `perChat`, with nothing kept of them: any read of the chat takes them.
        public var more = 0

        var total: Int { base.count + added.count + more }
    }

    /// The most messages kept for one chat; any past that are only counted.
    public static let perChat = 200
    /// The most chats whose last read is remembered.
    public static let readsKept = 500

    /// Each chat's part, by `key(serverId:groupId:)`.
    public private(set) var chats: [String: Chat] = [:]
    /// How far each chat was last read, by the same keys: a message from before then that's counted
    /// after it, as when its push and the read's are handled out of order, was read already.
    public private(set) var reads: [String: Int] = [:]

    public init() {}

    public static func key(serverId: String, groupId: String) -> String {
        "\(serverId)/\(groupId)"
    }

    /// What the badge shows.
    public var total: Int {
        chats.values.reduce(0) { $0 + $1.total }
    }

    /// The app's own count, which replaces every chat's part: the app has heard of all the extension counted.
    public mutating func rebase(_ counts: [String: Count]) {
        chats = counts.filter { $0.value.count > 0 }.mapValues { Chat(base: $0) }
    }

    /// Whether a message at this place in a chat was read already, by the last read this ledger heard of.
    public func wasRead(chat: String, at: Int?) -> Bool {
        guard let at, let read = reads[chat] else { return false }
        return at <= read
    }

    /// Counts a message the extension shows or would, once, unless it was read already. Says whether it counted it.
    @discardableResult
    public mutating func add(chat: String, id: String, at: Int?) -> Bool {
        guard !wasRead(chat: chat, at: at) else { return false }
        var part = chats[chat] ?? Chat()
        guard !part.added.contains(where: { $0.id == id }) else { return false }
        if part.added.count < Self.perChat {
            part.added.append(Entry(id: id, at: at))
        } else {
            part.more += 1
        }
        chats[chat] = part
        return true
    }

    /// A chat read on another device, up to a place, or all of it for nil: what was counted there from
    /// before then goes, and a message whose place isn't known with it. Says how many went.
    @discardableResult
    public mutating func read(chat: String, upTo: Int?) -> Int {
        if let upTo {
            reads[chat] = max(reads[chat] ?? upTo, upTo)
            if reads.count > Self.readsKept, let oldest = reads.keys.first(where: { $0 != chat }) { reads[oldest] = nil }
        }
        guard var part = chats[chat] else { return 0 }
        let before = part.total
        if upTo == nil || part.base.upTo.map({ $0 <= upTo! }) ?? true { part.base.count = 0 }
        part.added.removeAll { entry in upTo == nil || entry.at.map { $0 <= upTo! } ?? true }
        part.more = 0
        return settle(chat, part, before)
    }

    /// Only what the extension counted in a chat, of which `read` says what was read: for a server's word,
    /// asked of it, of what it still counts this phone as showing. Says how many went.
    @discardableResult
    public mutating func readAdded(chat: String, read: (Int?) -> Bool) -> Int {
        guard var part = chats[chat] else { return 0 }
        let before = part.total
        part.added.removeAll { read($0.at) }
        return settle(chat, part, before)
    }

    /// Messages gone from a chat: deleted, or disappeared. Says how many of them were counted.
    @discardableResult
    public mutating func remove(chat: String, ids: Set<String>) -> Int {
        guard var part = chats[chat] else { return 0 }
        let before = part.total
        part.added.removeAll { ids.contains($0.id) }
        return settle(chat, part, before)
    }

    /// The groups of a server's chats that have something counted.
    public func groups(of serverId: String) -> [String] {
        let prefix = "\(serverId)/"
        return chats.keys.filter { $0.hasPrefix(prefix) }.map { String($0.dropFirst(prefix.count)) }
    }

    private mutating func settle(_ chat: String, _ part: Chat, _ before: Int) -> Int {
        chats[chat] = part.total > 0 ? part : nil
        return before - part.total
    }
}
