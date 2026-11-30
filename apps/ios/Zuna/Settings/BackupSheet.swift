import SwiftUI
import UniformTypeIdentifiers
import ZunaModels

/// Making a backup of a server's chats, or opening one (docs/BACKUPS_PLAN.md), as the desktop's
/// dialog does (`ui/settings/backup.rs`). What a backup is and how it's sealed is the core's: this
/// asks for the key or password, says how far along it is, and hands the file made to Files or
/// the share sheet. The screen stays on while it works, as the app has to stay open.
struct BackupSheet: View {
    enum Kind: Identifiable {
        /// A backup of this server, made here.
        case make(serverId: String)
        /// A backup chosen in Files, copied into the app's cache under its name there.
        case open(WireFile, name: String)

        var id: String {
            switch self {
            case let .make(serverId): "make-\(serverId)"
            case let .open(file, _): "open-\(file.path)"
            }
        }
    }

    let kind: Kind

    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    /// Names this backup to the core, in its progress and to cancel it.
    @State private var job = UUID().uuidString
    @State private var working = false
    @State private var error: String?

    // Making one.
    @State private var key: String?
    @State private var estimate: BackupEstimate?
    @State private var files = true
    @State private var usePassword = false
    @State private var password = ""
    @State private var confirm = ""
    @State private var rating = PasswordRating()
    /// The file made, under the name it's saved by, until it's moved to Files or the sheet closes.
    @State private var made: URL?
    @State private var madeNote = ""
    @State private var saving = false

    // Opening one.
    @State private var needsPassword: Bool?
    @State private var secret = ""

