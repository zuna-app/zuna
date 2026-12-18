import CommonCrypto
import CryptoKit
import XCTest
@testable import ZunaHost

/// Opening Telegram's encrypted pushes as TDLib does, held to the pushes and key in TDLib's own test
/// of it (`TEST(Mtproto, notifications)` in its test/mtproto.cpp, at the commit scripts/tdlib.mjs
/// pins): real pushes from Telegram, a message and a chat read elsewhere.
final class TelegramPushCryptoTests: XCTestCase {
    private static let key =
        "uBa5yu01a-nJJeqsR3yeqMs6fJLYXjecYzFcvS6jIwS3nefBIr95LWrTm-IbRBNDLrkISz1Sv0KYpDzhU8WFRk1D0V_"
        + "qyO7XsbDPyrYxRBpGxofJUINSjb1uCxoSdoh1_F0UXEA2fWWKKVxL0DKUQssZfbVj3AbRglsWpH-jDK1oc6eBydRiS3i4j-"
        + "H0yJkEMoKRgaF9NaYI4u26oIQ-Ez46kTVU-R7e3acdofOJKm7HIKan_5ZMg82Dvec2M6vc_"
        + "I54Vs28iBx8IbBO1y5z9WSScgW3JCvFFKP2MXIu7Jow5-cpUx6jXdzwRUb9RDApwAFKi45zpv8eb3uPCDAmIQ"

    /// Each push as APNs would carry it, its JSON in base64url.
    private static let pushes = [
        "eyJwIjoiSkRnQ3NMRWxEaWhyVWRRN1pYM3J1WVU4TlRBMFhMb0N6UWRNdzJ1cWlqMkdRbVR1WXVvYXhUeFJHaG1QQm8yVElYZFBzX2N3b2RIb3lY"
            + "b2drVjM1dVl0UzdWeElNX1FNMDRKMG1mV3ZZWm4zbEtaVlJ0aFVBNGhYUWlaN0pfWDMyZDBLQUlEOWgzRnZwRjNXUFRHQWRaVkdFYzg3bnFPZ3hD"
            + "NUNMRkM2SU9fZmVqcEpaV2RDRlhBWWpwc1k2aktrbVNRdFZ1MzE5ZW04UFVieXZudFpfdTNud2hjQ0czMk96TGp4S1kyS1lzU21JZm1GMzRmTmw1"
            + "QUxaa2JvY2s2cE5rZEdrak9qYmRLckJyU0ZtWU8tQ0FsRE10dEplZFFnY1U5bVJQdU80b1d2NG5sb1VXS19zSlNTaXdIWEZyb1pWTnZTeFJ0Z1dN"
            + "ZyJ9",
        "eyJwIjoiSkRnQ3NMRWxEaWlZby1GRWJndk9WaTFkUFdPVmZndzBBWHYwTWNzWDFhWEtNZC03T1Q2WWNfT0taRURHZDJsZ0h0WkhMSllyVG50RE95"
            + "TkY1aXJRQlZ4UUFLQlRBekhPTGZIS3BhQXdoaWd5b3NQd0piWnJVV2xRWmh4eEozUFUzZjBNRTEwX0xNT0pFN0xsVUFaY2dabUNaX2V1QmNPZWNK"
            + "VERxRkpIRGZjN2pBOWNrcFkyNmJRT2dPUEhCeHlEMUVrNVdQcFpLTnlBODVuYzQ1eHFPdERqcU5aVmFLU3pKb2VIcXBQMnJqR29kN2M5YkxsdGd5"
            + "Q0NGd2NBU3dJeDc3QWNWVXY1UnVZIn0",
    ]

