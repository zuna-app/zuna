import CommonCrypto
import CryptoKit
import Foundation

/// Telegram's pushes to a linked iPhone, encrypted to a key TDLib made and gave Telegram as the app
/// registered its push token (`deviceTokenApplePush` with `encrypt`, apps/ios/patches/tdlib.patch),
/// so that Apple reads none of them (docs/TELEGRAM_PLAN.md, Notifications). The notification
/// extension, where TDLib can't run, opens them with the keys the app keeps from TDLib
/// (`getPushEncryptionKeys`), as TDLib's `NotificationManager::decrypt_push` does: the push's `p`,
/// in base64url, is an end-to-end packet of MTProto 2.0, which the receiving side reads with x = 8,
/// and holds the push's own fields as JSON.
public enum TelegramPushCrypto {
    /// One of the keys TDLib encrypts pushes to, by the ID a push encrypted to it starts with.
    public struct Key: Codable, Equatable, Sendable {
        public let id: Int64
        public let key: Data

        /// A key as TDLib makes them, 256 bytes, with the ID that is its own (`id(of:)`).
        public init?(id: Int64, key: Data) {
            guard key.count == 256, Self.id(of: key) == id else { return nil }
            self.id = id
            self.key = key
        }

        /// TDLib's `calc_key_id`: the SHA-1's last eight bytes, read little-endian.
        public static func id(of key: Data) -> Int64 {
            TelegramPushCrypto.int64(Data(Insecure.SHA1.hash(data: key)).suffix(8))
        }
    }

    /// The push's own fields, from its `p`; nil for a push with none, or one no key here opens.
    public static func open(_ userInfo: [AnyHashable: Any], keys: [Key]) -> [String: Any]? {
        guard let sealed = userInfo["p"] as? String, let json = open(sealed, keys: keys),
              let fields = try? JSONSerialization.jsonObject(with: json) as? [String: Any] else { return nil }
        return fields
    }

    /// What `p` holds, the JSON TDLib would read, or nil unless one of the keys opens it whole.
    public static func open(_ sealed: String, keys: [Key]) -> Data? {
        guard !keys.isEmpty, let packet = base64url(sealed), packet.count >= 24 + 16 else { return nil }
        let bytes = [UInt8](packet)
        guard let auth = keys.first(where: { $0.id == int64(Data(bytes[0..<8])) })?.key else { return nil }
        let messageKey = Data(bytes[8..<24])
        let x = 8
        let key = [UInt8](auth)
        // KDF2: the AES key and IV from the message key and parts of the key.
        let a = [UInt8](SHA256.hash(data: messageKey + Data(key[x..<x + 36])))
        let b = [UInt8](SHA256.hash(data: Data(key[40 + x..<40 + x + 36]) + messageKey))
        let aesKey = Array(a[0..<8] + b[8..<24] + a[24..<32])
        let aesIV = Array(b[0..<8] + a[8..<24] + b[24..<32])
        // Whole blocks only, as TDLib reads them.
        let tail = bytes.count - 24
        let encrypted = Array(bytes[24..<24 + tail - tail % 16])
        guard let plain = igeDecrypt(encrypted, key: aesKey, iv: aesIV) else { return nil }
        // The message key is the middle of a SHA-256 of part of the key and everything decrypted:
        // anything changed, or a wrong key, fails here.
        let large = [UInt8](SHA256.hash(data: Data(key[88 + x..<88 + x + 32]) + Data(plain)))
        guard constantTimeEqual(Array(large[8..<24]), [UInt8](messageKey)) else { return nil }
        // Then its length, which leaves 12 to 1024 bytes of padding.
        let length = Int(uint32(Data(plain[0..<4])))
        guard tail - 4 >= length, (12...1024).contains(tail - 4 - length), 4 + length <= plain.count else { return nil }
        return Data(plain[4..<4 + length])
    }

    /// AES-256 in IGE mode, decrypting: each block decrypted after the plaintext before it is mixed in,
    /// and the ciphertext before it mixed into what comes out. The IV is that ciphertext and then
    /// that plaintext, for the first block.
    static func igeDecrypt(_ data: [UInt8], key: [UInt8], iv: [UInt8]) -> [UInt8]? {
        guard data.count % 16 == 0, key.count == 32, iv.count == 32 else { return nil }
        var cryptor: CCCryptorRef?
        guard CCCryptorCreate(CCOperation(kCCDecrypt), CCAlgorithm(kCCAlgorithmAES), CCOptions(kCCOptionECBMode), key, key.count, nil, &cryptor) == kCCSuccess,
              let cryptor else { return nil }
        defer { CCCryptorRelease(cryptor) }
        var previousCipher = Array(iv[0..<16])
        var previousPlain = Array(iv[16..<32])
        var out = [UInt8]()
        out.reserveCapacity(data.count)
        var block = [UInt8](repeating: 0, count: 16)
        var decrypted = [UInt8](repeating: 0, count: 16)
        for start in stride(from: 0, to: data.count, by: 16) {
            let cipher = Array(data[start..<start + 16])
            for i in 0..<16 { block[i] = cipher[i] ^ previousPlain[i] }
            var moved = 0
            guard CCCryptorUpdate(cryptor, block, 16, &decrypted, 16, &moved) == kCCSuccess, moved == 16 else { return nil }
            for i in 0..<16 { decrypted[i] ^= previousCipher[i] }
            out += decrypted
            previousCipher = cipher
            previousPlain = decrypted
        }
        return out
    }

    /// Base64url, with or without its padding.
    public static func base64url(_ text: String) -> Data? {
        var standard = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        standard += String(repeating: "=", count: (4 - standard.count % 4) % 4)
        return Data(base64Encoded: standard)
    }

    /// Little-endian, as TDLib writes them.
    private static func int64(_ bytes: Data) -> Int64 {
        bytes.reversed().reduce(Int64(0)) { ($0 << 8) | Int64($1) }
    }

    private static func uint32(_ bytes: Data) -> UInt32 {
        bytes.reversed().reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
    }

    private static func constantTimeEqual(_ a: [UInt8], _ b: [UInt8]) -> Bool {
        guard a.count == b.count else { return false }
        return zip(a, b).reduce(UInt8(0)) { $0 | ($1.0 ^ $1.1) } == 0
    }
}
