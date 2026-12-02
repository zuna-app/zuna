import SwiftUI
import UIKit
import ZunaModels

/// Settings, laid out as the desktop's (`ui/settings/mod.rs`): your profile on the server they're
/// for at the top, as Telegram's, then that server's own sections under "Server", below a picker
/// of every server, and the rest under "App", for every server on this device. Picking a server
/// shows its sections and leaves the one in front where it was, as the desktop puts it back when
/// its settings close. The Telegram account, which has none of a server's sections, is in
/// Connections.
struct SettingsView: View {
    @Environment(AppModel.self) private var model
    /// The server picked here, until another comes to the front or Settings are left.
    @State private var picked: String?
    /// Read again each time its row shows, as coming back from the proxy's screen.
    @State private var proxy = ProxyStore.load()
    /// Closes it, where it's a sheet, as on an iPad, which has no tab bar to leave it by.
    var onDone: (() -> Void)?

    /// Every server whose own sections can be shown, in the list's order: all but Telegram and
    /// opened backups, which have none.
    private var servers: [AppModel.ServerState] {
        model.order.compactMap { model.servers[$0] }.filter { !$0.entry.isTelegram && !$0.entry.isArchive }
    }

    /// The server the sections are for: the one picked, or else the one in front, unless that's
    /// the Telegram account.
    private var server: AppModel.ServerState? {
        if let picked, let server = model.servers[picked], !server.entry.isTelegram, !server.entry.isArchive { return server }
        return model.activeServer.flatMap { $0.entry.isTelegram || $0.entry.isArchive ? nil : $0 }
    }

