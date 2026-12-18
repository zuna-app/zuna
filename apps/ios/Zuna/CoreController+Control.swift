#if DEBUG
import Foundation
import UIKit
import UserNotifications
import ZunaHost
import ZunaModels

/// The host commands test builds take over the control channel (`startControl`), each named by
/// `command`, before and after unlocking: docs/IOS_TESTING.md lists them.
extension CoreController {
    func handleControl(_ command: ControlCommand) async -> String {
        switch command.name {
        case "state":
            switch phase {
            case .booting: return "booting"
            case .locked: return "locked"
            case .ready: return "ready"
            case .failed: return "failed"
            }
        case "unlock":
            guard phase == .locked, let password = command.password, lockedAccounts.indices.contains(command.account ?? 0) else { return "not-locked" }
            return await unlock(lockedAccounts[command.account ?? 0], password: password) ? "ready" : "wrong-password"
        case "lockedAccounts":
            return lockedAccounts.map(\.id).joined(separator: ",")
        case "lockEntries":
            guard let directory else { return "0" }
            return String(DeviceLock.load(from: directory)?.entries.count ?? 0)
        case "background":
            didEnterBackground()
            return "background"
        case "foreground":
            didBecomeActive()
            return "active"
        case "roundStart", "roundStop":
            // The open chat's composer records a video message, or sends it, as holding its button and letting go do.
            NotificationCenter.default.post(name: RoundRecorder.control, object: command.name == "roundStart" ? "start" : "stop")
            return command.name ?? ""
        case "openChat":
            // Opens a conversation, by its key, on the server at `path`, as tapping its row does.
            guard let model, let path = command.path, let channel = command.channel, let server = model.servers.values.first(where: { $0.entry.url == path }) else { return "no-server" }
            model.selectServer(server.entry.id)
            model.openChat(channel)
            return "opened"
        case "telegramReclaim":
            // Telegram's door loses its sockets, as iOS takes back a suspended process's.
            guard let runtime else { return "not-running" }
            let asked = await withCheckedContinuation { continuation in runtime.reclaimTelegram { continuation.resume(returning: $0) } }
            return asked ? "reclaimed" : "not-running"
        case "keepAwake":
            // A phone being tested by hand stays unlocked while the app is in front, whatever its Auto-Lock says.
            ScreenAwake.hold(.testing, command.on ?? true)
            return UIApplication.shared.isIdleTimerDisabled ? "awake" : "may-sleep"
        case "pickBackup":
            // Connections opens it, as a backup chosen in Files.
            guard let path = command.path, let model else { return "no-app" }
            model.pickedBackup = URL(fileURLWithPath: path)
            return "picked"
        case "madeBackup":
            // The newest backup made and not yet saved: its first bytes, which say what it is, and its size.
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent("backups", isDirectory: true)
            let made = ((try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? [])
                .filter { $0.pathExtension == "zunabackup" }
            guard let file = made.first, let data = try? Data(contentsOf: file) else { return "none" }
            return "\(file.lastPathComponent) \(String(decoding: data.prefix(8), as: UTF8.self)) \(data.count)"
        case "attachFile":
            // The open chat's composer stages it, as it would a picked file.
            guard let path = command.path, let model else { return "no-chat" }
            model.pendingAttachments.append(URL(fileURLWithPath: path))
            return "attached"
        case "voiceJoin":
            // Comes into a voice channel on the active server, as tapping its row does, and says how that went.
            guard let model, let channel = command.channel, let serverId = model.activeServerId else { return "no-server" }
            await model.voice.join(serverId: serverId, channelId: channel)
            return model.voice.status == .connected ? "connected" : "\(model.voice.status)"
        case "voiceLeave":
            model?.voice.leave()
            return "left"
        case "watchHere":
            // Plays what the room watches here, as pressing Watch and agreeing does, or stops it here.
            guard let voice = model?.voice else { return "no-voice" }
            let watching = command.on ?? true
            if watching { voice.playYouTube = true }
            voice.setWatching(watching)
            return voice.watching != nil ? "watching" : "not-watching"
        case "voiceIncoming":
            // The calls ringing here, as the app's own card shows them where the system doesn't ring.
            let calls = model?.voice.incoming.map { ["groupId": $0.groupId, "startedBy": $0.startedBy, "title": $0.title] } ?? []
            return Self.json(calls)
        case "telegramVoipPush":
            // A VoIP push of Telegram's, its JSON in `path`, as PushKit hands one to the app, which the simulator can't.
            guard let path = command.path, let info = (try? JSONSerialization.jsonObject(with: Data(path.utf8))) as? [AnyHashable: Any] else { return "unreadable" }
            voice.ringByTelegramPush(info)
            return "rung"
        case "voipPush":
            // A call ringing by a VoIP push, as PushKit hands it to the app, which the simulator can't.
            guard let model, let channel = command.channel, let caller = command.caller, let startedAt = command.startedAt, let serverId = model.activeServerId else { return "no-server" }
            model.voice.ringByPush(PushStore.Message(kind: .call, serverId: serverId, groupId: channel, messageId: nil, callerId: caller, startedAt: startedAt))
            return "rung"
        case "voiceAnswer":
            // Answers the first call ringing here, as its card's button does, and says how that went.
            guard let model, let call = model.voice.incoming.first else { return "not-ringing" }
            await model.voice.answer(call, camera: command.on ?? false)
            return model.voice.status == .connected ? "connected" : "\(model.voice.status)"
        case "voiceCamera":
            guard let voice = model?.voice else { return "no-call" }
            if voice.camera != (command.on ?? true) { await voice.toggleCamera() }
            return voice.camera ? "on" : "off"
        case "voiceScreen":
            // Shares the screen, or stops, as the button does; test builds share moving bars (-ZunaFakeScreen).
            guard let voice = model?.voice else { return "no-call" }
            if voice.screen != (command.on ?? true) { await voice.toggleScreen() }
            return voice.screen ? "on" : "off"
        case "voiceState":
            guard let voice = model?.voice else { return "{}" }
            let state: [String: Any] = [
                "status": "\(voice.status)",
                "call": voice.isCall,
                "muted": voice.muted,
                "deafened": voice.deafened,
                "serverMuted": voice.serverMuted,
                "noMic": voice.noMic,
                "camera": voice.camera,
                "screen": voice.screen,
                "screenKbps": voice.screenTerms.map { $0.kbps as Any } ?? NSNull(),
                "epoch": voice.keyEpoch.map { $0 as Any } ?? NSNull(),
                "focus": voice.focus.map { $0 as Any } ?? NSNull(),
                "speaking": Array(voice.speaking),
                "videos": voice.videos.map { ["id": $0.id, "userId": $0.userId, "source": $0.source == .screen ? "screen" : "camera", "local": $0.local, "sound": $0.sound] },
                "systemCall": voice.systemCallReport,
                "output": CallOutput.shared.report,
                "watch": voice.watch != nil,
                "watching": voice.watching != nil,
                "playerPhase": voice.playerPhase.map { $0 as Any } ?? NSNull(),
                "awake": UIApplication.shared.isIdleTimerDisabled,
            ]
            return Self.json(state)
        case "voiceReport":
            return VoiceTesting.report()
        case "telegramCallAudio":
            // Whether a call's sound stays on when its audio starts before the call's factory is made.
            return TelegramCallFixtures.audio()
        case "telegramCallOffers":
            // The offers a Telegram call's peer connection makes here, in each shape, for the core's tests.
            return await TelegramCallFixtures.offers()
        case "telegramCallAnswers":
            // The core's answers to them, in `path`, set on real peer connections, and what was taken.
            return await TelegramCallFixtures.check(command.path ?? "")
        case "telegramCallState":
            // The Telegram call as this device has it.
            guard let voice = model?.voice else { return "{}" }
            let state: [String: Any] = [
                "status": "\(voice.status)",
                "telegram": voice.isTelegram,
                "state": voice.telegram?.state ?? NSNull(),
                "emoji": voice.telegram?.emoji ?? [],
                "rating": voice.telegramRating != nil,
                "takesCalls": voice.telegramTakesCalls.map { $0 as Any } ?? NSNull(),
            ]
            return Self.json(state)
        case "voiceStats":
            // What the stream stats show, as text. The first call only starts reading.
            guard let voice = model?.voice else { return "" }
            let reader = statsReader ?? StreamStats()
            statsReader = reader
            return StreamStats.asText(voice.readStats(reader))
        case "drift":
            return connection?.driftReports.joined(separator: "\n") ?? ""
        case "clearRead":
            // Asks the server at `path` which chats it still counts this device as showing, and clears the rest, as a silent push has the app do.
            guard let server = model?.servers.values.first(where: { $0.entry.url == command.path }) else { return "no-server" }
            return String(await clearRead(serverId: server.entry.id))
        case "telegramPush":
            // A push of Telegram's, its JSON in `path`, cleared from as the extension does; says how many notifications it cleared.
            // An encrypted one, and those iOS showed as they came, are opened with the key in `channel`, in base64url, as TDLib
            // makes it, in place of the app's.
            let keys = command.channel.flatMap(TelegramPushCrypto.base64url).flatMap { TelegramPushCrypto.Key(id: TelegramPushCrypto.Key.id(of: $0), key: $0) }.map { [$0] }
            guard let path = command.path, let info = (try? JSONSerialization.jsonObject(with: Data(path.utf8))) as? [AnyHashable: Any],
                  let push = TelegramPush(info, keys: keys) else { return "not-telegram" }
            return String(await TelegramPush.clear(push, keys: keys))
        case "clearNotifications":
            // So a test sees only its own notifications.
            UNUserNotificationCenter.current().removeAllDeliveredNotifications()
            return "cleared"
        case "deliveredNotifications":
            return String(await UNUserNotificationCenter.current().deliveredNotifications().count)
        case "notifications":
            // Each one shown, with its message and when, and whether a push brought it or the app showed it itself.
            let shown = await UNUserNotificationCenter.current().deliveredNotifications().map { notification -> [String: Any] in
                let info = notification.request.content.userInfo
                let pushed = PushStore.open(info)
                return [
                    "groupId": info["groupId"] as? String ?? pushed?.groupId ?? "",
                    "messageId": info["messageId"] as? String ?? pushed?.messageId ?? "",
                    "pushed": pushed != nil,
                    "at": Int(notification.date.timeIntervalSince1970 * 1000),
                ]
            }
            return Self.json(shown)
        case "pushKeys":
            // So a test can open what the server pushes here: each registration's key, by its ID.
            let keys = PushStore.registrations().mapValues { $0.key.base64EncodedString() }
            return Self.json(keys)
        case "notificationsAllowed":
            let status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
            return [.authorized, .provisional, .ephemeral].contains(status) ? "yes" : "no"
        default:
            return "unknown"
        }
    }

    /// A reply that's JSON, with its keys in order.
    private static func json(_ value: Any) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]) else { return value is [Any] ? "[]" : "{}" }
        return String(decoding: data, as: UTF8.self)
    }
}

/// A host command, as the control channel hands it over, with what each kind of command takes.
struct ControlCommand {
    let name: String?
    let password: String?
    let account: Int?
    /// A server's address, a file's path or a push's JSON, as the command has it.
    let path: String?
    /// A conversation's key, a voice channel's ID or a key for Telegram's pushes.
    let channel: String?
    let on: Bool?
    let caller: String?
    let startedAt: Int?

    init(_ raw: Data) {
        let command = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any] ?? [:]
        name = command["command"] as? String
        password = command["password"] as? String
        account = command["account"] as? Int
        path = command["path"] as? String
        channel = command["channel"] as? String
        on = command["on"] as? Bool
        caller = command["caller"] as? String
        startedAt = command["startedAt"] as? Int
    }
}
#endif
