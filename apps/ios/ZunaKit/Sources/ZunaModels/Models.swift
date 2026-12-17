// Swift mirrors of packages/core/src/types.ts, the shapes the core hands to
// the UI. Field names match the JSON exactly. In Debug builds CoreConnection
// checks every payload against these, so a field added to the core can't go
// unnoticed (see Drift.swift).

import Foundation

/// A role's ID: one of the built-in roles', the owner's, Admin and Member, or one a server's admins
/// made, which any text decodes as. Mirrors `Role`.
public struct Role: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral {
    public var rawValue: String

    public init(rawValue: String) { self.rawValue = rawValue }
    public init(stringLiteral value: String) { rawValue = value }

    public init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }

    /// The server's owner, one person, who may do everything.
    public static let owner: Role = "owner"
    /// Admin, which may do everything but what's the owner's alone.
    public static let admin: Role = "admin"
    /// Member, which everyone holds who holds no other.
    public static let member: Role = "member"

    /// The owner's or Admin, who may do everything and alone manage roles (`manages` in permissions.ts).
    public var manages: Bool { self == .owner || self == .admin }
}

/// The name of something a role may do: one of `ServerPermission`, `ChannelPermission`,
/// `ConversationPermission` and `SelfPermission` in types.ts, kept as the core's text so that one
/// this app doesn't know yet still decodes. What each person may do is the core's to say, from
/// the server's word, and the app works none of it out for itself.
public struct Permission: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral {
    public var rawValue: String

    public init(rawValue: String) { self.rawValue = rawValue }
    public init(stringLiteral value: String) { rawValue = value }

    public init(from decoder: Decoder) throws {
        rawValue = try decoder.singleValueContainer().decode(String.self)
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }

    // On the whole server (`ServerPermission`).
    public static let serverManage: Permission = "server.manage"
    public static let channelsManage: Permission = "channels.manage"
    public static let soundsManage: Permission = "sounds.manage"
    public static let emotesManage: Permission = "emotes.manage"
    public static let invitesCreate: Permission = "invites.create"
    public static let invitesManage: Permission = "invites.manage"
    public static let membersBan: Permission = "members.ban"
    public static let reportsView: Permission = "reports.view"
    public static let groupsCreate: Permission = "groups.create"
    public static let botsCreate: Permission = "bots.create"
    /// The owner's and Admin's alone: roles, giving them, channels' permissions and listed bots (`SelfPermission`).
    public static let rolesManage: Permission = "roles.manage"

    // In a channel (`ChannelPermission`), and of those, in its conversation too.
    public static let channelView: Permission = "channel.view"
    public static let messagesSend: Permission = "messages.send"
    public static let messagesFiles: Permission = "messages.files"
    public static let messagesReact: Permission = "messages.react"
    public static let messagesPin: Permission = "messages.pin"
    public static let messagesModerate: Permission = "messages.moderate"
    public static let slowExempt: Permission = "slow.exempt"
    public static let voiceJoin: Permission = "voice.join"
    public static let voiceSpeak: Permission = "voice.speak"
    public static let voiceCamera: Permission = "voice.camera"
    public static let voiceScreen: Permission = "voice.screen"
    public static let voiceSounds: Permission = "voice.sounds"
    public static let voiceWatch: Permission = "voice.watch"
    public static let voiceModerate: Permission = "voice.moderate"

    // In a group (`ConversationPermission`): a group's admins hold them all.
    public static let groupAdd: Permission = "group.add"
    public static let groupDetails: Permission = "group.details"
    public static let groupManage: Permission = "group.manage"
}

/// What a role may do on the whole server.
public typealias ServerPermission = Permission
/// What a role may do in a channel, which a channel can allow or refuse it there.
public typealias ChannelPermission = Permission
/// What this person may do in a conversation.
public typealias ConversationPermission = Permission
/// What this person may do on a server: their role's permissions, and "roles.manage" for its owner and admins.
public typealias SelfPermission = Permission

/// One of a server's roles, as anyone on it sees it. Mirrors `RoleView`.
public struct RoleView: Codable, Sendable, Equatable, Identifiable {
    public var id: Role
    /// Which built-in role it is, or nil for one of the server's own.
    public var builtin: Role?
    /// What it's called: the built-in roles' in the person's language, or empty if what the server gave couldn't be read or checked.
    public var name: String
    /// One of the fixed palette's colours, by number, or 0 for none.
    public var colour: Int
    /// Its place, 0 the highest: the owner, Admin, the server's own as its admins put them, then Member.
    public var position: Int
    public var permissions: [Permission]
    /// The name and colour couldn't be read or checked, so they aren't shown.
    public var unreadable: Bool
}

/// What a channel says of a role: what it allows and refuses there beyond the role's own permissions. Mirrors `ChannelOverride`.
public struct ChannelOverride: Codable, Sendable, Equatable, Hashable {
    public var allowed: [ChannelPermission]
    public var refused: [ChannelPermission]

    public init(allowed: [ChannelPermission] = [], refused: [ChannelPermission] = []) {
        self.allowed = allowed
        self.refused = refused
    }
}
public enum GroupRole: String, Codable, Sendable { case admin, member }
public enum GroupKind: String, Codable, Sendable { case dm, group, channel }
public enum ChannelType: String, Codable, Sendable { case text, voice }
public enum TrustState: String, Codable, Sendable { case unverified, verified, changed }
public enum ConnectionState: String, Codable, Sendable { case connecting, syncing, online, offline }
public enum MessageStatus: String, Codable, Sendable { case sending, sent, failed, undecryptable, unverified, invalid }

/// A list that keeps what it can: one row that can't be decoded doesn't lose the
/// rest. The core checks everything first, so this is the second line of defence.
public struct LossyList<Element: Codable & Sendable>: Codable, Sendable {
    public var items: [Element]

    private struct Skipped: Decodable {
        init(from decoder: Decoder) {}
    }

    public init(from decoder: Decoder) throws {
        var container = try decoder.unkeyedContainer()
        var items: [Element] = []
        while !container.isAtEnd {
            if let item = try? container.decode(Element.self) {
                items.append(item)
            } else {
                _ = try? container.decode(Skipped.self)
            }
        }
        self.items = items
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.unkeyedContainer()
        try container.encode(contentsOf: items)
    }
}

public struct ServerInfo: Codable, Sendable, Hashable {
    public var name: String
    public var version: String
    public var hasIcon: Bool
    public var claimed: Bool
    public var registration: String
    public var maxUploadMb: Int
    /// How many bots one person may have.
    public var maxBots: Int?
    public var retentionDays: Int
    public var emoteSetId: String
    public var emoteSetName: String
    public var userCount: Int
    public var communityKey: String?
    /// Whether this server has a media server, without which voice channels can't be joined.
    public var voice: Int?
    /// Whether direct messages and groups can have calls there.
    public var calls: Int?
    /// What its admins say about sharing a screen.
    public var screenShare: ScreenRules?

    enum CodingKeys: String, CodingKey {
        case name, version, claimed, registration, voice, calls
        case hasIcon = "has_icon"
        case maxUploadMb = "max_upload_mb"
        case maxBots = "max_bots"
        case retentionDays = "retention_days"
        case emoteSetId = "emote_set_id"
        case emoteSetName = "emote_set_name"
        case userCount = "user_count"
        case communityKey = "community_key"
        case screenShare = "screen_share"
    }
}

/// How much of the disk a server's data is on is free, which only its admins are told. Mirrors `StorageStatus`.
public struct StorageStatus: Codable, Sendable, Hashable {
    /// Bytes.
    public var free: Int
    public var total: Int
    /// "ok", "low" while there's still room but not much, or "full" once nobody can send files.
    public var level: String