    var body: some View {
        let server = server
        NavigationStack {
            List {
                if let server {
                    Section {
                        NavigationLink {
                            ProfileView(serverId: server.entry.id)
                        } label: {
                            header(server)
                        }
                        .accessibilityIdentifier(A11y.Settings.profile)
                    }
                    .listRowBackground(Color.clear)
                }
                if !servers.isEmpty {
                    Section {
                        picker(server)
                        if let server {
                            NavigationLink { PrivacyView(serverId: server.entry.id) } label: {
                                SettingsLabel(t("settings.sections.privacy"), systemImage: "hand.raised.fill", color: Color(hex: 0x6B6470))
                            }
                            .accessibilityIdentifier(A11y.Settings.privacy)
                            NavigationLink { SecurityView(serverId: server.entry.id) } label: {
                                SettingsLabel(t("settings.sections.security"), systemImage: "key.fill", color: Color(hex: 0x3FA772))
                            }
                            .accessibilityIdentifier(A11y.Settings.security)
                            NavigationLink { ServerDataView(serverId: server.entry.id) } label: {
                                SettingsLabel(t("settings.sections.data"), systemImage: "externaldrive.fill", color: Color(hex: 0x5F6775))
                            }
                            .accessibilityIdentifier(A11y.Settings.serverData)
                            if server.managesServer {
                                NavigationLink { ServerSettingsView(serverId: server.entry.id) } label: {
                                    SettingsLabel(t("settings.serverSettings"), systemImage: "server.rack", color: Color(hex: 0x5F6775))
                                }
                                .accessibilityIdentifier(A11y.Settings.server)
                            } else if BotsSettingsView.shows(server) {
                                // Someone who manages nothing else has their own bots here, where their role lets them make any.
                                NavigationLink { BotsSettingsView(serverId: server.entry.id) } label: {
                                    SettingsLabel(t("serverSettings.sections.bots"), systemImage: "cpu", color: Color(hex: 0x5F6775))
                                }
                            }
                        }
                    } header: {
                        Text(t("settings.groups.server"))
                    } footer: {
                        if let server {
                            Text(t("settings.accountFooter", ["server": server.entry.name]))
                        }
                    }
                    .listRowBackground(Theme.bg2)
                }
                Section {
                    NavigationLink { AppearanceView() } label: {
                        SettingsLabel(t("settings.sections.appearance"), systemImage: "paintpalette.fill", color: Color(hex: 0x4B8FE0))
                    }
                    .accessibilityIdentifier(A11y.Settings.appearance)
                    NavigationLink { ConnectionsView() } label: {
                        SettingsLabel(t("settings.connections.title"), systemImage: "link", color: Color(hex: 0x3D8FD9))
                    }
                    .accessibilityIdentifier(A11y.Settings.connections)
                    NavigationLink { DevicePrivacyView() } label: {
                        SettingsLabel(t("settings.sections.devicePrivacy"), systemImage: "eye.slash.fill", color: Color(hex: 0x6B6470))
                    }
                    .accessibilityIdentifier(A11y.Settings.devicePrivacy)
                    NavigationLink { AppLockView() } label: {
                        SettingsLabel(t("settings.appLock.title"), systemImage: "faceid", color: Color(hex: 0xD9962A))
                    }
                    .accessibilityIdentifier(A11y.Settings.appLock)
                    NavigationLink { NotificationSettingsView() } label: {
                        SettingsLabel(t("settings.sections.notifications"), systemImage: "bell.badge.fill", color: Color(hex: 0xD9534A))
                    }
                    .accessibilityIdentifier(A11y.Settings.notifications)
                    NavigationLink { VoiceSettingsView() } label: {
                        SettingsLabel(t("settings.sections.voice"), systemImage: "waveform", color: Color(hex: 0x3FA66B))
                    }
                    .accessibilityIdentifier(A11y.Settings.voice)
                    NavigationLink { ProxySettingsView() } label: {
                        LabeledContent {
                            Text(proxy.on ? proxy.host : t("settings.privacy.proxyOff"))
                        } label: {
                            SettingsLabel(t("settings.proxy.title"), systemImage: "globe", color: Color(hex: 0x5F6775))
                        }
                    }
                    .accessibilityIdentifier(A11y.Settings.proxy)
                    .onAppear { proxy = ProxyStore.load() }
                    NavigationLink { AboutView() } label: {
                        SettingsLabel(t("settings.about.row"), systemImage: "info.circle.fill", color: Color(hex: 0x5B6B7A))
                    }
                    .accessibilityIdentifier(A11y.Settings.about)
                } header: {
                    Text(t("settings.groups.app"))
                } footer: {
                    if model.telegram != nil {
                        Label(t("settings.encryptedTelegram"), systemImage: "lock.open")
                            .font(.footnote)
                    } else {
                        Label(t("settings.encrypted"), systemImage: "lock.fill")
                            .font(.footnote)
                    }
                }
                .listRowBackground(Theme.bg2)
            }
            .scrollContentBackground(.hidden)
            .background(Theme.bg0)
            .navigationTitle(t("settings.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.bg0, for: .navigationBar)
            .toolbar {
                if let onDone {
                    ToolbarItem(placement: .confirmationAction) { Button(t("common.done"), action: onDone) }
                }
            }
            .accessibilityIdentifier(A11y.Settings.screen)
            // They open on the server in front, as the desktop's do.
            .onChange(of: model.activeServerId) { picked = nil }
            .onChange(of: model.tab) { _, tab in if tab != .settings { picked = nil } }
        }
    }

    /// Which server the sections under it are for, and every other to pick from instead, as the
    /// desktop's picker; while the Telegram account is in front, a prompt to pick one.
    private func picker(_ server: AppModel.ServerState?) -> some View {
        Menu {
            ForEach(servers, id: \.entry.id) { choice in
                Button {
                    picked = choice.entry.id
                } label: {
                    if choice.entry.id == server?.entry.id {
                        Label(choice.entry.name, systemImage: "checkmark")
                    } else {
                        Text(choice.entry.name)
                    }
                }
            }
        } label: {
            HStack(spacing: 0) {
                Label {
                    Text(server?.entry.name ?? t("settings.groups.chooseServer"))
                        .foregroundStyle(server == nil ? Theme.text2 : Theme.text1)
                        .lineLimit(1)
                } icon: {
                    if let server {
                        ServerIcon(entry: server.entry, size: 29)
                    } else {
                        Image(systemName: "server.rack")
                            .font(.system(size: 15, weight: .medium))
                            .foregroundStyle(.white)
                            .frame(width: 29, height: 29)
                            .background(Color(hex: 0x5F6775), in: .rect(cornerRadius: 7, style: .continuous))
                    }
                }
                Spacer(minLength: 8)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.text3)
            }
            .contentShape(.rect)
        }
        .accessibilityLabel(t("settings.groups.server"))
        .accessibilityValue(server?.entry.name ?? t("settings.groups.chooseServer"))
        .accessibilityIdentifier(A11y.Settings.serverPicker)
    }

    private func header(_ server: AppModel.ServerState) -> some View {
        VStack(spacing: 6) {
            if let me = server.selfUser {
                AvatarView(
                    name: me.displayName,
                    seed: me.id,
                    source: me.avatar.map { .avatar($0, serverId: server.entry.id) } ?? .none,
                    size: 96
                )
                .padding(.bottom, 6)
                Text(me.displayName)
                    .font(.title2.weight(.semibold))
                    .foregroundStyle(Theme.text1)
                Text(me.username.isEmpty ? server.entry.name : "@\(me.username) · \(server.entry.name)")
                    .font(.subheadline)
                    .foregroundStyle(Theme.text2)
            }
        }
        .frame(maxWidth: .infinity)
    }

    /// What signing out of a server does, before it's confirmed.
    static func signOutWarning(_ serverName: String) -> String {
        t("settings.signOut.warning", ["server": serverName])
    }

    static var version: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
    }
}

