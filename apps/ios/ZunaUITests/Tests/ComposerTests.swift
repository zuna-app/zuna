import UIKit
import XCTest

/// Writing: the composer with its suggestions, replies, edits, deletes, pins,
/// reactions, search in a chat and files. Each test checks what the desktop received.
final class ComposerTests: XCTestCase {
    private let zuna = AppUnderTest()

    override func setUp() {
        continueAfterFailure = false
    }

    private var bobId: String { World.current["bob"].userId }
    private var aliceId: String { World.current["alice"].userId }

    private func openAlice() throws {
        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        let row = zuna.element(A11y.ChatList.row("user:\(aliceId)"))
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.tap()
        XCTAssertTrue(zuna.element(A11y.Composer.input).waitForExistence(timeout: 10))
    }

    private func message(_ id: String) -> XCUIElement {
        zuna.element(A11y.Chat.message(id))
    }

    /// Alice's copy of the DM with bob, newest last.
    private func aliceMessages(_ alice: Peer) throws -> [[String: Any]] {
        let groupId = try XCTUnwrap(try alice.conversation("user:\(bobId)")?["groupId"] as? String)
        let page = try alice.call("loadMessages", [groupId]) as? [String: Any]
        return page?["messages"] as? [[String: Any]] ?? []
    }

    private func aliceMessage(_ alice: Peer, containing text: String) throws -> [String: Any]? {
        try aliceMessages(alice).last { ($0["text"] as? String)?.contains(text) == true }
    }

    private func type(_ text: String) {
        let input = zuna.element(A11y.Composer.input)
        if (input.value(forKey: "hasKeyboardFocus") as? Bool) != true { input.tap() }
        input.typeText(text)
    }

    /// An item of a message's menu. After sending, the keyboard can go and come back, moving
    /// the list under a press, so it waits for the message to stay put, and tries again.
    private func menu(_ id: String, _ action: String) {
        let button = zuna.app.buttons[action]
        for _ in 0..<3 where !button.exists {
            var last = CGRect.null
            _ = try? waitFor("the message to stay put", timeout: 5) {
                let frame = self.message(id).frame
                defer { last = frame }
                return frame == last && self.message(id).isHittable
            }
            message(id).press(forDuration: 1.0)
            _ = button.waitForExistence(timeout: 3)
        }
        XCTAssertTrue(button.exists, "no \(action) in the menu")
        button.tap()
    }

    /// A button in the row under the name in the chat's details, opened from the avatar.
    /// A menu closing just before may swallow the first tap.
    private func detailsAction(_ name: String) throws {
        let button = zuna.element(A11y.Details.action(name))
        try waitFor("\(name) in the chat's details", timeout: 10) {
            if !button.exists { self.zuna.element(A11y.Chat.menu).tap() }
            return button.waitForExistence(timeout: 2)
        }
        button.tap()
    }

    func testSendsMarkupEmotesAndMentionsLikeTheDesktop() throws {
        let alice = try Peer("alice")
        try openAlice()
        let tag = String(UUID().uuidString.prefix(4))

        type("**hi \(tag)** @ali")
        let person = zuna.element(A11y.Composer.suggestion("alice"))
        XCTAssertTrue(person.waitForExistence(timeout: 5))
        zuna.screenshot("70-composer-mention")
        person.tap()
        type(":zunaD")
        let emote = zuna.element(A11y.Composer.suggestion("zunaDance"))
        XCTAssertTrue(emote.waitForExistence(timeout: 5))
        emote.tap()
        XCTAssertEqual(zuna.element(A11y.Composer.input).value as? String, "**hi \(tag)** @alice zunaDance ")
        zuna.element(A11y.Composer.send).tap()

        // The desktop gets the same text, emotes and mentions its own composer would send.
        var received: [String: Any]?
        try waitFor("alice to receive it") {
            received = try self.aliceMessage(alice, containing: tag)
            return received != nil
        }
        XCTAssertEqual(received?["text"] as? String, "**hi \(tag)** @alice zunaDance")
        XCTAssertEqual(received?["mentions"] as? [String], [aliceId])
        let emotes = received?["emotes"] as? [String: [String: Any]]
        XCTAssertEqual(emotes?["zunaDance"]?["id"] as? String, "01ZUNATESTANIMATED0000001")
        XCTAssertEqual(emotes?["zunaDance"]?["animated"] as? Bool, true)
        XCTAssertEqual(zuna.element(A11y.Composer.input).value as? String, "Message alice")
    }