    public init(free: Int, total: Int, level: String) {
        self.free = free
        self.total = total
        self.level = level
    }

    /// Whether the server's admins should be shown it: the disk is running out or full.
    public var needsAttention: Bool { level == "low" || level == "full" }
}

/// What a server's admins say about sharing a screen. Who may share in a voice channel is their
/// role's "voice.screen" there. Mirrors `ScreenRules`.
public struct ScreenRules: Codable, Sendable, Hashable {
    /// Whether anyone may share at all.
    public var on: Bool
    public var sound: Bool
    public var adminsExempt: Bool
    public var maxPerChannel: Int
    public var maxPerServer: Int
    public var maxHeight: Int
    public var maxFps: Int
    public var maxKbps: Int

    public init(on: Bool, sound: Bool, adminsExempt: Bool, maxPerChannel: Int, maxPerServer: Int, maxHeight: Int, maxFps: Int, maxKbps: Int) {
        self.on = on
        self.sound = sound
        self.adminsExempt = adminsExempt
        self.maxPerChannel = maxPerChannel
        self.maxPerServer = maxPerServer
        self.maxHeight = maxHeight
        self.maxFps = maxFps
        self.maxKbps = maxKbps
    }

    /// What a server's rules come to before its admins have said anything. Mirrors `DEFAULT_SCREEN_RULES`.
    public static let defaults = ScreenRules(on: true, sound: true, adminsExempt: false, maxPerChannel: 0, maxPerServer: 0, maxHeight: 0, maxFps: 0, maxKbps: 0)

    enum CodingKeys: String, CodingKey {
        case on, sound
        case adminsExempt = "admins_exempt"
        case maxPerChannel = "max_per_channel"
        case maxPerServer = "max_per_server"
        case maxHeight = "max_height"
        case maxFps = "max_fps"
        case maxKbps = "max_kbps"
    }
}

public struct InvitePreview: Codable, Sendable, Hashable {
    public var url: String
    public var code: String
    public var communityKey: String?
    /// The pin of a server that makes its own certificate, from the link.
    public var pin: String?
    /// The key the server's log of keys is signed with and the inviter's head of it, from the
    /// link, which signing up hands back to the core as it came.
    public var log: String?
    public var setup: Bool
    public var server: ServerInfo
}

public struct Invite: Codable, Sendable, Equatable {
    public var code: String
    public var createdBy: String
    public var grantsRole: String
    public var maxUses: Int
    public var uses: Int
    public var expiresAt: Int?
    public var createdAt: Int

    enum CodingKeys: String, CodingKey {
        case code, uses
        case createdBy = "created_by"
        case grantsRole = "grants_role"
        case maxUses = "max_uses"
        case expiresAt = "expires_at"
        case createdAt = "created_at"
    }
}

public struct AvatarRef: Codable, Sendable, Equatable, Hashable {
    public var fileId: String
    public var key: String
    public var prefix: String
    public var chunks: Int
    public var mime: String
}

public struct Profile: Codable, Sendable, Equatable {
    public var displayName: String
    public var bio: String?
    public var avatar: AvatarRef?

    public init(displayName: String, bio: String? = nil, avatar: AvatarRef? = nil) {
        self.displayName = displayName
        self.bio = bio
        self.avatar = avatar
    }
}

public struct UserView: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var username: String
    public var role: Role
    public var displayName: String
    public var bio: String
    public var avatar: AvatarRef?
    public var online: Bool
    public var lastSeenAt: Int?
    public var hidesLastSeen: Bool
    public var banned: Bool
    public var deleted: Bool
    public var trust: TrustState
    public var isSelf: Bool
    /// Whether this person's role is below yours, so that what your role may do to people reaches
    /// them: banning, muting for everyone, disconnecting, and for the owner and admins giving a role.
    public var outranked: Bool
    /// Set for a bot, which shows a badge wherever its name does, and never as online or last seen.
    public var bot: BotInfo?
    /// A bot's commands, which typing "/" in a chat it's in offers. Nobody else has any.
    public var commands: [BotCommand]?
    /// On a linked Telegram account, their first name, which mentioning them by name writes, as Telegram's apps do.
    public var firstName: String?
}

/// A command a bot answers to: what's typed after the "/", and what it's for. Mirrors `BotCommand`.
public struct BotCommand: Codable, Sendable, Equatable, Hashable {
    public var command: String
    public var description: String
}

/// A button under a bot's message. One with a link opens it, through the same question a link in a
/// message asks. One with data sends that back to the bot when it's pressed. Mirrors `MessageButton`.
public struct MessageButton: Codable, Sendable, Equatable, Hashable {
    public var text: String
    public var url: String?
    public var data: String?
}

/// Who may add a bot to a group, as its owner chose. A private bot's is always its owner. Mirrors `BotAdd`.
public enum BotAdd: String, Codable, Sendable { case owner, admins, anyone }

/// What makes an account a bot's: one a program runs, which reads everything said in the chats it's in. Mirrors `BotInfo`.
public struct BotInfo: Codable, Sendable, Equatable, Hashable {
    public var ownerId: String
    /// Everyone on the server sees it. A private one is only there for its owner and for whoever is in a chat with it.
    public var listed: Bool
    public var add: BotAdd
}

/// A bot as its owner manages it, or one of the server's admins a listed one. Mirrors `BotView`.
public struct BotView: Codable, Sendable, Equatable, Identifiable {
    /// Its account's ID, from when it's made.
    public var id: String
    public var username: String
    public var ownerId: String
    public var listed: Bool
    public var add: BotAdd
    /// Whether it may send files.
    public var files: Bool
    /// The channels a server admin gave it, which are the only ones it joins.
    public var channels: [String]
    /// Its program has signed up with its setup link. Until then it has no account.
    public var setUp: Bool
    public var createdAt: Int
}

public struct Attachment: Codable, Sendable, Equatable, Hashable {
    public var fileId: String
    public var key: String
    public var prefix: String
    public var chunks: Int
    public var name: String
    public var mime: String
    public var size: Int
    public var width: Double?
    public var height: Double?
    /// Tiny inline preview shown while the full image loads (data URL).
    public var thumb: String?
    public var duration: Double?
    /// Recorded in the app, so it plays as a voice message.
    public var voice: Bool?
    /// A voice message's loudness over time: one byte (0 to 255) per bar, base64.
    public var waveform: String?
    /// A video message recorded in the app: square, shown in a circle, playing by itself without sound.
    public var round: Bool?
    /// A sticker, from a linked Telegram account: shown on its own, without a bubble.
    public var sticker: Bool?
    /// A GIF, from a linked Telegram account, which sends them as videos: playing by itself, over and over, without sound.
    public var gif: Bool?
    /// The secret the file was made with, base64, which a message carrying it shows the server,
    /// as one forwarding it does too. From then on the server keeps nothing of who uploaded it.
    public var share: String?
}

public struct EmoteRef: Codable, Sendable, Equatable, Hashable {
    public var id: String
    public var animated: Bool?
    public var zeroWidth: Bool?
    public var owner: String?

    public init(id: String, animated: Bool? = nil, zeroWidth: Bool? = nil, owner: String? = nil) {
        self.id = id
        self.animated = animated
        self.zeroWidth = zeroWidth
        self.owner = owner
    }
}

/// Where someone's device said they were when they shared it. Mirrors `SharedLocation`.
public struct SharedLocation: Codable, Sendable, Equatable, Hashable {
    /// Degrees north, from -90 to 90.
    public var lat: Double
    /// Degrees east, from -180 to 180.
    public var lon: Double
    /// How far off it may be, in meters, as the device said.
    public var accuracy: Double?

    public init(lat: Double, lon: Double, accuracy: Double? = nil) {
        self.lat = lat
        self.lon = lon
        self.accuracy = accuracy
    }
}

