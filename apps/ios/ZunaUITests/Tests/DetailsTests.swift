import UIKit
import XCTest

/// Details, groups, invites and verification, each checked from the desktop's side too.
final class DetailsTests: XCTestCase {
    private let zuna = AppUnderTest()

    override func setUp() {
        continueAfterFailure = false
    }

    private var bobId: String { World.current["bob"].userId }
    private var aliceId: String { World.current["alice"].userId }
    private var carolId: String { World.current["carol"].userId }

    private func start() throws {
        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
    }

    private func open(_ key: String) {
        let row = zuna.element(A11y.ChatList.row(key))
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.tap()
        XCTAssertTrue(zuna.element(A11y.Chat.screen).waitForExistence(timeout: 10))
    }

    private func openDetails() {
        zuna.element(A11y.Chat.title).tap()
        XCTAssertTrue(zuna.element(A11y.Details.screen).waitForExistence(timeout: 10))
    }

    /// The group's conversation on a peer, if they're in it.
    private func groupOn(_ peer: Peer, _ groupId: String) throws -> [String: Any]? {
        try peer.conversation("group:\(groupId)")
    }

    func testVerifiesAPersonWithTheSameEmojiTheDesktopShows() throws {
        try start()
        open("user:\(aliceId)")
        openDetails()
        // Their username in the card under the buttons, as Telegram's.
        XCTAssertTrue(zuna.element(A11y.Details.header).exists)
        XCTAssertTrue(zuna.element(A11y.Details.username).label.contains("@alice"))
        zuna.screenshot("80-details-person")

        zuna.element(A11y.Details.trust).tap()
        let emoji = zuna.element(A11y.Verify.emoji)
        XCTAssertTrue(emoji.waitForExistence(timeout: 10))
        // Alice's desktop computes the same sixteen emoji for bob.
        let alice = try Peer("alice")
        let check = try XCTUnwrap(try alice.call("safetyCheck", [bobId]) as? [String: Any])
        let expected = (check["emoji"] as? [[String: Any]] ?? []).compactMap { $0["emoji"] as? String }
        XCTAssertEqual(expected.count, 16)
        try waitFor("the emoji to show") { expected.allSatisfy { emoji.label.contains($0) } }
        zuna.screenshot("81-verify")

        zuna.element(A11y.Verify.match).tap()
        try waitFor("alice to be verified on the phone") { try self.trust(of: self.aliceId) == "verified" }
        XCTAssertTrue(zuna.element(A11y.Details.trust).waitForExistence(timeout: 5))
        try waitFor("the card to say so") { self.zuna.element(A11y.Details.trust).label.contains("Verified") }

        zuna.element(A11y.Details.trust).tap()
        let remove = zuna.element(A11y.Verify.remove)
        XCTAssertTrue(remove.waitForExistence(timeout: 5))
        remove.tap()
        try waitFor("the verification to go") { try self.trust(of: self.aliceId) == "unverified" }
    }

    private func trust(of userId: String) throws -> String? {
        let control = zuna.control!
        let serverId = zuna.serverId
        return try blocking {
            let users = try await control.call("getUsers", server: serverId) as? [[String: Any]] ?? []
            return users.first { $0["id"] as? String == userId }?["trust"] as? String
        }
    }