    /// A tap on the chat beside a message puts the keyboard away, as in Telegram.
    func testATapBesideAMessagePutsTheKeyboardAway() throws {
        let alice = try Peer("alice")
        let id = try alice.send(to: "user:\(bobId)", ["text": "Short \(UUID().uuidString.prefix(4))"])
        try openAlice()
        let text = zuna.element(A11y.Chat.text(id))
        XCTAssertTrue(text.waitForExistence(timeout: 20))
        zuna.element(A11y.Composer.input).tap()
        let keyboard = zuna.app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        // Alice's message is on the left, so to the right of it is the chat itself.
        let frame = text.frame
        zuna.app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: frame.maxX + 60, dy: frame.midY)).tap()
        try waitFor("the keyboard to go") { !keyboard.exists }
    }

    /// A phone's emoji panel opens under the message box, where the keyboard goes, and moves the chat up as it does.
    func testTheEmojiPanelTakesTheKeyboardsPlace() throws {
        try XCTSkipIf(zuna.isPad, "for iPhones: an iPad's picker is a sheet")
        let alice = try Peer("alice")
        let id = try alice.send(to: "user:\(bobId)", ["text": "Short \(UUID().uuidString.prefix(4))"])
        try openAlice()
        let text = zuna.element(A11y.Chat.text(id))
        XCTAssertTrue(text.waitForExistence(timeout: 20))
        let input = zuna.element(A11y.Composer.input)
        let panel = zuna.element(A11y.Composer.picker)
        let keyboard = zuna.app.keyboards.firstMatch
        // Where the message box and the newest message are, once they've stopped moving.
        func places() throws -> (input: CGFloat, text: CGFloat) {
            var last = CGRect.null
            var since = Date()
            try waitFor("the message box to stay put", timeout: 10) {
                let frame = input.frame.union(text.frame)
                if frame != last { last = frame; since = Date() }
                return Date().timeIntervalSince(since) > 0.6
            }
            return (input.frame.minY, text.frame.minY)
        }
        let resting = try places()

        // With no keyboard up it comes up as one does: the message box and the chat above it go up together.
        zuna.element(A11y.Composer.emoji).tap()
        XCTAssertTrue(panel.waitForExistence(timeout: 5))
        let open = try places()
        XCTAssertLessThan(open.input, resting.input - 200)
        XCTAssertEqual(open.text - open.input, resting.text - resting.input, accuracy: 1)
        XCTAssertTrue(text.isHittable)
        zuna.screenshot("72-composer-emoji-panel")

        // An emote goes into the message box, in sight above the panel, which stays for the next.
        zuna.element(A11y.Composer.pickerEmote("zunaDance")).tap()
        XCTAssertEqual(input.value as? String, "zunaDance ")
        XCTAssertTrue(panel.exists)

        // The keyboard takes the panel's place, and the panel the keyboard's, with the message box where it was.
        input.tap()
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        try waitFor("the keyboard to take the panel's place") { !panel.exists }
        let typing = try places()
        zuna.element(A11y.Composer.emoji).tap()
        try waitFor("the keyboard to go") { !keyboard.exists }
        XCTAssertTrue(panel.exists)
        XCTAssertEqual(try places().input, typing.input, accuracy: 1)

        // Its search is typed above the keyboard, and finds an emote by a part of its name.
        zuna.element(A11y.Composer.pickerSearch).tap()
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        zuna.element(A11y.Composer.pickerSearch).typeText("dance")
        let found = zuna.element(A11y.Composer.pickerEmote("zunaDance"))
        try waitFor("the emote to be found above the keyboard") { found.isHittable && found.frame.maxY <= keyboard.frame.minY + 1 }
        zuna.screenshot("73-composer-emoji-search")

        // Cancel brings the whole panel back to where the keyboard was.
        zuna.element(A11y.Composer.pickerCancelSearch).tap()
        try waitFor("the keyboard to go") { !keyboard.exists }
        XCTAssertTrue(panel.exists)
        XCTAssertEqual(try places().input, typing.input, accuracy: 1)

        // A tap on the chat puts it away, as it does the keyboard.
        let frame = text.frame
        zuna.app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: frame.maxX + 60, dy: frame.midY)).tap()
        try waitFor("the panel to go") { !panel.exists }
        XCTAssertEqual(try places().input, resting.input, accuracy: 1)
        zuna.screenshot("74-composer-emoji-panel-gone")
    }

    func testRepliesEditsAndDeletes() throws {
        let alice = try Peer("alice")
        let tag = String(UUID().uuidString.prefix(4))
        let question = try alice.send(to: "user:\(bobId)", ["text": "Question \(tag)?"])
        try openAlice()
        XCTAssertTrue(message(question).waitForExistence(timeout: 20))

        // Swiping a message to the left answers it, as in Telegram.
        message(question).swipeLeft()
        XCTAssertTrue(zuna.element(A11y.Composer.context).waitForExistence(timeout: 5))
        type("Answer \(tag)")
        zuna.screenshot("71-composer-reply")
        zuna.element(A11y.Composer.send).tap()
        var answer: [String: Any]?
        try waitFor("alice to receive the reply") {
            answer = try self.aliceMessage(alice, containing: "Answer \(tag)")
            return answer != nil
        }
        XCTAssertEqual((answer?["reply"] as? [String: Any])?["id"] as? String, question)
        let answerId = try XCTUnwrap(answer?["id"] as? String)

        // Edited from the menu: the composer holds the text, and saving updates alice's copy.
        // What was being written meanwhile waits, and comes back after.
        XCTAssertTrue(message(answerId).waitForExistence(timeout: 10))
        type("Draft \(tag)")
        menu(answerId, "Edit")
        XCTAssertEqual(zuna.element(A11y.Composer.input).value as? String, "Answer \(tag)")
        type(" (edited)")
        zuna.element(A11y.Composer.send).tap()
        try waitFor("alice to see the edit") {
            let edited = try self.aliceMessage(alice, containing: "Answer \(tag)")
            return edited?["text"] as? String == "Answer \(tag) (edited)" && edited?["editedAt"] is Int
        }
        XCTAssertEqual(zuna.element(A11y.Composer.input).value as? String, "Draft \(tag)")

        // It asks first, as it can't be undone.
        menu(answerId, "Delete for everyone")
        XCTAssertTrue(zuna.app.staticTexts["Delete this message for everyone?"].waitForExistence(timeout: 5))
        zuna.app.buttons["Delete for everyone"].tap()
        try waitFor("alice to see it deleted") {
            try self.aliceMessages(alice).first { $0["id"] as? String == answerId }?["deletedAt"] is Int
        }
    }

    func testPinsReactsAndSearchesInAChat() throws {
        let alice = try Peer("alice")
        let tag = String(UUID().uuidString.prefix(4))
        let note = try alice.send(to: "user:\(bobId)", ["text": "Remember the pineapple \(tag)"])
        try openAlice()
        XCTAssertTrue(message(note).waitForExistence(timeout: 20))

        menu(note, "Pin")
        try waitFor("alice to see the pin") {
            try self.aliceMessages(alice).first { $0["id"] as? String == note }?["pinnedAt"] is Int
        }

        menu(note, "👍")
        let chip = message(note).descendants(matching: .any)[A11y.Chat.reaction("👍")]
        XCTAssertTrue(chip.waitForExistence(timeout: 10))
        try waitFor("alice to see the reaction") {
            let reactions = try self.aliceMessages(alice).first { $0["id"] as? String == note }?["reactions"] as? [[String: Any]]
            return (reactions?.first?["userIds"] as? [String]) == [self.bobId]
        }
        zuna.screenshot("72-pinned-and-reacted")

        // Search in this chat finds it in the index on the phone, and goes back to the chat at it.
        try detailsAction("search")
        let field = zuna.app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText("pineapple \(tag)")
        let result = zuna.element(A11y.Chat.result(note))
        XCTAssertTrue(result.waitForExistence(timeout: 10))
        result.tap()
        XCTAssertTrue(message(note).waitForExistence(timeout: 10))

        // A pin from the screen of pins, opened from the details as in Telegram, goes back to the chat at it.
        try detailsAction("pins")
        let pinned = zuna.element(A11y.Chat.result(note))
        XCTAssertTrue(pinned.waitForExistence(timeout: 10))
        pinned.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5)).tap()
        XCTAssertTrue(zuna.element(A11y.Composer.input).waitForExistence(timeout: 10))
        XCTAssertTrue(message(note).waitForExistence(timeout: 10))
        XCTAssertFalse(zuna.element(A11y.Details.screen).exists)

        // Unpinned from there.
        try detailsAction("pins")
        XCTAssertTrue(pinned.waitForExistence(timeout: 10))
        let unpin = zuna.app.buttons["Unpin"]
        XCTAssertTrue(unpin.waitForExistence(timeout: 10))
        unpin.tap()
        try waitFor("alice to see it unpinned") {
            try self.aliceMessages(alice).first { $0["id"] as? String == note }?["pinnedAt"] is NSNull
        }
    }

    func testSendsAPictureAndAFile() throws {
        let alice = try Peer("alice")
        try openAlice()
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let tag = String(UUID().uuidString.prefix(4))
        let picture = folder.appendingPathComponent("view-\(tag).png")
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        try UIGraphicsImageRenderer(size: CGSize(width: 300, height: 200), format: format).pngData { context in
            UIColor.systemOrange.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 300, height: 200))
        }.write(to: picture)
        let document = folder.appendingPathComponent("notes-\(tag).txt")
        try Data("Zuna notes \(tag)".utf8).write(to: document)

        try zuna.attachFile(picture)
        try zuna.attachFile(document)
        XCTAssertTrue(zuna.element(A11y.Composer.file("view-\(tag).png")).waitForExistence(timeout: 10))
        XCTAssertTrue(zuna.element(A11y.Composer.file("notes-\(tag).txt")).waitForExistence(timeout: 10))
        type("Two files \(tag)")
        zuna.screenshot("73-composer-files")
        zuna.element(A11y.Composer.send).tap()

        var received: [String: Any]?
        try waitFor("alice to receive the files", timeout: 60) {
            received = try self.aliceMessage(alice, containing: "Two files \(tag)")
            return (received?["attachments"] as? [[String: Any]])?.allSatisfy { ($0["fileId"] as? String)?.isEmpty == false } == true
        }
        let attachments = try XCTUnwrap(received?["attachments"] as? [[String: Any]])
        XCTAssertEqual(attachments.count, 2)
        let image = try XCTUnwrap(attachments.first { $0["name"] as? String == "view-\(tag).png" })
        XCTAssertEqual(image["mime"] as? String, "image/png")
        XCTAssertEqual(image["width"] as? Int, 300)
        XCTAssertEqual(image["height"] as? Int, 200)
        XCTAssertTrue((image["thumb"] as? String)?.hasPrefix("data:image/jpeg;base64,") == true)
        let text = try XCTUnwrap(attachments.first { $0["name"] as? String == "notes-\(tag).txt" })
        XCTAssertEqual(text["mime"] as? String, "text/plain")
        XCTAssertEqual(text["size"] as? Int, "Zuna notes \(tag)".utf8.count)
        XCTAssertTrue(zuna.element(A11y.Chat.attachment("view-\(tag).png")).waitForExistence(timeout: 20))
        zuna.screenshot("74-sent-files")

        // Pinned, it shows its photo beside it in the list of pins.
        let sent = try XCTUnwrap(received?["id"] as? String)
        menu(sent, "Pin")
        try waitFor("alice to see the pin") {
            try self.aliceMessages(alice).first { $0["id"] as? String == sent }?["pinnedAt"] is Int
        }
        try detailsAction("pins")
        XCTAssertTrue(zuna.element(A11y.Chat.result(sent)).waitForExistence(timeout: 10))
        zuna.screenshot("74b-pinned-photo")
    }

    /// The attach menu, laid out as Telegram's: the simulator's photos in a grid, numbered in the
    /// order they're picked, then a caption and Send in place of the tabs.
    func testSendsPhotosPickedInTheAttachMenu() throws {
        let alice = try Peer("alice")
        try openAlice()
        let tag = String(UUID().uuidString.prefix(4))
        zuna.element(A11y.Composer.attach).tap()
        XCTAssertTrue(zuna.element(A11y.Attach.sheet).waitForExistence(timeout: 10))

        zuna.element(A11y.Attach.tab("File")).tap()
        XCTAssertTrue(zuna.element(A11y.Attach.files).waitForExistence(timeout: 5))
        zuna.element(A11y.Attach.tab("Gallery")).tap()

        let first = zuna.element(A11y.Attach.tile(0)), second = zuna.element(A11y.Attach.tile(1))
        XCTAssertTrue(second.waitForExistence(timeout: 10), "No photos in the grid")
        second.tap()
        first.tap()
        XCTAssertEqual(second.value as? String, "Picked, number 1")
        XCTAssertEqual(first.value as? String, "Picked, number 2")
        XCTAssertFalse(zuna.element(A11y.Attach.tab("Gallery")).exists, "The tabs stay with photos picked")
        let caption = zuna.element(A11y.Attach.caption)
        caption.tap()
        caption.typeText("Two photos \(tag)")
        zuna.screenshot("75-attach-menu")
        zuna.element(A11y.Attach.send).tap()
        XCTAssertTrue(zuna.element(A11y.Attach.sheet).waitForNonExistence(timeout: 30))

        var received: [String: Any]?
        try waitFor("alice to receive the photos", timeout: 60) {
            received = try self.aliceMessage(alice, containing: "Two photos \(tag)")
            let attachments = received?["attachments"] as? [[String: Any]] ?? []
            return attachments.count == 2 && attachments.allSatisfy { ($0["fileId"] as? String)?.isEmpty == false }
        }
        let attachments = try XCTUnwrap(received?["attachments"] as? [[String: Any]])
        for attachment in attachments {
            let mime = try XCTUnwrap(attachment["mime"] as? String)
            XCTAssertTrue(mime.hasPrefix("image/") || mime.hasPrefix("video/"), mime)
            XCTAssertNotNil(attachment["width"])
        }
        zuna.screenshot("76-sent-from-attach-menu")
    }

    /// The attach menu's camera, the grid's first tile as in Telegram: what it takes goes in
    /// the grid picked, and out with the caption. Test builds take coloured bars, as the
    /// simulator has no camera.
    func testSendsAPhotoTakenWithTheAttachMenusCamera() throws {
        let alice = try Peer("alice")
        try openAlice()
        let tag = String(UUID().uuidString.prefix(4))
        zuna.element(A11y.Composer.attach).tap()
        let camera = zuna.element(A11y.Attach.camera)
        XCTAssertTrue(camera.waitForExistence(timeout: 10))
        camera.tap()
        let taken = zuna.element(A11y.Attach.taken(0))
        XCTAssertTrue(taken.waitForExistence(timeout: 5))
        XCTAssertEqual(taken.value as? String, "Picked, number 1")
        let caption = zuna.element(A11y.Attach.caption)
        caption.tap()
        caption.typeText("Just taken \(tag)")
        zuna.screenshot("77-taken-in-attach-menu")
        zuna.element(A11y.Attach.send).tap()
        XCTAssertTrue(zuna.element(A11y.Attach.sheet).waitForNonExistence(timeout: 30))

        var received: [String: Any]?
        try waitFor("alice to receive the photo", timeout: 60) {
            received = try self.aliceMessage(alice, containing: "Just taken \(tag)")
            return ((received?["attachments"] as? [[String: Any]])?.first?["fileId"] as? String)?.isEmpty == false
        }
        let photo = try XCTUnwrap((received?["attachments"] as? [[String: Any]])?.first)
        XCTAssertTrue((photo["name"] as? String)?.hasPrefix("Photo ") == true)
        XCTAssertEqual(photo["mime"] as? String, "image/jpeg")
        XCTAssertEqual(photo["width"] as? Int, 1200)
        XCTAssertEqual(photo["height"] as? Int, 900)
    }
}
