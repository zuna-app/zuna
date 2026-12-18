import XCTest

/// Notifications, end to end on the simulator: the app registers with the
/// orchestrator's stand-in for zuna-push, the server pushes sealed IDs through
/// it, and it hands them to the simulator as APNs would. `simctl push` skips
/// the notification extension, so the text shown is the push's own; the
/// extension's decryption is checked by the cross-client tests (tests/e2e),
/// with the same code and without JIT, as on a phone.
final class NotificationTests: XCTestCase {
    private let zuna = AppUnderTest()
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    private var bob: String { World.current["bob"].userId }

    override func setUp() {
        continueAfterFailure = false
    }

    /// Signs in as bob with notifications allowed and registered.
    private func start() throws {
        let before = try WorldControl.relayCounts().registrations
        try zuna.launch(notifications: true)
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        // Asked once the chats show, as Telegram does; later tests find it answered.
        // "Allow" is the second button, whatever the system's language.
        let question = springboard.alerts.firstMatch
        if question.waitForExistence(timeout: 5) {
            zuna.screenshotScreen("100-notification-question")
            question.buttons.element(boundBy: 1).tap()
        }
        try waitFor("the app to register with the relay", timeout: 20) { try WorldControl.relayCounts().registrations > before }
        // The server hears about it right after the relay.
        RunLoop.current.run(until: Date().addingTimeInterval(1.5))
    }

    private func leaveTheApp() throws {
        XCUIDevice.shared.press(.home)
        try waitFor("the app to leave the screen") { self.zuna.app.state != .runningForeground }
        // While bob uses the phone, nothing is pushed to it; his laptop hears when he stops,
        // and after that, the phone was used more recently, so nothing waits.
        let laptop = try Peer("bobLaptop")
        try waitFor("the server to hear bob left the phone") { try laptop.call("isActiveElsewhere") as? Bool == false }
    }