/// What the UI sends. Mirrors `MessageBody`.
public struct MessageBody: Codable, Sendable, Equatable {
    public var text: String?
    public var replyTo: String?
    public var emotes: [String: EmoteRef]?
    public var attachments: [Attachment]?
    public var mentions: [String]?
    public var preview: LinkPreview?
    public var location: SharedLocation?

    public init(text: String? = nil, replyTo: String? = nil, emotes: [String: EmoteRef]? = nil, attachments: [Attachment]? = nil, mentions: [String]? = nil, preview: LinkPreview? = nil, location: SharedLocation? = nil) {
        self.text = text
        self.replyTo = replyTo
        self.emotes = emotes
        self.attachments = attachments
        self.mentions = mentions
        self.preview = preview
        self.location = location
    }
}

/// How a message is sent: `previewUrl` is a link whose preview isn't ready yet,
/// `keepMetadata` sends files with their metadata, and `linkVideo` sends the video a
/// link with a preview leads to as its file. Mirrors the core's send options.
public struct SendOptions: Codable, Sendable, Equatable {
    public var previewUrl: String?
    public var keepMetadata: Bool?
    public var linkVideo: Bool?

    public init(previewUrl: String? = nil, keepMetadata: Bool? = nil, linkVideo: Bool? = nil) {
        self.previewUrl = previewUrl
        self.keepMetadata = keepMetadata
        self.linkVideo = linkVideo
    }
}

/// A link's preview, made by the sender's device and sent inside the message. Mirrors `LinkPreview`.
public struct LinkPreview: Codable, Sendable, Equatable, Hashable {
    public struct Image: Codable, Sendable, Equatable, Hashable {
        /// A small JPEG, as a data URL.
        public var data: String
        public var width: Double
        public var height: Double
    }

    /// The link as it appears in the message's text.
    public var url: String
    public var title: String?
    public var description: String?
    public var siteName: String?
    public var image: Image?
}

/// Marks a forwarded message: whose it was on the same server, or nobody named when it came from another server.
public struct ForwardInfo: Codable, Sendable, Equatable, Hashable {
    public var userId: String?
}

public struct ReactionView: Codable, Sendable, Equatable, Hashable {
    /// The unicode emoji, or an emote's name.
    public var key: String
    public var emote: EmoteRef?
    public var userIds: [String]
}

public struct SystemEvent: Codable, Sendable, Equatable, Hashable {
    public enum Kind: String, Codable, Sendable {
        case memberAdded = "member_added"
        case memberRemoved = "member_removed"
        case memberLeft = "member_left"
        case memberRejoined = "member_rejoined"
        case deviceAdded = "device_added"
        case unexpectedJoin = "unexpected_join"
        case identityChanged = "identity_changed"
        case identityRotated = "identity_rotated"
        case groupCreated = "group_created"
        case timerChanged = "timer_changed"
    }

    public var type: Kind
    public var actorId: String?
    public var targetIds: [String]?
    /// For `timerChanged`: how long messages now last, in seconds, or 0 for as long as they're kept.
    public var seconds: Int?
}

public struct ReplyPreview: Codable, Sendable, Equatable, Hashable {
    public var id: String
    public var senderId: String
    public var text: String
    public var hasAttachment: Bool
    public var deleted: Bool
}

public struct MessageView: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var id: String
    public var groupId: String
    public var seq: Int?
    /// Whoever's device signed it, from inside: the server isn't told. Empty until it opens.
    public var senderId: String
    public var createdAt: Int
    public var editedAt: Int?
    public var deletedAt: Int?
    public var pinnedAt: Int?
    public var pinnedBy: String?
    public var status: MessageStatus
    public var text: String
    public var emotes: [String: EmoteRef]
    public var attachments: [Attachment]
    public var mentions: [String]
    public var reply: ReplyPreview?
    public var reactions: [ReactionView]
    public var system: SystemEvent?
    public var preview: LinkPreview?
    public var forwarded: ForwardInfo?
    public var location: SharedLocation?
    /// Rows of buttons under a bot's message. Empty under anyone else's.
    public var buttons: [[MessageButton]]?
    public var uploadProgress: Double?
    /// The time the sender's device signed is far from the server's.
    public var timeDiffers: Bool?
    /// When it disappears from this device (ms), or nil if it doesn't.
    public var expiresAt: Int?
}

public struct GroupMemberView: Codable, Sendable, Equatable, Hashable {
    public var userId: String
    public var role: GroupRole
    public var joinedAt: Int
    /// The server says they're a member, but no device of theirs holds this group's keys.
    public var noKeys: Bool?
    /// A device of theirs holds this group's keys, but the server doesn't list them.
    public var notOnRoster: Bool?
}

/// One row of the conversation list: a group, or a person even before the first message.
public struct ConversationView: Codable, Sendable, Equatable, Identifiable {
    /// `user:<id>` or `group:<id>`.
    public var key: String
    public var kind: GroupKind
    public var groupId: String?
    public var peerId: String?
    public var title: String
    public var avatar: AvatarRef?
    public var description: String
    public var lastMessage: MessageView?
    public var lastActivityAt: Int
    public var unread: Int
    /// Whether any of those mention you or reply to you.
    public var mentioned: Bool
    /// How many unread messages in a group mention you or reply to you, and haven't been jumped to. Always 0 in a direct message.
    public var unreadMentions: Int
    public var pinned: Bool
    public var muted: Bool
    /// When a chat muted for a while is heard again (ms), or nil.
    public var mutedUntil: Double?
    public var hidden: Bool
    /// Marked as unread by hand, as in Telegram, until it's opened.
    public var markedUnread: Bool
    /// Notifies only about messages that mention you or reply to you, though its unread messages still count.
    public var mentionsOnly: Bool
    /// A direct message with someone you blocked.
    public var blocked: Bool
    /// A direct message with a bot.
    public var bot: Bool?
    public var members: [GroupMemberView]
    public var historyVisible: Bool
    public var readBy: [String: Int]
    public var ownRead: Int
    public var ready: Bool
    /// You're no longer in this conversation. Its messages stay until you clear them, or for a while.
    public var removed: Bool
    /// How long messages sent here now last, in seconds, or 0 if they don't disappear.
    public var disappearAfter: Int
    /// In a channel with slow mode: how long each person waits between messages, in seconds, or 0.
    public var slowMode: Int
    /// When slow mode lets you send here again (ms), or 0 if it does now. Always 0 for whoever it doesn't hold back.
    public var slowUntil: Double
    /// What you may do here.
    public var may: [ConversationPermission]
    /// In a group: what its members who aren't its admins may do, as its roster says, of
    /// `GroupMay.all`, in that order. Nil anywhere else. Mirrors `GroupMay[] | null`.
    public var memberMay: [String]?

    public var id: String { key }
}

/// What a group's roster lets its members who aren't admins do. Mirrors `GroupMay`.
public enum GroupMay {
    /// Write, react and send files.
    public static let send = "send"
    public static let pin = "pin"
    /// Add people, who see the group's messages from when they joined.
    public static let add = "add"
    /// Change the group's name, description and picture.
    public static let details = "details"
    /// All of them, in the order the roster keeps them.
    public static let all = [send, pin, add, details]

    /// What members may do with one let or not, kept in the roster's order.
    public static func setting(_ may: [String], _ item: String, _ on: Bool) -> [String] {
        all.filter { $0 == item ? on : may.contains($0) }
    }
}

