import XCTest

/// Voice channels: joined from the list, the call over the app with everyone in
/// it, and what the phone does there told to everyone else; an admin's say over
/// it; the bar at the top while looking elsewhere; and leaving. The desktop peers
/// have no media of their own, so they're in the channel only as far as the
/// server can tell. What crosses between the phone and a real desktop app is
/// checked by `npm run test:ios:voice`.
final class VoiceTests: XCTestCase {
    private let zuna = AppUnderTest()

    override func setUp() {
        continueAfterFailure = false
    }

    private var bobId: String { World.current["bob"].userId }

    private func channelId(_ peer: Peer, _ name: String) throws -> String {
        let channels = try peer.call("getChannels") as? [[String: Any]] ?? []
        return try XCTUnwrap(channels.first { $0["name"] as? String == name }?["id"] as? String, "no \(name)")
    }

    /// Everyone in voice channels on the server, as a peer is told.
    private func members(_ peer: Peer) throws -> [[String: Any]] {
        try peer.call("getVoiceMembers") as? [[String: Any]] ?? []
    }

    private func bobsPhone(_ peer: Peer) throws -> [String: Any]? {
        let device = try phoneDevice()
        return try members(peer).first { $0["deviceId"] as? String == device }
    }

    private func phoneDevice() throws -> String {
        let control = zuna.control!, serverId = zuna.serverId
        return try blocking {
            let me = try await control.call("getSelf", server: serverId) as? [String: Any]
            return me?["deviceId"] as? String ?? ""
        }
    }

    private let here: [String: Any] = ["muted": false, "deafened": false, "camera": false, "screen": false]

