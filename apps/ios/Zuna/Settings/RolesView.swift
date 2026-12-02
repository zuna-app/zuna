import SwiftUI
import ZunaModels

/// A server's roles, for its owner and admins, who alone manage them, as the web's Roles section
/// has them: the owner's and Admin, which nobody changes, the server's own in their order, dragged
/// into another, each opened to edit, and Member's last, whose permissions alone can change.
struct RolesView: View {
    let serverId: String

    @Environment(AppModel.self) private var model
    /// The role a new one's editor opens on, once it's made.
    @State private var made: Role?
    /// While the server's own roles are dragged into another order, that order; otherwise the server's.
    @State private var order: [Role]?
    @State private var creating = false

    var body: some View {
        let server = model.servers[serverId]
        let roles = server?.roles ?? []
        let own = roles.filter { $0.builtin == nil }
        let byId = Dictionary(roles.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let shown = order.map { $0.compactMap { byId[$0] } } ?? own
        List {
            Section {
                Button(t("serverSettings.roles.create"), systemImage: "plus") { create(roles) }
                    .disabled(creating)
                    .accessibilityIdentifier(A11y.Roles.create)
            } footer: {
                Text(t("serverSettings.roles.lead"))
            }
            if let server {
                Section {
                    // Nobody changes these, so they open nothing.
                    ForEach([Role.owner, .admin], id: \.self) { id in
                        if let role = byId[id] {
                            row(role, server).accessibilityIdentifier(A11y.Roles.row(role.id.rawValue))
                        }
                    }
                }
                if !shown.isEmpty {
                    Section {
                        ForEach(shown) { role in
                            NavigationLink { RoleEditorView(serverId: serverId, roleId: role.id) } label: { row(role, server) }
                                .accessibilityIdentifier(A11y.Roles.row(role.id.rawValue))
                        }
                        .onMove { source, destination in
                            var ids = shown.map(\.id)
                            ids.move(fromOffsets: source, toOffset: destination)
                            order = ids
                            Task {
                                do {
                                    try await model.core.session(serverId).orderRoles(ids)
                                } catch {
                                    order = nil
                                    model.toast(ErrorText.describe(error), .error)
                                }
                            }
                        }
                    } footer: {
                        if own.count > 1 { Text(t("serverSettings.roles.orderHint")) }
                    }
                }
                if let member = byId[.member] {
                    Section {
                        NavigationLink { RoleEditorView(serverId: serverId, roleId: member.id) } label: { row(member, server) }
                            .accessibilityIdentifier(A11y.Roles.row(member.id.rawValue))
                    }
                }
            }
        }
        .listRowBackground(Theme.bg2)
        .scrollContentBackground(.hidden)
        .background(Theme.bg0)
        .navigationTitle(t("serverSettings.sections.roles"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if own.count > 1 { ToolbarItem(placement: .topBarTrailing) { EditButton() } }
        }
        .navigationDestination(item: $made) { id in RoleEditorView(serverId: serverId, roleId: id) }
        // The order dragged stays until the server's comes back in it.
        .onChange(of: own.map(\.id)) { order = nil }
        .accessibilityIdentifier(A11y.Roles.list)
    }

    /// A role's colour and name, how many hold it, and what a built-in one is.
    private func row(_ role: RoleView, _ server: AppModel.ServerState) -> some View {
        let people = t("serverSettings.roles.people", ["count": server.roles.holders(of: role, among: server.users.values)])
        let hint: String? = switch role.builtin {
        case .owner?: t("serverSettings.roles.ownerHint")
        case .admin?: t("serverSettings.roles.adminHint")
        case .member?: t("serverSettings.roles.memberHint")
        default: nil
        }
        return HStack(spacing: 12) {
            RoleDot(colour: role.colour, size: 14)
            VStack(alignment: .leading, spacing: 2) {
                Text(role.shownName)
                    .foregroundStyle(Theme.roleColour(role.colour) ?? Theme.text1)
                Text(hint.map { "\(people) · \($0)" } ?? people)
                    .font(.caption)
                    .foregroundStyle(Theme.text3)
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    /// Makes a role at once, named "New role", with no colour and Member's permissions, and opens it.
    private func create(_ roles: [RoleView]) {
        creating = true
        let permissions = roles.first { $0.id == .member }?.permissions ?? []
        model.run {
            defer { creating = false }
            made = try await model.core.session(serverId).createRole(NewRole(name: t("serverSettings.roles.newName"), colour: 0, permissions: permissions))
        }
    }
}

/// Each permission's name, what it lets someone do, and where the editor shows it.
private struct PermissionGroup: Identifiable {
    struct Item: Identifiable {
        let permission: Permission
        let label: String
        let hint: String
        var id: String { permission.rawValue }
    }

    let id: String
    let title: String
    let items: [Item]

    /// Looked up as they're shown, so they're in the language shown.
    static var all: [PermissionGroup] {
        [
            PermissionGroup(id: "server", title: t("serverSettings.roles.groupServer"), items: [
                Item(permission: .serverManage, label: t("roles.permissions.serverManage"), hint: t("roles.permissions.serverManageHint")),
                Item(permission: .channelsManage, label: t("roles.permissions.channelsManage"), hint: t("roles.permissions.channelsManageHint")),
                Item(permission: .soundsManage, label: t("roles.permissions.soundsManage"), hint: t("roles.permissions.soundsManageHint")),
                Item(permission: .emotesManage, label: t("roles.permissions.emotesManage"), hint: t("roles.permissions.emotesManageHint")),
                Item(permission: .invitesCreate, label: t("roles.permissions.invitesCreate"), hint: t("roles.permissions.invitesCreateHint")),
                Item(permission: .invitesManage, label: t("roles.permissions.invitesManage"), hint: t("roles.permissions.invitesManageHint")),
                Item(permission: .membersBan, label: t("roles.permissions.membersBan"), hint: t("roles.permissions.membersBanHint")),
                Item(permission: .reportsView, label: t("roles.permissions.reportsView"), hint: t("roles.permissions.reportsViewHint")),
                Item(permission: .groupsCreate, label: t("roles.permissions.groupsCreate"), hint: t("roles.permissions.groupsCreateHint")),
                Item(permission: .botsCreate, label: t("roles.permissions.botsCreate"), hint: t("roles.permissions.botsCreateHint")),
            ]),
            PermissionGroup(id: "text", title: t("serverSettings.roles.groupText"), items: [
                Item(permission: .channelView, label: t("roles.permissions.channelView"), hint: t("roles.permissions.channelViewHint")),
                Item(permission: .messagesSend, label: t("roles.permissions.messagesSend"), hint: t("roles.permissions.messagesSendHint")),
                Item(permission: .messagesFiles, label: t("roles.permissions.messagesFiles"), hint: t("roles.permissions.messagesFilesHint")),
                Item(permission: .messagesReact, label: t("roles.permissions.messagesReact"), hint: t("roles.permissions.messagesReactHint")),
                Item(permission: .messagesPin, label: t("roles.permissions.messagesPin"), hint: t("roles.permissions.messagesPinHint")),
                Item(permission: .messagesModerate, label: t("roles.permissions.messagesModerate"), hint: t("roles.permissions.messagesModerateHint")),
                Item(permission: .slowExempt, label: t("roles.permissions.slowExempt"), hint: t("roles.permissions.slowExemptHint")),
            ]),
            PermissionGroup(id: "voice", title: t("serverSettings.roles.groupVoice"), items: [
                Item(permission: .voiceJoin, label: t("roles.permissions.voiceJoin"), hint: t("roles.permissions.voiceJoinHint")),
                Item(permission: .voiceSpeak, label: t("roles.permissions.voiceSpeak"), hint: t("roles.permissions.voiceSpeakHint")),
                Item(permission: .voiceCamera, label: t("roles.permissions.voiceCamera"), hint: t("roles.permissions.voiceCameraHint")),
                Item(permission: .voiceScreen, label: t("roles.permissions.voiceScreen"), hint: t("roles.permissions.voiceScreenHint")),
                Item(permission: .voiceSounds, label: t("roles.permissions.voiceSounds"), hint: t("roles.permissions.voiceSoundsHint")),
                Item(permission: .voiceWatch, label: t("roles.permissions.voiceWatch"), hint: t("roles.permissions.voiceWatchHint")),
                Item(permission: .voiceModerate, label: t("roles.permissions.voiceModerate"), hint: t("roles.permissions.voiceModerateHint")),
            ]),
        ]
    }
}

/// One role's name, colour and permissions, each saved as it's changed, and deleting it. Member's
/// has no name or colour of its own, and can't be deleted.
struct RoleEditorView: View {
    let serverId: String
    let roleId: Role

    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    /// The role has shown here, so that its going means it was deleted.
    @State private var seen = false
    /// Deleted here, which goes back by itself once the server has said so.
    @State private var deleted = false
    @State private var deleting = false
    @State private var savingName = false
    /// What the colour and the permissions were set to here, until the server's word catches up.
    @State private var colour: Int?
    @State private var permissions: [Permission]?
    /// Saves on their way, while which what the server says may be older than what was set here.
    @State private var saves = 0

    var body: some View {
        let role = model.servers[serverId]?.roles.first { $0.id == roleId }
        Group {
            if let role {
                form(role)
            } else {
                // Just made, and on its way from the server.
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(Theme.bg0)
        .navigationTitle(role?.shownName ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: role != nil, initial: true) { _, present in
            if present, !seen {
                seen = true
                name = role?.name ?? ""
            } else if !present, seen, !deleted {
                // Deleted from another device.
                dismiss()
            }
        }
        .onChange(of: role?.colour) { _, now in
            if saves == 0 || now == colour { colour = nil }
        }
        .onChange(of: role?.permissions) { _, now in
            if let permissions, saves == 0 || Set(now ?? []) == Set(permissions) { self.permissions = nil }
        }
        .accessibilityIdentifier(A11y.Roles.editor)
    }

    private func form(_ role: RoleView) -> some View {
        let own = role.builtin == nil
        let held = Set(permissions ?? role.permissions)
        let trimmed = name.trimmingCharacters(in: .whitespaces)
        return List {
            if own {
                Section {
                    TextField(t("serverSettings.roles.name"), text: $name)
                        .onChange(of: name) { if name.count > 32 { name = String(name.prefix(32)) } }
                        .submitLabel(.done)
                        .accessibilityIdentifier(A11y.Roles.name)
                    Button(t("common.saveChanges")) { saveName(trimmed) }
                        .disabled(trimmed.isEmpty || trimmed == role.name || savingName)
                        .accessibilityIdentifier(A11y.Roles.saveName)
                } header: {
                    Text(t("serverSettings.roles.name"))
                }
                Section {
                    swatches(colour ?? role.colour)
                } header: {
                    Text(t("serverSettings.roles.colour"))
                } footer: {
                    Text(t("serverSettings.roles.colourHint"))
                }
            }
            ForEach(Array(PermissionGroup.all.enumerated()), id: \.element.id) { index, group in
                Section {
                    ForEach(group.items) { item in
                        Toggle(isOn: Binding(get: { held.contains(item.permission) }, set: { set(item.permission, $0, role) })) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.label).foregroundStyle(Theme.text1)
                                Text(item.hint).font(.caption).foregroundStyle(Theme.text3)
                            }
                        }
                        .tint(model.settings.accent.switchTint)
                        .accessibilityIdentifier(A11y.Roles.permission(item.permission.rawValue))
                    }
                } header: {
                    if index == 0 {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(t("serverSettings.roles.permissions"))
                                .font(.title3.weight(.semibold))
                                .foregroundStyle(Theme.text1)
                                .textCase(nil)
                            if role.builtin == .member {
                                Text(t("serverSettings.roles.memberHint"))
                                    .font(.subheadline)
                                    .foregroundStyle(Theme.text2)
                                    .textCase(nil)
                                    .padding(.bottom, 6)
                            }
                            Text(group.title)
                        }
                    } else {
                        Text(group.title)
                    }
                }
            }
            if own {
                Section {
                    Button(t("serverSettings.roles.delete"), systemImage: "trash", role: .destructive) { deleting = true }
                        .accessibilityIdentifier(A11y.Roles.delete)
                }
            }
        }
        .listRowBackground(Theme.bg2)
        .scrollContentBackground(.hidden)
        .confirmationDialog(t("serverSettings.roles.deleteConfirm", ["name": role.shownName]), isPresented: $deleting, titleVisibility: .visible) {
            Button(t("serverSettings.roles.delete"), role: .destructive) {
                // Gone from the list before the call is answered, or after: either way back once.
                deleted = true
                model.run {
                    do {
                        try await model.core.session(serverId).deleteRole(roleId)
                    } catch {
                        deleted = false
                        throw error
                    }
                    dismiss()
                }
            }
        }
    }

    /// The palette as round swatches, none first, the one chosen ringed and ticked. A tap sets it at once.
    private func swatches(_ chosen: Int) -> some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 34, maximum: 44), spacing: 10)], spacing: 12) {
            ForEach(RoleColours.all, id: \.self) { number in
                let picked = number == chosen
                Button {
                    set(colour: number)
                } label: {
                    ZStack {
                        if let fill = Theme.roleColour(number) {
                            Circle().fill(fill)
                        } else {
                            Circle().fill(Theme.bg3)
                            Circle().strokeBorder(Theme.text3, lineWidth: 1.5)
                        }
                        if picked {
                            Image(systemName: "checkmark")
                                .font(.system(size: 13, weight: .bold))
                                .foregroundStyle(number == 0 ? Theme.text1 : Color(hex: 0x111113))
                        }
                    }
                    .frame(width: 32, height: 32)
                    .padding(3)
                    .overlay { if picked { Circle().strokeBorder(Theme.text1, lineWidth: 2) } }
                    .contentShape(.circle)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(RoleColours.name(number))
                .accessibilityAddTraits(picked ? .isSelected : [])
                .accessibilityIdentifier(A11y.Roles.colour(number))
            }
        }
        .padding(.vertical, 6)
    }

    private func saveName(_ value: String) {
        savingName = true
        model.run {
            defer { savingName = false }
            try await model.core.session(serverId).updateRole(roleId, RoleChanges(name: value))
            model.toast(t("common.saved"))
        }
    }

    private func set(colour number: Int) {
        colour = number
        save(RoleChanges(colour: number)) { colour = nil }
    }

    /// A permission given or taken, from what was set here last, so that switches moved one after
    /// another each keep what the one before did.
    private func set(_ permission: Permission, _ on: Bool, _ role: RoleView) {
        var next = (permissions ?? role.permissions).filter { $0 != permission }
        if on { next.append(permission) }
        permissions = next
        save(RoleChanges(permissions: next)) { permissions = nil }
    }

    /// Saves a change, and puts back what the server says if it fails.
    private func save(_ changes: RoleChanges, undo: @escaping @MainActor () -> Void) {
        saves += 1
        Task {
            defer { saves -= 1 }
            do {
                try await model.core.session(serverId).updateRole(roleId, changes)
            } catch {
                undo()
                model.toast(t("common.saveFailed", ["error": ErrorText.describe(error)]), .error)
            }
        }
    }
}
