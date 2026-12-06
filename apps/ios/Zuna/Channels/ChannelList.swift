import SwiftUI
import ZunaModels

extension ChannelType {
    /// "#" for text, a speaker for voice, as in Discord.
    var symbol: String { self == .voice ? "speaker.wave.2.fill" : "number" }
}

extension ChannelView {
    /// What it's called, or why it can't be said.
    var title: String { name.isEmpty ? (unreadable ? t("channels.unreadable") : t("channels.untitled")) : name }
}

extension AppModel {
    /// Deletes a channel for everyone, and closes it if it's open.
    func deleteChannel(_ channel: ChannelView, on serverId: String) {
        Task {
            do {
                try await core.session(serverId).deleteChannel(channel.id)
                if chatPath.first == .chat(channel.key) { chatPath = [] }
            } catch {
                toast(ErrorText.describe(error), .error)
            }
        }
    }
}

/// A channel where a picture would be, such as among the chats to forward to.
struct ChannelIcon: View {
    let type: ChannelType
    let size: CGFloat

    var body: some View {
        Image(systemName: type.symbol)
            .font(.system(size: size * 0.45, weight: .semibold))
            .foregroundStyle(Theme.text1)
            .frame(width: size, height: size)
            .background(Theme.bg4, in: .circle)
            .accessibilityHidden(true)
    }
}

/// What the list asks of its chat list for a channel: edit it, delete it, mute it,
/// or make a new one under a heading.
struct ChannelListActions {
    var create: (_ type: ChannelType, _ category: String) -> Void
    var edit: (_ channel: ChannelView) -> Void
    var delete: (_ channel: ChannelView) -> Void
    var mute: (_ channel: ChannelView) -> Void
}

/// The server's channels at the top of the chat list, as on the desktop: uppercase
/// headings that fold, "#" and speaker rows, a white mark for unread and a red count
/// of mentions, and who's in each voice channel. Rows of the list it's in.
struct ChannelRows: View {
    @Environment(AppModel.self) private var model
    @Environment(VoiceModel.self) private var voice
    let server: AppModel.ServerState
    let query: String
    /// The open chat stays marked, beside the list on an iPad.
    let sidebar: Bool
    let actions: ChannelListActions
    @State private var collapsed = AppSettings.collapsedCategories
    /// A voice channel tapped during a call, which coming into would end the call: asked first.
    @State private var leavingCallFor: ChannelView?
    /// Someone under a voice channel whose sheet is open: how loud they are, and what an admin can do.
    @State private var shownMember: VoiceMember?

    private struct Heading: Identifiable {
        let name: String
        /// The heading its channels give themselves, or empty for the one their type goes under.
        let category: String
        /// What its add button makes.
        let type: ChannelType
        var channels: [ChannelView]
        var id: String { name }
    }