/// A settings row with a colored icon, as in Telegram.
struct SettingsLabel: View {
    let title: String
    let systemImage: String
    let color: Color

    init(_ title: String, systemImage: String, color: Color) {
        self.title = title
        self.systemImage = systemImage
        self.color = color
    }

    var body: some View {
        Label {
            Text(title).foregroundStyle(Theme.text1)
        } icon: {
            Image(systemName: systemImage)
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(.white)
                .frame(width: 29, height: 29)
                .background(color, in: .rect(cornerRadius: 7, style: .continuous))
        }
    }
}

/// The accent, message size, language, motion and what Return does, kept on this device, in the
/// desktop's order.
struct AppearanceView: View {
    @Environment(AppModel.self) private var model
    @Environment(CoreController.self) private var core
    /// The language chosen here, or nil for the system's.
    @State private var language = I18n.choice

    var body: some View {
        @Bindable var model = model
        // Each language by its own name, which is never translated.
        let languages = I18n.languages
        List {
            Section(t("settings.appearance.accentSection")) {
                HStack(spacing: 0) {
                    ForEach(Accent.allCases, id: \.self) { accent in
                        Button {
                            model.settings.accent = accent
                        } label: {
                            Circle()
                                .fill(accent.color)
                                .frame(width: 36, height: 36)
                                .overlay {
                                    if model.settings.accent == accent {
                                        Image(systemName: "checkmark")
                                            .font(.system(size: 15, weight: .bold))
                                            .foregroundStyle(accent.onAccent)
                                    }
                                }
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Self.name(accent))
                        .accessibilityAddTraits(model.settings.accent == accent ? .isSelected : [])
                        .accessibilityIdentifier(A11y.Settings.accent(accent.rawValue))
                    }
                }
                .padding(.vertical, 6)
            }
            Section(t("settings.appearance.messageSize")) {
                Picker(t("settings.appearance.messageSize"), selection: $model.settings.messageSize) {
                    Text(t("settings.appearance.sizeSmall")).tag(MessageSize.small)
                    Text(t("settings.appearance.sizeMedium")).tag(MessageSize.medium)
                    Text(t("settings.appearance.sizeLarge")).tag(MessageSize.large)
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
            }
            Section {
                // The language shown, the system's until another is picked. Picking the system's
                // own keeps none, so that the app goes on following it.
                Picker(t("settings.appearance.language"), selection: Binding(get: { I18n.resolve(language) }, set: { tag in
                    let choice = tag == I18n.resolve(nil) ? nil : tag
                    language = choice
                    core.chooseLanguage(choice)
                })) {
                    ForEach(languages.indices, id: \.self) { index in
                        Text(verbatim: languages[index].name).tag(languages[index].tag)
                    }
                }
                .tint(Theme.text2)
            } footer: {
                Text(t("settings.appearance.languageHint"))
            }
            Section {
                Toggle(t("settings.appearance.reduceMotion"), isOn: $model.settings.reduceMotion)
                    .tint(model.settings.accent.switchTint)
            } footer: {
                Text(t("settings.appearance.reduceMotionHintSystem"))
            }
            Section {
                Toggle(t("settings.appearance.returnSends"), isOn: $model.settings.enterToSend)
                    .tint(model.settings.accent.switchTint)
            } footer: {
                Text(t("settings.appearance.returnSendsHint"))
            }
        }
        .listRowBackground(Theme.bg2)
        .scrollContentBackground(.hidden)
        .background(Theme.bg0)
        .navigationTitle(t("settings.sections.appearance"))
        .navigationBarTitleDisplayMode(.inline)
    }

    /// What an accent is called, for VoiceOver.
    private static func name(_ accent: Accent) -> String {
        switch accent {
        case .neutral: t("settings.appearance.accentNeutral")
        case .blue: t("settings.appearance.accentBlue")
        case .green: t("settings.appearance.accentGreen")
        case .red: t("settings.appearance.accentRed")
        case .amber: t("settings.appearance.accentAmber")
        }
    }
}
