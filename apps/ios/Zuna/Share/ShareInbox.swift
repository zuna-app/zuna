import Foundation
import UIKit
import ZunaModels

/// The app's side of sharing into Zuna while it runs: the share extension
/// can't run a core of its own then (`CoreLock`), so it asks the app which
/// chats there are, and hands it what to send (`ShareMailbox`).
@MainActor
final class ShareInbox {
    private let model: AppModel
    private let core: CoreConnection
    private let deviceKey: Data
    private var observers: [DarwinObserver] = []
    private var sending = 0
    /// Called once the last request handed over has gone, so the app can go to sleep.
    var onIdle: (() -> Void)?
    /// Starts the linked Telegram account's TDLib for a request to one of its chats, even with the
    /// app out of sight, as the request's background task keeps it running.
    var startTelegram: (() -> Void)?

    init(model: AppModel, core: CoreConnection, deviceKey: Data) {
        self.model = model
        self.core = core
        self.deviceKey = deviceKey
    }

    /// Requests are answered only while the app holds the core.
    var listening = false {
        didSet {
            guard listening != oldValue else { return }
            if listening {
                observers = [
                    DarwinObserver(ShareMailbox.askTargets) { [weak self] in self?.answerTargets() },
                    DarwinObserver(ShareMailbox.send) { [weak self] in self?.takeRequests() },
                ]
                // One left while the app was coming back.
                takeRequests()
            } else {
                observers = []
            }
        }
    }

    /// Whether a request handed over is still being sent.
    var busy: Bool { sending > 0 }

    private func answerTargets() {
        guard listening else { return }
        // An opened backup is only read, so nothing is shared to one.
        let servers = model.order.compactMap { model.servers[$0] }.filter { !$0.entry.isArchive }.map { server in
            ShareServer(entry: server.entry, selfId: server.me?.userId, users: server.users, conversations: server.conversations, channels: server.channels, hidden: server.prefs.hidden)
        }
        do {
            try ShareMailbox.write(servers, to: ShareMailbox.targetsFile, deviceKey: deviceKey)
            ShareMailbox.post(ShareMailbox.targetsReady)
        } catch {
            // The extension stops waiting and says Zuna didn't answer.
        }
    }

    /// Keeps the linked Telegram account's chats where the share extension finds them while the app
    /// sleeps (docs/IOS_TELEGRAM_SHARE_PLAN.md), as the app goes to sleep, or erases them with the
    /// account: sealed, without what was said in them.
    func keepTelegramTargets() {
        guard let server = model.servers[ServerEntry.telegram] else { return ShareMailbox.forgetTelegramTargets() }
        let kept = ShareServer(entry: server.entry, selfId: server.me?.userId, users: server.users, conversations: server.conversations, channels: [], hidden: server.prefs.hidden).keptForTheSheet()
        guard let file = try? ShareMailbox.telegramTargetsFile else { return }
        try? ShareMailbox.write(kept, to: file, deviceKey: deviceKey)
    }

    private func takeRequests() {
        guard listening else { return }
        for folder in ShareMailbox.waitingRequests() {
            let taken = folder.appendingPathComponent("taken")
            // Renaming it is what takes it, so the extension can tell it was.
            guard (try? FileManager.default.moveItem(at: folder.appendingPathComponent("request"), to: taken)) != nil else { continue }
            guard let request = try? ShareMailbox.read(ShareRequest.self, from: taken, deviceKey: deviceKey) else {
                try? ShareMailbox.write(ShareResult(error: t("share.unreadable")), to: folder.appendingPathComponent("result"), deviceKey: deviceKey)
                ShareMailbox.post(ShareMailbox.sent)
                continue
            }
            sending += 1
            let task = UIApplication.shared.beginBackgroundTask(withName: "Send what was shared")
            if request.targets.contains(where: { $0.serverId == ServerEntry.telegram }) { startTelegram?() }
            Task {
                var result = ShareResult()
                do {
                    try await ShareSender.send(request, through: core)
                } catch {
                    result.error = ErrorText.describe(error)
                }
                try? ShareMailbox.write(result, to: folder.appendingPathComponent("result"), deviceKey: deviceKey)
                ShareMailbox.post(ShareMailbox.sent)
                await ShareSender.suggest(request, through: core)
                sending -= 1
                if sending == 0 { onIdle?() }
                UIApplication.shared.endBackgroundTask(task)
            }
        }
    }
}
