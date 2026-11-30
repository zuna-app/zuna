import SwiftUI
import ZunaModels

/// The linked Telegram account's picture, where a server's would be: a drawing of Zuna's own, as
/// Telegram's terms keep its logo for its own apps, and as the desktop's rail draws it.
struct TelegramIcon: View {
    var size: CGFloat
    /// The symbol it's drawn with, which its tab wears too: not Chats' bubbles, nor Telegram's plane.
    static let symbol = "ellipsis.bubble.fill"

    var body: some View {
        Image(systemName: Self.symbol)
            .font(.system(size: size * 0.42, weight: .medium))
            .foregroundStyle(Theme.text1)
            .frame(width: size, height: size)
            .background(Theme.bg3, in: .rect(cornerRadius: size * 0.3, style: .continuous))
            .accessibilityLabel("Telegram")
    }
}

/// A server's picture, the Telegram account's drawing, or an opened backup's server's picture,
/// dimmed, with a drive on it, as the desktop's rail draws one.
struct ServerIcon: View {
    let entry: ServerEntry
    var size: CGFloat

    var body: some View {
        if entry.isTelegram {
            TelegramIcon(size: size)
        } else if entry.isArchive {
            AvatarView(name: entry.name, seed: entry.id, source: .serverIcon(entry), size: size, rounded: true)
                .opacity(0.5)
                .overlay(alignment: .bottomTrailing) {
                    Image(systemName: "externaldrive.fill")
                        .font(.system(size: size * 0.22, weight: .semibold))
                        .foregroundStyle(Theme.text1)
                        .frame(width: size * 0.42, height: size * 0.42)
                        .background(Theme.bg3, in: .circle)
                        .overlay(Circle().stroke(Theme.bg0, lineWidth: max(1.5, size * 0.04)))
                        .offset(x: size * 0.08, y: size * 0.08)
                }
                .accessibilityLabel(t("backups.mark"))
        } else {
            AvatarView(name: entry.name, seed: entry.url, source: .serverIcon(entry), size: size, rounded: true)
        }
    }
}
