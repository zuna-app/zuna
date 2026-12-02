import SwiftUI
import ZunaModels

/// Where the server's disk stands, which the core holds for its admins alone, while it's running
/// out or full, above the server's chats and channels as on the desktop (`.storage-banner`). It
/// stays until there's room again: there's nothing to put it away with.
struct StorageBanner: View {
    let storage: StorageStatus?

    var body: some View {
        if let storage, storage.needsAttention {
            let full = storage.level == "full"
            let sizes: [String: Any] = ["free": Format.bytes(storage.free), "total": Format.bytes(storage.total)]
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "externaldrive.fill.badge.exclamationmark")
                    .font(.subheadline)
                    .foregroundStyle(full ? Theme.red : Theme.amber)
                    .padding(.top, 1)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(full ? t("servers.storage.fullTitle") : t("servers.storage.lowTitle"))
                        .fontWeight(.semibold)
                        .foregroundStyle(Theme.text1)
                    Text(full ? t("servers.storage.fullBody", sizes) : t("servers.storage.lowBody", sizes))
                        .foregroundStyle(Theme.text2)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .font(.footnote)
            .padding(12)
            .background((full ? Theme.red : Theme.amber).opacity(0.13), in: .rect(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder((full ? Theme.red : Theme.amber).opacity(0.28)))
            .padding(.horizontal, 12)
            .padding(.bottom, 8)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(A11y.ChatList.storageBanner)
        }
    }
}