/// A channel everyone on the server whose role sees it can see and join. Mirrors `ChannelView`.
public struct ChannelView: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var type: ChannelType
    /// `group:<id>`, as a conversation's key.
    public var key: String
    /// What it's called, or empty if what the server gave couldn't be read or checked.
    public var name: String
    public var topic: String
    /// The heading it goes under, or empty for the usual one.
    public var category: String
    /// For a voice channel: how good its audio is, in kbit/s, or 0 for the usual.
    public var bitrate: Int
    public var position: Int
    /// For a voice channel: how many people fit, or 0 for no limit.
    public var userLimit: Int
    /// For a voice channel: how many may share a screen at once, 0 for what the server's rules say, or -1 for nobody.
    public var screenLimit: Int
    /// For a voice channel: whether the soundboard plays there.
    public var sounds: Bool
    /// For a voice channel: whether people may watch YouTube together there.
    public var watch: Bool
    /// Whether Member doesn't see it, so that only the roles it's for see it and may be in it. Nobody else is told it's there.
    public var restricted: Bool
    /// What it says of each role, by the role's ID.
    public var permissions: [String: ChannelOverride]
    /// What you may do there.
    public var may: [ChannelPermission]
    /// Slow mode: how long each person waits between messages, in seconds, or 0 for off. It doesn't hold back whoever's role is exempt there.
    public var slowMode: Int
    /// The details couldn't be read or checked, so they aren't shown.
    public var unreadable: Bool
    /// Nil until this device has joined it, which it does by itself.
    public var conversation: ConversationView?
}

/// The YouTube video a voice channel or a call watches together, as this device holds it. Mirrors `WatchView`.
public struct WatchView: Codable, Sendable, Equatable {
    public struct Video: Codable, Sendable, Equatable {
        /// YouTube's ID for it.
        public var id: String
        /// Who put it on.
        public var startedBy: String
        /// What the device that put it on found about it, or empty.
        public var title: String
        public var author: String
        /// A small picture of it, as a data URL.
        public var image: LinkPreview.Image?
    }

    /// New each time a video is put on where nothing was. Pressing Watch is for one session.
    public var session: String
    public var video: Video
    public var playing: Bool
    /// Milliseconds into the video at `at`.
    public var position: Double
    /// When that was, by this device's clock, in ms. While it plays, it's at `position + (now - at) * rate`.
    public var at: Double
    /// 0.25 to 2, as YouTube's player offers.
    public var rate: Double
    /// Who made the last change.
    public var changedBy: String

    /// Where the video is at a time on this device's clock, in ms.
    public func position(at now: Double) -> Double {
        max(0, playing ? position + (now - at) * rate : position)
    }
}

/// A sound on the server's soundboard. Mirrors `SoundView`.
public struct SoundView: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var name: String
    /// An emoji to show with it, or empty.
    public var emoji: String
    public var durationMs: Int

    public init(id: String, name: String, emoji: String, durationMs: Int) {
        self.id = id
        self.name = name
        self.emoji = emoji
        self.durationMs = durationMs
    }
}

/// What changes about a sound, for `updateSound`; nil fields stay as they are.
public struct SoundChanges: Codable, Sendable, Equatable {
    public var name: String?
    public var emoji: String?

    public init(name: String? = nil, emoji: String? = nil) {
        self.name = name
        self.emoji = emoji
    }
}

/// Someone's device in a voice channel, as it says. Mirrors `VoiceMember`.
public struct VoiceMember: Codable, Sendable, Equatable {
    /// The voice channel, or the conversation whose call it is.
    public var channelId: String
    public var userId: String
    public var deviceId: String
    public var muted: Bool
    public var deafened: Bool
    /// Muted by an admin, which LiveKit itself enforces.
    public var serverMuted: Bool
    public var camera: Bool
    public var screen: Bool
    /// When they came in (ms).
    public var since: Int

    public init(channelId: String, userId: String, deviceId: String, muted: Bool, deafened: Bool, serverMuted: Bool, camera: Bool, screen: Bool, since: Int) {
        self.channelId = channelId
        self.userId = userId
        self.deviceId = deviceId
        self.muted = muted
        self.deafened = deafened
        self.serverMuted = serverMuted
        self.camera = camera
        self.screen = screen
        self.since = since
    }
}

/// A call on the linked Telegram account (`TelegramCallView` in types.ts): one at a time, with one
/// person, by voice or with the camera (docs/TELEGRAM_CALLS_PLAN.md).
public struct TelegramCallView: Codable, Sendable, Equatable {
    public struct Remote: Codable, Sendable, Equatable {
        public var muted: Bool
        public var camera: Bool
        public var screen: Bool
        public var lowBattery: Bool

        public init(muted: Bool, camera: Bool, screen: Bool, lowBattery: Bool) {
            self.muted = muted
            self.camera = camera
            self.screen = screen
            self.lowBattery = lowBattery
        }
    }

    public var id: Int
    public var groupId: String
    public var userId: String
    public var outgoing: Bool
    public var video: Bool
    /// "calling", "ringing", "connecting", "on" or "over".
    public var state: String
    public var received: Bool
    /// When the two first connected (ms).
    public var connectedAt: Int?
    public var emoji: [String]
    public var remote: Remote
    public var ended: String?
    public var endedText: String
    public var rate: Bool
}

/// A relay for a Telegram call: TURN, at an address the core wrote out, which the app holds to
/// Telegram's own ranges. Mirrors `TelegramCallServer`.
public struct TelegramCallServer: Codable, Sendable, Equatable {
    public var urls: [String]
    public var username: String
    public var password: String

    public init(urls: [String], username: String, password: String) {
        self.urls = urls
        self.username = username
        self.password = password
    }
}

/// What a Telegram call's peer connection is to do, in order (`TelegramCallMedia` in types.ts):
/// `kind` says which, and only what that one carries is set.
public struct TelegramCallMedia: Codable, Sendable, Equatable {
    public struct Receive: Codable, Sendable, Equatable {
        public var audio: Int
        public var video: Int
    }

    /// "open", "offer", "answer", "candidate", "send", "refused" or "close".
    public var kind: String
    public var servers: [TelegramCallServer]?
    public var caller: Bool?
    public var receive: Receive?
    public var sdp: String?
    /// What each section the other side sends is, by MID: "audio" or "video".
    public var tracks: [String: String]?
    public var candidate: String?
    public var mid: String?
    public var index: Int?
    public var text: String?
    public var stream: String?

    private enum CodingKeys: String, CodingKey {
        case kind = "do", servers, caller, receive, sdp, tracks, candidate, mid, index, text, stream
    }
}

/// A call in a direct message or a group, from when someone comes into it until the last one
/// leaves. Who's in it are the voice members with its conversation's group ID.
public struct CallView: Codable, Sendable, Equatable {
    public var groupId: String
    public var startedBy: String
    /// When it started (ms).
    public var startedAt: Int
    /// People whose devices it's ringing, until they answer or decline, or a while passes.
    public var ringing: [String]
    /// People who declined it.
    public var declined: [String]

    public init(groupId: String, startedBy: String, startedAt: Int, ringing: [String], declined: [String]) {
        self.groupId = groupId
        self.startedBy = startedBy
        self.startedAt = startedAt
        self.ringing = ringing
        self.declined = declined
    }
}

/// What this device is doing in a voice channel, for everyone to see. Mirrors `VoiceUpdate`.
public struct VoiceUpdate: Codable, Sendable, Equatable {
    public var muted: Bool
    public var deafened: Bool
    public var camera: Bool
    public var screen: Bool

    public init(muted: Bool, deafened: Bool, camera: Bool, screen: Bool) {
        self.muted = muted
        self.deafened = deafened
        self.camera = camera
        self.screen = screen
    }
}

/// How to reach a voice channel's room. The token only lets this device in: media keys come from MLS. Mirrors `VoiceAccess`.
public struct VoiceAccess: Codable, Sendable, Equatable {
    public var url: String
    public var token: String
    public var identity: String
    /// An admin has muted this person, so the microphone won't be let through.
    public var serverMuted: Bool
}

