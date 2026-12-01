import AVFoundation
import ImageIO
import UIKit
import UniformTypeIdentifiers
import XCTest

/// Reading a chat: messages from a desktop client with markup, emotes, replies,
/// pictures and reactions; read receipts both ways; history and jumps.
final class ChatReadingTests: XCTestCase {
    private let zuna = AppUnderTest()

    override func setUp() {
        continueAfterFailure = false
    }

    private var bobId: String { World.current["bob"].userId }
    private var aliceKey: String { "user:\(World.current["alice"].userId)" }

    private func openChat(_ key: String) {
        let row = zuna.element(A11y.ChatList.row(key))
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.tap()
        XCTAssertTrue(zuna.element(A11y.Chat.screen).waitForExistence(timeout: 10))
    }

    private func message(_ id: String) -> XCUIElement {
        zuna.element(A11y.Chat.message(id))
    }

    private func text(_ id: String) -> XCUIElement {
        zuna.element(A11y.Chat.text(id))
    }

    /// Back on the phone after a conversation on the laptop, the chat that was left open
    /// shows the newest message as soon as the core has it, not after each one slides in.
    func testCatchingUpShowsTheNewestMessageAtOnce() throws {
        let aliceId = World.current["alice"].userId
        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        openChat(aliceKey)
        XCUIDevice.shared.press(.home)
        try waitFor("the app to leave the screen") { self.zuna.app.state != .runningForeground }
        // Long enough for the core to be put away.
        RunLoop.current.run(until: Date().addingTimeInterval(4))

        let alice = try Peer("alice"), laptop = try Peer("bobLaptop")
        var last = ""
        for index in 1...20 {
            _ = try alice.send(to: "user:\(bobId)", ["text": "Alice's \(index)"])
            last = try laptop.send(to: "user:\(aliceId)", ["text": "Bob's \(index)"])
        }
        var groupId = "", seq = 0
        try waitFor("the laptop's last message to be sent") {
            guard let chat = try laptop.conversation("user:\(aliceId)"), let id = chat["groupId"] as? String,
                  let newest = (chat["lastMessage"] as? [String: Any])?["seq"] as? Int else { return false }
            (groupId, seq) = (id, newest)
            return true
        }
        _ = try laptop.call("markRead", [groupId, seq])

        zuna.app.activate()
        let started = Date()
        var coreHasIt: TimeInterval?, drawn: TimeInterval?
        while Date().timeIntervalSince(started) < 20, coreHasIt == nil || drawn == nil {
            let now = Date().timeIntervalSince(started)
            if coreHasIt == nil, try zuna.texts(with: aliceId).contains("Bob's 20") { coreHasIt = now }
            if drawn == nil, message(last).exists { drawn = now }
            RunLoop.current.run(until: Date().addingTimeInterval(0.02))
        }
        let core = try XCTUnwrap(coreHasIt), screen = try XCTUnwrap(drawn)
        // One by one, each sliding in, it took 1.9 s more in the simulator, and longer on a phone.
        XCTAssertLessThan(screen - core, 1, "the core had it after \(core) s, the screen after \(screen) s")
        XCTAssertTrue(message(last).isHittable)
        zuna.screenshot("69-caught-up")
    }