    /// What each holds, in base64url.
    private static let opened = [
        "eyJsb2Nfa2V5IjoiTUVTU0FHRV9URVhUIiwibG9jX2FyZ3MiOlsiQXJzZW55IFNtaXJub3YiLCJhYmNkZWZnIl0sImN1c3RvbSI6eyJtc2dfaWQi"
            + "OiI1OTAwNDciLCJmcm9tX2lkIjoiNjI4MTQifSwiYmFkZ2UiOiI0MDkifQ",
        "eyJsb2Nfa2V5IjoiIiwibG9jX2FyZ3MiOltdLCJjdXN0b20iOnsiY2hhbm5lbF9pZCI6IjExNzY4OTU0OTciLCJtYXhfaWQiOiIxMzU5In0sImJh"
            + "ZGdlIjoiMCJ9",
    ]

    private func key() throws -> TelegramPushCrypto.Key {
        let raw = try XCTUnwrap(TelegramPushCrypto.base64url(Self.key))
        return try XCTUnwrap(TelegramPushCrypto.Key(id: TelegramPushCrypto.Key.id(of: raw), key: raw))
    }

    private func push(_ index: Int) throws -> [String: Any] {
        let json = try XCTUnwrap(TelegramPushCrypto.base64url(Self.pushes[index]))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: json) as? [String: Any])
    }

    func testTDLibsPushesOpenToWhatTDLibReadsInThem() throws {
        let key = try key()
        for index in Self.pushes.indices {
            let sealed = try XCTUnwrap(push(index)["p"] as? String)
            // The key's ID is what the push starts with, as TDLib finds the key by it.
            let packet = try XCTUnwrap(TelegramPushCrypto.base64url(sealed))
            XCTAssertEqual(packet.prefix(8).reversed().reduce(Int64(0)) { ($0 << 8) | Int64($1) }, key.id)
            XCTAssertEqual(TelegramPushCrypto.open(sealed, keys: [key]), TelegramPushCrypto.base64url(Self.opened[index]))
        }
        // As the extension reads them: a message, and a chat read up to a message.
        let message = try XCTUnwrap(TelegramPushCrypto.open(push(0), keys: [key]))
        XCTAssertEqual(message["loc_key"] as? String, "MESSAGE_TEXT")
        XCTAssertEqual(message["loc_args"] as? [String], ["Arseny Smirnov", "abcdefg"])
        XCTAssertEqual((message["custom"] as? [String: Any])?["msg_id"] as? String, "590047")
        let read = try XCTUnwrap(TelegramPushCrypto.open(push(1), keys: [key]))
        XCTAssertEqual((read["custom"] as? [String: Any])?["max_id"] as? String, "1359")
    }

    /// As Telegram sends an iPhone a message and a chat read elsewhere, laid out as Telegram's own
    /// app reads them (its NotificationService): a message has no kind, only its server's alert
    /// and the chat and message beside `aps`, and only the quiet kinds are named.
    func testPushesInTheShapeTelegramSendsAnIPhoneOpen() throws {
        let key = try key()
        let message: [String: Any] = [
            "aps": ["alert": ["title": "Anna", "body": "Lunch at 1?"], "category": "r"],
            "from_id": "5151", "msg_id": "12", "silent": "0",
        ]
        let read: [String: Any] = ["loc-key": "READ_HISTORY", "loc-args": [String](), "from_id": "5151", "max_id": "12"]
        for (index, fields) in [message, read].enumerated() {
            let json = try JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys])
            let sealed = Self.seal(json, key: key, padding: 12 + index * 100)
            XCTAssertEqual(TelegramPushCrypto.open(sealed, keys: [key]), json)
            let opened = try XCTUnwrap(TelegramPushCrypto.open(["aps": ["alert": "You have a new message"], "p": sealed], keys: [key]))
            XCTAssertEqual(opened["from_id"] as? String, "5151")
        }
    }

    /// Encrypts as Telegram's server does, for TDLib to decrypt (`decrypt_push`): its length, the
    /// JSON and at least 12 bytes of padding, under a message key from all of it.
    static func seal(_ json: Data, key: TelegramPushCrypto.Key, padding: Int = 12) -> String {
        var plain = withUnsafeBytes(of: UInt32(json.count).littleEndian) { Data($0) } + json
        plain += Data(repeating: 0x5A, count: padding + (16 - (plain.count + padding) % 16) % 16)
        let auth = [UInt8](key.key)
        let x = 8
        let messageKey = Data([UInt8](SHA256.hash(data: Data(auth[88 + x..<88 + x + 32]) + plain))[8..<24])
        let a = [UInt8](SHA256.hash(data: messageKey + Data(auth[x..<x + 36])))
        let b = [UInt8](SHA256.hash(data: Data(auth[40 + x..<40 + x + 36]) + messageKey))
        let aesKey = Array(a[0..<8] + b[8..<24] + a[24..<32])
        let iv = Array(b[0..<8] + a[8..<24] + b[24..<32])
        var cryptor: CCCryptorRef?
        CCCryptorCreate(CCOperation(kCCEncrypt), CCAlgorithm(kCCAlgorithmAES), CCOptions(kCCOptionECBMode), aesKey, 32, nil, &cryptor)
        defer { CCCryptorRelease(cryptor) }
        var previousCipher = Array(iv[0..<16])
        var previousPlain = Array(iv[16..<32])
        var encrypted = [UInt8]()
        let bytes = [UInt8](plain)
        for start in stride(from: 0, to: bytes.count, by: 16) {
            let block = Array(bytes[start..<start + 16])
            var mixed = (0..<16).map { block[$0] ^ previousCipher[$0] }
            var out = [UInt8](repeating: 0, count: 16)
            var moved = 0
            CCCryptorUpdate(cryptor, &mixed, 16, &out, 16, &moved)
            let cipher = (0..<16).map { out[$0] ^ previousPlain[$0] }
            encrypted += cipher
            previousCipher = cipher
            previousPlain = block
        }
        let packet = withUnsafeBytes(of: key.id.littleEndian) { Data($0) } + messageKey + Data(encrypted)
        return packet.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    func testAPushNoKeyHereOpensGivesNothing() throws {
        let key = try key()
        let sealed = try XCTUnwrap(push(0)["p"] as? String)
        XCTAssertNil(TelegramPushCrypto.open(sealed, keys: []), "no keys, as before the phone is first unlocked")
        // Another key, whose ID the push doesn't start with.
        var other = Data(key.key)
        other[0] ^= 1
        let otherKey = try XCTUnwrap(TelegramPushCrypto.Key(id: TelegramPushCrypto.Key.id(of: other), key: other))
        XCTAssertNil(TelegramPushCrypto.open(sealed, keys: [otherKey]))
        // A key under the push's ID that isn't the one: the message key doesn't match.
        XCTAssertNil(TelegramPushCrypto.Key(id: key.id, key: other), "a key is held to its own ID")
        XCTAssertNil(TelegramPushCrypto.open(["aps": ["alert": "You have a new message"]], keys: [key]), "a push with no p")
        XCTAssertNil(TelegramPushCrypto.open("", keys: [key]))
        XCTAssertNil(TelegramPushCrypto.open("not base64url!", keys: [key]))
    }

    func testAnyChangeToThePushIsRefused() throws {
        let key = try key()
        let sealed = try XCTUnwrap(push(0)["p"] as? String)
        let packet = try XCTUnwrap(TelegramPushCrypto.base64url(sealed))
        // A byte changed anywhere past the key's ID: in the message key, the first block, the last.
        for index in [8, 23, 24, 40, packet.count - 1] {
            var changed = packet
            changed[index] ^= 0x40
            let text = changed.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            XCTAssertNil(TelegramPushCrypto.open(text, keys: [key]), "byte \(index)")
        }
        // Cut short by a block.
        let short = packet.prefix(packet.count - 16).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
        XCTAssertNil(TelegramPushCrypto.open(short, keys: [key]))
    }
}
