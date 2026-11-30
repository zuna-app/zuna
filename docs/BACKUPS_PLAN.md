# Encrypted backups, on the desktop and the iPhone: plan

This is the plan for whoever builds it, written on 2026-11-30 from a reading of the code. Where it says "check", it wasn't.

## Where it stands

Steps 1 to 5 of "Order" were built on 2026-11-30, and run on Linux alone: the format, export and archives in the core, the desktop host's natives, and the desktop's interface, with the docs of step 7 that concern them. Windows and macOS weren't built. Step 6, `ZunaHost`'s natives and the iPhone's and iPad's interface, was built the same day on a Mac. Where the code turned out to disagree with this plan, the plan below says what was built instead, marked **Built:**.

## What it is

A file someone makes of one server's chats, as their device holds them, sealed with a key of its own, and a way to open such a file later and read it.

- **Making one:** in the server's settings, in the native desktop app and on the iPhone and iPad. It writes one file, `<server>-<date>.zunabackup`.
- **Opening one:** in the app's settings. The backup becomes an entry of its own in the sidebar, beside the servers and Telegram, which can only be read.

A backup is an archive to read. It isn't a device to restore: it holds no MLS state and none of the account's keys, signs in nowhere, and opens no connection.

## What it's for

History on a new device needs no backup: the server keeps every message as ciphertext and the vault every epoch's key, so signing in brings it back ("Key hierarchy" in [ARCHITECTURE.md](ARCHITECTURE.md)). A backup is for when the server stops being where history is:

- **The server is gone:** shut down, its data lost, or restored from an older copy.
- **The account is gone from it:** deleted, banned, or removed from a group. A device keeps what it had for 30 days after that (`SIGNED_OUT_KEPT_MS` in `client.ts`), which is the time there is to make one.
- **A copy nobody else holds,** to keep offline.

It does nothing for anyone who lost every device and their password: there's nothing to make one from. And it doesn't bring back what the device never held.

## Decisions

The owner's, of 2026-11-30, are 1 and 2. The rest are this plan's and can be overruled.

1. **An opened backup is always its own entry in the sidebar.** It's never merged into a server's chats, also when that server and account are still on the device.
2. **The native desktop app and the iPhone and iPad only.** The web app has neither half, and `zuna-bot` neither: "Not possible or pointless there" in `.agents/FEATURE_PARITY.md` when it's built, the web's as a decision.
3. **An archive, not a restore.** Putting back an old MLS state would have the device encrypt with keys it already used and sit in every tree as a leaf the others moved past, with a device the log of keys doesn't name. Nothing of that is in the file.
4. **A key of the backup's own.** Not the account key, which is sealed in a slot on the server and so is gone exactly when a backup is wanted. The app makes a random key and shows it once, written as a recovery key is (`fromRecoveryText` in `account.ts`: check its form), or the person types a password instead. The key is kept nowhere by the app that made the backup.
5. **One file is one server's account.** As one sidebar icon is one install with one account, one backup opens as one entry. Backing up three servers makes three files.
6. **What the device holds, as it opened it.** Messages go in as the device stores them, opened and checked when they came, not as signed envelopes, which the device doesn't keep (`messages.body`; `raw` is only what hasn't opened). So an archive is what its file says: whoever holds the key can write one that says anything. The app never shows an archive as a server, and its banner says it's from a file ("Reading one").
7. **An archive opens no connection.** A file that isn't in the backup shows as missing, also when its server is still there, a link gets no preview, and nothing is fetched. So a SOCKS5 proxy has nothing of an archive's to carry, and opening a file someone else made tells nobody.
8. **Files are a choice at making time,** on by default, with the size said first. Without them an archive has the messages and each file's name and size.
9. **No plugin reaches an archive,** as none reaches Telegram: every method of its session is `"never"`, and its entry and events are left out of what plugins are told.

## What goes in, and what doesn't

**In,** for the one server:

