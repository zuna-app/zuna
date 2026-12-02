import Foundation
import XCTest
import ZunaModels

/// Whose role is whose, who holds one, which one may give and who stands under which, as the
/// web's `roleOf` and member list have them.
final class RolesTests: XCTestCase {
    private func role(_ id: String, builtin: String? = nil, name: String = "", colour: Int = 0, position: Int) throws -> RoleView {
        let json: [String: Any] = ["id": id, "builtin": builtin ?? NSNull(), "name": name, "colour": colour, "position": position, "permissions": [], "unreadable": name.isEmpty]
        return try JSONDecoder().decode(RoleView.self, from: JSONSerialization.data(withJSONObject: json))
    }

    private func user(_ id: String, role: String, bot: Bool = false, banned: Bool = false, deleted: Bool = false) throws -> UserView {
        var json: [String: Any] = [
            "id": id, "username": id, "role": role, "displayName": id.capitalized, "bio": "", "online": true, "hidesLastSeen": false,
            "banned": banned, "deleted": deleted, "trust": "unverified", "isSelf": false, "outranked": true,
        ]
        if bot { json["bot"] = ["ownerId": "owner", "listed": true, "add": "owner"] }
        return try JSONDecoder().decode(UserView.self, from: JSONSerialization.data(withJSONObject: json))
    }

    private func roles() throws -> [RoleView] {
        [
            try role("owner", builtin: "owner", name: "Owner", position: 0),
            try role("admin", builtin: "admin", name: "Admin", position: 1),
            try role("r1", name: "Moderator", colour: 7, position: 2),
            try role("r2", name: "Helper", colour: 4, position: 3),
            try role("member", builtin: "member", name: "Member", position: 4),
        ]
    }

    func testFindsSomeonesRoleAsTheServerListsIt() throws {
        let roles = try roles()
        XCTAssertEqual(roles.of(try user("ann", role: "r1"))?.name, "Moderator")
        XCTAssertEqual(roles.of(try user("own", role: "owner"))?.id, .owner)
        // A bot holds none, whatever it says, and a role that's gone is Member's.
        XCTAssertEqual(roles.of(try user("bot", role: "r1", bot: true))?.id, .member)
        XCTAssertEqual(roles.of(try user("old", role: "r9"))?.id, .member)
        XCTAssertNil(roles.of(nil))
        XCTAssertNil([RoleView]().of(try user("ann", role: "r1")), "no roles yet, as in an opened backup")
    }

    func testCountsThePeopleHoldingARole() throws {
        let roles = try roles()
        let users = [
            try user("ann", role: "r1"), try user("ben", role: "r1"), try user("cat", role: "r1", banned: true),
            try user("dan", role: "r1", deleted: true), try user("bot", role: "r1", bot: true), try user("eve", role: "member"),
            try user("fay", role: "r9"),
        ]
        XCTAssertEqual(roles.holders(of: roles[2], among: users), 2)
        XCTAssertEqual(roles.holders(of: roles[3], among: users), 0)
        // Member's: eve, and fay, whose role is gone. Never the bot.
        XCTAssertEqual(roles.holders(of: roles[4], among: users), 2)
    }

    func testGivesEveryRoleButTheOwnersAndAdminOnlyAsTheOwner() throws {
        let roles = try roles()
        XCTAssertEqual(roles.givable(byOwner: true).map(\.id.rawValue), ["admin", "r1", "r2", "member"])
        XCTAssertEqual(roles.givable(byOwner: false).map(\.id.rawValue), ["r1", "r2", "member"])
    }

    func testStandsPeopleUnderTheirRolesInTheRolesOrder() throws {
        let roles = try roles()
        let users = [
            try user("eve", role: "member"), try user("hal", role: "r2"), try user("ann", role: "r1"),
            try user("own", role: "owner"), try user("fay", role: "r9"), try user("ben", role: "r1"),
        ]
        let groups = roles.grouped(users)
        XCTAssertEqual(groups.map(\.id), ["owner", "r1", "r2", "member"], "Admin, which nobody holds, has no heading")
        XCTAssertEqual(groups.map { $0.users.map(\.id) }, [["own"], ["ann", "ben"], ["hal"], ["eve", "fay"]])
        XCTAssertNil(groups.last?.role, "Member's stand under Online")
        XCTAssertEqual(roles.grouped([try user("ann", role: "r1")]).map(\.id), ["r1"], "nobody under Online, no heading")
        XCTAssertEqual([RoleView]().grouped(users).map { $0.users.count }, [6], "with no roles, everyone under Online")
    }

    private func conversation(_ kind: String, may: [String], memberMay: [String]? = nil) throws -> ConversationView {
        let json: [String: Any] = [
            "memberMay": memberMay ?? NSNull(),
            "key": "k", "kind": kind, "groupId": "g", "title": "general", "description": "", "lastActivityAt": 1, "unread": 0,
            "mentioned": false, "unreadMentions": 0, "pinned": false, "muted": false, "hidden": false, "markedUnread": false,
            "mentionsOnly": false, "blocked": false, "members": [], "historyVisible": true, "readBy": [:], "ownRead": 0,
            "ready": true, "removed": false, "disappearAfter": 0, "slowMode": 0, "slowUntil": 0, "may": may,
        ]
        return try JSONDecoder().decode(ConversationView.self, from: JSONSerialization.data(withJSONObject: json))
    }