    func testCreatesAGroupAndManagesItsMembersForEveryone() throws {
        let alice = try Peer("alice")
        let carol = try Peer("carol")
        try start()
        let name = "Book club \(UUID().uuidString.prefix(4))"

        // A new group with carol, sharing its history.
        zuna.element(A11y.Shell.newGroup).tap()
        let field = zuna.element(A11y.Groups.name)
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText(name)
        zuna.element(A11y.Groups.person("carol")).tap()
        zuna.screenshot("82-new-group")
        zuna.element(A11y.Groups.create).tap()
        XCTAssertTrue(zuna.element(A11y.Chat.screen).waitForExistence(timeout: 20))
        let groupId = try XCTUnwrap(try groupId(named: name))
        try waitFor("carol to be in it", timeout: 30) { try self.groupOn(carol, groupId)?["title"] as? String == name }

        // Alice added from the details, then made an admin.
        openDetails()
        zuna.element(A11y.Details.addMembers).tap()
        let person = zuna.element(A11y.Groups.person("alice"))
        XCTAssertTrue(person.waitForExistence(timeout: 5))
        person.tap()
        zuna.element(A11y.Groups.add).tap()
        try waitFor("alice to be in it", timeout: 30) { try self.groupOn(alice, groupId) != nil }
        let aliceRow = zuna.element(A11y.Details.member(aliceId))
        XCTAssertTrue(aliceRow.waitForExistence(timeout: 20))
        aliceRow.tap()
        zuna.app.buttons["Make admin"].tap()
        try waitFor("alice to be an admin for carol") {
            let members = try self.groupOn(carol, groupId)?["members"] as? [[String: Any]] ?? []
            return members.first { $0["userId"] as? String == self.aliceId }?["role"] as? String == "admin"
        }
        zuna.screenshot("83-group-details")

        // Carol removed, with a confirmation.
        zuna.element(A11y.Details.member(carolId)).tap()
        zuna.app.buttons["Remove from group"].tap()
        let confirm = zuna.app.buttons["Remove from group"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        confirm.tap()
        try waitFor("carol to be out", timeout: 30) {
            let members = try self.groupOn(alice, groupId)?["members"] as? [[String: Any]] ?? []
            return !members.contains { $0["userId"] as? String == self.carolId }
        }

        // Renamed for everyone left.
        zuna.element(A11y.Details.edit).tap()
        let rename = zuna.element(A11y.Groups.name)
        XCTAssertTrue(rename.waitForExistence(timeout: 5))
        rename.tap()
        rename.typeText(" II")
        zuna.element(A11y.Groups.save).tap()
        try waitFor("alice to see the new name", timeout: 30) { try self.groupOn(alice, groupId)?["title"] as? String == "\(name) II" }

        // Deleted for everyone, from the bottom of the details, under what its members may do.
        let deleteGroup = zuna.app.buttons["Delete group for everyone"].firstMatch
        for _ in 0..<6 where !(deleteGroup.exists && deleteGroup.isHittable) { zuna.app.swipeUp() }
        deleteGroup.tap()
        let delete = zuna.app.sheets.buttons["Delete group for everyone"]
        XCTAssertTrue(delete.waitForExistence(timeout: 5))
        delete.tap()
        // Nothing is erased on the server's word, so alice keeps it, marked as no longer hers.
        try waitFor("the group to go for alice", timeout: 30) { try self.groupOn(alice, groupId)?["removed"] as? Bool == true }
        XCTAssertNil(try self.groupId(named: "\(name) II"))
    }

    private func groupId(named name: String) throws -> String? {
        let control = zuna.control!
        let serverId = zuna.serverId
        return try blocking {
            let conversations = try await control.call("getConversations", server: serverId) as? [[String: Any]] ?? []
            return conversations.first { $0["title"] as? String == name }?["groupId"] as? String
        }
    }

    func testCreatesAndRevokesInviteLinksTheDesktopCanUse() throws {
        // A member, on a server where Member may not invite, is told so.
        try start()
        zuna.element(A11y.Shell.title).tap()
        zuna.app.buttons["Invite people"].tap()
        XCTAssertTrue(zuna.app.staticTexts["Your role doesn't let you make invite links."].waitForExistence(timeout: 10))
        XCTAssertFalse(zuna.element(A11y.Invites.create).exists)

        // The owner, on a new phone, creates a link.
        zuna.app.terminate()
        try zuna.launch()
        try zuna.signIn(as: "alice")
        try zuna.waitForChats()
        zuna.element(A11y.Shell.title).tap()
        zuna.app.buttons["Invite people"].tap()
        let create = zuna.element(A11y.Invites.create)
        XCTAssertTrue(create.waitForExistence(timeout: 10))
        create.tap()
        let link = zuna.element(A11y.Invites.link)
        XCTAssertTrue(link.waitForExistence(timeout: 10))
        let url = link.label
        XCTAssertTrue(url.contains("/invite/"), url)
        zuna.screenshot("84-invite")

        // The desktop reads the link, until it's revoked.
        let carol = try Peer("carol")
        let preview = try carol.callClient("previewInvite", [url]) as? [String: Any]
        let code = try XCTUnwrap(preview?["code"] as? String)
        let row = zuna.element(A11y.Invites.row(code))
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.buttons["Revoke link"].tap()
        try waitFor("the link to stop working") {
            (try? carol.callClient("previewInvite", [url])) == nil
        }
    }

    func testAnAdminSaysWhatTheGroupsMembersMay() throws {
        let alice = try Peer("alice")
        let carol = try Peer("carol")
        let tag = UUID().uuidString.prefix(4)
        // A group of alice's, whose members she lets pin and nothing else.
        let theirs = try XCTUnwrap(try alice.call("createGroup", ["Notices \(tag)", [bobId], false]) as? String)
        _ = try alice.call("setGroupMay", [theirs, ["pin"]])
        try start()

        // Bob, a member there, has a line where the message box would be.
        open("group:\(theirs)")
        let line = zuna.element(A11y.Composer.disabled)
        try waitFor("the line in the message box's place") { line.exists }
        XCTAssertTrue(line.label.contains("Only this group's admins can send messages here."), line.label)
        XCTAssertFalse(zuna.element(A11y.Composer.input).exists)
        zuna.screenshot("89b-group-members-may-not-send")
        zuna.app.navigationBars.buttons.element(boundBy: 0).tap()

        // A group of bob's own, with carol in it: he lets its members do no more than pin.
        let control = zuna.control!, serverId = zuna.serverId, carolId = carolId
        let name = "Book swap \(tag)"
        let ours = try XCTUnwrap(try blocking { try await control.call("createGroup", server: serverId, [name, [carolId], false]) as? String })
        let key = "group:\(ours)"
        try waitFor("carol to be in it, and let send", timeout: 30) {
            (try self.groupOn(carol, ours)?["may"] as? [String] ?? []).contains("messages.send")
        }
        open(key)
        openDetails()
        let send = zuna.scrolledTo(A11y.Details.memberMay("send"))
        XCTAssertTrue(send.waitForExistence(timeout: 10))
        XCTAssertEqual(zuna.app.switches[A11y.Details.memberMay("send")].value as? String, "1")
        XCTAssertEqual(zuna.app.switches[A11y.Details.memberMay("add")].value as? String, "0")
        zuna.toggle(A11y.Details.memberMay("send"))
        try waitFor("carol to be kept from sending", timeout: 30) {
            let group = try self.groupOn(carol, ours)
            return group?["memberMay"] as? [String] == ["pin"] && !(group?["may"] as? [String] ?? []).contains("messages.send")
        }
        XCTAssertEqual(zuna.app.switches[A11y.Details.memberMay("send")].value as? String, "0")
        zuna.screenshot("89c-group-members-may")
        // Her app refuses to send there.
        XCTAssertThrowsError(try carol.send(to: key, ["text": "Anyone?"]))
    }

    func testListsAChatsPhotosFilesAndLinksAsTheDesktopCountsThem() throws {
        let alice = try Peer("alice")
        let tag = UUID().uuidString.prefix(4)
        let name = "Photo walk \(tag)"
        let groupId = try XCTUnwrap(try alice.call("createGroup", [name, [bobId], true]) as? String)
        let key = "group:\(groupId)"
        let png = UIGraphicsImageRenderer(size: CGSize(width: 120, height: 90)).pngData { context in
            UIColor.systemOrange.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 120, height: 90))
        }
        // Two of each, as each was once known by its place in its message alone, which showed only one.
        let photo = "harbour-\(tag).png", otherPhoto = "pier-\(tag).png"
        let file = "route-\(tag).txt", otherFile = "tides-\(tag).txt"
        try alice.sendImage(to: key, png: png, name: otherPhoto, width: 120, height: 90)
        try alice.sendImage(to: key, png: png, name: photo, width: 120, height: 90)
        for name in [otherFile, file] {
            _ = try alice.call("sendWithAttachments", [
                key,
                [["blob": ["$blob": ["bytes": Data("Up the hill, then left.".utf8).base64EncodedString(), "type": "text/plain"]], "name": name, "mime": "text/plain"]],
                [:],
            ])
        }
        // The link in code doesn't count.
        let linkId = try alice.send(to: key, ["text": "The route: https://maps.example/walk and `https://not.example`"])

