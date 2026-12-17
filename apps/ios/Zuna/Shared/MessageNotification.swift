import Foundation
import ImageIO
import Intents
import UIKit
import UserNotifications
import ZunaModels

/// How a message's notification looks: the desktop's words, laid out as a
/// conversation with the sender's picture (and a group's name and picture), as
/// Messages and Telegram show them. Built by the notification extension, and
/// in Debug builds by the app too, for the simulator, where `simctl push`
/// skips the extension.
enum MessageNotification {
    /// With `reaction`, it's someone's reaction to the person's message, which says so where it says only who.
    static func content(for preview: PushPreview, settings: NotificationSettings, base: UNMutableNotificationContent, reaction: Bool = false) async -> UNNotificationContent {
        base.userInfo["serverId"] = preview.serverId
        // A chat read elsewhere before this was sent doesn't take it away.
        if let sentAt = preview.sentAt { base.userInfo["sentAt"] = sentAt }
        // Whose it is, which an edit of it has to be too.
        if let sender = preview.sender { base.userInfo["senderId"] = sender.id }
        if let key = preview.conversationKey {
            base.threadIdentifier = "\(preview.serverId)/\(key)"
            base.userInfo["conversationKey"] = key
        }
        switch settings.preview {
        case .none:
            // Only that something arrived: no names, no pictures.
            return base
        case .sender:
            base.title = preview.title
            base.body = t(reaction ? "notify.newReaction" : "notify.newMessage")
        case .full:
            base.title = preview.title
            base.body = preview.body
        }
        // A message that can't be read is laid out as its chat's, as its title names it: the picture of
        // the person it's with, or of the group, in place of the app's icon.
        guard let sender = preview.sender ?? preview.chat else { return base }

        let person = INPerson(
            personHandle: INPersonHandle(value: sender.id, type: .unknown),
            nameComponents: nil,
            displayName: sender.name,
            // Without an image iOS shows the app's icon, so someone with no picture gets the list's initials.
            image: INImage(imageData: picture(sender.picture) ?? placeholder(name: sender.name, seed: sender.id)),
            contactIdentifier: nil,
            customIdentifier: sender.id
        )
        let me = INPerson(
            personHandle: INPersonHandle(value: "me", type: .unknown),
            nameComponents: nil,
            displayName: nil,
            image: nil,
            contactIdentifier: nil,
            customIdentifier: nil,
            isMe: true
        )
        // In a group the layout names the sender, so the text goes without it.
        if settings.preview == .full, preview.group != nil, let text = preview.text { base.body = text }
        // The intent is what the system keeps, for its suggestions and Siri, so it says who and where and
        // never what: the words a notification shows are its own body, which goes when it's cleared.
        let intent = INSendMessageIntent(
            recipients: preview.group == nil ? [me] : [me, person],
            outgoingMessageType: .outgoingMessageText,
            content: nil,
            speakableGroupName: preview.group.map { INSpeakableString(spokenPhrase: $0.name) },
            conversationIdentifier: base.threadIdentifier,
            serviceName: nil,
            sender: person,
            attachments: nil
        )
        // A group without a picture shows the sender's.
        if let image = picture(preview.group?.picture) {
            intent.setImage(INImage(imageData: image), forParameterNamed: \.speakableGroupName)
        }
        let interaction = INInteraction(intent: intent, response: nil)
        interaction.direction = .incoming
        try? await interaction.donate()
        return (try? base.updating(from: intent)) ?? base
    }

    /// A message on the linked Telegram account, from the push or from the engine while the app
    /// runs, laid out as a server's are: the chat as the one it's from, with its picture as the app
    /// keeps it (`TelegramPictures`), or its initials, and "(Telegram)" after its name, so it's never
    /// taken for a Zuna chat's. A group's says who wrote in its text, as the desktop's does.
    static func telegram(_ content: UNMutableNotificationContent, chatId: String, name: String, conversationKey: String?, settings: NotificationSettings) async -> UNNotificationContent {
        guard settings.preview != .none else { return content }
        let id = "telegram/\(chatId)"
        let chat = INPerson(
            personHandle: INPersonHandle(value: id, type: .unknown),
            nameComponents: nil,
            displayName: TelegramPush.titled(name),
            image: INImage(imageData: TelegramPictures.picture(chatId) ?? placeholder(name: name, seed: chatId)),
            contactIdentifier: nil,
            customIdentifier: id
        )
        let me = INPerson(
            personHandle: INPersonHandle(value: "me", type: .unknown),
            nameComponents: nil,
            displayName: nil,
            image: nil,
            contactIdentifier: nil,
            customIdentifier: nil,
            isMe: true
        )
        let intent = INSendMessageIntent(
            recipients: [me],
            outgoingMessageType: .outgoingMessageText,
            // Without the message, as a server's: the system keeps what's donated.
            content: nil,
            speakableGroupName: nil,
            conversationIdentifier: conversationKey.map { "\(TelegramPush.serverId)/\($0)" } ?? id,
            serviceName: nil,
            sender: chat,
            attachments: nil
        )
        let interaction = INInteraction(intent: intent, response: nil)
        interaction.direction = .incoming
        try? await interaction.donate()
        return (try? content.updating(from: intent)) ?? content
    }

    /// The size pictures are drawn at, as the system shows them at most.
    private static let side = 256

    /// A picture as a notification can show it: a small PNG of its first frame,
    /// whatever the file was, as iOS shows its app icon in place of a WebP, which
    /// the web app makes.
    private static func picture(_ base64: String?) -> Data? {
        base64.flatMap { Data(base64Encoded: $0) }.flatMap { small($0) }
    }

    /// The same, from the file's bytes; or a JPEG, a tenth of the size, for a photo kept a while.
    static func small(_ data: Data, jpeg: Bool = false) -> Data? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                  kCGImageSourceCreateThumbnailFromImageAlways: true,
                  kCGImageSourceCreateThumbnailWithTransform: true,
                  kCGImageSourceThumbnailMaxPixelSize: side,
              ] as CFDictionary) else { return nil }
        return jpeg ? UIImage(cgImage: image).jpegData(compressionQuality: 0.85) : UIImage(cgImage: image).pngData()
    }

    /// Initials on the color the chat list gives them (`AvatarView`).
    private static func placeholder(name: String, seed: String) -> Data {
        let rgb = Format.avatarColors[Format.colorIndex(seed, count: Format.avatarColors.count)]
        let color = UIColor(red: CGFloat(rgb >> 16 & 0xFF) / 255, green: CGFloat(rgb >> 8 & 0xFF) / 255, blue: CGFloat(rgb & 0xFF) / 255, alpha: 1)
        let size = CGSize(width: side, height: side)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).pngData { context in
            color.setFill()
            context.fill(CGRect(origin: .zero, size: size))
            let initials = Format.initials(name) as NSString
            let attributes: [NSAttributedString.Key: Any] = [
                .font: UIFont.systemFont(ofSize: size.width * 0.38, weight: .semibold),
                .foregroundColor: UIColor.white,
            ]
            let text = initials.size(withAttributes: attributes)
            initials.draw(at: CGPoint(x: (size.width - text.width) / 2, y: (size.height - text.height) / 2), withAttributes: attributes)
        }
    }
}