    func testAllowsInAChannelOnlyWhatTheRoleMayThere() throws {
        let channel = try conversation("channel", may: ["messages.send", "messages.react"])
        XCTAssertTrue(channel.allows(.messagesSend))
        XCTAssertTrue(channel.allows(.messagesReact))
        XCTAssertFalse(channel.allows(.messagesPin))
        XCTAssertFalse(channel.allows(.messagesFiles))
        XCTAssertFalse(try conversation("channel", may: []).allows(.messagesSend), "a channel that lets this role read alone")
        // A group as its roster lets its members, and a direct message everything.
        XCTAssertTrue(try conversation("group", may: ["messages.send", "messages.files"]).allows(.messagesFiles))
        XCTAssertFalse(try conversation("group", may: ["messages.pin"]).allows(.messagesSend))
        XCTAssertTrue(try conversation("dm", may: []).allows(.messagesPin))
    }

    func testSetsAChannelsPermissionsForARole() {
        let override = ChannelOverride(allowed: [.messagesPin], refused: [.messagesSend])
        XCTAssertEqual(override.choice(.messagesPin), .allow)
        XCTAssertEqual(override.choice(.messagesSend), .refuse)
        XCTAssertEqual(override.choice(.channelView), .inherit)
        let refused = override.choosing(.refuse, for: .messagesPin)
        XCTAssertEqual(refused, ChannelOverride(refused: [.messagesSend, .messagesPin]))
        XCTAssertTrue(refused.choosing(.inherit, for: .messagesPin).choosing(.inherit, for: .messagesSend).isEmpty)
        XCTAssertEqual(ChannelOverrides.permissions.count, 14)
        XCTAssertEqual(ChannelOverrides.permissions.first, .channelView)
        // A text channel has no voice to say anything of.
        XCTAssertEqual(ChannelOverrides.permissions(for: .voice), ChannelOverrides.permissions)
        XCTAssertEqual(ChannelOverrides.permissions(for: .text), [.channelView, .messagesSend, .messagesFiles, .messagesReact, .messagesPin, .messagesModerate, .slowExempt])
    }

    func testSendsOnlyRolesAChannelSaysSomethingOfAndOnlyWhenItChanged() {
        let member = ChannelOverride(allowed: [.messagesPin, .messagesReact], refused: [.channelView])
        let now = ["member": member, "r1": ChannelOverride()]
        XCTAssertEqual(ChannelOverrides.cleaned(now), ["member": member])
        // The same in another order, or with an empty role, isn't a change.
        XCTAssertTrue(ChannelOverrides.same(now, ["member": ChannelOverride(allowed: [.messagesReact, .messagesPin], refused: [.channelView])]))
        XCTAssertFalse(ChannelOverrides.same(now, [:]))
        XCTAssertFalse(ChannelOverrides.same(now, ["member": ChannelOverride(refused: [.channelView])]))
        XCTAssertTrue(ChannelOverrides.restricts(now))
        XCTAssertFalse(ChannelOverrides.restricts(["r1": ChannelOverride(refused: [.channelView])]))
    }

    func testTellsWhenAChannelWouldBeHiddenFromARoleThatSeesIt() {
        let hidden = ["member": ChannelOverride(refused: [.channelView])]
        XCTAssertTrue(ChannelOverrides.hides(hidden, from: [:]))
        XCTAssertFalse(ChannelOverrides.hides(hidden, from: hidden), "hidden already")
        XCTAssertFalse(ChannelOverrides.hides(["member": ChannelOverride(refused: [.messagesSend])], from: [:]))
        XCTAssertTrue(ChannelOverrides.hides(hidden.merging(["r1": ChannelOverride(refused: [.channelView])]) { $1 }, from: hidden))
    }

    func testReadsWhatAGroupsMembersMay() throws {
        XCTAssertEqual(try conversation("group", may: [], memberMay: ["send", "pin"]).memberMay, ["send", "pin"])
        XCTAssertNil(try conversation("channel", may: []).memberMay, "null anywhere but a group")
        // Each let or not, kept in the roster's order.
        XCTAssertEqual(GroupMay.setting(["send", "pin"], GroupMay.details, true), ["send", "pin", "details"])
        XCTAssertEqual(GroupMay.setting(["details", "send"], GroupMay.add, true), ["send", "add", "details"])
        XCTAssertEqual(GroupMay.setting(["send", "pin"], GroupMay.send, false), ["pin"])
        XCTAssertEqual(GroupMay.setting([], GroupMay.pin, false), [])
    }

    func testNamesARoleWhoseNameCouldntBeRead() throws {
        XCTAssertEqual(try role("r3", position: 2).shownName, t("serverSettings.roles.unreadable"))
        XCTAssertEqual(try role("r1", name: "Moderator", position: 2).shownName, "Moderator")
    }
}
