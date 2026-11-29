# A password as the app starts, on the desktop and the web: plan

Nothing here is built. This is the plan for whoever builds it, written on 2026-11-29 from a reading of the code, with nothing run. Where it says "check", it wasn't.

## What it is

The iPhone's device lock ("Device key and unlocking" in [IOS.md](IOS.md), `apps/ios/ZunaKit/Sources/ZunaHost/DeviceLock.swift`), brought to the native desktop app and the web app as an option, off by default.

With it on, the device key, which seals everything the app keeps on the device, is on disk only sealed with a key made from an account's password. The app asks for that password as it starts, and until it's given nothing is decrypted and nothing connects to a chat server.

Today the key is sealed by the system on the desktop (`apps/desktop/src/host/device_key.rs`: DPAPI, the login keychain, the Secret Service), kept as it is where Linux has no Secret Service (`device-key.bin`), and kept as it is in IndexedDB on the web (`apps/web/src/device.ts`).

## What it's for

A computer taken while it's switched off, or while Zuna is closed, with no disk encryption:

- **The web, and Linux with no Secret Service:** the key is beside the data, so a copy of the disk or the browser's profile reads everything.
- **Windows, macOS, Linux with a Secret Service:** the key is sealed with the system's password. Changing that password from another system doesn't open it, but guessing it from a copy of the disk is cheap (an NT hash is MD4), and an account with no password, or a keyring with an empty one for automatic login, is no protection at all.
- **Someone who knows the system's password, or gets past the lock screen:** today starting Zuna shows everything.

It does nothing against a program running as the person while Zuna is unlocked, a copy of the app changed by someone who had the disk and gave the computer back, the key left in swap or a hibernation file, or what the system's own notification history kept. "Limits" in `docs/SECURITY_DETAILS.md` gets those in plain words.

## Decisions

1. **An option, off by default.** The iPhone's lock is always on and stays so. This is a new prompt and a new setting, so it's a third exception to "Security fixes may not add a step, prompt or setting" in `CLAUDE.md`: write it there, with the date, in the commit that adds the setting.
2. **Account passwords, as on the iPhone, and no new passphrase.** Each account whose password the app was given gets a copy of the device key sealed with that password, and any of them unlocks. The cost: a copy of the disk then lets someone guess that account's password, at Argon2id's price for each guess, as a copy of the server's data does. The owner hasn't confirmed this one: it follows the iPhone, and a separate passphrase for the device was the other way.
3. **The native app's wizard asks,** when the first server is added. Skipping leaves it off, and it's turned on later in Settings. The web has no question in its wizard (a Known gap in `.agents/FEATURE_PARITY.md`, unless the owner wants it there too).
4. **Asked each time the app starts,** in the first version. The iPhone asks once after each restart by keeping the key in the Keychain marked with the boot session, which its hardware protects. A copy on a computer's disk marked the same way would be read by exactly the person this is for, so on the desktop the key may wait between starts only in memory ("Once for each login", the last step). The web asks at every load: `sessionStorage` is written to disk when a browser restores a session.
5. **Two layers on the desktop.** The lock's file is sealed by the system as the device key is today (`seal` in `device_key.rs`), so opening it takes the system's password and the account's. The web has the password's layer alone.
6. **The proxy's password stays as it is,** sealed by the system alone. It's needed before any account, and updates are checked through it while the app is locked, which keeps "an installed build must always be able to update".
7. **Nothing is taken off on a server's word.** An account's copy goes only when the person signs out of it, leaves or deletes it on this device, never for a sign-out a server forced.
8. **`zuna-bot` has none,** as it runs with nobody to ask: "Not possible or pointless there".

## The format

The iPhone's, byte for byte, so one set of vectors holds all three (`DeviceLock.swift`):

- A lock is `{ version: 1, entries: [...] }`. An entry is `serverUrl`, `username`, `serverName`, `salt` (16 random bytes), `memory` (KiB), `iterations`, `sealed`.
- The key an entry is sealed with: `HKDF-SHA-256(Argon2id(NFKC(password), salt, 64 MiB, 3 iterations, 1 lane, 32 bytes), no salt, "zuna/local/unlock/v1", 32)`.
- `sealed` is the device key under XChaCha20-Poly1305 (`aead_seal`), with `zuna/local/unlock/v1|<serverUrl>|<username in lower case>` as its authenticated data.
- Opening refuses `memory` under 32 MiB or `iterations` under 2, as the iPhone does, and anything over the core's `MAX_KDF_MEMORY` and `MAX_KDF_ITERATIONS` (`packages/core/src/crypto.ts`), so a changed file can't make the app run out of memory.
- Usernames, server addresses and names are readable in it, since the unlock screen shows them. On the desktop the system's seal covers them too.

Add a vector file, `crypto/src/testdata/device-lock.json` (a password, salt, device key, entry and the sealed bytes), and hold the Rust and TypeScript code to it. A Swift test of `DeviceLock` against the same file is wanted too, and can't be built without a Mac: say so in the commit.