    var body: some View {
        let needle = query.trimmingCharacters(in: .whitespaces).lowercased()
        let shown = needle.isEmpty ? server.channels : server.channels.filter { $0.name.lowercased().contains(needle) }
        let all = headings(shown)
        ForEach(all) { heading in
            let folded = collapsed.contains(foldKey(heading.name)) && needle.isEmpty
            headingRow(heading, folded: folded, first: heading.id == all.first?.id)
            // A folded heading keeps showing what mentions you.
            ForEach(folded ? heading.channels.filter { ($0.conversation?.unreadMentions ?? 0) > 0 } : heading.channels) { channel in
                row(channel)
                ForEach(occupants(channel), id: \.deviceId) { member in
                    occupantRow(member)
                }
            }
        }
        if server.channels.isEmpty, server.may(.channelsManage), needle.isEmpty {
            Button {
                actions.create(.text, "")
            } label: {
                Label(t("channels.new"), systemImage: "plus")
                    .font(.subheadline.weight(.medium))
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .buttonStyle(.borderless)
            .listRowInsets(EdgeInsets(top: 10, leading: 16, bottom: 10, trailing: 14))
            .listRowBackground(Theme.bg0)
            .listRowSeparator(.hidden)
            .accessibilityIdentifier(A11y.Channels.newChannel)
        }
    }

    /// A heading folded here, by server, as two servers can have headings of the same name.
    private func foldKey(_ heading: String) -> String {
        "\(server.entry.id)/\(heading)"
    }

    /// A channel's own heading if it has one, or one for its type, in the order they come up.
    private func headings(_ channels: [ChannelView]) -> [Heading] {
        var headings: [Heading] = []
        for channel in channels {
            let name = channel.category.isEmpty ? (channel.type == .voice ? t("channels.voiceChannels") : t("channels.textChannels")) : channel.category
            if let index = headings.firstIndex(where: { $0.name == name }) {
                headings[index].channels.append(channel)
            } else {
                headings.append(Heading(name: name, category: channel.category, type: channel.type, channels: [channel]))
            }
        }
        return headings
    }

    /// The first heading sits close under what's above the list; the rest keep a gap between groups.
    private func headingRow(_ heading: Heading, folded: Bool, first: Bool) -> some View {
        HStack(spacing: 4) {
            Button {
                withAnimation(model.reduceMotion ? nil : .snappy(duration: 0.2)) {
                    let key = foldKey(heading.name)
                    if collapsed.contains(key) { collapsed.remove(key) } else { collapsed.insert(key) }
                }
                AppSettings.collapsedCategories = collapsed
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "chevron.down")
                        .font(.system(size: 9, weight: .heavy))
                        .rotationEffect(.degrees(folded ? -90 : 0))
                    Text(heading.name.uppercased())
                        .font(.caption.weight(.semibold))
                        .tracking(0.4)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.borderless)
            .accessibilityValue(folded ? t("channels.list.folded") : t("channels.list.open"))
            .accessibilityIdentifier(A11y.Channels.heading(heading.name))
            if server.may(.channelsManage) {
                Button {
                    actions.create(heading.type, heading.category)
                } label: {
                    Image(systemName: "plus")
                        .font(.system(size: 14, weight: .semibold))
                        .frame(width: 30, height: 26)
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(t("channels.newIn", ["heading": heading.name]))
                .accessibilityIdentifier(A11y.Channels.add(heading.name))
            }
        }
        .foregroundStyle(Theme.channelMuted)
        .listRowInsets(EdgeInsets(top: first ? 4 : 12, leading: 14, bottom: 2, trailing: 10))
        .listRowBackground(Theme.bg0)
        .listRowSeparator(.hidden)
    }

    private func row(_ channel: ChannelView) -> some View {
        let conversation = channel.conversation
        // A voice channel is somewhere to go, not something to read, so only a mention marks one.
        let unread = channel.type == .text && (conversation?.unread ?? 0) > 0 && conversation?.muted != true
        let mentions = conversation?.unreadMentions ?? 0
        let open = sidebar && model.chatPath.first == .chat(channel.key)
        let count = occupants(channel).count
        // The voice channel this device is in, as on the desktop.
        let connected = voice.inCall && voice.serverId == server.entry.id && voice.channelId == channel.id
        return Button {
            openChannel(channel)
        } label: {
            HStack(spacing: 8) {
                Image(systemName: channel.type.symbol)
                    .font(.system(size: 17, weight: .medium))
                    .frame(width: 24)
                    .accessibilityHidden(true)
                Text(channel.title)
                    .font(.body.weight(unread || open ? .semibold : .medium))
                    .lineLimit(1)
                if channel.restricted {
                    Image(systemName: "lock.fill")
                        .font(.caption2)
                        .accessibilityLabel(t("channels.private"))
                }
                if conversation?.muted == true {
                    Image(systemName: "bell.slash.fill")
                        .font(.caption2)
                        .accessibilityLabel(t("channels.list.muted"))
                }
                Spacer(minLength: 6)
                if channel.type == .voice, channel.userLimit > 0 {
                    Text("\(count)/\(channel.userLimit)")
                        .font(.caption.weight(.medium))
                        .monospacedDigit()
                        .padding(.horizontal, 6)
                        .frame(height: 18)
                        .background(Theme.bg3, in: .capsule)
                }
                if mentions > 0 {
                    Text(mentions > 99 ? "99+" : "\(mentions)")
                        .font(.caption.weight(.bold))
                        .monospacedDigit()
                        .foregroundStyle(.white)
                        .padding(.horizontal, 6)
                        .frame(minWidth: 20, minHeight: 20)
                        .background(Theme.red, in: .capsule)
                        .accessibilityLabel(t("channels.mentions", ["count": mentions]))
                }
            }
            .foregroundStyle(connected ? Theme.green : unread || open ? Theme.text1 : conversation?.muted == true ? Theme.text3 : Theme.channelMuted)
            .padding(.horizontal, 8)
            .frame(minHeight: 40)
            .background(open ? Theme.bg3 : .clear, in: .rect(cornerRadius: 8))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(channel.unreadable)
        // The white mark at the edge, as in Discord.
        .overlay(alignment: .leading) {
            if unread {
                UnevenRoundedRectangle(bottomTrailingRadius: 4, topTrailingRadius: 4)
                    .fill(Theme.text1)
                    .frame(width: 4, height: 8)
                    .offset(x: -8)
            }
        }
        .listRowInsets(EdgeInsets(top: 1, leading: 8, bottom: 1, trailing: 8))
        .listRowBackground(Theme.bg0)
        .listRowSeparator(.hidden)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(open || connected ? .isSelected : [])
        .accessibilityValue(connected ? t("channels.list.connected") : unread ? t("channels.list.unread") : "")
        .accessibilityIdentifier(A11y.Channels.row(channel.id))
        // Nothing in an opened backup is read, muted or changed: its channels are only opened.
        .swipeActions(edge: .leading, allowsFullSwipe: true) {
            if let conversation, conversation.unread > 0, !server.entry.isArchive {
                Button {
                    model.markChatRead(channel.key, on: server.entry.id)
                } label: {
                    Label(t("channels.list.read"), systemImage: "message.fill")
                }
                .tint(model.settings.accent.color)
            }
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if let conversation, !server.entry.isArchive {
                Button {
                    if conversation.muted { model.unmute(channel.key, on: server.entry.id) } else { actions.mute(channel) }
                } label: {
                    Label(conversation.muted ? t("common.unmute") : t("common.mute"), systemImage: conversation.muted ? "speaker.wave.2.fill" : "speaker.slash.fill")
                }
                .tint(Theme.amber)
            }
        }
        .contextMenu { menu(channel) }
        .confirmationDialog(
            t("channels.list.leaveCallConfirm", ["name": channel.title]),
            isPresented: Binding(get: { leavingCallFor?.id == channel.id }, set: { if !$0 { leavingCallFor = nil } }),
            titleVisibility: .visible
        ) {
            Button(t("channels.list.leaveCall")) { join(channel) }
        }
    }

    @ViewBuilder
    private func menu(_ channel: ChannelView) -> some View {
        if let conversation = channel.conversation, !server.entry.isArchive {
            if conversation.unread > 0 {
                Button(t("channels.list.markAsRead"), systemImage: "checkmark.message") { model.markChatRead(channel.key, on: server.entry.id) }
            }
            if conversation.muted {
                Button(t("common.unmute"), systemImage: "speaker.wave.2") { model.unmute(channel.key, on: server.entry.id) }
            } else {
                Menu {
                    MuteButtons(conversationKey: channel.key, serverId: server.entry.id)
                } label: {
                    Label(t("common.mute"), systemImage: "speaker.slash")
                }
            }
        }
        if server.may(.channelsManage) {
            Divider()
            Button(t("channels.edit"), systemImage: "pencil") { actions.edit(channel) }
            Button(t("channels.delete"), systemImage: "trash", role: .destructive) { actions.delete(channel) }
        }
    }

    /// Who's in a voice channel, in the order they came.
    private func occupants(_ channel: ChannelView) -> [VoiceMember] {
        guard channel.type == .voice else { return [] }
        return server.voice.values.filter { $0.channelId == channel.id }.sorted { $0.since < $1.since }
    }

    /// Someone in a voice channel, under it, ringed while they speak. A tap on someone else opens what a
    /// long press on their tile in the call does, from outside the channel too, and a long press on this
    /// person's own row, while this device is the one there, has what the buttons below the call do.
    private func occupantRow(_ member: VoiceMember) -> some View {
        let user = server.users[member.userId]
        let name = user?.displayName ?? t("notify.someone")
        let isSelf = member.userId == server.me?.userId
        // Who's talking shows only to those in the same call, as only they hear it.
        let inThisCall = voice.status == .connected && voice.serverId == server.entry.id && voice.channelId == member.channelId
        let speaking = inThisCall && voice.speaking.contains(member.userId) && !(isSelf && voice.micOff)
        return HStack(spacing: 8) {
            AvatarView(name: name, seed: member.userId, source: user?.avatar.map { .avatar($0, serverId: server.entry.id) } ?? .none, size: 22)
                .overlay {
                    Circle().strokeBorder(speaking ? Theme.green : .clear, lineWidth: 2).padding(-2)
                }
            Text(name)
                .font(.subheadline)
                .foregroundStyle(Theme.text2)
                .lineLimit(1)
            Spacer(minLength: 4)
            if member.screen {
                Text(t("voice.live"))
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 5)
                    .frame(height: 16)
                    .background(Theme.red, in: .rect(cornerRadius: 4))
            }
            if member.camera {
                Image(systemName: "video.fill").font(.caption2).accessibilityLabel(t("voice.status.cameraOn"))
            }
            if member.serverMuted {
                Image(systemName: "mic.slash.fill").font(.caption2).foregroundStyle(Theme.red).accessibilityLabel(t("voice.panel.adminMuted"))
            } else if member.muted && !member.deafened {
                Image(systemName: "mic.slash.fill").font(.caption2).accessibilityLabel(t("voice.stats.muted"))
            }
            if member.deafened {
                Image(systemName: "speaker.slash.fill").font(.caption2).accessibilityLabel(t("voice.status.deafened"))
            }
            if !isSelf, voice.localMutes.contains(member.userId) {
                Image(systemName: "speaker.zzz.fill").font(.caption2).accessibilityLabel(t("voice.tile.mutedForYou"))
            }
        }
        .foregroundStyle(Theme.channelMuted)
        .padding(.leading, 40)
        .frame(minHeight: 30)
        .contentShape(.rect)
        .onTapGesture { if !isSelf { shownMember = member } }
        .contextMenu {
            // On their own row, only while this device is the one there: another of their devices is nothing to do with this one.
            if isSelf, inThisCall {
                if !voice.serverMuted, !voice.noMic {
                    Button(voice.micOff ? t("voice.controls.unmute") : t("voice.controls.mute"), systemImage: voice.micOff ? "mic.fill" : "mic.slash.fill") { voice.toggleMute() }
                }
                Button(voice.deafened ? t("voice.controls.undeafen") : t("voice.controls.deafen"), systemImage: voice.deafened ? "speaker.wave.2.fill" : "speaker.slash.fill") { voice.toggleDeafen() }
            }
        }
        .sheet(isPresented: Binding(get: { shownMember?.deviceId == member.deviceId }, set: { if !$0 { shownMember = nil } })) {
            MemberSheet(server: server, member: member)
        }
        .listRowInsets(EdgeInsets(top: 0, leading: 8, bottom: 0, trailing: 16))
        .listRowBackground(Theme.bg0)
        .listRowSeparator(.hidden)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isSelf ? [] : .isButton)
        .accessibilityIdentifier(A11y.Channels.occupant(member.deviceId))
    }

    private func openChannel(_ channel: ChannelView) {
        // An opened backup has no voice: a voice channel there is only its chat, as the file kept it.
        guard channel.type == .text || server.entry.isArchive else {
            // Tapping a voice channel is coming into it, as in Discord, or opening the call already there.
            guard (server.info?.voice ?? 0) > 0 else {
                model.toast(t("channels.noMediaServerJoin"))
                return
            }
            // A call with someone ends for good, unlike moving between voice channels, so that's asked.
            let here = voice.serverId == server.entry.id && voice.channelId == channel.id
            if voice.inCall, voice.isCall, !here {
                leavingCallFor = channel
                return
            }
            join(channel)
            return
        }
        model.openChat(channel.key)
    }

    private func join(_ channel: ChannelView) {
        let serverId = server.entry.id
        Task { await voice.join(serverId: serverId, channelId: channel.id) }
    }
}
