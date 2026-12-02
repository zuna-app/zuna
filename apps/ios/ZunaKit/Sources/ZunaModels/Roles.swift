import Foundation

// What the app works out from a server's roles to show them, as `roleOf` and the channel's member
// list do on the web (packages/ui/src/lib/roles.ts, features/chat/MemberList.tsx): whose role is
// whose, how many hold one, which one may give, and who stands under which. What anyone may do is
// the core's to say (`may`), never worked out here.

public extension RoleView {
    /// What it's called, or that it's unnamed when what the server gave couldn't be read or checked.
    var shownName: String { name.isEmpty ? t("serverSettings.roles.unreadable") : name }
}

/// People under one of a server's roles, as a channel's member list stands those online.
public struct RoleGroup: Identifiable, Equatable, Sendable {
    /// Their role, or nil for Member's, whose people stand under "Online".
    public let role: RoleView?
    public let users: [UserView]

    public var id: String { role?.id.rawValue ?? Role.member.rawValue }
}

public extension Array where Element == RoleView {
    /// Someone's role, as the server lists it: Member's for a bot, which holds none, and for a role that isn't there any more.
    func of(_ user: UserView?) -> RoleView? {
        guard let user else { return nil }
        let id = user.bot == nil ? user.role : .member
        return first { $0.id == id } ?? first { $0.id == .member }
    }

    /// How many people hold a role: no bot, which holds none, and nobody whose account is gone or who's banned.
    func holders(of role: RoleView, among users: some Sequence<UserView>) -> Int {
        users.reduce(0) { count, user in
            count + (user.bot == nil && !user.deleted && !user.banned && of(user)?.id == role.id ? 1 : 0)
        }
    }

    /// The roles someone who manages them may give: every one but the owner's, and Admin only for the owner.
    func givable(byOwner owner: Bool) -> [RoleView] {
        filter { $0.builtin != .owner && ($0.builtin != .admin || owner) }
    }

    /// People under their roles, in the roles' order, as Discord lists those online: each role
    /// someone holds but Member's, and then everyone holding Member's, or a role no longer listed.
    /// Each group keeps the order the people came in.
    func grouped(_ users: [UserView]) -> [RoleGroup] {
        var byRole: [Role: [UserView]] = [:]
        var rest: [UserView] = []
        for user in users {
            if let role = of(user), role.builtin != .member {
                byRole[role.id, default: []].append(user)
            } else {
                rest.append(user)
            }
        }
        let ranked = compactMap { role in byRole[role.id].map { RoleGroup(role: role, users: $0) } }
        return rest.isEmpty ? ranked : ranked + [RoleGroup(role: nil, users: rest)]
    }
}

public extension ConversationView {
    /// Whether this person may do something in the conversation, as the core says (`may`): in a
    /// channel what their role may there, and in a group what its roster lets its members, or
    /// everything for its admins. A direct message lets both people do everything.
    func allows(_ permission: Permission) -> Bool {
        kind == .dm || may.contains(permission)
    }
}

/// What a channel says of one of a role's permissions there: refused, as the role has it
/// everywhere, or allowed.
public enum ChannelChoice: String, CaseIterable, Sendable {
    case refuse, inherit, allow
}

public extension ChannelOverride {
    /// It says nothing, so the role has everything there as it does everywhere.
    var isEmpty: Bool { allowed.isEmpty && refused.isEmpty }

    func choice(_ permission: Permission) -> ChannelChoice {
        allowed.contains(permission) ? .allow : refused.contains(permission) ? .refuse : .inherit
    }

    /// The same, saying this of a permission instead.
    func choosing(_ choice: ChannelChoice, for permission: Permission) -> ChannelOverride {
        var next = ChannelOverride(allowed: allowed.filter { $0 != permission }, refused: refused.filter { $0 != permission })
        if choice == .allow { next.allowed.append(permission) }
        if choice == .refuse { next.refused.append(permission) }
        return next
    }
}

/// What a channel says of each role, by the role's ID, as its editors change it (ChannelPermissions.tsx).
public enum ChannelOverrides {
    /// What a channel can change for a role, in the order the editors show it.
    public static let permissions: [Permission] = [
        .channelView, .messagesSend, .messagesFiles, .messagesReact, .messagesPin, .messagesModerate, .slowExempt,
        .voiceJoin, .voiceSpeak, .voiceCamera, .voiceScreen, .voiceSounds, .voiceWatch, .voiceModerate,
    ]

    /// What a channel of this type can change: a text channel has no voice, so what it would say of voice says nothing.
    public static func permissions(for type: ChannelType) -> [Permission] {
        type == .voice ? permissions : permissions.filter { !$0.rawValue.hasPrefix("voice.") }
    }

    /// Only the roles it says something of, as the core is given them.
    public static func cleaned(_ overrides: [String: ChannelOverride]) -> [String: ChannelOverride] {
        overrides.filter { !$0.value.isEmpty }
    }

    /// Whether two say the same of every role, in whatever order it was put.
    public static func same(_ a: [String: ChannelOverride], _ b: [String: ChannelOverride]) -> Bool {
        func sets(_ overrides: [String: ChannelOverride]) -> [String: [Set<Permission>]] {
            cleaned(overrides).mapValues { [Set($0.allowed), Set($0.refused)] }
        }
        return sets(a) == sets(b)
    }

    /// Whether these would hide the channel from a role that sees it now, whose people are then taken out of it.
    public static func hides(_ next: [String: ChannelOverride], from now: [String: ChannelOverride]) -> Bool {
        next.contains { role, override in
            override.refused.contains(.channelView) && !(now[role]?.refused.contains(.channelView) ?? false)
        }
    }

    /// Whether Member doesn't see it, so that only the roles it's for do.
    public static func restricts(_ overrides: [String: ChannelOverride]) -> Bool {
        overrides[Role.member.rawValue]?.refused.contains(.channelView) ?? false
    }
}