- Its name, address and picture, the account's own username and id, when the backup was made and by which version of the app.
- Everyone the device knows there: id, username, display name, about, and picture (`users`).
- Every conversation: kind, name, picture, details, members as the device last knew them (`groups`).
- Every message the device holds with `status = 'sent'` and a body: its final state after edits, its reactions, pins, replies, system notices, a bot's messages and buttons' labels.
- With files on: each attachment's chunks, and each picture's of a person, group or server, as the server holds them, still sealed with the file's own key, which is in its message.

**Out:**

- **Disappearing messages** (`expires_at` set): a backup would keep what its sender was told would go.
- **Deleted ones** (`deleted_at`, and those hidden for `unproven_delete_at`), and everything in `expired`, `withheld`, `signals` and the outbox.
- **Every key:** the account's, identity keys, epoch keys, item keys, tokens, the device's own, pins of servers. Verifications too, which are about keys.
- **MLS state, the log of keys, sessions, push settings, preferences, drafts, read state, mutes and blocks.** Messages from someone blocked on the device go in as they're on it: check whether that's wanted.
- **The linked Telegram account,** all of it. It's another service's data, on Telegram's servers.
- **Emote pictures.** An emote shows by its name in an archive unless the pictures are added later: check how a message's `emotes` draw without their server.

## The file

One file, read from start to end once when it's opened, and by offset after.

```
"ZUNABKP1"                         8 bytes
header length                      u32, big endian
header                             JSON, not secret
frames                             u32 length, then stream_seal(...) of up to 1 MiB + 64 bytes
```

- **The header** says only how to make the key: `{ "v": 1, "kdf": null | { "alg": "argon2id", "salt", "memory", "iterations", "parallelism" }, "prefix" }`. No server, no name, no date, no count.
- **The key.** `backup key` is the 32 random bytes shown as the key, or `Argon2id(NFKC(password), salt)` at an account's cost (`DEFAULT_KDF`: 64 MiB, 3 passes), with a password as long as an account's has to be (`MIN_PASSWORD`, 8, which each app holds, in `apps/desktop/src/format.rs` on the desktop: the core checks it too for a backup, as the file is all that guards it). `frame key = HKDF-SHA-256(backup key, salt = SHA-256(magic || length || header), "zuna backup v1")`, so a changed header gives a key that opens nothing.
- **Frames** are `stream_seal(frame key, prefix, index, last, plaintext)`, the STREAM construction files in chats already use (`crypto/src/primitives.rs`), with the index counting up from 0 and `last` on the final frame. A frame moved, dropped, repeated or cut off the end doesn't open. A reader refuses a length over 2 MiB before reading it.
- **A frame's first byte is its kind.** `0`: records, as length-prefixed JSON, any number of them. `1`: one chunk of one file, `file id`, `chunk index`, then the chunk as the server holds it.
- **Records, in order:** `meta` first (the backup's own random id, the server, the account, when, the app's version, whether files are in, and how much of each conversation the device held: "Making one"), then `user`s, `group`s, each group's `message`s by sequence number, and a `file` for each file whose chunks follow, with its size and chunk count. **Built:** a `file` has no size, which is only known once its chunks are written, and how many files the server no longer had goes in a `missing` record at the end, for the same reason (`packages/core/src/backup/records.ts`).
- **Nothing new in `crypto/`:** Argon2id, HKDF, SHA-256 and STREAM are all bound for every host already.

**Versions.** `v` goes up with any change a reader of the old one couldn't follow. A backup is kept for years, so from the first stable release that carries this, every version ever written stays readable, with a file of each kept in `packages/core/test/fixtures/backup/`. Before that release, "No backward compatibility until the first stable release" holds, and a nightly's backups may stop opening.

## Making one

`ZunaClient.exportBackup(serverId, secret, { files })`, in the core, so both apps do the same.

