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
    /// Whether this person may do something in the conversation: in a channel what their role may
    /// there, as the core says (`may`), and in a direct message or a group everything a member does,
    /// as their `may` has it too.
    func allows(_ permission: Permission) -> Bool {
        kind != .channel || may.contains(permission)
    }
}