    var body: some View {
        NavigationStack {
            Form {
                switch kind {
                case let .make(serverId): makeForm(serverId)
                case let .open(_, name): openForm(name)
                }
                if working {
                    progress
                } else if made == nil {
                    // Below what it asks, as a row of its own: in the bar it would leave no room for the title.
                    Section {
                        Button(action: submit) {
                            Text(primaryTitle)
                                .font(.body.weight(.semibold))
                                .frame(maxWidth: .infinity)
                        }
                        .disabled(!ready)
                        .accessibilityIdentifier(A11y.Backup.submit)
                    }
                    .listRowBackground(Theme.bg2)
                }
                if let error {
                    Section {
                        Text(error)
                            .font(.footnote)
                            .foregroundStyle(Theme.red)
                            .accessibilityIdentifier(A11y.Backup.error)
                    }
                    .listRowBackground(Theme.bg2)
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.bg1)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(t("common.cancel")) { cancel() }
                        .accessibilityIdentifier(A11y.Backup.cancel)
                }
            }
        }
        // While it's working, it closes only by Cancel, which stops it first.
        .interactiveDismissDisabled(working)
        .fileMover(isPresented: $saving, file: made) { result in
            switch result {
            case .success:
                made = nil
                model.toast(madeNote)
                dismiss()
            case let .failure(failure):
                error = t("settings.data.couldntSave", ["error": failure.localizedDescription])
            }
        } onCancellation: {}
        .task { await prepare() }
        .onChange(of: working) { _, working in ScreenAwake.hold(.backup, working) }
        .onDisappear {
            ScreenAwake.hold(.backup, false)
            if working { Task { [core = model.core, job] in try? await core.cancelBackup(job) } }
            model.backupProgress[job] = nil
            // What wasn't saved goes: the made file, or the copy of one chosen to open.
            if let made { try? FileManager.default.removeItem(at: made) }
            if case let .open(file, _) = kind { try? FileManager.default.removeItem(atPath: file.path) }
        }
    }

    private var title: String {
        switch kind {
        case .make: t("backups.make.title")
        case .open: t("backups.open.title")
        }
    }

    private var primaryTitle: String {
        switch kind {
        case .make: t("backups.make.save")
        case .open: t("backups.open.open")
        }
    }

    // MARK: Making one

    @ViewBuilder
    private func makeForm(_ serverId: String) -> some View {
        let name = model.servers[serverId]?.entry.name ?? ""
        Section {
            Text(t("backups.make.text", ["server": name]))
                .font(.subheadline)
                .foregroundStyle(Theme.text2)
            if let estimate {
                Text(t("backups.make.contents", ["messages": estimate.messages, "files": estimate.files, "size": Format.bytes(estimate.bytes)]))
                    .font(.subheadline)
                    .foregroundStyle(Theme.text1)
                    .accessibilityIdentifier(A11y.Backup.contents)
            }
        }
        .listRowBackground(Theme.bg2)
        if let made {
            Section {
                Text(t("backups.make.ready"))
                    .font(.subheadline)
                    .foregroundStyle(Theme.text1)
                Button(t("backups.make.saveToFiles"), systemImage: "folder") { saving = true }
                    .accessibilityIdentifier(A11y.Backup.saveToFiles)
                ShareLink(item: made) {
                    Label(t("common.share"), systemImage: "square.and.arrow.up")
                }
            }
            .listRowBackground(Theme.bg2)
        } else {
            Section {
                Toggle(t("backups.make.files"), isOn: $files)
                    .tint(model.settings.accent.switchTint)
                    .disabled(working)
                    .accessibilityIdentifier(A11y.Backup.files)
            } footer: {
                Text(t("backups.make.filesHint"))
            }
            .listRowBackground(Theme.bg2)
            if usePassword {
                passwordSection
            } else {
                keySection
            }
        }
    }

    private var keySection: some View {
        Section {
            Text(t("backups.make.keyText"))
                .font(.subheadline)
                .foregroundStyle(Theme.text2)
            if let key {
                Text(key)
                    .font(.system(.body, design: .monospaced))
                    .foregroundStyle(Theme.text1)
                    .textSelection(.enabled)
                    .accessibilityIdentifier(A11y.Backup.key)
                Button(t("backups.make.copy"), systemImage: "doc.on.doc") {
                    // Kept from other devices and gone in five minutes, as a recovery key is.
                    UIPasteboard.general.setItems([[UTType.plainText.identifier: key]], options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(300)])
                    model.toast(t("backups.make.copied"))
                }
                .disabled(working)
            }
            Button(t("backups.make.usePassword")) { usePassword = true }
                .disabled(working)
                .accessibilityIdentifier(A11y.Backup.usePassword)
        } footer: {
            Text(t("backups.make.stayInApp"))
        }
        .listRowBackground(Theme.bg2)
    }

    private var passwordSection: some View {
        Section {
            Text(t("backups.make.passwordText"))
                .font(.subheadline)
                .foregroundStyle(Theme.text2)
            SecureField(t("backups.make.password"), text: $password)
                .textContentType(.newPassword)
                .disabled(working)
                .accessibilityIdentifier(A11y.Backup.password)
                .task(id: password) { await rating.rate(password, related: []) }
            SecureField(t("backups.make.confirm"), text: $confirm)
                .textContentType(.newPassword)
                .disabled(working)
                .accessibilityIdentifier(A11y.Backup.confirm)
            Button(t("backups.make.useKey")) { usePassword = false }
                .disabled(working)
                .accessibilityIdentifier(A11y.Backup.useKey)
        } footer: {
            VStack(alignment: .leading, spacing: 6) {
                if AccountRules.confirmationError(password, confirmation: confirm) != nil {
                    Text(t("common.passwordsDontMatch")).foregroundStyle(Theme.red)
                } else {
                    Text(password.isEmpty ? t("settings.security.passwordMinimum", ["count": AccountRules.minimumPasswordLength]) : I18n.translate(rating.strength.label))
                }
                Text(t("backups.make.stayInApp"))
            }
        }
        .listRowBackground(Theme.bg2)
    }

    // MARK: Opening one

    @ViewBuilder
    private func openForm(_ name: String) -> some View {
        Section {
            Text(verbatim: name)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.text1)
                .lineLimit(1)
                .truncationMode(.middle)
            if let needsPassword {
                Text(needsPassword ? t("backups.open.passwordText") : t("backups.open.keyText"))
                    .font(.subheadline)
                    .foregroundStyle(Theme.text2)
                Group {
                    if needsPassword {
                        SecureField(t("backups.open.password"), text: $secret)
                            .textContentType(.password)
                    } else {
                        TextField(t("backups.open.key"), text: $secret, axis: .vertical)
                            .font(.system(.body, design: .monospaced))
                            .textInputAutocapitalization(.characters)
                    }
                }
                .autocorrectionDisabled()
                .disabled(working)
                .onSubmit(submit)
                .accessibilityIdentifier(A11y.Backup.secret)
            } else if error == nil {
                ProgressView()
            }
        }
        .listRowBackground(Theme.bg2)
    }

    // MARK: Progress

    private var progress: some View {
        let progress = model.backupProgress[job]
        return Section {
            VStack(alignment: .leading, spacing: 8) {
                Text(progress?.text ?? t("backups.progress.starting"))
                    .font(.subheadline)
                    .foregroundStyle(Theme.text1)
                ProgressView(value: progress?.fraction ?? 0)
                    .tint(model.settings.accent.color)
            }
            .padding(.vertical, 4)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(A11y.Backup.progress)
        }
        .listRowBackground(Theme.bg2)
    }

    // MARK: Doing it

    private var ready: Bool {
        switch kind {
        case .make:
            guard made == nil else { return false }
            if !usePassword { return key != nil }
            return password.count >= AccountRules.minimumPasswordLength && rating.strongEnough && confirm == password
        case .open:
            return needsPassword != nil && !secret.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
    }

    private func prepare() async {
        do {
            switch kind {
            case let .make(serverId):
                async let key = model.core.newBackupKey()
                async let estimate = model.core.backupEstimate(serverId)
                self.key = try await key
                self.estimate = try await estimate
            case let .open(file, _):
                needsPassword = try await model.core.backupNeedsPassword(file)
            }
        } catch {
            self.error = ErrorText.describe(error)
        }
    }

    private func submit() {
        guard ready, !working else { return }
        error = nil
        working = true
        Task {
            defer { working = false }
            switch kind {
            case let .make(serverId): await make(serverId)
            case let .open(file, _): await open(file)
            }
        }
    }

    private func make(_ serverId: String) async {
        let secret: BackupSecret = usePassword ? .password(password) : .key(key ?? "")
        do {
            let result = try await model.core.exportBackup(serverId, secret: secret, files: files, job: job, app: SettingsView.version)
            // Named for the person, `<server>-<date>.zunabackup`, in a folder of the app's own until it's saved.
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent("backups", isDirectory: true)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.complete])
            let target = folder.appendingPathComponent(Self.fileName(model.servers[serverId]?.entry.name ?? ""))
            try? FileManager.default.removeItem(at: target)
            try FileManager.default.moveItem(at: URL(fileURLWithPath: result.file.path), to: target)
            var note = t("backups.saved")
            if !result.caughtUp { note += " " + t("backups.savedOffline") }
            if result.filesMissing > 0 { note += " " + t("backups.filesMissing", ["count": result.filesMissing]) }
            madeNote = note
            made = target
            saving = true
        } catch {
            if !Self.cancelled(error) { self.error = ErrorText.describe(error) }
        }
    }

    private func open(_ file: WireFile) async {
        let given = secret.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            let opened = try await model.core.openBackup(file, secret: needsPassword == true ? .password(secret) : .key(given), job: job)
            if opened.already {
                model.toast(t("backups.alreadyOpen"))
            } else if opened.dropped > 0 {
                model.toast(t("backups.dropped", ["count": opened.dropped]), .security)
            }
            dismiss()
            // The entry shows where the servers are, and opens on its chats.
            await model.addServer(opened.id)
            model.tab = .chats
        } catch {
            if !Self.cancelled(error) { self.error = ErrorText.describe(error) }
        }
    }

    private func cancel() {
        if working {
            Task { [core = model.core, job] in try? await core.cancelBackup(job) }
        }
        dismiss()
    }

    private static func cancelled(_ error: Error) -> Bool {
        (error as? CoreCallError)?.message == t("errors.backupCancelled")
    }

    /// `<server>-<date>.zunabackup`, with nothing a file system refuses in its name, as the desktop names it.
    static func fileName(_ serverName: String, now: Date = .now) -> String {
        let safe = String(serverName.map { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" || $0 == "." ? $0 : "-" })
            .trimmingCharacters(in: CharacterSet(charactersIn: "-."))
        let day = now.formatted(.iso8601.year().month().day())
        return "\(safe.isEmpty ? "zuna" : safe)-\(day).zunabackup"
    }
}