1. **Catch up first.** A device holds a conversation's whole history only once its feed is read to the end (`syncedSeq` against `group.seq`, as `searchCoverage` counts). Export reads every group's feed to its end before it writes, and says how far along it is.
2. **A server that can't be reached, or a signed-out one,** is exported as the device has it. `meta` says how much of each conversation that was, and the app says so before writing and in the archive.
3. **One read transaction's view** of the database for the records, so a message that comes during the export is whole or absent. **Built:** each conversation's messages are read a page of 500 at a time, by sequence number and row, as a transaction can't be held open across the writes to the sink, which every other write would wait on. A message is still whole or absent, as each row is read at once.
4. **Files** are fetched as chunks (`api` as `downloadChunk` does, without opening them) and written as they come, one frame each. One the server no longer has is left out and counted.
5. **Written through a sink** the host gives, a part at a time: a new file in the app's protected cache, which the app then moves to where the person chose. `FileAdapter` gains `sink?()`, with `append(bytes)`, `finish()` and `abort()`; a host without one, as the web's `blobFiles`, has no export.
6. **Progress and the end** come as `CoreEvent`s (`backup-progress`), and cancelling removes the partial file. **Built:** the event is `backup_progress`, with the `job` the app named, which `cancelBackup(job)` takes. `ZunaClient.newBackupKey()` makes the key the app shows, `backupEstimate(serverId)` says how much there is before it's made, and blocked people's messages are left out, as the archive keeps no list of whom: the person chose not to see them.

**What a host adds:** `fileCreate(extension)` and `fileAppend(path, bytes)` beside `fileAssemble` in `apps/ios/core-bundle/src/natives.d.ts`, in `ZunaHost` and in `apps/desktop/src/host/runtime.rs`, both only for paths the host itself made. **Built:** and `fileDone(path, keep)`, which ends a file's writing and removes it unless it's kept, as a cancelled or failed backup leaves nothing. The three are optional in `natives.d.ts`, and the shared `files.ts` gives a sink only where the host has them, which the desktop's does and `ZunaHost` doesn't yet.

## Opening one

`ZunaClient.openBackup(source, secret)`, where `source` is the file as `FileAdapter.read` reads any file.

1. The app copies the chosen file into its own data first (`archives/<random>.zunabackup`), as the archive goes on reading it. On the iPhone that's in the App Group, protected and left out of the phone's backups as the databases are: check. **Built:** no copy is kept, and the file is read where it is, once: each file's chunks go into the archive's database with the rest (see 3), as the core has no way to keep a reference to a file across restarts on every host (`FileAdapter` deals in blobs), and an archive then needs nothing outside its database.
2. The core reads the header, makes the key, and opens the first frame. A wrong key or password is said there, and nothing is kept.
3. **One pass over every frame.** Records go into a database of the archive's own (`archive-<id>` through `DbProvider`), sealed with a key from the device key as a server's is (`serverKey`, `sealLocal`), so a device password and the iPhone's lock cover it. Each file chunk's offset and length is noted, and the chunk stays in the file. **Built:** each chunk is kept in the database, as the server held it, sealed with its file's own key; the database is named by a random ID of its own (`zuna-archive-<random>`), as the archive's ID is only known once `meta` is read, and its key is made from the device key and that name (`archiveKeyFor` in `client.ts`). A file whose chunks don't all come is kept as missing.
4. **Everything in it is untrusted,** whoever made it: each record goes through `validate.ts` as a message that arrived decrypted does, ids are held to their shapes, a message is kept only in a group the file names and from a user it names, counts and sizes are bounded, and one record that fails is dropped and counted, not the whole backup.
5. **Search and media lists** are built as the messages go in (`indexMessage`), under the archive's own search key.
6. A frame that doesn't open, or a file that ends without its last frame, ends the import, removes what was written, and says the file is damaged.
7. The `frame key` is kept in the archive's database, sealed, for reading files later. The backup key or password isn't. **Built:** with the chunks in the database, nothing of the backup's keys is kept at all.
8. The archive is added to the index (`archives` beside `servers` and `telegram` in `INDEX_DB`: id, position, name, picture, sealed `meta`) and listed by `listServers()` with `kind: "archive"`, where `reorderServers` moves it as it does the others.
9. **The same backup opened twice** is one entry: its id is the backup's own, from `meta`, and the second time the app says it's already open and shows it. **Built:** the entry's ID is `archive-` and that id (`ARCHIVE_PREFIX` in `types.ts`), which `rpc.ts` and the native app's broker tell from a server's by. `listServers()` gives an archive's entry `url: ""`, its server's address as `address`, and `archive: { createdAt, files, incomplete, filesMissing, icon }`, the picture as a data URL.

