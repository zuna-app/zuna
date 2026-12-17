import XCTest
@testable import ZunaModels

final class BadgeLedgerTests: XCTestCase {
    private let chat = BadgeLedger.key(serverId: "server", groupId: "group")
    private let other = BadgeLedger.key(serverId: "server", groupId: "other")

    func testAReadTakesAwayAllItsChatCountedFromBeforeItShownOrNot() {
        var ledger = BadgeLedger()
        // The app counted three unread, up to its newest message, then went away.
        ledger.rebase([chat: .init(count: 3, upTo: 1_000), other: .init(count: 1, upTo: 500)])
        // The extension counted two more, one of which nothing showed, as in a mentions-only group.
        XCTAssertTrue(ledger.add(chat: chat, id: "a", at: 1_100))
        XCTAssertTrue(ledger.add(chat: chat, id: "b", at: 1_200))
        XCTAssertFalse(ledger.add(chat: chat, id: "b", at: 1_200), "a message counts once")
        XCTAssertEqual(ledger.total, 6)

        // Read on another device after the first: what came after stays.
        XCTAssertEqual(ledger.read(chat: chat, upTo: 1_150), 4)
        XCTAssertEqual(ledger.total, 2)
        XCTAssertEqual(ledger.read(chat: chat, upTo: 1_200), 1)
        XCTAssertEqual(ledger.total, 1)
        XCTAssertEqual(ledger.groups(of: "server"), ["other"])
    }

    func testAMessageCountedAfterItsChatWasReadIsntCounted() {
        var ledger = BadgeLedger()
        ledger.read(chat: chat, upTo: 2_000)
        XCTAssertTrue(ledger.wasRead(chat: chat, at: 1_900))
        XCTAssertFalse(ledger.add(chat: chat, id: "late", at: 1_900))
        XCTAssertFalse(ledger.wasRead(chat: chat, at: 2_100))
        XCTAssertFalse(ledger.wasRead(chat: chat, at: nil), "one whose place isn't known may be new")
        XCTAssertTrue(ledger.add(chat: chat, id: "new", at: 2_100))
        XCTAssertEqual(ledger.total, 1)
        // An older read doesn't move it back.
        ledger.read(chat: chat, upTo: 1_000)
        XCTAssertTrue(ledger.wasRead(chat: chat, at: 1_900))
    }

    func testAReadOfTheWholeChatTakesWhatsPlaceIsntKnown() {
        var ledger = BadgeLedger()
        ledger.rebase([chat: .init(count: 2, upTo: nil)])
        ledger.add(chat: chat, id: "unknown", at: nil)
        XCTAssertEqual(ledger.read(chat: chat, upTo: 10), 3)
        XCTAssertEqual(ledger.total, 0)
        XCTAssertTrue(ledger.chats.isEmpty)
    }

    func testDeletedMessagesGoAndTheAppsCountStays() {
        var ledger = BadgeLedger()
        ledger.rebase([chat: .init(count: 1, upTo: 100)])
        ledger.add(chat: chat, id: "a", at: 200)
        ledger.add(chat: chat, id: "b", at: 300)
        XCTAssertEqual(ledger.remove(chat: chat, ids: ["a", "nowhere"]), 1)
        XCTAssertEqual(ledger.total, 2)
        XCTAssertEqual(ledger.remove(chat: other, ids: ["b"]), 0)
    }

    func testTheServersWordTakesOnlyWhatTheExtensionCounted() {
        var ledger = BadgeLedger()
        ledger.rebase([chat: .init(count: 4, upTo: 100)])
        ledger.add(chat: chat, id: "a", at: 200)
        ledger.add(chat: chat, id: "b", at: 300)
        XCTAssertEqual(ledger.readAdded(chat: chat) { ($0 ?? 0) <= 250 }, 1)
        XCTAssertEqual(ledger.total, 5)
    }

    func testTheAppsCountReplacesEverything() {
        var ledger = BadgeLedger()
        ledger.add(chat: chat, id: "a", at: 1)
        ledger.rebase([other: .init(count: 2, upTo: 5), chat: .init(count: 0, upTo: 9)])
        XCTAssertEqual(ledger.total, 2)
        XCTAssertEqual(ledger.groups(of: "server"), ["other"])
    }

    func testAChatPastTheLimitIsStillCountedAndReadWhole() {
        var ledger = BadgeLedger()
        for index in 0..<(BadgeLedger.perChat + 5) {
            ledger.add(chat: chat, id: "\(index)", at: index)
        }
        XCTAssertEqual(ledger.total, BadgeLedger.perChat + 5)
        XCTAssertEqual(ledger.read(chat: chat, upTo: BadgeLedger.perChat + 10), BadgeLedger.perChat + 5)
        XCTAssertEqual(ledger.total, 0)
    }

    func testItsKeptAsJSON() throws {
        var ledger = BadgeLedger()
        ledger.rebase([chat: .init(count: 1, upTo: 7)])
        ledger.add(chat: other, id: "x", at: nil)
        ledger.read(chat: other, upTo: nil)
        ledger.read(chat: chat, upTo: 3)
        let decoded = try JSONDecoder().decode(BadgeLedger.self, from: JSONEncoder().encode(ledger))
        XCTAssertEqual(decoded, ledger)
    }
}