/// Being let share a screen, which holds a place until it's given back. Mirrors `ScreenAccess`.
public struct ScreenAccess: Codable, Sendable, Equatable {
    /// The device's sound may go with it.
    public var sound: Bool
}

/// How a share is asked for, for `voiceScreenAccess`, which goes out over this device's own connection.
public struct ScreenRequest: Codable, Sendable, Equatable {
    public var sound: Bool

    public init(sound: Bool) {
        self.sound = sound
    }
}

/// A voice channel's media key for its current epoch, straight from MLS, as `voiceKey` gives it.
public struct VoiceKey: Codable, Sendable, Equatable {
    public var epoch: Int
    public var key: Data
}

/// What a channel is made with, for `createChannel`.
public struct NewChannel: Codable, Sendable, Equatable {
    public var type: ChannelType
    public var name: String
    public var topic: String?
    public var category: String?
    /// For a voice channel, as `ChannelView` has them.
    public var bitrate: Int?
    public var userLimit: Int?
    public var screenLimit: Int?
    /// For a voice channel: whether the soundboard plays there, which it does unless this says otherwise.
    public var sounds: Bool?
    /// For a voice channel: whether people may watch YouTube together there, which they may unless this says otherwise.
    public var watch: Bool?
    /// What it says of each role, by the role's ID, which only the owner and admins may say: only
    /// roles it says something of, or nil for none.
    public var permissions: [String: ChannelOverride]?
    /// Slow mode, in seconds, or nil or 0 for off.
    public var slowMode: Int?

    public init(type: ChannelType, name: String, topic: String? = nil, category: String? = nil, bitrate: Int? = nil, userLimit: Int? = nil, screenLimit: Int? = nil, sounds: Bool? = nil, watch: Bool? = nil, permissions: [String: ChannelOverride]? = nil, slowMode: Int? = nil) {
        self.type = type
        self.name = name
        self.topic = topic
        self.category = category
        self.bitrate = bitrate
        self.userLimit = userLimit
        self.screenLimit = screenLimit
        self.sounds = sounds
        self.watch = watch
        self.permissions = permissions
        self.slowMode = slowMode
    }
}

/// What changes about a channel, for `updateChannel`; nil fields stay as they are.
/// A `bitrate` of 0 goes back to the usual.
public struct ChannelChanges: Codable, Sendable, Equatable {
    public var name: String?
    public var topic: String?
    public var category: String?
    public var bitrate: Int?
    public var userLimit: Int?
    public var screenLimit: Int?
    public var sounds: Bool?
    public var watch: Bool?
    /// Slow mode, in seconds, or 0 to turn it off.
    public var slowMode: Int?

    public init(name: String? = nil, topic: String? = nil, category: String? = nil, bitrate: Int? = nil, userLimit: Int? = nil, screenLimit: Int? = nil, sounds: Bool? = nil, watch: Bool? = nil, slowMode: Int? = nil) {
        self.name = name
        self.topic = topic
        self.category = category
        self.bitrate = bitrate
        self.userLimit = userLimit
        self.screenLimit = screenLimit
        self.sounds = sounds
        self.watch = watch
        self.slowMode = slowMode
    }
}

public struct Emote: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var name: String
    public var animated: Bool
    public var zeroWidth: Bool
    public var width: Int
    public var height: Int
    public var owner: String

    enum CodingKeys: String, CodingKey {
        case id, name, animated, width, height, owner
        case zeroWidth = "zero_width"
    }
}

public struct EmoteSet: Codable, Sendable, Equatable {
    public var setId: String
    public var setName: String
    public var emotes: [Emote]

    enum CodingKeys: String, CodingKey {
        case emotes
        case setId = "set_id"
        case setName = "set_name"
    }
}

public struct Preferences: Codable, Sendable, Equatable {
    public var pinned: [String]
    public var hidden: [String]
    public var muted: [String]
    /// Chats muted for a while: conversation key -> when it ends (ms).
    public var mutedUntil: [String: Double]?
    /// Chats marked as unread by hand, by conversation key.
    public var markedUnread: [String]?
    /// Chats that notify only about messages that mention you or reply to you, by conversation key.
    public var mentionsOnly: [String]?
    /// People whose messages are kept out of sight, unread counts and notifications, by user ID. Nobody else learns of it.
    public var blocked: [String]?
    /// People this account has reported to the server's admins, by user ID, so that each is reported once.
    public var reported: [String]?
    public var sendReadReceipts: Bool
}

/// What someone can be reported to a server's admins for.
public enum ReportReason: String, Codable, Sendable, CaseIterable { case spam, harassment, inappropriate, other }

/// Someone reported to a server's admins, as the admins see it: how often, what for
/// and when last. Never what was said, which the server can't read, nor who reported them.
public struct ReportView: Codable, Sendable, Equatable, Identifiable {
    public var userId: String
    public var count: Int
    public var reasons: [ReportReason]
    public var lastAt: Int
    public var id: String { userId }
}

/// Someone banned from a server, as its admins see it: when, and by which admin, whose
/// user ID is empty when the server doesn't know it.
public struct BanView: Codable, Sendable, Equatable, Identifiable {
    public var userId: String
    public var bannedAt: Int
    public var bannedBy: String
    public var id: String { userId }
}

public struct DeviceView: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var createdAt: Int
    public var lastSeenAt: Int
    public var isCurrent: Bool
    public var name: String
}

/// What a server says it keeps about the account (`exportServerData`): its answer, to save as it
/// came, and the same in plain words, to show.
public struct ServerDataExport: Codable, Sendable, Equatable {
    public var json: String
    public var fileName: String
    public var sections: [ServerDataSection]
}

public struct ServerDataSection: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var title: String
    public var about: String
    public var rows: [ServerDataRow]
}

/// What the server can do with one thing: read it, hold it encrypted, show it as a public key,
/// keep it and give only its size, or not keep it at all.
public enum ServerDataKind: String, Codable, Sendable {
    case readable, encrypted, withheld
    case publicKey = "public"
    case notKept = "none"
}

public struct ServerDataRow: Codable, Sendable, Equatable {
    public var label: String
    public var value: String
    public var kind: ServerDataKind
    public var note: String?
}

/// A device that signed in to this account after this one, which the person is asked about until
/// they answer (`answerNewDevice`).
public struct NewDevice: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var name: String
    public var createdAt: Int
    /// "password" or "recovery": the secret it signed in with, if the core can tell.
    public var secret: String?

    public init(id: String, name: String, createdAt: Int, secret: String?) {
        self.id = id
        self.name = name
        self.createdAt = createdAt
        self.secret = secret
    }
}

public struct SearchResult: Codable, Sendable, Equatable {
    public var message: MessageView
    public var conversationKey: String
}

/// What a chat's details list on their own, as Telegram does: its photos, files, links and so on.
public enum MediaKind: String, Codable, Sendable, CaseIterable { case photo, video, file, audio, voice, link }

/// How many of each kind a chat holds. A message with links counts once, however many it has.
public struct MediaCounts: Codable, Sendable, Equatable {
    public var photo: Int
    public var video: Int
    public var file: Int
    public var audio: Int
    public var voice: Int
    public var link: Int
}

public struct ServerEntry: Codable, Sendable, Equatable, Identifiable {
    /// "server", "telegram" for the Telegram account linked on this device (docs/TELEGRAM_PLAN.md),
    /// or "archive" for a backup opened to read (docs/BACKUPS_PLAN.md).
    public var kind: String?
    public var id: String
    public var url: String
    /// What to enter to sign in on another device: the url, with the pin of a server that makes its own certificate.
    public var address: String
    public var name: String
    public var hasIcon: Bool
    public var username: String
    public var userId: String
    public var role: Role
    /// The server ended this device's session, and why. What's on this device stays until you decide.
    public var signedOut: String?
    /// Set for an opened backup, and only for one.
    public var archive: ArchiveInfo?
}

