import PhotosUI
import SwiftUI
import ZunaModels

/// A chat's details, laid out like Telegram's profile pages, with what the
/// desktop's side panel shows: for a person, their profile, encryption and the
/// chat's settings; for a group, its picture and name, members and admin tools.
/// Under the name, a row for calls, notifications, search and pins.
struct ConversationDetails: View {
    let conversationKey: String

    @Environment(AppModel.self) private var model
    @Environment(VoiceModel.self) private var voice
    @State private var sheet: DetailsSheet?
    /// What a group's members may do, as set here, until the roster says so.
    @State private var memberMayWanted: [String]?
    @State private var memberMenu: String?
    @State private var choosingMute = false
    @State private var confirming: Confirmation?
    @State private var reporting: UserView?
    @State private var photo: PhotosPickerItem?
    @State private var choosingPhoto = false
    @State private var mediaCounts: MediaCounts?

    enum DetailsSheet: Identifiable {
        case verify(String), edit, addMembers, search

        var id: String {
            switch self {
            case let .verify(userId): "verify-\(userId)"
            case .edit: "edit"
            case .addMembers: "add"
            case .search: "search"
            }
        }
    }

    enum Confirmation: Identifiable {
        case leave, delete, remove(String)

        var id: String {
            switch self {
            case .leave: "leave"
            case .delete: "delete"
            case let .remove(userId): "remove-\(userId)"
            }
        }
    }