Both primitives are there already: `argon2id`, `hkdf_sha256` and `aead_seal` in `crypto/src/primitives.rs`, and `wasm.argon2id`, `wasm.hkdfSha256`, `wasm.aeadSeal` for the web. No crypto function is added, so nothing in the "A crypto function" row of `CLAUDE.md` changes.

## The core

One new method, since turning the lock on in Settings needs a password the app no longer has, and a mistyped one would lock the person out:

- **`ServerSession.checkPassword(password): Promise<boolean>`** in `packages/core/src/session/management.ts`, beside `deleteAccount`. It makes the sign-in key with `currentAuthKey` (`account.ts`), signs in with it on an `Api` of its own, and signs that session out at once. Read from the server's code and not run: `handleLogin` then `finishSignIn` make a session with no device, and `handleLogout` deletes it and revokes nothing (`server/internal/api/accounts.go`). So it needs no new route and works against any server. A wrong password is `false`; anything else throws. The server counts it with the account's sign-in attempts, as it should.
- Its line in `packages/plugin-sdk/src/surface.ts`: `"never"`.
- A test in `packages/core/test`: the right password is true, a wrong one false, the device's own session still works after, and the server holds no session more than before.

Reporting sign-ins: `apps/ios/core-bundle/src/entry.ts` already tells its host of every sign-up, sign-in, recovery and password change, with the password, and every sign-out (`reportAccount`, `accountEvent`). The native app runs the same bundle and throws those away (`accountEvent` in `apps/desktop/src/host/runtime.rs`). The web's worker has nothing like it. Move that watching into `serveCore` (`packages/core/src/rpc.ts`) as an optional callback, so `entry.ts` and the web's `serve.ts` share it, and tell a sign-out the person made from one a server forced (decision 7): check where `entry.ts` learns of forced ones, as `docs/IOS.md` says it reports them.

## The native app

**The lock's file** (`apps/desktop/src/host/device_lock.rs`, new): the format above, with `load`, `add`, `remove`, `unlock`, kept through `device_key::seal(dir, "device-lock", DEVICE_LOCK, json)` with a new `Kind`. While a lock is there, there's no `device-key.sealed` and no `device-key.bin`, and the key's item is out of the Secret Service or keychain (`forget`). Turning the lock off writes the key back the old way first, then removes the lock. Write whichever is new before removing whichever is old, so a crash between leaves both and never neither; a start that finds both keeps the lock.

**Starting** (`apps/desktop/src/main.rs`):

- `device_key::load` gives one of three: a key, a lock, or why neither could be read.
- With a lock, the core is started and not booted, and the state is a new `Phase::Locked` holding the entries to show (`apps/desktop/src/state/mod.rs`). `ui/mod.rs` draws the unlock screen for it, where `Phase::Failed` draws its message.
- Unlocking runs Argon2id off the main thread, then `core.start_boot(key, …)` and `state.boot(…)` as today.
- What takes the key before the window is up has to take it later: `plugins::init` is handed the key as it's made (`plugins/mod.rs`, `Keys::from_device_key`), so give `Plugins` its keys after unlocking. The Telegram engine reads the host's key at its first use, which is after a boot.
- Whatever waits while `Phase::Booting` waits while locked too: a `zuna://` link (the loop in `main.rs`), and a pressed notification on macOS (`platform/macos/notifications.rs`).
- `host::clear_cache` stays before all of it, and `platform::updates::start` runs locked or not.
- `--core-eval` and `--core-check` say the app is locked and stop.