        try start()
        open(key)
        openDetails()
        // The rows say what alice's desktop counts.
        let counts = try XCTUnwrap(try alice.call("mediaCounts", [groupId]) as? [String: Int])
        XCTAssertEqual(counts, ["photo": 2, "video": 0, "file": 2, "audio": 0, "voice": 0, "link": 1])
        let photos = zuna.element(A11y.Details.shared("photo"))
        try waitFor("the counts", timeout: 30) {
            photos.exists && self.zuna.element(A11y.Details.shared("file")).exists && self.zuna.element(A11y.Details.shared("link")).exists
        }
        XCTAssertEqual(photos.label, "2 photos")
        XCTAssertEqual(zuna.element(A11y.Details.shared("file")).label, "2 files")
        XCTAssertEqual(zuna.element(A11y.Details.shared("link")).label, "1 shared link")
        XCTAssertFalse(zuna.element(A11y.Details.shared("video")).exists)
        XCTAssertFalse(zuna.element(A11y.Details.shared("groups")).exists)
        zuna.screenshot("85-shared-media-rows")

        // The photo opens decrypted in the viewer.
        photos.tap()
        let tile = zuna.element(A11y.Shared.item(photo))
        XCTAssertTrue(tile.waitForExistence(timeout: 10))
        XCTAssertTrue(zuna.element(A11y.Shared.item(otherPhoto)).waitForExistence(timeout: 10))
        try waitFor("the photo to load") { tile.value as? String == "Loaded" }
        zuna.screenshot("86-shared-photos")
        tile.tap()
        XCTAssertTrue(zuna.element(A11y.Chat.photoViewer).waitForExistence(timeout: 10))
        zuna.app.buttons["Close"].tap()
        try waitFor("the viewer to close") { !self.zuna.element(A11y.Chat.photoViewer).exists }
        zuna.app.navigationBars.buttons.element(boundBy: 0).tap()