/// What an opened backup says of itself, for its entry and its banner (`ArchiveInfo` in types.ts).
public struct ArchiveInfo: Codable, Sendable, Equatable {
    /// When the backup was made (ms).
    public var createdAt: Int
    /// Whether files' chunks are in it.
    public var files: Bool
    /// The device that made it hadn't read every conversation to its end, or couldn't reach the server.
    public var incomplete: Bool
    /// Files that were to be in it but aren't.
    public var filesMissing: Int
    /// The server's picture as a data URL, or nil.
    public var icon: String?
}

extension ServerEntry {
    /// A backup opened to read, which never connects (docs/BACKUPS_PLAN.md).
    public var isArchive: Bool { kind == "archive" }
    /// What every archive's ID begins with (`ARCHIVE_PREFIX` in types.ts).
    public static let archivePrefix = "archive-"

    /// The Telegram account linked on this device, which goes by `ServerEntry.telegram` and isn't end-to-end encrypted.
    public var isTelegram: Bool { kind == "telegram" }
    /// The server ID a linked Telegram account goes by, everywhere a server's does (`TELEGRAM_ID` in types.ts).
    public static let telegram = "telegram"
}

/// Where linking a Telegram account stands, as the linking screens show it (`TelegramLink` in types.ts):
/// a QR code to scan, a phone number, its code, a password, or why it stopped.
public enum TelegramLink: Sendable, Equatable {
    case starting
    case qr(link: String)
    case phone
    /// `via` is where the code went: "telegram", "sms", "call", "fragment" or "other".
    case code(phone: String, length: Int, via: String, canResend: Bool)
    case email(pattern: String, length: Int)
    case password(hint: String)
    /// The number isn't on Telegram, and nobody signs up from Zuna.
    case signup
    case ready
    case failed(reason: String)
    /// Unlinked, here or by a session ended from another device, and whether Telegram was told.
    case unlinked(signedOut: Bool)
}

extension TelegramLink: Codable {
    private enum Keys: String, CodingKey {
        case step, link, phone, length, via, canResend, pattern, hint, reason, signedOut
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        switch try c.decode(String.self, forKey: .step) {
        case "starting": self = .starting
        case "qr": self = .qr(link: try c.decode(String.self, forKey: .link))
        case "phone": self = .phone
        case "code":
            self = .code(phone: try c.decode(String.self, forKey: .phone), length: try c.decode(Int.self, forKey: .length), via: try c.decode(String.self, forKey: .via), canResend: try c.decode(Bool.self, forKey: .canResend))
        case "email": self = .email(pattern: try c.decode(String.self, forKey: .pattern), length: try c.decode(Int.self, forKey: .length))
        case "password": self = .password(hint: try c.decode(String.self, forKey: .hint))
        case "signup": self = .signup
        case "ready": self = .ready
        case "failed": self = .failed(reason: try c.decode(String.self, forKey: .reason))
        case "unlinked": self = .unlinked(signedOut: try c.decode(Bool.self, forKey: .signedOut))
        case let other: throw DecodingError.dataCorruptedError(forKey: .step, in: c, debugDescription: "Unknown Telegram step \(other)")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        switch self {
        case .starting: try c.encode("starting", forKey: .step)
        case let .qr(link): try c.encode("qr", forKey: .step); try c.encode(link, forKey: .link)
        case .phone: try c.encode("phone", forKey: .step)
        case let .code(phone, length, via, canResend):
            try c.encode("code", forKey: .step); try c.encode(phone, forKey: .phone); try c.encode(length, forKey: .length); try c.encode(via, forKey: .via); try c.encode(canResend, forKey: .canResend)
        case let .email(pattern, length): try c.encode("email", forKey: .step); try c.encode(pattern, forKey: .pattern); try c.encode(length, forKey: .length)
        case let .password(hint): try c.encode("password", forKey: .step); try c.encode(hint, forKey: .hint)
        case .signup: try c.encode("signup", forKey: .step)
        case .ready: try c.encode("ready", forKey: .step)
        case let .failed(reason): try c.encode("failed", forKey: .step); try c.encode(reason, forKey: .reason)
        case let .unlinked(signedOut): try c.encode("unlinked", forKey: .step); try c.encode(signedOut, forKey: .signedOut)
        }
    }
}

/// One of the Telegram account's own sticker sets. `cover` is a file to download, as `tg:<n>:<id>` (`TELEGRAM_FILE` in the core).
public struct TelegramStickerSet: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var title: String
    public var cover: String?
}

/// A sticker of a set: the file sending it takes, the picture shown of it, as `tg:<n>:<id>`, and its emoji.
public struct TelegramSticker: Codable, Sendable, Equatable, Hashable {
    public var file: Int
    public var picture: String
    public var emoji: String
    public var width: Int
    public var height: Int
}

/// How Telegram lets a message be deleted.
public struct TelegramDeleteChoices: Codable, Sendable, Equatable {
    public var forEveryone: Bool
    public var forSelf: Bool

    public init(forEveryone: Bool, forSelf: Bool) {
        self.forEveryone = forEveryone
        self.forSelf = forSelf
    }
}

/// What unlinking the Telegram account came to: whether Telegram was told, or the session is to be ended from another device.
public struct TelegramUnlinked: Codable, Sendable, Equatable {
    public var signedOut: Bool
}

public struct SafetyCheck: Codable, Sendable, Equatable {
    public struct Item: Codable, Sendable, Equatable {
        public var emoji: String
        public var name: String
    }

    public var emoji: [Item]
    public var trust: TrustState
    /// What those emoji cover, to hand back to `markVerified` if they match.
    public var covers: String
}

/// `getSelf()`.
public struct SelfInfo: Codable, Sendable, Equatable {
    public var userId: String
    public var username: String
    public var role: Role
    public var deviceId: String
    /// What this person may do on the server, which no app works out for itself.
    public var may: [SelfPermission]
}

/// `loadMessages()`: one page, newest last.
public struct MessagePage: Codable, Sendable, Equatable {
    public var messages: [MessageView]
    public var hasMore: Bool

    private enum CodingKeys: String, CodingKey { case messages, hasMore }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        messages = try container.decode(LossyList<MessageView>.self, forKey: .messages).items
        hasMore = try container.decode(Bool.self, forKey: .hasMore)
    }
}

/// `register()`.
public struct Registration: Codable, Sendable, Equatable {
    public var serverId: String
    /// Shown once. It's the only way back in if the password is forgotten.
    public var recoveryKey: String
}

public struct SearchCoverage: Codable, Sendable, Equatable {
    public var done: Int
    public var total: Int
}