`ZunaClient.closeArchive(id)` removes the entry, its database and the copy of the file.

## Reading one

`ArchiveSession`, in `packages/core/src/archive/`, reached over RPC under its entry's id as a server's session is.

- **It has only what reads:** `getSelf`, `getConversations`, `loadMessages`, `loadAround`, `loadNewer`, `messageById`, `loadPins`, `search`, `searchCoverage`, `mediaCounts`, `loadMedia`, `downloadFile`, `downloadChunk`, and what the details panel reads of people and groups, each with the name and result `ServerSession` gives it, so the apps' screens call them unchanged. Nothing that sends, changes, joins or connects exists on it.
- **Rows become views with the code a server's do.** `toMessageView` and the queries behind the methods above move out of the session's parts into functions both call. Check how much of them leans on a live session (`this.groups`, the people's cache, blocks) before choosing between that and a second, smaller copy. **Built:** a second, smaller copy, in `ArchiveSession` itself, as the session's lean on its caches, preferences, blocks, the MLS tree and the network throughout; the archive's own tables are fewer and already checked.
- **A file** is read from the kept backup file by its noted offsets, each frame opened with the `frame key`, then the chunk with the file's own key as a download's is. One that isn't there says so.
- **It emits the events a server does** for its lists, under its own id, so the apps' state takes them as it takes a server's: check `apps/desktop/src/state/events.rs` and `AppModel` for what assumes a connection. **Built:** an archive never changes, so it emits nothing but its `conversations` and `users` when the language changes; its `getConnectionState()` is "offline", `getInfo()` null, and its voice, calls, sounds, emotes and new devices are empty.
- **`rpc.ts`** gets `ARCHIVE_METHODS: Record<MethodName<ArchiveSession>, true>`, chosen by the id as `TELEGRAM_METHODS` is, and `exportBackup`, `openBackup`, `closeArchive` in `CLIENT_METHODS`. **Built:** with `newBackupKey`, `backupEstimate`, `backupNeedsPassword`, `cancelBackup`, `backupsAvailable` and `archive`. What a server's session gives export is a symbol's method (`ServerSession[BACKUP]`), which neither `rpc.ts` nor the plugin surface can name.

**How it looks, in both apps:**

- **In the sidebar:** the server's picture, dimmed, with an archive mark, and "name · backup of 30 November 2026" as its label. It never shows unread counts, never notifies and isn't counted in the badge.
- **A banner in place of the composer,** always there: "This is a backup from a file, made on {date}. It can only be read." Where the device hadn't caught up when it was made, or files were left out, the conversation list's top says so.
- **A message's menu** has Copy, Save for a file, and selecting text. No reply, reaction, edit, delete, pin or forward.
- **Not there at all:** presence, typing, voice channels and calls, members' management, invites, channel joining, read receipts, link previews being fetched.
- **Removing it** is in its menu in the sidebar and in Settings, and asks first, saying the file the person saved isn't touched.

## The apps

**Native desktop app.**

- **Making one:** "Back up this server" on the server's Your data page (`ui/settings/server_data.rs`), which already saves a file with `prompt_for_new_path`. A sheet: files on or off with sizes, the key shown with Copy, or "Use a password instead", then where to save, then progress with Cancel.
- **Opening one:** "Open a backup…" in Settings' Connections (`ui/settings/connections.rs`), with `prompt_for_paths`, then the key or password, then progress. The entry shows when it's done.
- **The entry:** `ServerEntry::is_archive()` in `models.rs` beside `is_telegram()`, which 22 places branch on today: each is read for what an archive should do there. The rail draws it (`ui/rail.rs`), and the main area the banner (`ui/main_area.rs`, where a signed-out server already replaces the chat). **Built:** the banner is where the message box is drawn (`ui/chat/composer.rs`), "Make" and "Open" are one dialog over Settings (`ui/settings/backup.rs`), removing one goes through the dialog that leaves a server, which says it's a backup and calls `closeArchive`, and `act` and `act_filtered` in `state/mod.rs` ask nothing of an archive, so whatever would change something can't reach one by any path. Emotes show by name, as `remote_picture` fetches nothing without a server's address.
- **Settings** has no server sections for an archive, as for Telegram (`has_server` in `ui/settings/mod.rs`).

**iPhone and iPad.**

- **Making one:** on the server's data screen (`Settings/ServerDataView.swift`), which shares a file with `ShareLink` today. The same sheet, the app kept awake while it writes, and the file handed to the share sheet or Files when done. The phone has to stay in the app: say so there.
- **Opening one:** in `Settings/ConnectionsView.swift` with `.fileImporter`, the file copied in under its security scope.
- **The entry:** `ServerKind` gains `archive` in `ZunaModels/Models.swift`, `AppModel`'s `order` and `ServerListView` list it, and the Chats and Channels tabs show its conversations with the banner for a composer.
- **The extensions** never see one: the share extension lists no archive, and the notification extension has nothing to do with them.
- Opening a `.zunabackup` from Files by tapping it is later ("Later").
- **Built:** "Back up this server…" is under Your data and "Open a backup…" in a Backups section of Connections, which lists the opened ones with Remove, as the desktop's, both in one sheet (`Settings/BackupSheet.swift`). The file made is named `<server>-<date>.zunabackup` in the app's temporary folder and offered to Files (`fileMover`) and the share sheet, and removed when the sheet closes, unsaved or not. One chosen to open is copied in under its security scope, read once, and removed. An archive's entry is never shown as connecting (`connection` is `.online` in `AppModel` for one), its title's menu and its menu in the list of servers remove it, and `ChatActions.readOnly` keeps every message's menu to Copy and its swipe from replying.

## What has to change together

When it's built, these go in `CLAUDE.md`'s table, and the decisions above in "Decisions to keep".

| When you change | Also change |
|---|---|
| The backup's format: the header, the key, frames, records | `packages/core/src/backup/`, its version, a fixture of the new version in `packages/core/test/fixtures/backup/`, and "Backups" in `docs/SECURITY_DETAILS.md` |
| What a server's database holds that a person would miss (`MIGRATIONS` in `db.ts`) | Whether it goes in a backup: "What goes in, and what doesn't" |
| A public `ArchiveSession` method | `ARCHIVE_METHODS` in `rpc.ts`, `ARCHIVE` in `packages/plugin-sdk/src/surface.ts`, every one `"never"`, its callers in `apps/desktop/src` and `ZunaModels/CoreAPI.swift` |
| `ServerKind` | `models.rs` and `Models.swift` |
| The file natives | `natives.d.ts`, `ZunaHost`, `apps/desktop/src/host/runtime.rs` |

Also, as for any feature: every text in every catalog in `packages/i18n/locales`, `.agents/FEATURE_PARITY.md`, and `sanitize` and `for_plugins` in `apps/desktop/src/plugins/broker.rs`, which leave archives out.

## What the security docs say

A section, "Backups", in `docs/SECURITY_DETAILS.md`, a few plain lines in `SECURITY.md`, and in "Limits":

- **The key is all there is.** Whoever has the file and its key or password reads everything in it, and nothing can take it back. A password is guessed offline at Argon2id's cost.
- **A backup keeps what was deleted later.** "Delete for everyone" after a backup was made doesn't reach it, as it doesn't reach a screenshot.
- **An archive proves nothing about who said what.** It's what the file says, and whoever holds the key can write one. The app shows it apart from every server for that reason.
- **The file's size and date** tell whoever sees it roughly how much there is and when it was made. Its header says nothing else.
- **A device's own copy is as safe as its other data:** sealed with the device key, erased with it.

## Tests

- **The format,** in the core alone: a round trip, then a wrong key, a wrong password, a changed header, a flipped byte in each kind of frame, frames swapped, one dropped, one repeated, the file cut at each frame's end and mid-frame, a length over the limit, and the fixture of each version opening.
- **End to end,** `packages/core/test/backup.test.ts`, against a real server as the core's tests are: someone with direct messages, a group and a channel, edits, reactions, pins, files, a disappearing message, a deleted one, one withheld and one pending, exports; a second app with another device key opens it and reads the same views but those four, with search and media lists working, and the files' bytes the same. Then with the server stopped, and for a signed-out account.
- **A hostile backup,** written by the test with a key of its own: records that fail `validate.ts`, a message in a group the file doesn't name, ids shaped like paths, a file's size that lies, a million empty records. Each is dropped or refused, and nothing reaches a view unchecked.
- **No connection:** with `ZUNA_TEST_SOCKS=1`, opening and reading an archive makes none.
- **The desktop:** `cargo test` for the new natives (`host/tests.rs`) and the interface, clicking by id: the entry in the rail, the banner where the composer was, the menu without what changes anything, removing it.
- **The iPhone:** `swift test` in `ZunaKit` for the models, `npm run test:ios` for the core on the iOS host with the natives, and a UI test opening a fixture. Swift only builds on a Mac: say in the commit what wasn't built.

## Order

Each step is its own commits, pushed with its checks passing.

1. **The format** in `packages/core/src/backup/format.ts`: writer, reader, tests, the first fixture.
2. **Export** in the core: catching up, what goes in, the sink, progress, with a sink in memory for the tests.
3. **Archives** in the core: the index, `ArchiveSession`, import with validation, `listServers`, `rpc.ts`, the plugin surface, `types.ts` with `models.rs` and `Models.swift`.
4. **The hosts' natives:** the desktop's and `ZunaHost`'s, with `apps/ios/core-bundle/src/files.ts`.
5. **The desktop's interface:** making, opening, the entry, the read-only screens, the texts in every catalog.
6. **The iPhone's interface:** the same.
7. **The docs:** `SECURITY_DETAILS.md`, `SECURITY.md`, "Local storage" in `ARCHITECTURE.md`, `DESKTOP_APP.md`, `IOS.md`, `FEATURE_PARITY.md`, `CLAUDE.md`, `ROADMAP.md`, and `apps/site` if it says anything of backups.

It's a new thing a person can do, so the release that carries the desktop's half is a minor one.

## Later

- **Backups made by themselves,** to a folder, each week, with old ones removed. That needs the key kept on the device or in the vault, which is its own decision.
- **Signed envelopes kept beside the messages,** with the keys and certificates to check them, so an archive could show who really wrote what. The device would have to keep envelopes it throws away today.
- **Forwarding out of an archive** into a server's chat.
- **Opening a `.zunabackup` by double-clicking or from Files:** a file type registered on each system.
- **Emote pictures** in the file.

## Turned down

- **Restoring a device from a backup:** decision 3.
- **Merging an archive into a server's chats:** decision 1.
- **Sealing a backup with the account key:** decision 4.
- **Fetching a missing file from a server that's still there:** decision 7.
- **The web app:** decision 2.