    func testShowsMarkupEmotesRepliesAndMarksAsRead() throws {
        let alice = try Peer("alice")
        let tag = UUID().uuidString.prefix(4)
        let welcome = try alice.send(to: "user:\(bobId)", ["text": "Hi Bob \(tag)"])
        let styled = try alice.send(to: "user:\(bobId)", ["text": "**Bold**, *italic*, ~~gone~~, `code` and https://example.com"])
        let emotes = try alice.sendWithEmotes(to: "user:\(bobId)", "zunaDance zunaRing hi @bob", mentions: [bobId])
        let jumbo = try alice.sendWithEmotes(to: "user:\(bobId)", "zunaHappy")
        let code = try alice.send(to: "user:\(bobId)", ["text": "```ts\nconst answer: number = 42;\n```"])
        let reply = try alice.send(to: "user:\(bobId)", ["text": "And a ||secret||", "replyTo": welcome])

        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        openChat(aliceKey)

        // The chat opens at the first unread message, which other tests may have left above these.
        let toBottom = zuna.element(A11y.Chat.toBottom)
        try waitFor("the newest message", timeout: 20) {
            if self.message(reply).exists { return true }
            if toBottom.exists { toBottom.tap() }
            return false
        }
        XCTAssertTrue(text(styled).label.hasPrefix("Bold, italic, gone, code and https://example.com"), text(styled).label)
        XCTAssertTrue(text(emotes).label.contains("hi @bob"), text(emotes).label)
        XCTAssertTrue(message(jumbo).exists)
        XCTAssertTrue(message(code).staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "const answer")).firstMatch.exists)
        let quote = message(reply).buttons[A11y.Chat.reply]
        XCTAssertTrue(quote.label.contains("Hi Bob \(tag)"), "the reply quotes the original: \(quote.label)")
        zuna.screenshot("60-chat-markup-emotes")

        // A tap on an emote shows its card.
        text(emotes).coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.5)).tap()
        let card = zuna.element(A11y.Chat.emoteCard)
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        XCTAssertTrue(card.label.contains("zunaDance"), card.label)
        zuna.screenshot("67-emote-card")
        // A tap above the card closes it.
        zuna.app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)).tap()
        try waitFor("the card to close") { !card.exists }

        // A tap on the quote shows the original.
        quote.tap()
        XCTAssertTrue(message(welcome).waitForExistence(timeout: 5))

        // Bob is at the newest message, so the desktop sees it read.
        try waitFor("alice to see bob's read receipt") {
            let readBy = try alice.conversation("user:\(self.bobId)")?["readBy"] as? [String: Int]
            return (readBy?[self.bobId] ?? 0) > 0
        }
    }

    /// Copies of an animated emote that came at different times play on one clock, as a browser
    /// plays them, so each shows the frame the others do.
    func testCopiesOfAnAnimatedEmoteMoveTogether() throws {
        let alice = try Peer("alice")
        let first = try alice.sendWithEmotes(to: "user:\(bobId)", "zunaDance")

        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        openChat(aliceKey)
        let toBottom = zuna.element(A11y.Chat.toBottom)
        try waitFor("the first copy", timeout: 20) {
            if self.text(first).exists { return true }
            if toBottom.exists { toBottom.tap() }
            return false
        }
        // The second starts part of the way through the first's loop of three 120 ms frames.
        RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        let second = try alice.sendWithEmotes(to: "user:\(bobId)", "zunaDance")
        XCTAssertTrue(text(second).waitForExistence(timeout: 10))
        RunLoop.current.run(until: Date().addingTimeInterval(1.5))
        try assertInStep(first, second)
        zuna.screenshot("136-emotes-in-step")

        // Back from the background, they still move, and together.
        XCUIDevice.shared.press(.home)
        try waitFor("the app to leave the screen") { self.zuna.app.state != .runningForeground }
        RunLoop.current.run(until: Date().addingTimeInterval(2))
        zuna.app.activate()
        XCTAssertTrue(text(second).waitForExistence(timeout: 10))
        RunLoop.current.run(until: Date().addingTimeInterval(1))
        try assertInStep(first, second)
    }

    /// Screenshots of two messages that start with the test emote show it on one frame in
    /// each, and on more than one frame over all of them.
    private func assertInStep(_ first: String, _ second: String) throws {
        let firstFrame = text(first).frame, secondFrame = text(second).frame
        var shown = Set<Int>()
        for sample in 0..<12 {
            let screen = XCUIScreen.main.screenshot()
            let one = try frameShown(in: screen, firstFrame), other = try frameShown(in: screen, secondFrame)
            XCTAssertEqual(one, other, "sample \(sample): the copies show frames \(one) and \(other)")
            shown.insert(one)
        }
        XCTAssertGreaterThan(shown.count, 1, "the emote didn't move")
    }

    /// Which of the test emote's frames, red, green or blue, shows at the start of a message's
    /// text: the channel its colourful pixels lean to.
    private func frameShown(in screen: XCUIScreenshot, _ text: CGRect) throws -> Int {
        let image = try XCTUnwrap(screen.image.cgImage)
        let scale = CGFloat(image.width) / zuna.app.frame.width
        let square = CGRect(x: text.minX, y: text.minY, width: min(text.width, text.height), height: text.height)
        let crop = try XCTUnwrap(image.cropping(to: CGRect(
            x: square.minX * scale, y: square.minY * scale, width: square.width * scale, height: square.height * scale
        ).integral))
        var bytes = [UInt8](repeating: 0, count: crop.width * crop.height * 4)
        let drawn = bytes.withUnsafeMutableBytes { buffer in
            guard let context = CGContext(
                data: buffer.baseAddress, width: crop.width, height: crop.height, bitsPerComponent: 8,
                bytesPerRow: crop.width * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return false }
            context.draw(crop, in: CGRect(x: 0, y: 0, width: crop.width, height: crop.height))
            return true
        }
        XCTAssertTrue(drawn)
        var sums = [0, 0, 0], colourful = 0
        for pixel in stride(from: 0, to: bytes.count, by: 4) {
            let rgb = [Int(bytes[pixel]), Int(bytes[pixel + 1]), Int(bytes[pixel + 2])]
            guard rgb.max()! - rgb.min()! > 60 else { continue }
            colourful += 1
            for channel in 0..<3 { sums[channel] += rgb[channel] }
        }
        XCTAssertGreaterThan(colourful, 100, "no emote at \(text)")
        return sums.indices.max { sums[$0] < sums[$1] }!
    }

    func testOwnMessagesShowSentAndThenRead() throws {
        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        // Nothing in it says "Sent" or "Read", as the chat list's row reads it out with its ticks.
        let text = "Ticks for \(UUID().uuidString.prefix(4))"
        try zuna.send(to: aliceKey, text)
        let row = zuna.element(A11y.ChatList.row(aliceKey))
        try waitFor("the sent tick in the chat list") { row.label.contains(text) && row.label.contains("Sent") }
        openChat(aliceKey)

        let mine = zuna.app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label CONTAINS %@", A11y.Chat.text(""), text)).firstMatch
        XCTAssertTrue(mine.waitForExistence(timeout: 20))
        let id = String(mine.identifier.dropFirst(A11y.Chat.text("").count))
        let meta = zuna.element(A11y.Chat.meta(id))
        try waitFor("the sent tick") { meta.label.contains("Sent") }

        // Alice reads it on the desktop: two ticks.
        let alice = try Peer("alice")
        let conversation = try XCTUnwrap(try alice.conversation("user:\(bobId)"))
        let groupId = try XCTUnwrap(conversation["groupId"] as? String)
        let last = try XCTUnwrap((conversation["lastMessage"] as? [String: Any])?["seq"] as? Int)
        try alice.call("markRead", [groupId, last])
        try waitFor("the read ticks") { meta.label.contains("Read") }
        zuna.screenshot("61-chat-read-ticks")
        zuna.app.navigationBars.buttons.element(boundBy: 0).tap()
        try waitFor("the read ticks in the chat list") { row.label.contains("Read") }
        zuna.screenshot("61b-chat-list-read-ticks")
    }

    func testOpensAPictureFromTheDesktop() throws {
        let alice = try Peer("alice")
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 240, height: 160))
        let png = renderer.pngData { context in
            UIColor.systemTeal.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 240, height: 160))
            UIColor.white.setFill()
            context.fill(CGRect(x: 80, y: 40, width: 80, height: 80))
        }
        let name = "square-\(UUID().uuidString.prefix(4)).png"
        try alice.sendImage(to: "user:\(bobId)", png: png, name: name, width: 240, height: 160, text: "")

        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        // Bob has verified alice, so the viewer gives her name the badge the chat's title has.
        let control = zuna.control!, serverId = zuna.serverId, aliceId = World.current["alice"].userId
        try blocking {
            let check = try await control.call("safetyCheck", server: serverId, [aliceId]) as? [String: Any]
            _ = try await control.call("markVerified", server: serverId, [aliceId, check?["covers"] as? String ?? ""])
        }
        // It reaches bob's other devices, so the tests after this one would find her verified.
        addTeardownBlock { _ = try await control.call("clearVerification", server: serverId, [aliceId]) }
        openChat(aliceKey)
        let tile = zuna.element(A11y.Chat.attachment(name))
        XCTAssertTrue(tile.waitForExistence(timeout: 30))
        zuna.screenshot("62-chat-picture")

        // It opens decrypted on the whole screen, and a drag down closes it, as in Telegram.
        try waitFor("the picture to load") { tile.value as? String == "Loaded" }
        zuna.element(A11y.Composer.input).tap()
        XCTAssertTrue(zuna.app.keyboards.firstMatch.waitForExistence(timeout: 5))
        tile.tap()
        let viewer = zuna.element(A11y.Chat.photoViewer)
        XCTAssertTrue(viewer.waitForExistence(timeout: 10))
        XCTAssertTrue(zuna.app.buttons["Share"].exists)
        // Between Close and Share, as in Telegram: who sent it, and when.
        let title = zuna.element(A11y.Chat.photoViewerTitle)
        XCTAssertTrue(title.exists)
        XCTAssertTrue(title.label.hasPrefix("alice, Verified, Today at "), title.label)
        zuna.screenshot("63-picture-preview")
        let start = viewer.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
        start.press(forDuration: 0.05, thenDragTo: viewer.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9)))
        try waitFor("the viewer to close") { !viewer.exists }
        // The keyboard the chat had comes back, sliding up as after Close.
        XCTAssertTrue(zuna.app.keyboards.firstMatch.waitForExistence(timeout: 5))
    }

    /// A GIF plays, in the chat and in the viewer, as it does in a browser.
    func testPlaysAGIFFromTheDesktop() throws {
        let alice = try Peer("alice")
        let size = CGSize(width: 200, height: 150)
        let gif = NSMutableData()
        let destination = try XCTUnwrap(CGImageDestinationCreateWithData(gif, UTType.gif.identifier as CFString, 2, nil))
        CGImageDestinationSetProperties(destination, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFLoopCount: 0]] as CFDictionary)
        for color in [UIColor.red, UIColor.blue] {
            let frame = UIGraphicsImageRenderer(size: size, format: .init(for: .init(displayScale: 1))).image { context in
                color.setFill()
                context.fill(CGRect(origin: .zero, size: size))
            }
            CGImageDestinationAddImage(destination, try XCTUnwrap(frame.cgImage), [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFDelayTime: 0.3]] as CFDictionary)
        }
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        let name = "moving-\(UUID().uuidString.prefix(4)).gif"
        try alice.sendImage(to: "user:\(bobId)", png: gif as Data, name: name, width: 200, height: 150, mime: "image/gif")

        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        openChat(aliceKey)
        let tile = zuna.element(A11y.Chat.attachment(name))
        XCTAssertTrue(tile.waitForExistence(timeout: 30))
        try waitFor("the GIF to load") { tile.value as? String == "Loaded" }
        try playsInALoop(tile, "the chat")

        tile.tap()
        let viewer = zuna.element(A11y.Chat.photoViewer)
        XCTAssertTrue(viewer.waitForExistence(timeout: 10))
        let picture = viewer.images[name]
        XCTAssertTrue(picture.waitForExistence(timeout: 10))
        try playsInALoop(picture, "the viewer")
    }

    /// Red, then blue, then red again in the middle of the element, as the GIF's two frames go round.
    private func playsInALoop(_ element: XCUIElement, _ place: String) throws {
        for color in ["red", "blue", "red"] {
            try waitFor("the GIF's \(color) frame in \(place)", timeout: 5) { middle(element) == color }
        }
    }

    /// Whether the middle of an element on screen is plainly red or blue.
    private func middle(_ element: XCUIElement) -> String? {
        guard let image = element.screenshot().image.cgImage else { return nil }
        var pixel = [UInt8](repeating: 0, count: 4)
        let drawn = pixel.withUnsafeMutableBytes { bytes -> Bool in
            guard let context = CGContext(data: bytes.baseAddress, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                                          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            context.interpolationQuality = .none
            context.draw(image, in: CGRect(x: -CGFloat(image.width / 2), y: -CGFloat(image.height / 2), width: CGFloat(image.width), height: CGFloat(image.height)))
            return true
        }
        guard drawn else { return nil }
        let (red, blue) = (Int(pixel[0]), Int(pixel[2]))
        return red > blue + 100 ? "red" : blue > red + 100 ? "blue" : nil
    }

    /// The viewer goes between the chat's pictures with a swipe, as Telegram's does, the older
    /// on the left, and its title says which of how many.
    func testSwipesBetweenAChatsPictures() throws {
        let alice = try Peer("alice")
        let tag = UUID().uuidString.prefix(4)
        var names: [String] = []
        for (index, color) in [UIColor.systemRed, .systemGreen, .systemBlue].enumerated() {
            let png = UIGraphicsImageRenderer(size: CGSize(width: 200, height: 150)).pngData { context in
                color.setFill()
                context.fill(CGRect(x: 0, y: 0, width: 200, height: 150))
            }
            let name = "swipe-\(tag)-\(index + 1).png"
            try alice.sendImage(to: "user:\(bobId)", png: png, name: name, width: 200, height: 150, text: "")
            names.append(name)
        }
        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        openChat(aliceKey)
        let newest = zuna.element(A11y.Chat.attachment(names[2]))
        try toNewest(until: newest)
        try waitFor("the picture to load") { newest.value as? String == "Loaded" }
        newest.tap()
        let viewer = zuna.element(A11y.Chat.photoViewer)
        XCTAssertTrue(viewer.waitForExistence(timeout: 10))
        let title = zuna.element(A11y.Chat.photoViewerTitle)
        let place = { () -> (Int, Int)? in
            let parts = title.label.split(separator: ",").last?.split(separator: " ") ?? []
            guard parts.count == 3, parts[1] == "of", let at = Int(parts[0]), let of = Int(parts[2]) else { return nil }
            return (at, of)
        }
        let (at, count) = try XCTUnwrap(place(), title.label)
        XCTAssertEqual(at, count, title.label)
        XCTAssertTrue(zuna.app.images[names[2]].exists)

        // A swipe to the right shows the one before, and another the one before that.
        viewer.swipeRight()
        try waitFor("the picture before it") { self.zuna.app.images[names[1]].exists && place()?.0 == count - 1 }
        viewer.swipeRight()
        try waitFor("the first of the three") { self.zuna.app.images[names[0]].exists && place()?.0 == count - 2 }
        zuna.screenshot("63c-swiped")
        // And to the left, back again.
        viewer.swipeLeft()
        try waitFor("the second again") { place()?.0 == count - 1 }
        zuna.app.buttons["Close"].tap()
        try waitFor("the viewer to close") { !viewer.exists }
    }

    /// A phone's screenshot fills the viewer, with the status bar over a shade at its top, as in
    /// Telegram. A tap hides both with the buttons, and then nothing lies over the picture's top,
    /// nor the blur iOS 26 puts at a scroll view's edges.
    func testShowsAPhoneScreenshotWithNothingOverItsTop() throws {
        let alice = try Peer("alice")
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let size = CGSize(width: 1179, height: 2556)
        let png = UIGraphicsImageRenderer(size: size, format: format).pngData { context in
            UIColor.white.setFill()
            context.fill(CGRect(origin: .zero, size: size))
            UIColor.red.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 1179, height: 300))
            for row in 0..<36 {
                (row % 2 == 0 ? UIColor.systemBlue : UIColor.systemOrange).setFill()
                context.fill(CGRect(x: 60, y: 360 + row * 60, width: 1059, height: 30))
            }
        }
        let name = "screenshot-\(UUID().uuidString.prefix(4)).png"
        try alice.sendImage(to: "user:\(bobId)", png: png, name: name, width: 1179, height: 2556, text: "")

        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        openChat(aliceKey)
        let tile = zuna.element(A11y.Chat.attachment(name))
        XCTAssertTrue(tile.waitForExistence(timeout: 30))
        try waitFor("the picture to load") { tile.value as? String == "Loaded" }
        tile.tap()
        let viewer = zuna.element(A11y.Chat.photoViewer)
        XCTAssertTrue(viewer.waitForExistence(timeout: 10))

        try waitFor("the status bar over a shade") { let top = self.topBand(); return top.statusBar && top.shaded }
        zuna.screenshot("63b-screenshot-preview")
        viewer.tap()
        try waitFor("the top of the picture to show as it is") { let top = self.topBand(); return top.clean && !top.statusBar }
        let close = zuna.app.buttons["Close"]
        XCTAssertFalse(close.exists && close.isHittable)
        zuna.screenshot("63c-screenshot-alone")
        viewer.tap()
        try waitFor("the status bar and the shade to come back") { let top = self.topBand(); return top.statusBar && top.shaded }
        close.tap()
        try waitFor("the viewer to close") { !viewer.exists }
    }

    /// A short answer's time sits at its bubble's edge, on its last line, as in Telegram, though
    /// its quote makes the bubble wider than its text, rather than straight after the text.
    func testKeepsTheTimeAtTheBubblesEdgeUnderAWiderQuote() throws {
        let alice = try Peer("alice")
        let tag = UUID().uuidString.prefix(4)
        let long = try alice.send(to: "user:\(bobId)", ["text": "A message long enough to fill a quote's line from side to side \(tag)"])
        let short = try alice.send(to: "user:\(bobId)", ["text": "Short \(tag)", "replyTo": long])
        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        openChat(aliceKey)
        let row = message(short)
        try toNewest(until: row)
        let text = self.text(short), meta = zuna.element(A11y.Chat.meta(short))
        XCTAssertTrue(meta.waitForExistence(timeout: 10))
        zuna.screenshot("64-time-at-the-bubbles-edge")
        // At the bubble's edge, by the space beside it, far from where the text ends, and on its line.
        XCTAssertGreaterThan(meta.frame.minX, text.frame.maxX + 40, "\(meta.frame) after \(text.frame)")
        XCTAssertGreaterThan(meta.frame.maxX, row.frame.maxX - 80, "\(meta.frame) in \(row.frame)")
        XCTAssertLessThan(abs(meta.frame.maxY - text.frame.maxY), 10, "\(meta.frame) beside \(text.frame)")
    }

    /// A video plays in the viewer as it comes, as in Telegram, rather than once all of it is
    /// here: one as big as a phone's screen recording, too big to download with no tap, with its
    /// index at its end, as a phone writes it. It plays from a place dragged to, Share comes once
    /// all of it has, and taps as it opens don't stack viewers up.
    func testPlaysAVideoAsItComes() throws {
        let alice = try Peer("alice")
        let name = "recording-\(UUID().uuidString.prefix(4)).mp4"
        let file = try Self.noiseVideo(seconds: 8)
        defer { try? FileManager.default.removeItem(at: file) }
        let size = try XCTUnwrap(try FileManager.default.attributesOfItem(atPath: file.path)[.size] as? Int)
        XCTAssertGreaterThan(size, 21 << 20, "not past what downloads with no tap")
        // By its path, which the orchestrator on this Mac reads, rather than through the control channel.
        _ = try alice.call("sendWithAttachments", [
            "user:\(bobId)",
            [["blob": ["$file": ["path": file.path, "type": "video/mp4"]], "name": name, "mime": "video/mp4", "width": 1280, "height": 720, "duration": 8]],
            ["text": ""],
        ])

        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        openChat(aliceKey)
        let tile = zuna.element(A11y.Chat.attachment(name))
        try toNewest(until: tile)
        // Tapped again as it opens, it still opens once, with one viewer to close.
        tile.doubleTap()
        let viewer = zuna.element(A11y.Chat.photoViewer)
        XCTAssertTrue(viewer.waitForExistence(timeout: 10))
        XCTAssertTrue(zuna.element(A11y.Chat.videoPage).waitForExistence(timeout: 5))
        let position = zuna.element(A11y.Chat.videoPosition)
        let play = zuna.element(A11y.Chat.videoPlay)
        let seconds = { () -> Int? in
            guard let value = position.value as? String, let now = value.split(separator: " ").first else { return nil }
            let parts = now.split(separator: ":").compactMap { Int($0) }
            return parts.count == 2 ? parts[0] * 60 + parts[1] : nil
        }
        try waitFor("it to play", timeout: 20) { (seconds() ?? 0) >= 1 && play.label == "Pause" }
        zuna.screenshot("63d-video-playing")

        // Turned sideways, as the phone is, it fills the screen that way, its bar too.
        XCUIDevice.shared.orientation = .landscapeLeft
        defer { XCUIDevice.shared.orientation = .portrait }
        let page = zuna.element(A11y.Chat.videoPage)
        try waitFor("the video to turn sideways") {
            let screen = self.zuna.app.frame
            return screen.width > screen.height && page.frame.width >= screen.width - 1 && page.frame.height >= screen.height - 1
        }
        XCTAssertTrue(zuna.app.frame.contains(position.frame), "\(position.frame) past \(zuna.app.frame)")
        zuna.screenshotScreen("63e-video-sideways")

        // Dragged most of the way, it plays on from there.
        position.adjust(toNormalizedSliderPosition: 0.75)
        try waitFor("it to play from where it was dragged to", timeout: 20) { (seconds() ?? 0) >= 6 && play.label == "Pause" }

        // Share, once all of it is on the phone.
        let share = zuna.app.buttons["Share"]
        try waitFor("all of it to come", timeout: 60) { share.isEnabled }
        // Closed with the phone still sideways, the chat is upright again, where it was.
        zuna.app.buttons["Close"].tap()
        try waitFor("the viewer to close") { !viewer.exists }
        try waitFor("the chat upright again") { self.zuna.app.frame.height > self.zuna.app.frame.width }
        XCTAssertTrue(tile.isHittable)
    }

    /// A video of noise, which doesn't compress, so it's about as big as a phone's screen
    /// recording: 1280 by 720 at 30 Mbit/s, with its index at its end, as the camera writes it.
    private static func noiseVideo(seconds: Int) throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).mp4")
        let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: 1280,
            AVVideoHeightKey: 720,
            AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 30_000_000, AVVideoMaxKeyFrameIntervalKey: 30],
        ])
        input.expectsMediaDataInRealTime = false
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey as String: 1280,
            kCVPixelBufferHeightKey as String: 720,
        ])
        writer.add(input)
        XCTAssertTrue(writer.startWriting(), writer.error.map { "\($0)" } ?? "")
        writer.startSession(atSourceTime: .zero)
        for frame in 0 ..< seconds * 30 {
            while !input.isReadyForMoreMediaData { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
            var buffer: CVPixelBuffer?
            CVPixelBufferPoolCreatePixelBuffer(nil, try XCTUnwrap(adaptor.pixelBufferPool), &buffer)
            let pixels = try XCTUnwrap(buffer)
            CVPixelBufferLockBaseAddress(pixels, [])
            arc4random_buf(CVPixelBufferGetBaseAddress(pixels), CVPixelBufferGetDataSize(pixels))
            CVPixelBufferUnlockBaseAddress(pixels, [])
            adaptor.append(pixels, withPresentationTime: CMTime(value: CMTimeValue(frame), timescale: 30))
        }
        input.markAsFinished()
        let done = XCTestExpectation(description: "the video to be written")
        writer.finishWriting { done.fulfill() }
        XCTAssertEqual(XCTWaiter.wait(for: [done], timeout: 60), .completed)
        XCTAssertEqual(writer.status, .completed, writer.error.map { "\($0)" } ?? "")
        return url
    }

    /// What shows in the band the status bar sits in, over the screenshot's red top, its first hundred points.
    private struct TopBand {
        /// Only the red, as the picture has it.
        var clean = false
        /// The status bar's white text.
        var statusBar = false
        /// The red darker, under a shade.
        var shaded = false
    }

    private func topBand() -> TopBand {
        let shot = zuna.app.screenshot().image
        guard let image = shot.cgImage else { return TopBand() }
        let width = image.width, height = Int(40 * shot.scale)
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        guard let context = CGContext(data: &pixels, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                      space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return TopBand() }
        // The screenshot's top rows, the first row of memory being its first.
        context.draw(image, in: CGRect(x: 0, y: height - image.height, width: width, height: image.height))
        func color(_ x: Int, _ y: Int) -> (red: Double, green: Double, blue: Double) {
            let index = (y * width + x) * 4
            return (Double(pixels[index]) / 255, Double(pixels[index + 1]) / 255, Double(pixels[index + 2]) / 255)
        }
        let scale = shot.scale
        let rows = [6.0, 20, 34].map { Int($0 * scale) }
        let columns = stride(from: Double(width) * 0.04, through: Double(width) * 0.96, by: Double(width) / 48).map(Int.init)
        var top = TopBand()
        top.clean = rows.allSatisfy { y in
            columns.allSatisfy { x in
                let pixel = color(x, y)
                return pixel.red > 0.8 && pixel.green < 0.25 && pixel.blue < 0.25
            }
        }
        top.statusBar = (0..<height).contains { y in
            (0..<width).contains { x in
                let pixel = color(x, y)
                return pixel.green > 0.7 && pixel.blue > 0.7
            }
        }
        // The middle of the top, where the status bar draws nothing.
        let middle = color(width / 2, Int(6 * scale))
        top.shaded = middle.red < 0.7 && middle.green < 0.25 && middle.blue < 0.25
        return top
    }

    func testShowsReactionsAndTogglesThemBothWays() throws {
        let alice = try Peer("alice")
        let id = try alice.send(to: "user:\(bobId)", ["text": "React to this \(UUID().uuidString.prefix(4))"])
        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        openChat(aliceKey)
        XCTAssertTrue(message(id).waitForExistence(timeout: 20))

        let conversation = try XCTUnwrap(try alice.conversation("user:\(bobId)"))
        let groupId = try XCTUnwrap(conversation["groupId"] as? String)
        try alice.call("toggleReaction", [groupId, id, "👍"])
        let chip = message(id).descendants(matching: .any)[A11y.Chat.reaction("👍")]
        XCTAssertTrue(chip.waitForExistence(timeout: 20))
        XCTAssertFalse(chip.isSelected)

        chip.tap()
        try waitFor("bob's reaction") { chip.isSelected }
        try waitFor("alice to see both") {
            let page = try alice.call("loadMessages", [groupId]) as? [String: Any]
            let messages = page?["messages"] as? [[String: Any]] ?? []
            let reactions = messages.first { $0["id"] as? String == id }?["reactions"] as? [[String: Any]] ?? []
            return (reactions.first?["userIds"] as? [String])?.count == 2
        }
        zuna.screenshot("64-reactions")
    }

    func testLoadsOlderMessagesAndReturnsToTheNewest() throws {
        let carol = try Peer("carol")
        let tag = UUID().uuidString.prefix(4)
        let first = try carol.send(to: "user:\(bobId)", ["text": "History \(tag) 1"])
        for index in 2...130 {
            try carol.send(to: "user:\(bobId)", ["text": "History \(tag) \(index)"])
        }
        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        let carolKey = "user:\(World.current["carol"].userId)"
        try waitFor("all of carol's messages", timeout: 60) {
            (try carol.conversation("user:\(self.bobId)")?["lastMessage"] as? [String: Any])?["text"] as? String == "History \(tag) 130"
        }

        // Bob's laptop reads all but the last 20, and the phone opens at the first of
        // those, under a line, as Telegram does.
        let laptop = try Peer("bobLaptop")
        var groupId = ""
        try waitFor("the laptop to have carol's messages", timeout: 60) {
            let chat = try laptop.conversation(carolKey)
            groupId = chat?["groupId"] as? String ?? ""
            return (chat?["lastMessage"] as? [String: Any])?["text"] as? String == "History \(tag) 130"
        }
        let page = try laptop.call("loadMessages", [groupId]) as? [String: Any]
        let loaded = page?["messages"] as? [[String: Any]] ?? []
        let readUpTo = loaded.first { $0["text"] as? String == "History \(tag) 110" }?["seq"] as? Int ?? 0
        let firstUnread = loaded.first { $0["text"] as? String == "History \(tag) 111" }?["id"] as? String ?? ""
        try laptop.call("markRead", [groupId, readUpTo])
        let row = zuna.element(A11y.ChatList.row(carolKey))
        try waitFor("the phone to have the laptop's place", timeout: 30) { row.label.contains("20 unread") }
        openChat(carolKey)
        XCTAssertTrue(zuna.element(A11y.Chat.unreadLine).waitForExistence(timeout: 30))
        XCTAssertTrue(message(firstUnread).isHittable)
        zuna.screenshot("64-unread")

        // The way down reads the rest.
        let toBottom = zuna.element(A11y.Chat.toBottom)
        XCTAssertTrue(toBottom.waitForExistence(timeout: 5))
        toBottom.tap()
        let newest = zuna.app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label CONTAINS %@", A11y.Chat.text(""), "History \(tag) 130")).firstMatch
        try waitFor("the newest message") { newest.isHittable }
        try waitFor("the laptop to see it all read", timeout: 20) {
            try laptop.conversation(carolKey)?["unread"] as? Int == 0
        }

        // Scrolling up loads the older pages, back to the first message.
        let list = zuna.element(A11y.Chat.list)
        try waitFor("the first message", timeout: 60) {
            list.swipeDown(velocity: .fast)
            return self.message(first).exists
        }
        XCTAssertTrue(toBottom.waitForExistence(timeout: 5))
        zuna.screenshot("65-history")

        // Leaving and coming back keeps the place.
        zuna.app.navigationBars.buttons.element(boundBy: 0).tap()
        openChat(carolKey)
        XCTAssertTrue(message(first).waitForExistence(timeout: 10))
        XCTAssertTrue(toBottom.waitForExistence(timeout: 5))
        toBottom.tap()
        try waitFor("the newest message again") { newest.isHittable }
    }

    /// A window opened around an old message reads on both ways: older pages above it, newer
    /// ones below, until it's at the newest, where it takes new messages again.
    func testReadsOnBothWaysFromAMessageJumpedTo() throws {
        let carol = try Peer("carol")
        let tag = UUID().uuidString.prefix(4)
        var ids: [Int: String] = [:]
        for index in 1...150 {
            ids[index] = try carol.send(to: "user:\(bobId)", ["text": "Read on \(tag) \(index)"])
        }
        let last = try carol.send(to: "user:\(bobId)", ["text": "Back to sixty \(tag)", "replyTo": ids[60]!])
        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        openChat("user:\(World.current["carol"].userId)")
        try toNewest(until: message(last))
        try waitFor("the newest message") { self.message(last).isHittable }

        // The quote goes up to the sixtieth, pages above the newest, in a window around it.
        zuna.app.buttons.matching(identifier: A11y.Chat.reply).firstMatch.tap()
        try waitFor("the sixtieth message") { self.message(ids[60]!).isHittable }
        XCTAssertFalse(message(last).exists)
        let toBottom = zuna.element(A11y.Chat.toBottom)
        XCTAssertTrue(toBottom.exists)

        // Above it, older pages, to the first message.
        let list = zuna.element(A11y.Chat.list)
        try waitFor("the first message", timeout: 60) {
            list.swipeDown(velocity: .fast)
            return self.message(ids[1]!).exists
        }

        // Below it, page after page to the newest, where it then stays and takes new messages.
        try waitFor("the newest message, read on to", timeout: 90) {
            list.swipeUp(velocity: .fast)
            return self.message(last).exists
        }
        list.swipeUp(velocity: .fast)
        try waitFor("no way down") { !toBottom.exists }
        zuna.screenshot("65b-read-on")
        let after = try carol.send(to: "user:\(bobId)", ["text": "After all that \(tag)"])
        try waitFor("a new message in it", timeout: 20) { self.message(after).isHittable }
    }

    func testGoesToUnreadMentionsOneByOne() throws {
        let alice = try Peer("alice")
        let tag = UUID().uuidString.prefix(4)
        let conversations = try alice.call("getConversations") as? [[String: Any]] ?? []
        let weekend = try XCTUnwrap(conversations.first { $0["title"] as? String == "Weekend" }?["groupId"] as? String)
        var mentions: [String] = []
        for index in 1...60 {
            if index % 20 == 0 {
                mentions.append(try alice.send(to: "group:\(weekend)", ["text": "Mention \(tag) \(index) @bob", "mentions": [bobId]]))
            } else {
                try alice.send(to: "group:\(weekend)", ["text": "Plain \(tag) \(index)"])
            }
        }
        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        let row = zuna.element(A11y.ChatList.row("group:\(weekend)"))
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        try waitFor("all of alice's messages", timeout: 60) { row.label.contains("Mention \(tag) 60") }
        openChat("group:\(weekend)")

        // It opens at the first unread message, and "@" counts the mentions not on screen yet.
        XCTAssertTrue(zuna.element(A11y.Chat.unreadLine).waitForExistence(timeout: 30))
        let toMention = zuna.element(A11y.Chat.toMention)
        XCTAssertTrue(toMention.waitForExistence(timeout: 10))
        XCTAssertTrue(toMention.label.hasSuffix("(3 remaining)"), toMention.label)
        zuna.screenshot("68-mentions")

        // It goes to the oldest, and the rest are counted.
        toMention.tap()
        try waitFor("the oldest mention") { self.message(mentions[0]).isHittable }
        try waitFor("two left") { toMention.label.hasSuffix("(2 remaining)") }

        // At the newest message everything is read, and it goes.
        zuna.element(A11y.Chat.toBottom).tap()
        try waitFor("the button to go") { !toMention.exists }
    }

    func testOpensASearchHitAtTheMessage() throws {
        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        let search = try zuna.pulledDownSearch(A11y.ChatList.search)
        search.tap()
        search.typeText("hike")
        let hit = zuna.app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", A11y.ChatList.messageHit(""))).firstMatch
        XCTAssertTrue(hit.waitForExistence(timeout: 20))
        let id = String(hit.identifier.dropFirst(A11y.ChatList.messageHit("").count))
        hit.tap()
        XCTAssertTrue(zuna.element(A11y.Chat.screen).waitForExistence(timeout: 10))
        XCTAssertTrue(message(id).waitForExistence(timeout: 10))
        XCTAssertTrue(message(id).isHittable)
        zuna.screenshot("66-search-hit")
    }

    /// Opens the chat at its newest message, past any unread ones other tests left above it.
    private func toNewest(until element: XCUIElement) throws {
        let toBottom = zuna.element(A11y.Chat.toBottom)
        try waitFor("the newest message", timeout: 20) {
            if element.exists { return true }
            if toBottom.exists { toBottom.tap() }
            return false
        }
    }

    /// Who reacted with what is in a message's menu, as a long press on a reaction only opens
    /// that menu, and an emote's card, saying who reacted with it, opens from there.
    func testAMessagesMenuSaysWhoReactedAndOpensAnEmotesCard() throws {
        let alice = try Peer("alice")
        let id = try alice.send(to: "user:\(bobId)", ["text": "React with an emote \(UUID().uuidString.prefix(4))"])
        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        openChat(aliceKey)
        try toNewest(until: message(id))

        let conversation = try XCTUnwrap(try alice.conversation("user:\(bobId)"))
        let groupId = try XCTUnwrap(conversation["groupId"] as? String)
        let emotes = try XCTUnwrap(try alice.call("emotesIn", ["zunaHappy"]) as? [String: Any])
        try alice.call("toggleReaction", [groupId, id, "zunaHappy", try XCTUnwrap(emotes["zunaHappy"])])
        let chip = message(id).descendants(matching: .any)[A11y.Chat.reaction("zunaHappy")]
        XCTAssertTrue(chip.waitForExistence(timeout: 20))

        chip.press(forDuration: 1.0)
        let reactions = zuna.app.buttons["Reactions"]
        XCTAssertTrue(reactions.waitForExistence(timeout: 5))
        reactions.tap()
        let item = zuna.app.buttons.matching(NSPredicate(format: "label CONTAINS ':zunaHappy:'")).firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 5))
        XCTAssertTrue(item.label.contains("alice"), item.label)
        zuna.screenshot("64b-reactions-in-the-menu")
        item.tap()
        let card = zuna.element(A11y.Chat.emoteCard)
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        XCTAssertTrue(card.label.contains("zunaHappy"), card.label)
        XCTAssertTrue(card.label.contains("Reacted by alice"), card.label)
    }

    /// A picture much taller than wide, as a long screenshot, is cut to a height a screen holds.
    func testCutsAVeryTallPictureToAScreensHeight() throws {
        let alice = try Peer("alice")
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let size = CGSize(width: 300, height: 3000)
        let png = UIGraphicsImageRenderer(size: size, format: format).pngData { context in
            UIColor.systemPurple.setFill()
            context.fill(CGRect(origin: .zero, size: size))
        }
        let name = "tall-\(UUID().uuidString.prefix(4)).png"
        try alice.sendImage(to: "user:\(bobId)", png: png, name: name, width: 300, height: 3000, text: "")

        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        openChat(aliceKey)
        let tile = zuna.element(A11y.Chat.attachment(name))
        try toNewest(until: tile)
        XCTAssertLessThanOrEqual(tile.frame.height, 341, "\(tile.frame)")
        XCTAssertGreaterThan(tile.frame.height, 300, "\(tile.frame)")
        zuna.screenshot("62b-tall-picture")
    }

    /// In a group, a picture with nothing else says who sent it, kept off its edges.
    func testNamesWhoSentAPictureAloneInAGroup() throws {
        let alice = try Peer("alice"), carol = try Peer("carol")
        let weekend = try XCTUnwrap((try carol.call("getConversations") as? [[String: Any]])?.first { $0["title"] as? String == "Weekend" })
        let key = try XCTUnwrap(weekend["key"] as? String)
        // Someone else's message first, so the picture starts a run of its own, under its name.
        _ = try alice.send(to: key, ["text": "Pictures, anyone?"])
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let png = UIGraphicsImageRenderer(size: CGSize(width: 260, height: 180), format: format).pngData { context in
            UIColor.systemGreen.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 260, height: 180))
        }
        let name = "group-\(UUID().uuidString.prefix(4)).png"
        try carol.sendImage(to: key, png: png, name: name, width: 260, height: 180)
        // And one with a caption, as wide as a picture goes, which has to fit beside the picture of who sent it.
        _ = try alice.send(to: key, ["text": "Nice"])
        let captioned = "captioned-\(UUID().uuidString.prefix(4)).png"
        try carol.sendImage(to: key, png: png, name: captioned, width: 260, height: 180, text: "Taken from the top of the hill")

        try zuna.launch()
        try zuna.signIn(as: "bob")
        try zuna.waitForChats()
        openChat(key)
        let tile = zuna.element(A11y.Chat.attachment(name))
        try toNewest(until: tile)
        let names = zuna.app.staticTexts.matching(NSPredicate(format: "label == 'carol'")).allElementsBoundByIndex
        let sender = try XCTUnwrap(names.last { $0.frame.maxY <= tile.frame.minY + 1 }, "no name over the picture")
        // Inside the bubble, away from its left edge, which the picture reaches.
        XCTAssertGreaterThanOrEqual(sender.frame.minX - tile.frame.minX, 10, "\(sender.frame) \(tile.frame)")
        let wide = zuna.element(A11y.Chat.attachment(captioned))
        try toNewest(until: wide)
        // The row's 8 points, the sender's 32-point picture and 8 between, then the bubble's 12: a row
        // too wide for the screen would be centered on it, and start further left.
        XCTAssertGreaterThanOrEqual(wide.frame.minX, 58, "\(wide.frame)")
        // And it ends inside its bubble, which leaves 48 points and the row's 8 on the right, and
        // its own 12: on the smallest phones the picture narrows, rather than being cut there.
        XCTAssertLessThanOrEqual(wide.frame.maxX, zuna.app.frame.width - 68, "\(wide.frame)")
        zuna.screenshot("62c-group-picture")
    }
}