    /// What the app says about its call, as the control server's `voiceState`.
    private func voiceState() throws -> [String: Any] {
        let control = zuna.control!
        let text = try blocking { try await control.host("voiceState") as? String ?? "{}" }
        return (try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]) ?? [:]
    }

    /// Where the app says the call's sound plays.
    private func output() throws -> [String: Any] {
        try voiceState()["output"] as? [String: Any] ?? [:]
    }

    func testComesIntoAVoiceChannelAndSaysWhatItsDoing() throws {
        let alice = try Peer("alice")
        let carol = try Peer("carol")
        let lounge = try channelId(alice, "Lounge")
        // Carol is in already, as far as the server can tell.
        try carol.call("setVoiceState", [lounge, here])
        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        let device = try phoneDevice()
        let carolDevice = try XCTUnwrap(try members(alice).first { $0["channelId"] as? String == lounge }?["deviceId"] as? String)

        // A tap comes in, with the call over the app, encrypted.
        zuna.tab("Channels").tap()
        let row = zuna.element(A11y.Channels.row(lounge))
        XCTAssertTrue(row.waitForExistence(timeout: 30))
        row.tap()
        XCTAssertTrue(zuna.element(A11y.Voice.stage).waitForExistence(timeout: 10))
        XCTAssertTrue(zuna.element(A11y.Voice.encrypted).exists)
        XCTAssertTrue(zuna.element(A11y.Voice.person(device)).waitForExistence(timeout: 30))
        XCTAssertTrue(zuna.element(A11y.Voice.person(carolDevice)).exists)
        try waitFor("alice to see bob come in") { try self.bobsPhone(alice)?["channelId"] as? String == lounge }
        XCTAssertEqual(try bobsPhone(alice)?["muted"] as? Bool, false)
        zuna.screenshot("95-voice-call")

        // Muting, and deafening, is told to everyone.
        zuna.element(A11y.Voice.mute).tap()
        try waitFor("alice to see bob muted") { try self.bobsPhone(alice)?["muted"] as? Bool == true }
        zuna.element(A11y.Voice.mute).tap()
        try waitFor("alice to see bob talking again") { try self.bobsPhone(alice)?["muted"] as? Bool == false }
        zuna.element(A11y.Voice.deafen).tap()
        try waitFor("alice to see bob deafened") { try self.bobsPhone(alice)?["deafened"] as? Bool == true }
        // Unmuting while deafened undoes both.
        zuna.element(A11y.Voice.mute).tap()
        try waitFor("alice to see bob hearing again") {
            let phone = try self.bobsPhone(alice)
            return phone?["deafened"] as? Bool == false && phone?["muted"] as? Bool == false
        }

        // An admin mutes him for everyone, which only an admin can undo.
        try alice.call("voiceMute", [lounge, bobId, true])
        XCTAssertTrue(zuna.toast(startingWith: "An admin muted you").waitForExistence(timeout: 10))
        try waitFor("the microphone to be held") { !self.zuna.element(A11y.Voice.mute).isEnabled }
        try alice.call("voiceMute", [lounge, bobId, false])
        XCTAssertTrue(zuna.toast(startingWith: "An admin unmuted you").waitForExistence(timeout: 10))
        try waitFor("the microphone to be back") { self.zuna.element(A11y.Voice.mute).isEnabled }

        // A voice channel plays on the loudspeaker, which a tap moves to the ear and back.
        let output = zuna.element(A11y.Voice.output)
        XCTAssertEqual(output.label, "Turn off speaker")
        XCTAssertEqual(try self.output()["speaker"] as? Bool, true)
        output.tap()
        try waitFor("the sound at the ear") { try self.output()["speaker"] as? Bool == false }
        XCTAssertEqual(output.label, "Turn on speaker")
        XCTAssertEqual(try self.output()["livekitSpeaker"] as? Bool, false)
        output.tap()
        try waitFor("the sound on the loudspeaker again") { try self.output()["speaker"] as? Bool == true }

        // A call that's only heard leaves the screen to dim and lock as Auto-Lock says.
        XCTAssertEqual(try voiceState()["awake"] as? Bool, false)

        // The camera, which everyone is told about, and which shows on his own tile, keeping the screen on.
        zuna.element(A11y.Voice.camera).tap()
        try waitFor("alice to see bob's camera") { try self.bobsPhone(alice)?["camera"] as? Bool == true }
        try waitFor("his picture on his tile") { self.zuna.element(A11y.Voice.person(device)).label.contains("camera on") }
        try waitFor("the screen to stay on") { try self.voiceState()["awake"] as? Bool == true }
        XCTAssertTrue(zuna.element(A11y.Voice.flip).exists)
        // All of it on the screen, the camera's switch too, which once pushed the controls past both edges.
        for id in [A11y.Voice.mute, A11y.Voice.leave, A11y.Voice.flip, A11y.Voice.person(device), A11y.Voice.person(carolDevice)] {
            XCTAssertTrue(zuna.app.frame.contains(zuna.element(id).frame), "\(id) goes past the screen's edge")
        }
        zuna.screenshot("96-voice-camera")
        // Down in the bar the camera still goes out to the others, so the screen stays on.
        zuna.element(A11y.Voice.minimize).tap()
        XCTAssertTrue(zuna.element(A11y.Voice.bar).waitForExistence(timeout: 5))
        try waitFor("the stage to go down") { !self.zuna.element(A11y.Voice.stage).exists }
        XCTAssertEqual(try voiceState()["awake"] as? Bool, true)
        try zuna.tapSettled(A11y.Voice.bar)
        XCTAssertTrue(zuna.element(A11y.Voice.stage).waitForExistence(timeout: 5))
        zuna.element(A11y.Voice.camera).tap()
        try waitFor("alice to see it off") { try self.bobsPhone(alice)?["camera"] as? Bool == false }
        try waitFor("the screen to dim again") { try self.voiceState()["awake"] as? Bool == false }

        // His screen, which everyone is told about too, and which he sees on his own stage.
        let share = zuna.element(A11y.Voice.shareScreen)
        XCTAssertTrue(zuna.app.frame.contains(share.frame), "sharing the screen goes past the screen's edge")
        share.tap()
        try waitFor("alice to see bob's screen") { try self.bobsPhone(alice)?["screen"] as? Bool == true }
        let ownScreen = zuna.app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Your screen")).firstMatch
        XCTAssertTrue(ownScreen.waitForExistence(timeout: 10))
        XCTAssertEqual(share.label, "Stop sharing")
        try waitFor("the screen to stay on while it's shown") { try self.voiceState()["awake"] as? Bool == true }
        zuna.screenshot("96b-voice-screen")
        // Full screen it turns sideways with the phone, and the stage is upright again once it's closed.
        zuna.app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "voice.fullScreen.")).firstMatch.tap()
        let viewer = zuna.element(A11y.Voice.viewer)
        XCTAssertTrue(viewer.waitForExistence(timeout: 5))
        XCUIDevice.shared.orientation = .landscapeLeft
        defer { XCUIDevice.shared.orientation = .portrait }
        try waitFor("the screen to turn sideways") { self.zuna.app.frame.width > self.zuna.app.frame.height }
        zuna.element(A11y.Voice.closeViewer).tap()
        try waitFor("the stage upright again") { !viewer.exists && self.zuna.app.frame.height > self.zuna.app.frame.width }
        XCUIDevice.shared.orientation = .portrait
        share.tap()
        try waitFor("alice to see it stopped") { try self.bobsPhone(alice)?["screen"] as? Bool == false }
        try waitFor("his screen off his stage") { !ownScreen.exists }

        // Once the server lets nobody share, he's told why, and nothing goes out.
        let rules: [String: Any] = ["on": false, "sound": true, "admins_exempt": false, "max_per_channel": 0, "max_per_server": 0, "max_height": 0, "max_fps": 0, "max_kbps": 0]
        try alice.call("updateServerSettings", [["screen_share": rules]])
        share.tap()
        XCTAssertTrue(zuna.toast(startingWith: "Screen sharing is off on this server").waitForExistence(timeout: 10))
        XCTAssertEqual(try bobsPhone(alice)?["screen"] as? Bool, false)
        try alice.call("updateServerSettings", [["screen_share": rules.merging(["on": true]) { $1 }]])

        // Someone else, from a long press: how loud they are, and muting them here alone.
        zuna.element(A11y.Voice.person(carolDevice)).press(forDuration: 1.0)
        XCTAssertTrue(zuna.element(A11y.Voice.memberSheet).waitForExistence(timeout: 5))
        XCTAssertTrue(zuna.element(A11y.Voice.volume).exists)
        zuna.element(A11y.Voice.muteForMe).switches.firstMatch.tap()
        zuna.screenshot("97-voice-member")
        zuna.app.buttons["Done"].tap()
        try waitFor("carol muted here") { self.zuna.element(A11y.Voice.person(carolDevice)).label.contains("muted for you") }

        // Down into the bar, to look elsewhere, and back.
        zuna.element(A11y.Voice.minimize).tap()
        let bar = zuna.element(A11y.Voice.bar)
        XCTAssertTrue(bar.waitForExistence(timeout: 5))
        XCTAssertTrue(bar.label.contains("Lounge"))
        XCTAssertEqual(try voiceState()["awake"] as? Bool, false)
        zuna.screenshot("98-voice-bar")
        bar.tap()
        XCTAssertTrue(zuna.element(A11y.Voice.stage).waitForExistence(timeout: 5))

        // The channel's chat, with the call still in the bar.
        zuna.element(A11y.Voice.chat).tap()
        XCTAssertTrue(zuna.element(A11y.Chat.title).waitForExistence(timeout: 10))
        XCTAssertTrue(zuna.element(A11y.Chat.title).label.contains("Lounge"))
        XCTAssertTrue(bar.waitForExistence(timeout: 5))
        bar.tap()

        // Leaving tells everyone.
        XCTAssertTrue(zuna.element(A11y.Voice.leave).waitForExistence(timeout: 5))
        zuna.element(A11y.Voice.leave).tap()
        try waitFor("alice to see bob leave") { try self.bobsPhone(alice) == nil }
        XCTAssertFalse(zuna.element(A11y.Voice.bar).exists)
        XCTAssertFalse(zuna.element(A11y.Channels.occupant(device)).exists)
        try carol.call("setVoiceState", [NSNull(), NSNull()])
    }

    func testOpensSomeonesSheetFromTheirRowUnderAVoiceChannel() throws {
        let alice = try Peer("alice")
        let carol = try Peer("carol")
        let lounge = try channelId(alice, "Lounge")
        let (aliceId, carolId) = (World.current["alice"].userId, World.current["carol"].userId)
        // Carol is in, and so is another of Alice's devices, as far as the server can tell.
        try carol.call("setVoiceState", [lounge, here])
        try alice.call("setVoiceState", [lounge, here])
        defer {
            _ = try? carol.call("setVoiceState", [NSNull(), NSNull()])
            _ = try? alice.call("setVoiceState", [NSNull(), NSNull()])
        }
        try zuna.launch()
        try zuna.signIn(as: "alice")
        try zuna.waitForChats()
        let inLounge = try members(alice).filter { $0["channelId"] as? String == lounge }
        let carolDevice = try XCTUnwrap(inLounge.first { $0["userId"] as? String == carolId }?["deviceId"] as? String)
        let aliceElsewhere = try XCTUnwrap(inLounge.first { $0["userId"] as? String == aliceId }?["deviceId"] as? String)
        let carols = { try self.members(alice).first { $0["deviceId"] as? String == carolDevice } }
        zuna.tab("Channels").tap()
        let carolRow = zuna.element(A11y.Channels.occupant(carolDevice))
        XCTAssertTrue(carolRow.waitForExistence(timeout: 30))
        let sheet = zuna.element(A11y.Voice.memberSheet)
        let disconnect = zuna.element(A11y.Voice.disconnect)
        // The sheet opens halfway, which leaves Disconnect below, where a list draws nothing.
        let disconnectShown = {
            for _ in 0..<4 where !(disconnect.exists && disconnect.isHittable) { sheet.swipeUp(velocity: .slow) }
            return disconnect
        }

        // Her own row, for another of her devices, opens nothing.
        zuna.element(A11y.Channels.occupant(aliceElsewhere)).tap()
        XCTAssertFalse(sheet.waitForExistence(timeout: 2))

        // Carol's, from outside the channel: how loud she is, muting her here alone, and what an admin may.
        carolRow.tap()
        XCTAssertTrue(sheet.waitForExistence(timeout: 5))
        XCTAssertTrue(zuna.element(A11y.Voice.volume).exists)
        XCTAssertTrue(zuna.element(A11y.Voice.muteForEveryone).exists)
        zuna.element(A11y.Voice.muteForMe).switches.firstMatch.tap()
        zuna.screenshot("97b-voice-occupant")
        XCTAssertTrue(disconnectShown().exists)
        zuna.app.buttons["Done"].tap()
        try waitFor("carol marked muted here") { carolRow.label.contains("muted for you") }

        // Muted for everyone, and let talk again.
        carolRow.tap()
        XCTAssertTrue(sheet.waitForExistence(timeout: 5))
        zuna.element(A11y.Voice.muteForEveryone).tap()
        try waitFor("carol muted for everyone") { try carols()?["serverMuted"] as? Bool == true }
        try waitFor("the sheet to close") { !sheet.exists }
        carolRow.tap()
        XCTAssertTrue(sheet.waitForExistence(timeout: 5))
        XCTAssertEqual(zuna.element(A11y.Voice.muteForEveryone).label, "Let them talk")
        zuna.element(A11y.Voice.muteForEveryone).tap()
        try waitFor("carol talking again") { try carols()?["serverMuted"] as? Bool == false }
        try waitFor("the sheet to close") { !sheet.exists }

        // Disconnected, off the list.
        carolRow.tap()
        XCTAssertTrue(sheet.waitForExistence(timeout: 5))
        disconnectShown().tap()
        try waitFor("carol out of the channel") { try carols() == nil }
        try waitFor("her row gone") { !carolRow.exists }

        // Once this phone is the one there, a long press on her own row has what the call's buttons do.
        zuna.element(A11y.Channels.row(lounge)).tap()
        let question = zuna.app.alerts["Join on this device?"]
        XCTAssertTrue(question.waitForExistence(timeout: 10))
        question.buttons["Join here"].tap()
        XCTAssertTrue(zuna.element(A11y.Voice.stage).waitForExistence(timeout: 10))
        let phone = try phoneDevice()
        let phones = { try self.members(alice).first { $0["deviceId"] as? String == phone } }
        try waitFor("alice's phone in the channel", timeout: 30) { try phones() != nil }
        zuna.element(A11y.Voice.minimize).tap()
        let ownRow = zuna.element(A11y.Channels.occupant(phone))
        XCTAssertTrue(ownRow.waitForExistence(timeout: 10))
        ownRow.press(forDuration: 1.0)
        let deafen = zuna.app.buttons["Deafen"]
        XCTAssertTrue(deafen.waitForExistence(timeout: 5))
        zuna.screenshot("97c-voice-own-row")
        deafen.tap()
        try waitFor("alice's phone deafened") { try phones()?["deafened"] as? Bool == true }
        zuna.element(A11y.Voice.barLeave).tap()
        try waitFor("alice's phone out") { try phones() == nil }
    }

    func testHoldsAVoiceChannelToWhatBobsRoleMayThere() throws {
        let alice = try Peer("alice")
        let tag = UUID().uuidString.prefix(4)
        let made = { (name: String, refused: [String]) throws -> String in
            try XCTUnwrap(try alice.call("createChannel", [["type": "voice", "name": "\(name) \(tag)", "permissions": ["member": ["allowed": [], "refused": refused]]]]) as? String)
        }
        // One Member may not come into, and one Member comes into to listen, without a microphone or a camera.
        let closed = try made("Backstage", ["voice.join"])
        defer { _ = try? alice.call("deleteChannel", [closed]) }
        let quiet = try made("Listening", ["voice.speak", "voice.camera"])
        defer { _ = try? alice.call("deleteChannel", [quiet]) }
        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        let control = zuna.control!, serverId = zuna.serverId
        try waitFor("the phone to come into both channels' groups", timeout: 30) {
            let data = try blocking { try JSONSerialization.data(withJSONObject: try await control.call("getChannels", server: serverId)) }
            let channels = try JSONSerialization.jsonObject(with: data) as? [[String: Any]] ?? []
            return [closed, quiet].allSatisfy { id in
                (channels.first { $0["id"] as? String == id }?["conversation"] as? [String: Any])?["ready"] as? Bool == true
            }
        }

        // Kept out of one, with his role's word for it.
        zuna.tab("Channels").tap()
        let closedRow = zuna.element(A11y.Channels.row(closed))
        XCTAssertTrue(closedRow.waitForExistence(timeout: 30))
        closedRow.tap()
        XCTAssertTrue(zuna.toast(startingWith: "Your role doesn't let you join this voice channel.").waitForExistence(timeout: 10))
        XCTAssertFalse(zuna.element(A11y.Voice.stage).exists)
        XCTAssertNil(try bobsPhone(alice))

        // In the other, the microphone and the camera are his role's to hold.
        zuna.element(A11y.Channels.row(quiet)).tap()
        XCTAssertTrue(zuna.element(A11y.Voice.stage).waitForExistence(timeout: 10))
        try waitFor("alice to see bob come in", timeout: 30) { try self.bobsPhone(alice)?["channelId"] as? String == quiet }
        let mute = zuna.element(A11y.Voice.mute)
        try waitFor("the microphone held by his role") { !mute.isEnabled && mute.label == "Your role doesn't let you speak here." }
        let camera = zuna.element(A11y.Voice.camera)
        XCTAssertFalse(camera.isEnabled)
        XCTAssertEqual(camera.label, "Your role doesn't let you use the camera here.")
        zuna.screenshot("95c-voice-role-holds")
        zuna.element(A11y.Voice.leave).tap()
        try waitFor("alice to see bob go") { try self.bobsPhone(alice) == nil }
    }

    func testPlaysASoundFromTheSoundboardToEveryoneInTheChannel() throws {
        let alice = try Peer("alice")
        let carol = try Peer("carol")
        let lounge = try channelId(alice, "Lounge")
        // Carol is in already, and hears whatever's played there.
        try carol.call("setVoiceState", [lounge, here])
        defer { _ = try? carol.call("setVoiceState", [NSNull(), NSNull()]) }
        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        let device = try phoneDevice()
        zuna.tab("Channels").tap()
        let row = zuna.element(A11y.Channels.row(lounge))
        XCTAssertTrue(row.waitForExistence(timeout: 30))
        row.tap()
        XCTAssertTrue(zuna.element(A11y.Voice.person(device)).waitForExistence(timeout: 30))
        try waitFor("alice to see bob come in") { try self.bobsPhone(alice)?["channelId"] as? String == lounge }
        let heard = try WorldControl.soundsHeard("carol").count

        // The server's sounds, from the call's controls.
        let button = zuna.element(A11y.Voice.soundboardButton)
        XCTAssertTrue(zuna.app.frame.contains(button.frame), "the soundboard goes past the screen's edge")
        button.tap()
        XCTAssertTrue(zuna.element(A11y.Voice.soundboard).waitForExistence(timeout: 5))
        let horn = zuna.element(A11y.Voice.sound("Airhorn"))
        XCTAssertTrue(horn.waitForExistence(timeout: 15))
        zuna.screenshot("99-voice-soundboard")
        horn.tap()
        zuna.app.buttons["Done"].tap()

        // Carol's app is told bob played it, and his tile here says he's playing a sound.
        try waitFor("carol to hear bob's sound") { try WorldControl.soundsHeard("carol").count > heard }
        XCTAssertEqual(try WorldControl.soundsHeard("carol").last?["userId"], bobId)
        try waitFor("bob's tile to say he's playing a sound") { self.zuna.element(A11y.Voice.person(device)).label.contains("playing a sound") }
        zuna.screenshot("99b-voice-sound-playing")

        // Muted, the soundboard says why, and nothing can be played.
        zuna.element(A11y.Voice.mute).tap()
        try waitFor("alice to see bob muted") { try self.bobsPhone(alice)?["muted"] as? Bool == true }
        button.tap()
        XCTAssertTrue(zuna.element(A11y.Voice.soundRefusal).waitForExistence(timeout: 5))
        XCTAssertFalse(zuna.element(A11y.Voice.sound("Airhorn")).isEnabled)
        zuna.app.buttons["Done"].tap()
        zuna.element(A11y.Voice.mute).tap()

        zuna.element(A11y.Voice.leave).tap()
        try waitFor("alice to see bob leave") { try self.bobsPhone(alice) == nil }
    }

    func testWatchesAVideoTogetherWithEveryoneInTheChannel() throws {
        let carol = try Peer("carol")
        let lounge = try channelId(carol, "Lounge")
        try carol.call("setVoiceState", [lounge, here])
        defer { _ = try? carol.call("setVoiceState", [NSNull(), NSNull()]) }
        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        let device = try phoneDevice()
        zuna.tab("Channels").tap()
        let row = zuna.element(A11y.Channels.row(lounge))
        XCTAssertTrue(row.waitForExistence(timeout: 30))
        row.tap()
        XCTAssertTrue(zuna.element(A11y.Voice.person(device)).waitForExistence(timeout: 30))
        try waitFor("carol to see bob come in") { try self.bobsPhone(carol)?["channelId"] as? String == lounge }

        // Carol puts a video on, and until bob presses Watch his phone shows it and contacts nobody.
        try carol.call("watchStart", [lounge, "https://youtu.be/aqz-KE-bpKQ?t=30"])
        let watchHere = zuna.element(A11y.Voice.watchHere)
        XCTAssertTrue(watchHere.waitForExistence(timeout: 20))
        XCTAssertFalse(zuna.element(A11y.Voice.watchPlayer).exists)
        zuna.screenshot("99c-watch-cover")
        // The first time asks what Google learns.
        watchHere.tap()
        let agree = zuna.element(A11y.Voice.watchAgree)
        XCTAssertTrue(agree.waitForExistence(timeout: 5))
        XCTAssertTrue(zuna.app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Google sees this device's IP address")).firstMatch.exists)
        agree.tap()

        // His player plays it where carol's room is.
        XCTAssertTrue(zuna.element(A11y.Voice.watchPlayer).waitForExistence(timeout: 10))
        let player = zuna.app.webViews.firstMatch
        XCTAssertTrue(player.staticTexts["playing"].waitForExistence(timeout: 20), "the player didn't play")
        zuna.screenshot("99d-watch-playing")

        // Carol pauses it, and it pauses here.
        try carol.call("watchControl", [lounge, ["playing": false]])
        XCTAssertTrue(player.staticTexts["paused"].waitForExistence(timeout: 10), "a pause in the room didn't pause the phone's player")

        // Bob plays it from the player itself, and it plays for carol.
        player.buttons["Play"].tap()
        try waitFor("carol to see bob play it") { (try carol.call("getWatch", [lounge]) as? [String: Any])?["playing"] as? Bool == true }
        XCTAssertEqual((try carol.call("getWatch", [lounge]) as? [String: Any])?["changedBy"] as? String, bobId)

        // Stopped for everyone, it's gone here too.
        try carol.call("watchStop", [lounge])
        XCTAssertTrue(zuna.element(A11y.Voice.watchStage).waitForNonExistence(timeout: 10))

        zuna.element(A11y.Voice.leave).tap()
        try waitFor("carol to see bob leave") { try self.bobsPhone(carol) == nil }
    }

    func testSharesAtTheMostChosenInSettings() throws {
        let alice = try Peer("alice")
        let lounge = try channelId(alice, "Lounge")
        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()

        // At most 2 Mbps, where it would send up to 20 left to itself.
        zuna.tab("Settings").tap()
        XCTAssertTrue(zuna.element(A11y.Settings.screen).waitForExistence(timeout: 10))
        let voiceSettings = zuna.scrolledTo(A11y.Settings.voice)
        XCTAssertTrue(voiceSettings.waitForExistence(timeout: 10))
        voiceSettings.tap()
        let bitrate = zuna.element(A11y.Settings.screenBitrate)
        XCTAssertTrue(bitrate.waitForExistence(timeout: 5))
        XCTAssertTrue(zuna.app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Zuna uses less bandwidth when the picture")).firstMatch.exists)
        bitrate.tap()
        let choice = zuna.app.buttons["2 Mbps"]
        XCTAssertTrue(choice.waitForExistence(timeout: 5))
        choice.tap()
        zuna.screenshot("99-voice-share-settings")

        zuna.tab("Channels").tap()
        let row = zuna.element(A11y.Channels.row(lounge))
        XCTAssertTrue(row.waitForExistence(timeout: 30))
        row.tap()
        try waitFor("alice to see bob come in", timeout: 30) { try self.bobsPhone(alice) != nil }
        let share = zuna.element(A11y.Voice.shareScreen)
        XCTAssertTrue(share.waitForExistence(timeout: 10))
        share.tap()
        try waitFor("alice to see bob's screen") { try self.bobsPhone(alice)?["screen"] as? Bool == true }
        XCTAssertEqual(try voiceState()["screenKbps"] as? Int, 2000)
        zuna.element(A11y.Voice.leave).tap()
        try waitFor("alice to see bob leave") { try self.bobsPhone(alice) == nil }
    }

    func testShowsWhatGoesOutInStreamStats() throws {
        let alice = try Peer("alice")
        let lounge = try channelId(alice, "Lounge")
        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        zuna.tab("Channels").tap()
        let row = zuna.element(A11y.Channels.row(lounge))
        XCTAssertTrue(row.waitForExistence(timeout: 30))
        row.tap()
        try waitFor("alice to see bob come in", timeout: 30) { try self.bobsPhone(alice) != nil }

        // The camera and the screen, before the stats cover the controls.
        zuna.element(A11y.Voice.camera).tap()
        try waitFor("alice to see bob's camera") { try self.bobsPhone(alice)?["camera"] as? Bool == true }
        zuna.element(A11y.Voice.shareScreen).tap()
        try waitFor("alice to see bob's screen") { try self.bobsPhone(alice)?["screen"] as? Bool == true }

        // From the connection's bars, over the call, each stream's frames counted. The peers here watch nothing, so
        // the media server soon has the phone stop sending them: what reaches a desktop is in `npm run test:ios:voice`.
        zuna.element(A11y.Voice.stats).tap()
        let sheet = zuna.element(A11y.Voice.statsSheet)
        XCTAssertTrue(sheet.waitForExistence(timeout: 5))
        let headline = { (title: String) in
            self.zuna.app.descendants(matching: .any).matching(identifier: A11y.Voice.statsHeadline).matching(NSPredicate(format: "label BEGINSWITH %@", "\(title):")).firstMatch
        }
        let text = { (start: String) in self.zuna.app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch }
        let capturing = { () -> Double in
            let element = text("Capturing, ")
            guard element.exists else { return 0 }
            return Double(element.label.dropFirst("Capturing, ".count).split(separator: " ").first ?? "") ?? 0
        }
        // The list only has what's on screen, so what's further down is scrolled to.
        let reveal = { (element: XCUIElement) in
            for _ in 0..<12 where !(element.exists && element.isHittable) { sheet.swipeUp() }
        }
        XCTAssertTrue(headline("Your camera").waitForExistence(timeout: 10))
        try waitFor("frames from the camera", timeout: 15) { capturing() > 0 }
        zuna.screenshot("99b-voice-stats")
        // The screen's against the frame rate it was asked for.
        reveal(headline("Your screen"))
        XCTAssertTrue(headline("Your screen").label.contains("fps sent (target: "), headline("Your screen").label)

        // Further down, how the screen goes out, the connection, and the microphone.
        for (start, what) in [("Encoded by, Moving bars", "how the screen goes out"), ("Media server", "the media server"), ("Encryption, End-to-end, key", "the room's key"), ("Your microphone", "the microphone")] {
            let element = text(start)
            reveal(element)
            XCTAssertTrue(element.exists, "no \(what) in the stats")
        }
        zuna.screenshot("99c-voice-stats-connection")
        // What's copied is what `voice-run.ts` reads, through the same text.
        zuna.app.buttons["Copy all"].tap()

        zuna.app.buttons["Done"].tap()
        try waitFor("the stats to close") { !sheet.exists }
        zuna.element(A11y.Voice.leave).tap()
        try waitFor("alice to see bob leave") { try self.bobsPhone(alice) == nil }
    }

    /// What the system has of the call (`SystemCall.report`).
    private func systemCall() throws -> [String: Any] {
        try voiceState()["systemCall"] as? [String: Any] ?? [:]
    }

    /// The simulator's CallKit takes a call and ends it at once, having no audio to give it, so this checks
    /// that a call handed to it goes on all the same. The lock screen and its buttons need a device.
    func testHandsTheCallToTheSystemAndGoesOnWithoutIt() throws {
        let alice = try Peer("alice")
        let lounge = try channelId(alice, "Lounge")
        try zuna.launch(systemCall: true)
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        zuna.tab("Channels").tap()
        let row = zuna.element(A11y.Channels.row(lounge))
        XCTAssertTrue(row.waitForExistence(timeout: 30))
        row.tap()
        try waitFor("alice to see bob come in", timeout: 30) { try self.bobsPhone(alice) != nil }
        XCTAssertEqual(try systemCall()["handed"] as? Bool, true, "the system didn't take the call")

        // Still in once the system has let go of it, and muting still reaches everyone.
        try waitFor("the system to let go of the call") { try self.systemCall()["current"] as? Bool == false }
        zuna.element(A11y.Voice.mute).tap()
        try waitFor("alice to see bob muted") { try self.bobsPhone(alice)?["muted"] as? Bool == true }
        XCTAssertTrue(zuna.element(A11y.Voice.stage).exists)

        zuna.element(A11y.Voice.leave).tap()
        try waitFor("alice to see bob leave") { try self.bobsPhone(alice) == nil }
    }

    func testIsTakenOutByAnAdminOrAnotherDevice() throws {
        let alice = try Peer("alice")
        let bobLaptop = try Peer("bobLaptop")
        let lounge = try channelId(alice, "Lounge")
        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        zuna.tab("Channels").tap()
        let row = zuna.element(A11y.Channels.row(lounge))
        XCTAssertTrue(row.waitForExistence(timeout: 30))

        // An admin disconnects him.
        row.tap()
        try waitFor("alice to see bob come in", timeout: 30) { try self.bobsPhone(alice) != nil }
        try alice.call("voiceDisconnect", [lounge, bobId])
        XCTAssertTrue(zuna.toast(startingWith: "An admin removed you from").waitForExistence(timeout: 10))
        try waitFor("the call to close") { !self.zuna.element(A11y.Voice.stage).exists && !self.zuna.element(A11y.Voice.bar).exists }

        // Coming in on his laptop ends it on the phone, as only one device can be in.
        row.tap()
        try waitFor("alice to see bob come in again", timeout: 30) { try self.bobsPhone(alice) != nil }
        try bobLaptop.call("setVoiceState", [lounge, here])
        XCTAssertTrue(zuna.toast(startingWith: "You joined this voice channel on another device").waitForExistence(timeout: 10))
        try waitFor("the call to close") { !self.zuna.element(A11y.Voice.stage).exists && !self.zuna.element(A11y.Voice.bar).exists }

        // And coming in on the phone would end it on the laptop, which is asked first.
        let laptop = try XCTUnwrap(try members(alice).first { $0["userId"] as? String == bobId }?["deviceId"] as? String)
        XCTAssertTrue(zuna.element(A11y.Channels.occupant(laptop)).waitForExistence(timeout: 10))
        row.tap()
        let question = zuna.app.alerts["Join on this device?"]
        XCTAssertTrue(question.waitForExistence(timeout: 10))
        XCTAssertTrue(question.staticTexts["You're in this voice channel on another device. Joining here disconnects that device."].exists)
        zuna.screenshot("96-voice-elsewhere")
        question.buttons["Cancel"].tap()
        XCTAssertFalse(zuna.element(A11y.Voice.stage).waitForExistence(timeout: 3))
        XCTAssertNil(try bobsPhone(alice))
        XCTAssertTrue(try members(alice).contains { $0["deviceId"] as? String == laptop })

        row.tap()
        XCTAssertTrue(question.waitForExistence(timeout: 10))
        question.buttons["Join here"].tap()
        XCTAssertTrue(zuna.element(A11y.Voice.stage).waitForExistence(timeout: 10))
        try waitFor("alice to see bob on his phone alone", timeout: 30) {
            try self.bobsPhone(alice) != nil && !self.members(alice).contains { $0["deviceId"] as? String == laptop }
        }
        zuna.element(A11y.Voice.leave).tap()
        try waitFor("alice to see bob leave") { try self.bobsPhone(alice) == nil }
        try bobLaptop.call("setVoiceState", [NSNull(), NSNull()])
    }
}
