import PhotosUI
import SwiftUI
import ZunaModels

extension PhotosPickerItem {
    /// A picture picked for a profile, a group, a bot or a server, as the file it's set as: made
    /// small off the main actor, as reading a large photo takes a moment. Nil when the picker gave none.
    func avatarFile() async throws -> WireFile? {
        guard let media = try await loadTransferable(type: PickedMedia.self) else { return nil }
        let url = media.url
        return try await Task.detached(priority: .userInitiated) { try OutgoingFiles.avatar(from: url) }.value
    }
}