**The unlock screen** (`apps/desktop/src/ui/onboarding/`, or a view beside it): the account to unlock with, if there's more than one entry, a password field, Unlock, and "Erase and sign in" behind a question. Erasing removes everything in the data folder but `settings.json` and the proxy's password, then starts onboarding with a new key: read what `host::data_dir` holds to list it (the servers' databases, the lock, the Telegram account's folder and `telegram-key.sealed`, the plugins' records and data, the cache). The erased device stays in the account's list of devices until the person removes it from another, or from this one after signing in again: say so in the question, or check what the iPhone does.

**Accounts' events:** `accountEvent` in `runtime.rs` hands each to the app. With the lock on, a sign-in or a password change adds or replaces that account's entry, and a sign-out the person made removes it. When the last entry would go while other accounts stay, the lock turns off, the key goes back to the system's seal, and the app says so. With the lock off, the first sign-in of the wizard keeps a sealed entry in memory for the wizard's question, never the password, and drops it on "Not now" or when the wizard closes.

**The wizard** (`ui/onboarding/mod.rs`, `Step`): a new last step, only when this is the device's first server (not `embedded`) and the lock is off: after `RecoveryKey` and `NameServer` on sign-up, and after `SignIn` or `Recover`. It says what turning it on means in two sentences, with "Turn on" and "Not now". No password is typed again: the entry made at sign-in is written.

**Settings** ("Privacy on this device", the section headed `settings.sections.devicePrivacy` in `ui/settings/preferences.rs`): a switch, and under it the accounts whose password unlocks. Turning it on asks which account, the server in front first, and its password, held to `checkPassword` before anything is written. Adding another account's password is the same dialog. Turning it off asks for a password that opens an entry. The warning Security shows where the system wouldn't seal the key (`key_protected`, `ui/settings/security.rs`) doesn't show while the lock is on.

**Tests:** `host/tests.rs` for the file (round trip, the vector, weakened settings refused, both files present), `ui/onboarding/tests.rs` for the step, `testing/screens.rs` for the locked phase, and `apps/desktop/test/linux-check.mjs`, which already checks the device key in the Secret Service: turn the lock on, start again, a wrong password refused, the right one opening the chat, nothing named `device-key` left in the Secret Service or on disk, then erase. The test control (`src/test_control.rs`) may need a way to type into the unlock screen. Windows and macOS can't be built on Linux: say so in each commit, and run `gh workflow run ci.yml -f jobs=desktop`.

## The web app

- **Where it's kept** (`apps/web/src/device.ts`): the `device` store holds `key`, as today, or `lock`, never both. Turning the lock on writes `lock` and deletes `key` in one transaction.
- **Who makes the keys:** the worker, which has the WebAssembly loaded (`packages/ui/src/core/serve.ts`). The page reads the lock and shows the screen; the boot message carries either the device key or an entry and a password, and the worker answers `booted`, or that the password was wrong. The worker makes an entry when the lock is turned on or an account's event comes, and hands the page the entry to store, so no password goes back to the page.
- **The platform** (`packages/ui/src/platform.ts`, `apps/web/src/platform.ts`): `bootCore` learns to say "locked" with the entries, and to take what unlocks. Add what Settings and the screen need: reading the lock, turning it on and off, erasing. The native app doesn't use `packages/ui`, so this is the web's alone.
- **The unlock screen** (`packages/ui/src/features/onboarding`, shown from `App.tsx` before the core has booted): as the native app's. The password field is `autocomplete="current-password"` with the username beside it, so a password manager fills it. Erasing is `removeUnreadableDatabase` and deleting the store's records, then a reload.
- **Settings** (`features/overlays/Settings.tsx`, where `platform.keyWarning` shows): the same switch and list. The warning that the key is in the browser's storage changes while the lock is on, under a new key.
- **Check:** whether anything of the web's needs the key before the screen, such as `apps/web/src/notifications.ts` and the one-tab rule in `tab.ts`.
- **Tests:** a step in `apps/web/test/web-check.mjs`, in each browser: on, reload, wrong, right, off, erase.

## Text

Reuse `onboarding.unlock.title`, `.account`, `.accountOn`, `.button`, `.erase`, `.eraseTitle` and `.wrongPassword`. `onboarding.unlock.lead` and `.eraseMessage` speak of a phone that restarted, so the desktop and the web get new keys for theirs, and so do the wizard's step, the setting, its dialogs and the notice when the lock turns itself off. Every new key is translated in every catalog in the same commit (`docs/TRANSLATING.md`, `npm run i18n`).

## Docs, in the commits that make them true

- `docs/SECURITY_DETAILS.md`: the paragraphs on sensitive local data and the web's key, and "Limits". `SECURITY.md` briefly.
- `docs/DESKTOP_APP.md` and `docs/WEB.md`.
- `CLAUDE.md`: the exception (decision 1).
- `.agents/FEATURE_PARITY.md`: a row for the lock (iPhone always on, the native app and the web as an option), with Known gaps for the web's wizard and for whichever of the two isn't built yet, and `zuna-bot` under "Not possible or pointless there".
- `apps/site`, if it says anything of how keys are kept on a device: nothing was found by a search for "keychain" and "device key" in `apps/site/src`.

## Order

One small commit each, pushed, with its checks run first:

1. `core`: `checkPassword`, its test, its line in `surface.ts`. `npm run typecheck`, the core's test.
2. `core`: accounts' events through `serveCore`, with `entry.ts` moved onto it. The iPhone's bundle changes, and can't be built without a Mac.
3. `desktop`: the lock's file and its vector, with tests, used by nothing yet.
4. `desktop`: starting locked, the unlock screen, erasing.
5. `desktop`: the setting, and accounts' events.
6. `desktop`: the wizard's question.
7. `web`: all of the web's part, with its check.
8. `desktop`: once for each login, below.

Steps 4 to 7 each add something a person sees, so each carries its texts, its docs and its parity rows.

## Once for each login (last, and only if it checks out)

The owner asked for the password once after a restart, not at every start of the app. That holds only if the unlocked key waits somewhere that is never written to disk:

- **Windows:** a generic credential written with `CRED_PERSIST_SESSION` (`CredWriteW`), which Windows keeps for the logon session and not on disk. Check that it reads back in the same session, is gone after signing out, and that nothing of it reaches `%APPDATA%\Microsoft\Credentials`.
- **Linux:** the kernel's user keyring (`add_key` and `keyctl`, or the `linux-keyutils` crate), which lives in kernel memory. Check how long it lasts with `systemd --user` and lingering, and that it's gone after a restart.
- **macOS:** nothing found that isn't a file. The app there keeps running with its window closed, so it asks at each start, which is rare.
- **The web:** every load.

Each start then reads that place first, and asks only when it's empty. Quit doesn't empty it; "Lock now" in the tray could, and isn't in this plan.
