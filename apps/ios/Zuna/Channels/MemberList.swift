import SwiftUI
import ZunaModels

extension AppModel.ServerState {
    /// Who can read a channel, which is everyone on the server, or, when Member doesn't see it,
    /// those whose role does, who are its roster (`only`), as the desktop lists them: those
    /// online, and you, first, then the rest, each by name. A bot only reads the channels it was
    /// given, so bots aren't among them: `Bots.inChat` has a channel's own.
    @MainActor func channelMembers(_ live: LiveState, only roster: Set<String>?) -> (online: [UserView], offline: [UserView]) {
        let people = users.values
            .filter { !$0.banned && !$0.deleted && $0.bot == nil && (roster?.contains($0.id) ?? true) }
            .sorted { $0.displayName.localizedCaseInsensitiveCompare($1.displayName) == .orderedAscending }
        let here = people.filter { live.isOnline($0) || $0.isSelf }
        return (here, people.filter { !live.isOnline($0) && !$0.isSelf })
    }
}

/// A channel's members beside its chat, as on the desktop's right, on an iPad with
/// room for them: those online under their roles, in the roles' order, and the rest of
/// them under Online, then everyone else, faded, each name in its role's colour, with a
/// crown for the owner.
/// A tap shows someone's profile, and a long press can also open a chat with them.
struct ChannelMemberList: View {
    @Environment(AppModel.self) private var model
    let server: AppModel.ServerState
    /// Who's on the channel's roster when Member doesn't see it, and so are its only members, or nil when everyone reads it.
    var only: Set<String>? = nil
    /// The bots in the channel that's open, which stand in a group of their own, without the dot.
    var bots: [UserView] = []
    let profile: (_ userId: String) -> Void

    static let width: CGFloat = 240

    var body: some View {
        let members = server.channelMembers(model.live(server.entry.id), only: only)
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 1) {
                if !bots.isEmpty {
                    heading(t("channels.members.bots", ["count": bots.count]))
                    ForEach(bots) { row($0, online: false, faded: false) }
                }
                ForEach(server.roles.grouped(members.online)) { group in
                    heading(group.heading)
                    ForEach(group.users) { row($0, online: true) }
                }
                if !members.offline.isEmpty {
                    heading(t("channels.members.offline", ["count": members.offline.count]))
                    ForEach(members.offline) { row($0, online: false) }
                }
            }
            .padding(.bottom, 20)
        }
        .frame(width: Self.width)
        .background(Theme.bg1)
        .overlay(alignment: .leading) { Rectangle().fill(Theme.line).frame(width: 1) }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(t("channels.members.title"))
        .accessibilityIdentifier(A11y.Channels.memberList)
    }

    private func heading(_ text: String) -> some View {
        Text(text.uppercased())
            .font(.caption.weight(.semibold))
            .kerning(0.3)
            .foregroundStyle(Theme.channelMuted)
            .lineLimit(1)
            .padding(.leading, 16)
            .padding(.trailing, 8)
            .padding(.top, 22)
            .padding(.bottom, 4)
            .accessibilityAddTraits(.isHeader)
    }

    private func row(_ user: UserView, online: Bool, faded: Bool? = nil) -> some View {
        Button {
            if !user.isSelf { profile(user.id) }
        } label: {
            HStack(spacing: 12) {
                AvatarView(name: user.displayName, seed: user.id, source: user.avatar.map { .avatar($0, serverId: server.entry.id) } ?? .none, size: 32, online: online)
                Text(user.displayName)
                    .font(.body.weight(.medium))
                    .foregroundStyle(server.nameColour(user.id))
                    .lineLimit(1)
                if user.bot != nil { BotBadge() }
                if user.role == .owner {
                    Image(systemName: "crown.fill")
                        .font(.caption)
                        .foregroundStyle(Color(hex: 0xF0B232))
                        .accessibilityLabel(t("channels.members.ownerLabel"))
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 8)
            .frame(height: 42)
            .opacity((faded ?? !online) ? 0.35 : 1)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 8)
        .contextMenu {
            if !user.isSelf {
                Button(t("details.member.profile"), systemImage: "person.crop.circle") { profile(user.id) }
                Button(t("details.member.message"), systemImage: "bubble.left") { model.openChat("user:\(user.id)") }
            }
        }
        .accessibilityIdentifier(A11y.Channels.listedMember(user.id))
    }
}

extension RoleGroup {
    /// What a member list says above them: their role's name, or Online for Member's, and how many.
    var heading: String {
        role.map { t("channels.members.role", ["name": $0.shownName, "count": users.count]) } ?? t("channels.members.online", ["count": users.count])
    }
}