    var body: some View {
        Group {
            if let server = model.activeServer, let conversation = server.conversations.first(where: { $0.key == conversationKey }) {
                content(server, conversation)
            } else {
                ContentUnavailableView(t("details.unavailable"), systemImage: "person.crop.circle.badge.questionmark")
            }
        }
        .background(Theme.bg0)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func content(_ server: AppModel.ServerState, _ conversation: ConversationView) -> some View {
        let serverId = server.entry.id
        let selfId = server.me?.userId ?? ""
        let peer = conversation.peerId.flatMap { server.users[$0] }
        let isSelf = conversation.peerId == selfId
        // Nothing in an opened backup can be changed, whoever was its admin, and its people have no keys here to check.
        let archive = server.entry.isArchive
        let editsDetails = may(.groupDetails, server, conversation)
        let adds = may(.groupAdd, server, conversation)
        let manages = may(.groupManage, server, conversation)
        return List {
            Section {
                header(server, conversation, peer: peer, isSelf: isSelf, editsDetails: editsDetails)
                    // The buttons as wide as the cards under them.
                    .listRowInsets(EdgeInsets(top: 12, leading: 0, bottom: 12, trailing: 0))
            }
            .listRowBackground(Color.clear)
            about(conversation, peer: peer, isSelf: isSelf)

            if archive {
                ArchiveCard()
                sharedMedia(server, conversation)
                if conversation.kind == .group {
                    members(server, conversation, selfId: selfId, adds: false, manages: false)
                }
            } else if conversation.kind == .group {
                Section {
                    Label(t("details.group.serverSees"), systemImage: "lock.fill")
                        .font(.footnote)
                        .foregroundStyle(Theme.text2)
                }
                .listRowBackground(Theme.bg2)
                sharedMedia(server, conversation)
                members(server, conversation, selfId: selfId, adds: adds, manages: manages)
                if manages {
                    Section {
                        SavingToggle(value: conversation.historyVisible) { value in
                            try await model.core.session(serverId).updateGroupMeta(conversation.groupId ?? "", GroupMetaChanges(), historyVisible: value)
                        } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(t("groups.new.history"))
                                Text(t("details.group.historyHint")).font(.caption).foregroundStyle(Theme.text3)
                            }
                        }
                        .accessibilityIdentifier(A11y.Details.history)
                    }
                    .listRowBackground(Theme.bg2)
                    membersMay(serverId, conversation)
                }
            } else if let peer, !isSelf {
                Section(t("details.encryption.title")) {
                    Button {
                        sheet = .verify(peer.id)
                    } label: {
                        HStack(spacing: 12) {
                            Image(systemName: peer.trust == .verified ? "checkmark.shield.fill" : peer.trust == .changed ? "exclamationmark.shield.fill" : "shield")
                                .font(.title2)
                                .foregroundStyle(peer.trust == .verified ? Theme.green : peer.trust == .changed ? Theme.amber : Theme.text2)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(peer.trust == .verified ? t("details.encryption.verified") : peer.trust == .changed ? t("details.encryption.changed") : t("details.encryption.notVerified"))
                                    .font(.body.weight(.semibold))
                                    .foregroundStyle(Theme.text1)
                                Text(peer.trust == .verified ? t("details.encryption.verifiedHint") : t("details.encryption.compareHint"))
                                    .font(.footnote)
                                    .foregroundStyle(Theme.text2)
                            }
                            Spacer()
                            Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Theme.text3)
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier(A11y.Details.trust)
                }
                .listRowBackground(Theme.bg2)
            }
            if !archive {
                details(server, conversation, peer: peer, isSelf: isSelf, manages: manages)
            }
        }
        .scrollContentBackground(.hidden)
        .accessibilityIdentifier(A11y.Details.screen)
        .task(id: model.chatChange(serverId, conversation)) {
            guard let groupId = conversation.groupId else {
                mediaCounts = nil
                return
            }
            // New messages come in bursts as history arrives, so counting again waits for a quiet moment.
            if mediaCounts != nil { try? await Task.sleep(for: .milliseconds(150)) }
            guard !Task.isCancelled, let counts = try? await model.core.session(serverId).mediaCounts(groupId), !Task.isCancelled else { return }
            mediaCounts = counts
        }
        // On the list, not the switch: a list leaves out rows off screen, and the row under the name asks too.
        .confirmationDialog(t("details.mute.title"), isPresented: $choosingMute, titleVisibility: .visible) {
            MuteButtons(conversationKey: conversation.key, serverId: serverId)
        }
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case let .verify(userId):
                VerifyView(serverId: serverId, userId: userId)
            case .edit:
                EditGroupSheet(serverId: serverId, conversation: conversation)
            case .addMembers:
                AddMembersSheet(serverId: serverId, conversation: conversation)
            case .search:
                ChatSearchSheet(serverId: serverId, conversation: conversation, server: server)
            }
        }
        .confirmationDialog(confirmTitle(conversation), isPresented: $confirming.isPresent(), titleVisibility: .visible, presenting: confirming) { confirmation in
            Button(confirmAction(confirmation), role: .destructive) { perform(confirmation, serverId, conversation) }
        }
        .confirmationDialog(reporting.map { t("details.report.reasonTitle", ["name": $0.displayName]) } ?? t("details.report.reasonTitleThem"), isPresented: $reporting.isPresent(), titleVisibility: .visible, presenting: reporting) { user in
            ForEach(ReportReason.allCases, id: \.self) { reason in
                Button(reason.label) {
                    model.run {
                        try await model.core.session(serverId).reportUser(user.id, reason: reason)
                        model.toast(t("details.report.done"))
                    }
                }
            }
        }
        .photosPicker(isPresented: $choosingPhoto, selection: $photo, matching: .images)
        .onChange(of: photo) { _, item in
            guard let item, let groupId = conversation.groupId else { return }
            photo = nil
            model.run {
                guard let file = try await item.avatarFile() else { return }
                try await model.core.session(serverId).updateGroupMeta(groupId, GroupMetaChanges(), avatar: .set(file))
            }
        }
    }

    /// What a server's chat has under its people and media, which an opened backup has none of:
    /// the timer, notifications, blocking, reporting and leaving.
    @ViewBuilder
    private func details(_ server: AppModel.ServerState, _ conversation: ConversationView, peer: UserView?, isSelf: Bool, manages: Bool) -> some View {
        let serverId = server.entry.id
        if conversation.kind != .group {
            sharedMedia(server, conversation)
        }
        disappearing(server, conversation, canChange: conversation.kind != .group || manages)

        Section {
            // Turning them off asks for how long.
            Toggle(isOn: Binding(get: { !conversation.muted }, set: { on in
                if on { model.unmute(conversation.key, on: serverId) } else { choosingMute = true }
            })) {
                Label {
                    Text(t("details.notifications"))
                    if let until = conversation.mutedUntil { Text(Format.mutedUntil(until)) }
                } icon: {
                    Image(systemName: conversation.muted ? "bell.slash" : "bell")
                }
            }
            .tint(model.settings.accent.switchTint)
            .accessibilityIdentifier(A11y.Details.notifications)
            if conversation.kind == .group {
                SavingToggle(value: conversation.mentionsOnly) { value in
                    try await model.core.session(serverId).setMentionsOnly(conversation.key, on: value)
                } label: {
                    Label {
                        Text(t("details.mentionsOnly"))
                        Text(t("details.mentionsOnlyHint"))
                    } icon: {
                        Image(systemName: "at")
                    }
                }
                .accessibilityIdentifier(A11y.Details.mentionsOnly)
            }
            Button {
                model.toggle(.pinned, conversation.key, on: serverId)
            } label: {
                Label(conversation.pinned ? t("details.unpinFromTop") : t("details.pinToTop"), systemImage: conversation.pinned ? "pin.slash" : "pin")
            }
            Button {
                model.toggle(.hidden, conversation.key, on: serverId)
            } label: {
                Label(conversation.hidden ? t("details.showInList") : t("details.hideFromList"), systemImage: conversation.hidden ? "eye" : "eye.slash")
            }
        }
        .foregroundStyle(Theme.text1)
        .listRowBackground(Theme.bg2)

        // Nobody is told, so it needs no warning.
        if let peer, !isSelf, !peer.deleted {
            Section {
                if server.isBlocked(peer.id) {
                    Button { model.setBlocked(peer.id, false, on: serverId) } label: {
                        Label(t("details.block.unblock", ["name": peer.displayName]), systemImage: "nosign")
                    }
                    .foregroundStyle(Theme.text1)
                } else {
                    Button(role: .destructive) { model.setBlocked(peer.id, true, on: serverId) } label: {
                        Label(t("details.block.block", ["name": peer.displayName]), systemImage: "nosign")
                    }
                }
            } footer: {
                if !server.isBlocked(peer.id) {
                    Text(t("details.block.hint"))
                }
            }
            .listRowBackground(Theme.bg2)
            .accessibilityIdentifier(A11y.Details.block)
        }

        if let peer, !isSelf, !peer.deleted, !peer.banned {
            Section {
                if server.prefs.reported?.contains(peer.id) == true {
                    Label(t("details.report.done"), systemImage: "flag")
                        .foregroundStyle(Theme.text3)
                } else {
                    Button(role: .destructive) { reporting = peer } label: {
                        Label(t("details.report.title", ["name": peer.displayName]), systemImage: "flag")
                    }
                }
            } footer: {
                Text(t("details.report.hint"))
            }
            .listRowBackground(Theme.bg2)
            .accessibilityIdentifier(A11y.Details.report)
        }

        if conversation.kind == .group, serverId == ServerEntry.telegram {
            // A link that lets people join a Telegram group, as its own apps make one.
            Section {
                Button {
                    let groupId = conversation.groupId ?? ""
                    model.run {
                        let link = try await model.core.session(ServerEntry.telegram).groupInviteLink(groupId)
                        UIPasteboard.general.string = link
                        model.toast(t("telegram.inviteLink.copied", ["name": conversation.title]))
                    }
                } label: {
                    Label(t("telegram.inviteLink.copy"), systemImage: "link")
                }
                .accessibilityIdentifier(A11y.Telegram.inviteLink)
            }
            .listRowBackground(Theme.bg2)
        }

        if conversation.kind == .group {
            Section {
                Button(role: .destructive) { confirming = .leave } label: {
                    Label(t("details.group.leave"), systemImage: "rectangle.portrait.and.arrow.right")
                }
                .accessibilityIdentifier(A11y.Details.leave)
                // Telegram's groups are deleted in Telegram's own app.
                if manages, serverId != ServerEntry.telegram {
                    Button(role: .destructive) { confirming = .delete } label: {
                        Label(t("details.group.delete"), systemImage: "trash")
                    }
                }
            }
            .listRowBackground(Theme.bg2)
        }
    }

    /// Whether this person may do something to a chat, as the core says. Nothing in an opened backup
    /// can be changed. A Telegram group's admins are Telegram's to say, which its members list holds,
    /// and Telegram refuses whatever they may not.
    private func may(_ permission: ConversationPermission, _ server: AppModel.ServerState, _ conversation: ConversationView) -> Bool {
        if server.entry.isArchive { return false }
        if server.entry.isTelegram { return conversation.members.first { $0.userId == server.me?.userId }?.role == .admin }
        return conversation.may.contains(permission)
    }

    // MARK: What members may do

    /// What a group's members who aren't admins may do, for its admins: each let or not at once, by a
    /// commit of its roster. Not a Telegram group's, whose roster is Telegram's.
    @ViewBuilder
    private func membersMay(_ serverId: String, _ conversation: ConversationView) -> some View {
        if let groupId = conversation.groupId, let current = conversation.memberMay {
            let shown = memberMayWanted ?? current
            Section {
                ForEach(GroupMay.all, id: \.self) { item in
                    Toggle(isOn: Binding(get: { shown.contains(item) }, set: { setMemberMay(serverId, groupId, GroupMay.setting(shown, item, $0)) })) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(Self.groupMayName(item))
                            Text(Self.groupMayHint(item)).font(.caption).foregroundStyle(Theme.text3)
                        }
                    }
                    .tint(model.settings.accent.switchTint)
                    .accessibilityIdentifier(A11y.Details.memberMay(item))
                }
            } header: {
                Text(t("details.group.membersMay"))
            } footer: {
                Text(t("details.group.membersMayHint"))
            }
            .listRowBackground(Theme.bg2)
            .onChange(of: current) { _, now in
                if now == memberMayWanted { memberMayWanted = nil }
            }
        }
    }

    /// Saves what members may do, from what was set here last, so that switches moved one after
    /// another each keep what the one before did; and goes back to the roster's if it fails.
    private func setMemberMay(_ serverId: String, _ groupId: String, _ next: [String]) {
        memberMayWanted = next
        Task {
            do {
                try await model.core.session(serverId).setGroupMay(groupId, may: next)
            } catch {
                memberMayWanted = nil
                model.toast(t("common.saveFailed", ["error": ErrorText.describe(error)]), .error)
            }
        }
    }

    private static func groupMayName(_ item: String) -> String {
        switch item {
        case GroupMay.send: t("details.group.maySend")
        case GroupMay.pin: t("details.group.mayPin")
        case GroupMay.add: t("details.group.mayAdd")
        default: t("details.group.mayDetails")
        }
    }

    private static func groupMayHint(_ item: String) -> String {
        switch item {
        case GroupMay.send: t("details.group.maySendHint")
        case GroupMay.pin: t("details.group.mayPinHint")
        case GroupMay.add: t("details.group.mayAddHint")
        default: t("details.group.mayDetailsHint")
        }
    }

    // MARK: Header

    private func header(_ server: AppModel.ServerState, _ conversation: ConversationView, peer: UserView?, isSelf: Bool, editsDetails: Bool) -> some View {
        VStack(spacing: 6) {
            WithPresence(serverId: server.entry.id, user: peer) { online in
                AvatarView(
                    name: conversation.title,
                    seed: conversation.peerId ?? conversation.groupId ?? conversation.key,
                    source: conversation.avatar.map { .avatar($0, serverId: server.entry.id) } ?? .none,
                    size: 96,
                    online: online
                )
            }
            .overlay(alignment: .bottomTrailing) {
                if conversation.kind == .group, editsDetails {
                    Button {
                        choosingPhoto = true
                    } label: {
                        Image(systemName: "camera.fill")
                            .font(.footnote)
                            .foregroundStyle(Theme.text1)
                            .frame(width: 30, height: 30)
                            .background(Theme.bg4, in: .circle)
                            .overlay(Circle().stroke(Theme.bg0, lineWidth: 2))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(t("details.group.changePicture"))
                }
            }
            .padding(.bottom, 6)
            HStack(spacing: 6) {
                Text(isSelf ? peer?.displayName ?? conversation.title : conversation.title)
                    .font(.title2.weight(.semibold))
                    .foregroundStyle(Theme.text1)
                    .multilineTextAlignment(.center)
                if conversation.kind == .group, editsDetails {
                    Button {
                        sheet = .edit
                    } label: {
                        Image(systemName: "pencil").foregroundStyle(Theme.text2)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(t("details.group.edit"))
                    .accessibilityIdentifier(A11y.Details.edit)
                }
            }
            // Their role, but Member's, which everyone without another holds.
            if conversation.kind == .dm, let role = server.shownRole(peer) {
                RoleChip(role: role)
            }
            if let peer, !isSelf, !peer.deleted, let bot = peer.bot {
                // Nobody is using a bot, so it's never online and was never last seen. Whose it is
                // and what it reads stand there instead.
                BotBadge()
                Text(bot.ownerId == server.me?.userId
                    ? t("details.bot.yours")
                    : t("details.bot.owned", ["owner": server.users[bot.ownerId]?.displayName ?? t("notify.someone")]))
                    .font(.footnote)
                    .foregroundStyle(Theme.text3)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 24)
            } else if server.entry.isArchive, conversation.kind != .group {
                // An opened backup has nobody's presence: it says where it's from instead.
                Text(t("backups.header"))
                    .font(.footnote)
                    .foregroundStyle(Theme.text3)
            } else if let peer, !isSelf {
                WithPresence(serverId: server.entry.id, user: peer) { online in
                    let lastSeen = model.live(server.entry.id).lastSeenAt(peer)
                    // Drawn again as the minutes pass, so a last seen stays true.
                    TimelineView(.periodic(from: Format.lastSeenTurn(lastSeen), by: 60)) { _ in
                        Text(online ? t("details.online") : Format.lastSeen(lastSeen, hidden: peer.hidesLastSeen, full: true))
                            .font(.footnote)
                            .foregroundStyle(online ? Theme.green : Theme.text3)
                    }
                }
            }
            DetailsActions(actions: actions(server, conversation, peer: peer, isSelf: isSelf))
                .padding(.top, 22)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(A11y.Details.header)
    }

    // MARK: About

    /// Who they are, in a card of labelled rows under the buttons, as Telegram's
    /// profile pages have it: a person's bio and username, or a group's description.
    @ViewBuilder
    private func about(_ conversation: ConversationView, peer: UserView?, isSelf: Bool) -> some View {
        if let peer, !isSelf, !peer.deleted {
            Section {
                if !peer.bio.isEmpty {
                    aboutRow(t("details.about.bio"), peer.bio).accessibilityIdentifier(A11y.Details.bio)
                }
                aboutRow(t("details.about.username"), "@\(peer.username)", color: Theme.link).accessibilityIdentifier(A11y.Details.username)
            }
            .listRowBackground(Theme.bg2)
        } else if conversation.kind == .group, !conversation.description.isEmpty {
            Section {
                aboutRow(t("details.about.description"), conversation.description).accessibilityIdentifier(A11y.Details.description)
            }
            .listRowBackground(Theme.bg2)
        }
    }

    private func aboutRow(_ label: String, _ value: String, color: Color = Theme.text1) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .font(.footnote)
                .foregroundStyle(Theme.channelMuted)
            Text(value)
                .foregroundStyle(color)
                .textSelection(.enabled)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    // MARK: Actions

    /// What the chat's bar had: a call, or the one going on, then mute, search and pins.
    private func actions(_ server: AppModel.ServerState, _ conversation: ConversationView, peer: UserView?, isSelf: Bool) -> [DetailsActions.Action] {
        let serverId = server.entry.id, key = conversation.key
        var actions: [DetailsActions.Action] = []
        if ChatScreen.canCall(server, conversation, peer: peer, isSaved: isSelf) {
            if let groupId = conversation.groupId, voice.inCall, voice.serverId == serverId, voice.channelId == groupId {
                actions.append(.init(id: "call", title: t("details.actions.inCall"), icon: "phone.fill", tint: Theme.green) { voice.stageShown = true })
            } else if let groupId = conversation.groupId, !server.inRoom(groupId).isEmpty {
                actions.append(.init(id: "join", title: t("details.actions.join"), icon: "phone.fill", tint: Theme.green) {
                    Task { await voice.join(serverId: serverId, channelId: groupId) }
                })
            } else {
                actions.append(.init(id: "call", title: t("details.actions.call"), icon: "phone.fill") {
                    Task { await voice.startCall(serverId: serverId, key: key, camera: false) }
                })
                actions.append(.init(id: "video", title: t("details.actions.video"), icon: "video.fill") {
                    Task { await voice.startCall(serverId: serverId, key: key, camera: true) }
                })
            }
        }
        if !isSelf, !server.entry.isArchive {
            actions.append(.init(id: "mute", title: conversation.muted ? t("common.unmute") : t("common.mute"), icon: conversation.muted ? "bell.slash.fill" : "bell.fill") {
                if conversation.muted { model.unmute(key, on: serverId) } else { choosingMute = true }
            })
        }
        actions.append(.init(id: "search", title: t("common.search"), icon: "magnifyingglass", disabled: conversation.groupId == nil) { sheet = .search })
        actions.append(.init(id: "pins", title: t("details.actions.pins"), icon: "pin.fill", disabled: conversation.groupId == nil) {
            model.chatPath.append(.pins(key))
        })
        return actions
    }

    // MARK: Shared media

    /// How many photos, files, links and so on are in the chat, one row each, as in Telegram's details.
    @ViewBuilder
    private func sharedMedia(_ server: AppModel.ServerState, _ conversation: ConversationView) -> some View {
        let groups = conversation.kind == .group ? [] : server.groupsInCommon(with: conversation.peerId)
        let rows = SharedKind.allCases.map { ($0, $0.count(in: mediaCounts, groups: groups.count)) }.filter { $0.1 > 0 }
        // All the rows at once, rather than the groups in common before the counts.
        if conversation.groupId == nil || mediaCounts != nil, !rows.isEmpty {
            Section {
                ForEach(rows, id: \.0) { kind, count in
                    NavigationLink(value: ChatRoute.media(conversation.key, kind)) {
                        Label(kind.counted(count), systemImage: kind.icon)
                    }
                    .accessibilityIdentifier(A11y.Details.shared(kind.rawValue))
                }
            }
            .foregroundStyle(Theme.text1)
            .listRowBackground(Theme.bg2)
        }
    }

    // MARK: Members

    private func members(_ server: AppModel.ServerState, _ conversation: ConversationView, selfId: String, adds: Bool, manages: Bool) -> some View {
        let sorted = conversation.members.sorted { a, b in
            if a.role != b.role { return a.role == .admin }
            return (server.users[a.userId]?.displayName ?? "").localizedCompare(server.users[b.userId]?.displayName ?? "") == .orderedAscending
        }
        return Section {
            ForEach(sorted, id: \.userId) { member in
                let user = server.users[member.userId]
                Button {
                    // An opened backup's people are only who the file says: nothing about them can be done here.
                    if member.userId != selfId, !server.entry.isArchive { memberMenu = member.userId }
                } label: {
                    HStack(spacing: 12) {
                        WithPresence(serverId: server.entry.id, user: user) { online in
                            AvatarView(name: user?.displayName ?? "?", seed: member.userId, source: user?.avatar.map { .avatar($0, serverId: server.entry.id) } ?? .none, size: 40, online: online)
                        }
                        VStack(alignment: .leading, spacing: 1) {
                            HStack(spacing: 4) {
                                Text(user?.displayName ?? t("chat.unknown")).foregroundStyle(Theme.text1)
                                if user?.bot != nil { BotBadge() }
                                if member.userId == selfId { Text(t("details.group.you")).foregroundStyle(Theme.text3) }
                            }
                            Text(member.notOnRoster == true ? t("details.group.notOnRoster") : member.noKeys == true ? t("details.group.noKeys") : "@\(user?.username ?? "")")
                                .font(.caption)
                                .foregroundStyle(Theme.text3)
                        }
                        Spacer()
                        if member.notOnRoster == true {
                            Image(systemName: "exclamationmark.shield").font(.caption).foregroundStyle(Color(hex: 0xF4BCBE)).accessibilityLabel(t("details.group.notListed"))
                        }
                        if member.role == .admin {
                            Image(systemName: "crown.fill").font(.caption).foregroundStyle(Theme.text3).accessibilityLabel(t("details.group.admin"))
                        }
                        if user?.trust == .verified {
                            Image(systemName: "checkmark.seal.fill").font(.caption).foregroundStyle(Theme.text2).accessibilityLabel(t("details.encryption.verified"))
                        }
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier(A11y.Details.member(member.userId))
                .confirmationDialog(user?.displayName ?? t("details.members.member"), isPresented: Binding(get: { memberMenu == member.userId }, set: { if !$0 { memberMenu = nil } })) {
                    memberActions(server, conversation, member: member, manages: manages)
                }
            }
        } header: {
            HStack {
                Text(t("details.group.members", ["count": conversation.members.count]))
                Spacer()
                if adds {
                    Button {
                        sheet = .addMembers
                    } label: {
                        Label(t("groups.add.title"), systemImage: "person.badge.plus")
                    }
                    .font(.footnote)
                    .accessibilityIdentifier(A11y.Details.addMembers)
                }
            }
        }
        .listRowBackground(Theme.bg2)
    }

    @ViewBuilder
    private func memberActions(_ server: AppModel.ServerState, _ conversation: ConversationView, member: GroupMemberView, manages: Bool) -> some View {
        let serverId = server.entry.id
        Button(t("details.member.message")) { model.openChat("user:\(member.userId)") }
        Button(t("details.member.verify")) { sheet = .verify(member.userId) }
        if server.isBlocked(member.userId) {
            Button(t("details.member.unblock")) { model.setBlocked(member.userId, false, on: serverId) }
        } else {
            Button(t("details.member.block")) { model.setBlocked(member.userId, true, on: serverId) }
        }
        if manages, let groupId = conversation.groupId {
            Button(member.role == .admin ? t("details.member.removeAdmin") : t("details.member.makeAdmin")) {
                model.run { try await model.core.session(serverId).setGroupRole(groupId, userId: member.userId, role: member.role == .admin ? .member : .admin) }
            }
            Button(t("details.member.remove"), role: .destructive) {
                // A second dialog can't open while this one is still closing.
                Task {
                    try? await Task.sleep(for: .milliseconds(400))
                    confirming = .remove(member.userId)
                }
            }
        }
    }

    // MARK: Confirmations

    private func confirmTitle(_ conversation: ConversationView) -> String {
        switch confirming {
        case .leave: t("details.group.leaveConfirm", ["name": conversation.title])
        case .delete: t("details.group.deleteConfirm", ["name": conversation.title])
        case let .remove(userId):
            (model.activeServer?.users[userId]?.displayName).map { t("details.member.removeConfirm", ["name": $0, "group": conversation.title]) }
                ?? t("details.member.removeConfirmThem", ["group": conversation.title])
        case nil: ""
        }
    }

    private func confirmAction(_ confirmation: Confirmation) -> String {
        switch confirmation {
        case .leave: t("details.group.leave")
        case .delete: t("details.group.delete")
        case .remove: t("details.member.remove")
        }
    }

    private func perform(_ confirmation: Confirmation, _ serverId: String, _ conversation: ConversationView) {
        guard let groupId = conversation.groupId else { return }
        let session = model.core.session(serverId)
        switch confirmation {
        case .leave:
            model.run {
                try await session.leaveGroup(groupId)
                model.chatPath = []
            }
        case .delete:
            model.run {
                try await session.deleteGroup(groupId)
                model.chatPath = []
            }
        case let .remove(userId):
            model.run { try await session.removeMember(groupId, userId: userId) }
        }
    }

    /// How long messages sent here last, as the desktop's side panel shows it: in a
    /// direct message either person may change it, in a group its admins. Shown once
    /// the chat has started.
    @ViewBuilder
    private func disappearing(_ server: AppModel.ServerState, _ conversation: ConversationView, canChange: Bool) -> some View {
        if let groupId = conversation.groupId, conversation.ready {
            let current = conversation.disappearAfter
            Section {
                if canChange {
                    Picker(selection: Binding(get: { current }, set: { seconds in
                        model.run { try await model.core.session(server.entry.id).setDisappearing(groupId, seconds: seconds) }
                    })) {
                        ForEach([0] + Format.disappearingTimes, id: \.self) { seconds in
                            Text(Format.timer(seconds)).tag(seconds)
                        }
                    } label: {
                        Label(t("details.disappearing.title"), systemImage: "timer")
                    }
                    .pickerStyle(.menu)
                    .tint(Theme.text2)
                    .accessibilityIdentifier(A11y.Details.disappearing)
                } else {
                    LabeledContent {
                        Text(Format.timer(current))
                    } label: {
                        Label(t("details.disappearing.title"), systemImage: "timer")
                    }
                    .accessibilityIdentifier(A11y.Details.disappearing)
                }
            } footer: {
                Text(current > 0 ? t("details.disappearing.on", ["time": Format.timer(current)]) : t("details.disappearing.off"))
            }
            .listRowBackground(Theme.bg2)
        }
    }
}

/// Where a chat's lock would be in an opened backup: that it's what a file says, and proves nothing
/// about who wrote what, as the desktop's details say.
struct ArchiveCard: View {
    var body: some View {
        Section {
            HStack(spacing: 12) {
                Image(systemName: "externaldrive")
                    .font(.title2)
                    .foregroundStyle(Theme.text2)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(t("backups.mark"))
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Theme.text1)
                    Text(t("backups.markTip"))
                        .font(.footnote)
                        .foregroundStyle(Theme.text2)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(A11y.Details.archive)
        }
        .listRowBackground(Theme.bg2)
    }
}