/// Everything the core pushes to the UI. Mirrors `CoreEvent`.
public enum CoreEvent: Sendable, Equatable {
    case connection(serverId: String, state: ConnectionState)
    case conversations(serverId: String)
    /// The channels changed.
    case channels(serverId: String)
    /// Someone's device came, went or changed in a voice channel.
    case voice(serverId: String, channelId: String, userId: String, deviceId: String, member: VoiceMember?)
    /// Who's in the voice channel this device is in changed, so its media key did too.
    case voiceKey(serverId: String, channelId: String)
    /// This device has been taken out of a voice channel.
    case voiceEnded(serverId: String, channelId: String, reason: String)
    /// This device's screen share has been stopped.
    case screenEnded(serverId: String, channelId: String, reason: String)
    /// A call in a conversation started, changed whom it's ringing, or ended (nil).
    case call(serverId: String, groupId: String, call: CallView?)
    /// The calls going on were caught up on, so ask again for them and who's in them.
    case calls(serverId: String)
    /// `replaces` is the message this one takes the place of, where it was: one sent to the linked
    /// Telegram account, under the number Telegram gave it. Never set for a server's.
    case message(serverId: String, message: MessageView, isNew: Bool, replaces: String? = nil)
    case messageRemoved(serverId: String, groupId: String, id: String)
    case messageMoved(serverId: String, fromGroupId: String, message: MessageView)
    case users(serverId: String)
    case presence(serverId: String, userId: String, online: Bool, lastSeenAt: Int?)
    case typing(serverId: String, groupId: String, userId: String)
    case read(serverId: String, groupId: String, userId: String, seq: Int)
    case settings(serverId: String, info: ServerInfo)
    /// Where the server's disk stands, for its admins: nil for anyone else, or before it's known.
    case storage(serverId: String, storage: StorageStatus?)
    /// The server's roles changed, or what they may do, so ask again for them.
    case roles(serverId: String)
    case emotes(serverId: String)
    /// The soundboard changed.
    case sounds(serverId: String)
    /// Someone else in the voice channel or call this device is in played a sound.
    case sound(serverId: String, channelId: String, userId: String, soundId: String)
    /// What the voice channel or call this device is in watches together changed, or it stopped (nil).
    case watch(serverId: String, channelId: String, watch: WatchView?)
    case preferences(serverId: String)
    case signedOut(serverId: String, reason: String)
    /// A session that seemed to be over is working after all.
    case signedIn(serverId: String)
    case security(serverId: String, userId: String, message: String)
    /// Every device the person is asked about now on this server, whenever that changes.
    case newDevices(serverId: String, devices: [NewDevice])
    /// A new message to tell the person about. `inUse` is whether the server took this device to be in use
    /// when it came, which is when it pushes a phone nothing: the app shows it itself then. With `reactionId`,
    /// it's someone's reaction to the person's message `messageId`, which counts nowhere as unread.
    case notify(serverId: String, title: String, body: String, conversationKey: String, groupId: String, messageId: String, inUse: Bool, reactionId: String? = nil)
    /// Whether the person is using another of their devices, where notifications go instead.
    case activity(serverId: String, elsewhere: Bool)
    /// Where linking the Telegram account stands changed.
    case telegram(serverId: String, link: TelegramLink)
    /// The call on the linked Telegram account changed, or there's none any more (nil).
    case telegramCall(serverId: String, call: TelegramCallView?)
    /// Something that call's peer connection is to do.
    case telegramCallMedia(serverId: String, callId: Int, media: TelegramCallMedia)
    /// How far a backup being made or opened is, by the job the app named. `stage` is "catching_up", "messages", "files" or "reading".
    case backupProgress(serverId: String, job: String, stage: String, done: Int, total: Int)
}

extension CoreEvent {
    /// The server the event is about.
    public var serverId: String {
        switch self {
        case let .connection(serverId, _), let .conversations(serverId), let .channels(serverId), let .voice(serverId, _, _, _, _),
             let .voiceKey(serverId, _), let .voiceEnded(serverId, _, _), let .screenEnded(serverId, _, _), let .call(serverId, _, _), let .calls(serverId), let .message(serverId, _, _, _),
             let .messageRemoved(serverId, _, _), let .messageMoved(serverId, _, _), let .users(serverId),
             let .presence(serverId, _, _, _), let .typing(serverId, _, _), let .read(serverId, _, _, _),
             let .settings(serverId, _), let .storage(serverId, _), let .roles(serverId), let .emotes(serverId), let .sounds(serverId), let .sound(serverId, _, _, _), let .watch(serverId, _, _), let .preferences(serverId),
             let .signedOut(serverId, _), let .signedIn(serverId), let .security(serverId, _, _), let .newDevices(serverId, _), let .notify(serverId, _, _, _, _, _, _, _),
             let .activity(serverId, _), let .telegram(serverId, _), let .telegramCall(serverId, _), let .telegramCallMedia(serverId, _, _),
             let .backupProgress(serverId, _, _, _, _):
            serverId
        }
    }

    public var isSignedOut: Bool {
        if case .signedOut = self { true } else { false }
    }
}