    private var banner: XCUIElement {
        springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "New message")).firstMatch
    }

    func testAPushThroughTheRelayOpensTheChat() throws {
        try start()
        try leaveTheApp()
        try Peer("alice").send(to: "user:\(bob)", ["text": "Are you coming tonight?"])
        XCTAssertTrue(banner.waitForExistence(timeout: 20))
        zuna.screenshotScreen("101-notification")

        banner.tap()
        let title = zuna.element(A11y.Chat.title)
        XCTAssertTrue(title.waitForExistence(timeout: 15))
        XCTAssertTrue(title.label.contains("alice"), title.label)
        // What it was about is in the chat, fetched ahead of catching up on everything else.
        let message = zuna.app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH 'chat.text.' AND label BEGINSWITH %@", "Are you coming tonight?")).firstMatch
        XCTAssertTrue(message.waitForExistence(timeout: 5))
        zuna.screenshot("102-opened-from-notification")
    }

    func testRepliesFromTheNotification() throws {
        try start()
        try leaveTheApp()
        let alice = try Peer("alice")
        try alice.send(to: "user:\(bob)", ["text": "Lunch tomorrow?"])
        XCTAssertTrue(banner.waitForExistence(timeout: 20))

        banner.press(forDuration: 1.2)
        let reply = springboard.buttons["Reply"]
        XCTAssertTrue(reply.waitForExistence(timeout: 5))
        XCTAssertTrue(springboard.buttons["Mark as read"].exists)
        zuna.screenshotScreen("103-notification-actions")
        reply.tap()
        springboard.typeText("Sure, at noon")
        springboard.buttons["Send"].tap()
        // The app does it in the background, and the desktop gets it.
        try waitFor("alice to get the reply", timeout: 30) { try alice.texts(with: self.bob).contains("Sure, at noon") }
    }

    func testShowsMessagesWhileTheAppIsOpenWithTheSendersPicture() throws {
        try start()
        let alice = try Peer("alice")
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let face = UIGraphicsImageRenderer(size: CGSize(width: 256, height: 256), format: format).pngData { context in
            UIColor(red: 0.85, green: 0.45, blue: 0.3, alpha: 1).setFill()
            context.fill(CGRect(x: 0, y: 0, width: 256, height: 256))
            UIColor.white.setFill()
            context.cgContext.fillEllipse(in: CGRect(x: 78, y: 48, width: 100, height: 100))
            context.cgContext.fillEllipse(in: CGRect(x: 38, y: 160, width: 180, height: 140))
        }
        try alice.setPicture(face)
        defer { try? alice.setPicture(nil) }
        let control = zuna.control!, serverId = zuna.serverId, aliceId = World.current["alice"].userId
        try waitFor("bob's phone to see alice's picture") {
            try blocking {
                let users = try await control.call("getUsers", server: serverId) as? [[String: Any]] ?? []
                return users.first { $0["id"] as? String == aliceId }?["avatar"] is [String: Any]
            }
        }

        // While the app is open, it shows a new message itself, as the extension would:
        // the sender's name and picture, and the message.
        let text = "Here's my new picture"
        try alice.send(to: "user:\(bob)", ["text": text])
        let banner = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
        XCTAssertTrue(banner.waitForExistence(timeout: 15))
        XCTAssertTrue(banner.label.contains("alice"), banner.label)
        zuna.screenshotScreen("105-notification-with-picture")

        // A group: its name, the sender's picture, and the message without the name in front.
        let conversations = try alice.call("getConversations") as? [[String: Any]] ?? []
        let weekend = try XCTUnwrap(conversations.first { $0["title"] as? String == "Weekend" }?["groupId"] as? String)
        let plans = "Bring the board games"
        try alice.send(to: "group:\(weekend)", ["text": plans])
        let groupBanner = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", plans)).firstMatch
        XCTAssertTrue(groupBanner.waitForExistence(timeout: 15))
        XCTAssertTrue(groupBanner.label.contains("Weekend"), groupBanner.label)
        XCTAssertFalse(groupBanner.label.contains("alice: \(plans)"), groupBanner.label)
        zuna.screenshotScreen("106-group-notification")
    }

    /// iOS puts its app icon where a notification has no picture, or one it can't read,
    /// so someone without a picture gets the chat list's initials, and a WebP, as the web
    /// app makes them, is drawn again first.
    func testShowsInitialsOrAWebPPictureInPlaceOfTheAppsIcon() throws {
        try start()
        let text = "No picture here"
        try Peer("carol").send(to: "user:\(bob)", ["text": text])
        let banner = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
        XCTAssertTrue(banner.waitForExistence(timeout: 15))
        // Once it has slid in.
        RunLoop.current.run(until: Date().addingTimeInterval(1))
        zuna.screenshotScreen("115-notification-with-initials")

        // 64 pixels of a face, as lossless WebP.
        let webp = Data(base64Encoded: "UklGRnwAAABXRUJQVlA4TG8AAAAvP8APAA/wvP+n/D/5f/7jAW5i23aqTS6fBKQ8aQ9pSHkSKHM8F/ixj+j/BGz/2EUra6wEC1YJMIuH/l4N3W/w0N8LMMsGq5GwmVljuWi9P8Hw0IuDKBW0kgACsG5bkHnbvPTbVkt3x0m8U0n7gwAA")!
        let alice = try Peer("alice")
        _ = try alice.call("updateProfile", [[:], ["$blob": ["bytes": webp.base64EncodedString(), "type": "image/webp"]]])
        defer { try? alice.setPicture(nil) }
        let control = zuna.control!, serverId = zuna.serverId, aliceId = World.current["alice"].userId
        try waitFor("bob's phone to see alice's picture") {
            try blocking {
                let users = try await control.call("getUsers", server: serverId) as? [[String: Any]] ?? []
                return users.first { $0["id"] as? String == aliceId }?["avatar"] is [String: Any]
            }
        }
        let webpText = "Here's a WebP"
        try alice.send(to: "user:\(bob)", ["text": webpText])
        let webpBanner = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", webpText)).firstMatch
        XCTAssertTrue(webpBanner.waitForExistence(timeout: 15))
        RunLoop.current.run(until: Date().addingTimeInterval(1))
        zuna.screenshotScreen("116-notification-with-a-webp")
    }

    func testThePhoneWaitsWhileTheDesktopIsInUse() throws {
        try start()
        try leaveTheApp()
        let alice = try Peer("alice"), laptop = try Peer("bobLaptop"), aliceId = World.current["alice"].userId
        let conversations = try alice.call("getConversations") as? [[String: Any]] ?? []
        let weekend = try XCTUnwrap(conversations.first { $0["title"] as? String == "Weekend" }?["groupId"] as? String)

        // Bob at his laptop: as in Telegram, the phone is pushed 30 s later, only what he didn't read there.
        _ = try laptop.callClient("setActive", [true])
        RunLoop.current.run(until: Date().addingTimeInterval(1))
        // Reading may send the phone a push to clear what it showed earlier.
        func alerts() throws -> Int {
            let counts = try WorldControl.relayCounts()
            return counts.pushes - counts.clearing
        }
        let before = try alerts()
        let sent = Date()
        try alice.send(to: "user:\(bob)", ["text": "Are you at your desk?"])
        try alice.send(to: "group:\(weekend)", ["text": "Who's driving?"])
        try waitFor("the laptop to get them") { try laptop.texts(with: aliceId).contains("Are you at your desk?") }
        let chat = try XCTUnwrap(try laptop.conversation("user:\(aliceId)"))
        let groupId = try XCTUnwrap(chat["groupId"] as? String)
        let seq = try XCTUnwrap((chat["lastMessage"] as? [String: Any])?["seq"] as? Int)
        _ = try laptop.call("markRead", [groupId, seq])
        RunLoop.current.run(until: Date().addingTimeInterval(2))
        XCTAssertEqual(try alerts(), before)

        try waitFor("the group's push", timeout: 45) { try alerts() > before }
        XCTAssertGreaterThan(Date().timeIntervalSince(sent), 29)
        XCTAssertTrue(banner.waitForExistence(timeout: 20))
        RunLoop.current.run(until: Date().addingTimeInterval(2))
        XCTAssertEqual(try alerts(), before + 1)
        _ = try laptop.callClient("setActive", [false])
    }

    func testClearsWhatWasReadOrDeletedElsewhere() throws {
        try start()
        try zuna.clearNotifications()
        try leaveTheApp()
        let alice = try Peer("alice"), laptop = try Peer("bobLaptop"), aliceId = World.current["alice"].userId
        let before = try WorldControl.relayCounts()
        let first = try alice.send(to: "user:\(bob)", ["text": "Take one"])
        try alice.send(to: "user:\(bob)", ["text": "Take two"])
        try waitFor("both pushes") { try WorldControl.relayCounts().pushes >= before.pushes + 2 }
        XCTAssertTrue(banner.waitForExistence(timeout: 20))
        XCTAssertTrue(openNotificationCenter().waitForExistence(timeout: 5))
        zuna.screenshotScreen("107-notification-center")
        XCUIDevice.shared.press(.home)

        // Alice deletes one, and bob reads the chat on his laptop: each sends the phone a push that clears it.
        let groupId = try XCTUnwrap(try alice.conversation("user:\(bob)")?["groupId"] as? String)
        _ = try alice.call("deleteMessage", [groupId, first])
        try waitFor("the laptop to have the rest") { try laptop.texts(with: aliceId).contains("Take two") }
        let chat = try XCTUnwrap(try laptop.conversation("user:\(aliceId)"))
        let seq = try XCTUnwrap((chat["lastMessage"] as? [String: Any])?["seq"] as? Int)
        _ = try laptop.call("markRead", [groupId, seq])
        try waitFor("two clearing pushes to the phone", timeout: 15) { try WorldControl.relayCounts().clearing >= before.clearing + 2 }

        // simctl skips the notification extension that clears them, so the phone
        // clears them once the app catches up, with the same code the push runs.
        zuna.app.activate()
        try waitFor("the notifications to go", timeout: 20) { try self.zuna.deliveredNotifications() == 0 }
    }

    /// Telegram's pushes, for an account linked on the phone: a chat read on another device takes its notifications
    /// up to the message it was read to, and a message deleted its own. `simctl push` skips the extension, so iOS
    /// shows them by itself, from the sentences the app carries, and the clearing is handed to the app's own code
    /// for it, which the extension runs. The last are encrypted, as Telegram sends every push to the app, with the
    /// key of TDLib's own test of its decryption: a message shown as it came, as before the phone is first unlocked,
    /// laid out as Telegram's own app reads one, with no kind; a chat read, from that test; and one read as an
    /// iPhone is told, which takes the message away once its push is opened.
    /// The app stays open, where they show too with no Telegram linked, so it answers throughout.
    func testClearsWhatTelegramSaysWasReadOrDeleted() throws {
        try start()
        try zuna.clearNotifications()
        func message(_ custom: [String: Any], _ args: [String]) throws {
            try WorldControl.push(["aps": ["alert": ["loc-key": "MESSAGE_TEXT", "loc-args": args]], "custom": custom])
        }
        try message(["from_id": "4242", "msg_id": "7"], ["Anna", "See you at 8?"])
        try message(["from_id": "4242", "msg_id": "8"], ["Anna", "Or 9"])
        try message(["channel_id": "99", "msg_id": "3"], ["Weekend trip", "Tickets are out"])
        try message(["channel_id": "1176895497", "msg_id": "1359"], ["Lunch club", "Soup today"])
        // As Telegram pushes an iPhone: the kind and its words beside `aps`, and the alert worded by its server.
        try WorldControl.push([
            "aps": ["alert": ["title": "Ola", "body": "Hi!"], "category": "r"],
            "loc-key": "MESSAGE_TEXT", "loc-args": ["Ola", "Hi!"], "from_id": "77", "msg_id": "5",
        ])
        let key = "uBa5yu01a-nJJeqsR3yeqMs6fJLYXjecYzFcvS6jIwS3nefBIr95LWrTm-IbRBNDLrkISz1Sv0KYpDzhU8WFRk1D0V_"
            + "qyO7XsbDPyrYxRBpGxofJUINSjb1uCxoSdoh1_F0UXEA2fWWKKVxL0DKUQssZfbVj3AbRglsWpH-jDK1oc6eBydRiS3i4j-"
            + "H0yJkEMoKRgaF9NaYI4u26oIQ-Ez46kTVU-R7e3acdofOJKm7HIKan_5ZMg82Dvec2M6vc_"
            + "I54Vs28iBx8IbBO1y5z9WSScgW3JCvFFKP2MXIu7Jow5-cpUx6jXdzwRUb9RDApwAFKi45zpv8eb3uPCDAmIQ"
        func encrypted(_ sealed: String) -> [String: Any] {
            ["aps": ["alert": "You have a new message", "mutable-content": 1], "p": sealed]
        }
        // {"aps":{"alert":{"body":"Lunch at 1?","title":"Anna"},"category":"r"},"from_id":"5151","msg_id":"12","silent":"0"}
        try WorldControl.push(encrypted(
            "JDgCsLElDignUzVr5Z7sXiZ8o7lzDAParOXYcpJ261WR_UCwP9FODva1zFQC892GpHQzSSbDaKYkqTVSckpchYKkUK3abUI_MLeUA7XtAHQe8yHnXr446Ixw7TDWHNT7oK1ZjyFg"
                + "6sncAs2TMaJ2GKhx3qtotM0_lmII27GUNkldWHDdlMlLjqjADmBc4W3BNca_mTAYx2F2xz_59Dh0ODJoru4KFxwf"
        ))
        try waitFor("the six notifications") { try self.zuna.deliveredNotifications() == 6 }

        func service(_ key: String, _ custom: [String: Any]) throws -> Int {
            try zuna.telegramPush(["aps": ["content-available": 1], "loc_key": key, "custom": custom])
        }
        // Read up to the first: the second came after it and stays, as do the other chats'.
        XCTAssertEqual(try service("READ_HISTORY", ["from_id": "4242", "max_id": "7"]), 1)
        XCTAssertEqual(try zuna.deliveredNotifications(), 5)
        XCTAssertEqual(try service("MESSAGE_DELETED", ["channel_id": "99", "messages": "3"]), 1)
        XCTAssertEqual(try service("READ_HISTORY", ["from_id": "4242", "max_id": "8"]), 1)
        XCTAssertEqual(try zuna.deliveredNotifications(), 3)
        XCTAssertEqual(try zuna.telegramPush(["aps": ["content-available": 1], "loc-key": "READ_HISTORY", "from_id": "77", "max_id": "5"]), 1)
        XCTAssertEqual(try zuna.deliveredNotifications(), 2)
        // No kind, the chat and how far it was read, under an alert that names nothing.
        let read = encrypted(
            "JDgCsLElDiiYo-FEbgvOVi1dPWOVfgw0AXv0McsX1aXKMd-7OT6Yc_OKZEDGd2lgHtZHLJYrTntDOyNF5irQBVxQAKBTAzHOLfHKpaAwhigyosPwJbZrUWlQZhxxJ3PU3f0"
                + "ME10_LMOJE7LlUAZcgZmCZ_euBcOecJTDqFJHDfc7jA9ckpY26bQOgOPHBxyD1Ek5WPpZKNyA85nc45xqOtDjqNZVaKSzJoeHqpP2rjGod7c9bLltgyCCFwcASwIx77AcVUv5RuY"
        )
        XCTAssertEqual(try zuna.telegramPush(read), 0, "no key here opens it")
        XCTAssertEqual(try zuna.telegramPush(read, key: key), 1)
        XCTAssertEqual(try zuna.deliveredNotifications(), 1)
        // {"from_id":"5151","loc-args":[],"loc-key":"READ_HISTORY","max_id":"12"}: the message iOS showed as it came goes.
        let readHere = encrypted(
            "JDgCsLElDigZ-BwgCzG9J9Zsljwn2hMjL-8KFCH9iOW3jiKNn_sEBbrM8dwVu0N1YstJjzBA7y2qOmpj9ONjADRTpimNRB9D2q9kQoQpc8Baor6GPeuMXB7cgT7wOgAj-eqT"
                + "BFxwVT_5ClCdGrS_YEyCXOqQ_T7a"
        )
        XCTAssertEqual(try zuna.telegramPush(readHere, key: key), 1)
        XCTAssertEqual(try zuna.deliveredNotifications(), 0)
    }

    /// Where CallKit is left out, as in test builds, a call rings a phone that isn't open with a notification,
    /// declined from there, and which goes once the call is over.
    func testACallRingsAPhoneThatIsntOpen() throws {
        try start()
        try zuna.clearNotifications()
        try leaveTheApp()
        let alice = try Peer("alice")
        let dm = try XCTUnwrap(try alice.call("prepareCall", ["user:\(bob)"]) as? String)
        try alice.call("setVoiceState", [dm, ["muted": false, "deafened": false, "camera": false, "screen": false], true])
        let ringing = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Incoming call")).firstMatch
        XCTAssertTrue(ringing.waitForExistence(timeout: 20))
        zuna.screenshotScreen("108-call-notification")

        ringing.press(forDuration: 1.2)
        let decline = springboard.buttons["Decline"]
        XCTAssertTrue(decline.waitForExistence(timeout: 5))
        XCTAssertTrue(springboard.buttons["Answer"].exists)
        zuna.screenshotScreen("109-call-notification-actions")
        decline.tap()
        let declined = { try (alice.call("getCalls") as? [[String: Any]] ?? []).first { $0["groupId"] as? String == dm }?["declined"] as? [String] ?? [] }
        try waitFor("alice to hear bob declined", timeout: 30) { try declined().contains(self.bob) }

        // Rung again, and over before he answers: its notification goes once the app has caught up.
        try alice.call("ringCall", [dm])
        try waitFor("the phone to be rung again") { try WorldControl.relayCounts().pushes > 0 && !(try declined().contains(self.bob)) }
        XCTAssertTrue(ringing.waitForExistence(timeout: 20))
        try alice.call("setVoiceState", [NSNull(), NSNull()])
        zuna.app.activate()
        try waitFor("the call's notification to go", timeout: 20) { try self.zuna.deliveredNotifications() == 0 }
    }

    /// Pulls down the notification center and finds Zuna's notification in it.
    private func openNotificationCenter() -> XCUIElement {
        let top = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.0))
        top.press(forDuration: 0.1, thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.7)))
        return springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "New message")).firstMatch
    }

    func testTurningNotificationsOffStopsPushes() throws {
        try start()
        zuna.tab("Settings").tap()
        XCTAssertTrue(zuna.element(A11y.Settings.screen).waitForExistence(timeout: 10))
        zuna.scrolledTo(A11y.Settings.notifications).tap()
        let toggle = zuna.app.switches[A11y.Settings.notificationsToggle]
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        zuna.screenshot("104-notification-settings")
        zuna.toggle(A11y.Settings.notificationsToggle)
        try waitFor("notifications to be off") { toggle.value as? String == "0" }
        RunLoop.current.run(until: Date().addingTimeInterval(1.5))

        // Away from the app, which would otherwise be pushed to.
        try leaveTheApp()
        let pushes = try WorldControl.relayCounts().pushes
        let alice = try Peer("alice"), laptop = try Peer("bobLaptop")
        try alice.send(to: "user:\(bob)", ["text": "Quiet now?"])
        try waitFor("the server to have it") { try laptop.texts(with: World.current["alice"].userId).contains("Quiet now?") }
        RunLoop.current.run(until: Date().addingTimeInterval(2))
        XCTAssertEqual(try WorldControl.relayCounts().pushes, pushes)

        // On again, for the other tests.
        zuna.app.activate()
        XCTAssertTrue(toggle.waitForExistence(timeout: 10))
        zuna.toggle(A11y.Settings.notificationsToggle)
        try waitFor("notifications to be on") { toggle.value as? String == "1" }
    }
}