        // The file, with who sent it.
        zuna.element(A11y.Details.shared("file")).tap()
        let row = zuna.element(A11y.Shared.item(file))
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        XCTAssertTrue(zuna.element(A11y.Shared.item(otherFile)).waitForExistence(timeout: 10))
        XCTAssertTrue(row.label.localizedCaseInsensitiveContains("alice"), row.label)
        zuna.screenshot("87-shared-files")
        zuna.app.navigationBars.buttons.element(boundBy: 0).tap()

        // The link, where it really goes, and from its menu back to the message in the chat.
        zuna.element(A11y.Details.shared("link")).tap()
        let link = zuna.element(A11y.Shared.item(linkId))
        XCTAssertTrue(link.waitForExistence(timeout: 10))
        XCTAssertTrue(link.buttons["https://maps.example/walk"].exists)
        XCTAssertFalse(link.buttons["https://not.example"].exists)
        zuna.screenshot("88-shared-links")
        link.press(forDuration: 1)
        let showInChat = zuna.app.buttons["Show in chat"]
        XCTAssertTrue(showInChat.waitForExistence(timeout: 5))
        showInChat.tap()
        XCTAssertTrue(zuna.element(A11y.Chat.screen).waitForExistence(timeout: 10))
        XCTAssertTrue(zuna.element(A11y.Chat.message(linkId)).waitForExistence(timeout: 10))

        // Alice's chat lists the group in common, and opens it.
        zuna.app.navigationBars.buttons.element(boundBy: 0).tap()
        open("user:\(aliceId)")
        openDetails()
        let groups = zuna.element(A11y.Details.shared("groups"))
        XCTAssertTrue(groups.waitForExistence(timeout: 10))
        groups.tap()
        let group = zuna.element(A11y.Shared.group(key))
        XCTAssertTrue(group.waitForExistence(timeout: 10))
        zuna.screenshot("89-groups-in-common")
        group.tap()
        XCTAssertTrue(zuna.element(A11y.Chat.title).waitForExistence(timeout: 10))
        try waitFor("the group to open") { self.zuna.element(A11y.Chat.title).label.contains(name) }
    }

    func testMutesFromTheDetails() throws {
        try start()
        open("user:\(carolId)")
        openDetails()
        let key = "user:\(carolId)"
        // From the row under the name, where turning notifications off asks for how long.
        let mute = zuna.element(A11y.Details.action("mute"))
        XCTAssertTrue(mute.waitForExistence(timeout: 5))
        mute.tap()
        let forever = zuna.app.buttons["Until I turn it back on"]
        XCTAssertTrue(forever.waitForExistence(timeout: 5))
        forever.tap()
        try waitFor("the chat to be muted") { try self.zuna.preferences()["muted"]?.contains(key) == true }
        // Back on from the switch further down, which says the same.
        let toggle = zuna.app.switches[A11y.Details.notifications]
        try waitFor("the notifications switch", timeout: 10) {
            if !toggle.isHittable { self.zuna.app.swipeUp() }
            return toggle.isHittable
        }
        XCTAssertEqual(toggle.value as? String, "0")
        toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
        try waitFor("the chat to be unmuted") { try self.zuna.preferences()["muted"]?.contains(key) == false }
    }
}