extension CoreEvent: Codable {
    private enum Keys: String, CodingKey {
        case type, serverId, state, message, isNew, groupId, id, fromGroupId, userId, online, lastSeenAt, seq, info, reason, title, body, conversationKey, elsewhere, messageId, inUse, reactionId
        case channelId, deviceId, member, call, soundId, devices, watch, link, replaces, callId, media
        case job, stage, done, total, storage
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        let serverId = try c.decode(String.self, forKey: .serverId)
        switch try c.decode(String.self, forKey: .type) {
        case "connection": self = .connection(serverId: serverId, state: try c.decode(ConnectionState.self, forKey: .state))
        case "conversations": self = .conversations(serverId: serverId)
        case "channels": self = .channels(serverId: serverId)
        case "voice":
            self = .voice(
                serverId: serverId,
                channelId: try c.decode(String.self, forKey: .channelId),
                userId: try c.decode(String.self, forKey: .userId),
                deviceId: try c.decode(String.self, forKey: .deviceId),
                member: try c.decodeIfPresent(VoiceMember.self, forKey: .member)
            )
        case "voice_key": self = .voiceKey(serverId: serverId, channelId: try c.decode(String.self, forKey: .channelId))
        case "voice_ended": self = .voiceEnded(serverId: serverId, channelId: try c.decode(String.self, forKey: .channelId), reason: try c.decode(String.self, forKey: .reason))
        case "screen_ended": self = .screenEnded(serverId: serverId, channelId: try c.decode(String.self, forKey: .channelId), reason: try c.decode(String.self, forKey: .reason))
        case "call": self = .call(serverId: serverId, groupId: try c.decode(String.self, forKey: .groupId), call: try c.decodeIfPresent(CallView.self, forKey: .call))
        case "calls": self = .calls(serverId: serverId)
        case "message":
            self = .message(serverId: serverId, message: try c.decode(MessageView.self, forKey: .message), isNew: try c.decode(Bool.self, forKey: .isNew), replaces: try c.decodeIfPresent(String.self, forKey: .replaces))
        case "message_removed": self = .messageRemoved(serverId: serverId, groupId: try c.decode(String.self, forKey: .groupId), id: try c.decode(String.self, forKey: .id))
        case "message_moved": self = .messageMoved(serverId: serverId, fromGroupId: try c.decode(String.self, forKey: .fromGroupId), message: try c.decode(MessageView.self, forKey: .message))
        case "users": self = .users(serverId: serverId)
        case "presence": self = .presence(serverId: serverId, userId: try c.decode(String.self, forKey: .userId), online: try c.decode(Bool.self, forKey: .online), lastSeenAt: try c.decodeIfPresent(Int.self, forKey: .lastSeenAt))
        case "typing": self = .typing(serverId: serverId, groupId: try c.decode(String.self, forKey: .groupId), userId: try c.decode(String.self, forKey: .userId))
        case "read": self = .read(serverId: serverId, groupId: try c.decode(String.self, forKey: .groupId), userId: try c.decode(String.self, forKey: .userId), seq: try c.decode(Int.self, forKey: .seq))
        case "settings": self = .settings(serverId: serverId, info: try c.decode(ServerInfo.self, forKey: .info))
        case "storage": self = .storage(serverId: serverId, storage: try c.decodeIfPresent(StorageStatus.self, forKey: .storage))
        case "roles": self = .roles(serverId: serverId)
        case "emotes": self = .emotes(serverId: serverId)
        case "sounds": self = .sounds(serverId: serverId)
        case "sound":
            self = .sound(
                serverId: serverId,
                channelId: try c.decode(String.self, forKey: .channelId),
                userId: try c.decode(String.self, forKey: .userId),
                soundId: try c.decode(String.self, forKey: .soundId)
            )
        case "watch": self = .watch(serverId: serverId, channelId: try c.decode(String.self, forKey: .channelId), watch: try c.decodeIfPresent(WatchView.self, forKey: .watch))
        case "preferences": self = .preferences(serverId: serverId)
        case "signed_out": self = .signedOut(serverId: serverId, reason: try c.decode(String.self, forKey: .reason))
        case "signed_in": self = .signedIn(serverId: serverId)
        case "security": self = .security(serverId: serverId, userId: try c.decode(String.self, forKey: .userId), message: try c.decode(String.self, forKey: .message))
        case "new_devices": self = .newDevices(serverId: serverId, devices: try c.decode([NewDevice].self, forKey: .devices))
        case "notify":
            self = .notify(
                serverId: serverId,
                title: try c.decode(String.self, forKey: .title),
                body: try c.decode(String.self, forKey: .body),
                conversationKey: try c.decode(String.self, forKey: .conversationKey),
                groupId: try c.decode(String.self, forKey: .groupId),
                messageId: try c.decode(String.self, forKey: .messageId),
                inUse: try c.decode(Bool.self, forKey: .inUse),
                reactionId: try c.decodeIfPresent(String.self, forKey: .reactionId)
            )
        case "activity": self = .activity(serverId: serverId, elsewhere: try c.decode(Bool.self, forKey: .elsewhere))
        case "telegram": self = .telegram(serverId: serverId, link: try c.decode(TelegramLink.self, forKey: .link))
        case "telegram_call": self = .telegramCall(serverId: serverId, call: try c.decodeIfPresent(TelegramCallView.self, forKey: .call))
        case "telegram_call_media":
            self = .telegramCallMedia(serverId: serverId, callId: try c.decode(Int.self, forKey: .callId), media: try c.decode(TelegramCallMedia.self, forKey: .media))
        case "backup_progress":
            self = .backupProgress(
                serverId: serverId, job: try c.decode(String.self, forKey: .job), stage: try c.decode(String.self, forKey: .stage),
                done: try c.decode(Int.self, forKey: .done), total: try c.decode(Int.self, forKey: .total)
            )
        case let other: throw DecodingError.dataCorruptedError(forKey: .type, in: c, debugDescription: "Unknown core event \(other)")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        switch self {
        case let .connection(serverId, state):
            try c.encode("connection", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(state, forKey: .state)
        case let .conversations(serverId):
            try c.encode("conversations", forKey: .type); try c.encode(serverId, forKey: .serverId)
        case let .channels(serverId):
            try c.encode("channels", forKey: .type); try c.encode(serverId, forKey: .serverId)
        case let .voice(serverId, channelId, userId, deviceId, member):
            try c.encode("voice", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(channelId, forKey: .channelId)
            try c.encode(userId, forKey: .userId); try c.encode(deviceId, forKey: .deviceId); try c.encodeIfPresent(member, forKey: .member)
        case let .voiceKey(serverId, channelId):
            try c.encode("voice_key", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(channelId, forKey: .channelId)
        case let .voiceEnded(serverId, channelId, reason):
            try c.encode("voice_ended", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(channelId, forKey: .channelId); try c.encode(reason, forKey: .reason)
        case let .screenEnded(serverId, channelId, reason):
            try c.encode("screen_ended", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(channelId, forKey: .channelId); try c.encode(reason, forKey: .reason)
        case let .call(serverId, groupId, call):
            try c.encode("call", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(groupId, forKey: .groupId); try c.encodeIfPresent(call, forKey: .call)
        case let .calls(serverId):
            try c.encode("calls", forKey: .type); try c.encode(serverId, forKey: .serverId)
        case let .message(serverId, message, isNew, replaces):
            try c.encode("message", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(message, forKey: .message); try c.encode(isNew, forKey: .isNew)
            try c.encodeIfPresent(replaces, forKey: .replaces)
        case let .messageRemoved(serverId, groupId, id):
            try c.encode("message_removed", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(groupId, forKey: .groupId); try c.encode(id, forKey: .id)
        case let .messageMoved(serverId, fromGroupId, message):
            try c.encode("message_moved", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(fromGroupId, forKey: .fromGroupId); try c.encode(message, forKey: .message)
        case let .users(serverId):
            try c.encode("users", forKey: .type); try c.encode(serverId, forKey: .serverId)
        case let .presence(serverId, userId, online, lastSeenAt):
            try c.encode("presence", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(userId, forKey: .userId); try c.encode(online, forKey: .online); try c.encodeIfPresent(lastSeenAt, forKey: .lastSeenAt)
        case let .typing(serverId, groupId, userId):
            try c.encode("typing", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(groupId, forKey: .groupId); try c.encode(userId, forKey: .userId)
        case let .read(serverId, groupId, userId, seq):
            try c.encode("read", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(groupId, forKey: .groupId); try c.encode(userId, forKey: .userId); try c.encode(seq, forKey: .seq)
        case let .settings(serverId, info):
            try c.encode("settings", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(info, forKey: .info)
        case let .storage(serverId, storage):
            try c.encode("storage", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encodeIfPresent(storage, forKey: .storage)
        case let .roles(serverId):
            try c.encode("roles", forKey: .type); try c.encode(serverId, forKey: .serverId)
        case let .emotes(serverId):
            try c.encode("emotes", forKey: .type); try c.encode(serverId, forKey: .serverId)
        case let .sounds(serverId):
            try c.encode("sounds", forKey: .type); try c.encode(serverId, forKey: .serverId)
        case let .sound(serverId, channelId, userId, soundId):
            try c.encode("sound", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(channelId, forKey: .channelId)
            try c.encode(userId, forKey: .userId); try c.encode(soundId, forKey: .soundId)
        case let .watch(serverId, channelId, watch):
            try c.encode("watch", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(channelId, forKey: .channelId); try c.encodeIfPresent(watch, forKey: .watch)
        case let .preferences(serverId):
            try c.encode("preferences", forKey: .type); try c.encode(serverId, forKey: .serverId)
        case let .signedOut(serverId, reason):
            try c.encode("signed_out", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(reason, forKey: .reason)
        case let .signedIn(serverId):
            try c.encode("signed_in", forKey: .type); try c.encode(serverId, forKey: .serverId)
        case let .security(serverId, userId, message):
            try c.encode("security", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(userId, forKey: .userId); try c.encode(message, forKey: .message)
        case let .newDevices(serverId, devices):
            try c.encode("new_devices", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(devices, forKey: .devices)
        case let .notify(serverId, title, body, conversationKey, groupId, messageId, inUse, reactionId):
            try c.encode("notify", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(title, forKey: .title); try c.encode(body, forKey: .body); try c.encode(conversationKey, forKey: .conversationKey)
            try c.encode(groupId, forKey: .groupId); try c.encode(messageId, forKey: .messageId); try c.encode(inUse, forKey: .inUse); try c.encodeIfPresent(reactionId, forKey: .reactionId)
        case let .activity(serverId, elsewhere):
            try c.encode("activity", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(elsewhere, forKey: .elsewhere)
        case let .telegram(serverId, link):
            try c.encode("telegram", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(link, forKey: .link)
        case let .telegramCall(serverId, call):
            try c.encode("telegram_call", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encodeIfPresent(call, forKey: .call)
        case let .telegramCallMedia(serverId, callId, media):
            try c.encode("telegram_call_media", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(callId, forKey: .callId); try c.encode(media, forKey: .media)
        case let .backupProgress(serverId, job, stage, done, total):
            try c.encode("backup_progress", forKey: .type); try c.encode(serverId, forKey: .serverId); try c.encode(job, forKey: .job)
            try c.encode(stage, forKey: .stage); try c.encode(done, forKey: .done); try c.encode(total, forKey: .total)
        }
    }
}
