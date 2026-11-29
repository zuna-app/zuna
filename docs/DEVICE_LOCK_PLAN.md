# A device password, on the desktop and the web: plan

This is the plan for whoever builds it, written on 2026-11-29 from a reading of the code, with nothing run. Steps 1 to 5 of "Order" are built, the native app's whole and the web's but its wizard: what the code showed otherwise is corrected where it's said. Where it still says "check", it wasn't.

## What it is

An option, off by default, in the native desktop app and the web app: a password for this device, which the app asks for each time it starts.

With it on, the device key, which seals everything the app keeps on the device, is on disk only sealed with a key made from that password. Until it's typed nothing is decrypted and nothing connects to a chat server.

Today the key is sealed by the system on the desktop (`apps/desktop/src/host/device_key.rs`: DPAPI, the login keychain, the Secret Service), kept as it is where Linux has no Secret Service (`device-key.bin`), and kept as it is in IndexedDB on the web (`apps/web/src/device.ts`).

The iPhone has a lock of its own, always on, which this doesn't change: its key is sealed with the accounts' passwords and asked for once after each restart of the phone ("Device key and unlocking" in [IOS.md](IOS.md), `DeviceLock.swift`).

## What it's for

A computer taken while it's switched off, or while Zuna is closed, with no disk encryption:

- **The web, and Linux with no Secret Service:** the key is beside the data, so a copy of the disk or the browser's profile reads everything.
- **Windows, macOS, Linux with a Secret Service:** the key is sealed with the system's password. Changing that password from another system doesn't open it, but guessing it from a copy of the disk is cheap (an NT hash is MD4), and an account with no password, or a keyring with an empty one for automatic login, is no protection at all.
- **Someone who knows the system's password, or gets past the lock screen:** today starting Zuna shows everything.

It does nothing against a program running as the person while Zuna is unlocked, a copy of the app changed by someone who had the disk and gave the computer back, the key left in swap or a hibernation file, or what the system's own notification history kept. "Limits" in `docs/SECURITY_DETAILS.md` gets those in plain words.

## Decisions

The owner's, of 2026-11-29, but 5 to 7, which are this plan's and can be overruled.

1. **An option, off by default.** This is a new prompt and a new setting, so it's a third exception to "Security fixes may not add a step, prompt or setting" in `CLAUDE.md`: write it there, with the date, in the commit that adds the setting.
2. **A password of the device's own,** not the accounts' passwords, which the iPhone's lock uses. One password for the device, whatever servers are on it. A copy of the disk then says nothing of any account's password. The core is given nothing of it and doesn't change.
3. **Asked each time the app starts,** and at every load of the web app: not once after a restart, as the iPhone asks. The unlocked key is kept nowhere but the running app's memory, and never in `sessionStorage`, which a browser writes to disk when it restores a session.
4. **Both wizards ask,** the native app's and the web's, when the first server is added. Skipping leaves it off, and it's turned on later in Settings.
5. **Two layers on the desktop.** The lock's file is sealed by the system as the device key is today (`seal` in `device_key.rs`), so opening it takes the system's password and the device's. The web has the password's layer alone.
6. **The proxy's password stays as it is,** sealed by the system alone. It's needed before anything connects, and updates are checked through it while the app is locked, which keeps "an installed build must always be able to update".
7. **A forgotten password is answered by erasing:** the device's data goes, the person signs in to each server again, and their history comes back from the vault. Nothing can reset the password.

`zuna-bot` has none, as it runs with nobody to ask: "Not possible or pointless there".

## The format

One lock, with one password:

- `{ version: 1, salt, memory, iterations, sealed }`: `salt` is 16 random bytes, `memory` is in KiB.
- The key it's sealed with: `HKDF-SHA-256(Argon2id(NFKC(password), salt, 64 MiB, 3 iterations, 1 lane, 32 bytes), no salt, "zuna/local/device-password/v1", 32)`, at the cost of an account's password (`DEFAULT_KDF` in the core).
- `sealed` is the device key under XChaCha20-Poly1305 (`aead_seal`), with `zuna/local/device-password/v1` as its authenticated data.
- Opening refuses `memory` under 32 MiB or `iterations` under 2, and anything over the core's `MAX_KDF_MEMORY` and `MAX_KDF_ITERATIONS` (`packages/core/src/crypto.ts`), so a changed file can't weaken the next password or make the app run out of memory.
- Changing the password makes a new salt and seals the same device key again.

Add a vector file, `crypto/src/testdata/device-password.json` (a password, salt, device key and the sealed bytes), and hold the Rust and the TypeScript code to it.

Both primitives are there already: `argon2id`, `hkdf_sha256` and `aead_seal` in `crypto/src/primitives.rs`, and `wasm.argon2id`, `wasm.hkdfSha256`, `wasm.aeadSeal` for the web. No crypto function is added, so nothing in the "A crypto function" row of `CLAUDE.md` changes.

## The password itself

- Typed twice to set it, and rated as an account's is: `password_strength` on the native app's core handle (`apps/desktop/src/host/mod.rs`, as `ui/onboarding/mod.rs` and `ui/settings/mod.rs` call it) and `packages/ui/src/lib/password.ts` on the web. The same minimum length and the same refusal of what lists of common passwords would guess: read how sign-up refuses one, and do the same.
- Nothing limits guesses but Argon2id, as whoever has the file tries offline. The screen locks nobody out.

## The native app

**The lock's file** (`apps/desktop/src/host/device_lock.rs`, new): the format above, with `load`, `set`, `unlock` and `remove`, kept through `device_key::seal(dir, "device-lock", DEVICE_LOCK, json)` with a new `Kind`. While a lock is there, there's no `device-key.sealed` and no `device-key.bin`, and the key's item is out of the Secret Service or keychain (`forget`). Turning the lock off writes the key back the old way first, then removes the lock. Write whichever is new before removing whichever is old, so a crash between leaves both and never neither; a start that finds both keeps the lock and removes the key. `device_key::seal` itself removed what it replaced before writing the new one, which changing the lock's password would have lost to a crash, so it writes first and removes after, for the proxy's password too. Tests keep everything plain, as where there's no system to seal with, unless one asks for the system (`use_the_system_in_tests`), so none writes to the keyring of whoever runs them.

**Starting** (`apps/desktop/src/main.rs`):

- `device_key::load` gives one of three: a key, a lock, or why neither could be read.
- With a lock, the core is started and not booted, and the state is a new `Phase::Locked` (`apps/desktop/src/state/mod.rs`). `ui/mod.rs` draws the unlock screen for it, where `Phase::Failed` draws its message.
- Unlocking runs Argon2id off the main thread, then `core.start_boot(key, …)` and `state.boot(…)` as today.
- What takes the key before the window is up has to take it later: `plugins::init` is handed the key as it's made (`plugins/mod.rs`, `Keys::from_device_key`), so give `Plugins` its keys after unlocking. The Telegram engine reads the host's key at its first use, which is after a boot.
- Whatever waits while `Phase::Booting` waits while locked too: a `zuna://` link (the loop in `main.rs`), and a pressed notification on macOS (`platform/macos/notifications.rs`).
- `host::clear_cache` stays before all of it, and `platform::updates::start` runs locked or not.
- `--core-eval` and `--core-check` say the app is locked and stop.

**The unlock screen** (`apps/desktop/src/ui/onboarding/`, or a view beside it): a password field, Unlock, and "Erase and sign in" behind a question. Erasing removes everything in the data folder but `settings.json` and the proxy's password, then starts onboarding with a new key and no lock: read what `host::data_dir` holds to list it (the servers' databases, the lock, the Telegram account's folder and `telegram-key.sealed`, the plugins' records and data, the cache). The erased device stays in each account's list of devices until the person removes it, from another device or from this one after signing in again: the question says so.

**The wizard** (`ui/onboarding/mod.rs`, `Step`): a new last step, only when this is the device's first server (not `embedded`) and there's no lock: after `RecoveryKey` and `NameServer` on sign-up, and after `SignIn` or `Recover`. Two sentences on what it does and that it's asked at every start, the password twice with its rating, "Turn on" and "Not now".

**Settings** ("Privacy on this device", the section headed `settings.sections.devicePrivacy` in `ui/settings/preferences.rs`): a switch. Turning it on asks for the new password twice. On, it offers changing the password, which takes the current one and the new one twice, and turning it off takes the current one. The warning Security shows where the system wouldn't seal the key (`key_protected`, `ui/settings/security.rs`) doesn't show while the lock is on.

**Tests:** `host/tests.rs` for the file (round trip, the vector, weakened settings refused, both files present), `ui/onboarding/tests.rs` for the step, `testing/screens.rs` for the locked phase and the setting, and `apps/desktop/test/linux-check.mjs`, which already checks the device key in the Secret Service: turn the lock on, start again, a wrong password refused, the right one opening the chat, nothing named `device-key` left in the Secret Service or on disk, change the password, then erase. The check drives the window through KWin's fake input, not the test control, so it types into the unlock screen as a person would. Windows and macOS can't be built on Linux: say so in each commit, and run `gh workflow run ci.yml -f jobs=desktop`.

## The web app

- **Where it's kept** (`apps/web/src/device.ts`): the `device` store holds `key`, as today, or `lock`, never both. Turning the lock on writes `lock` and deletes `key` in one transaction, and turning it off the other way.
- **Who makes the keys:** the worker, which has the WebAssembly loaded (`packages/ui/src/core/serve.ts`). The page reads the lock and shows the screen; the boot message carries either the device key or the lock and a password, and the worker answers `booted`, or that the password was wrong. Setting or changing the password is a message to the worker too, which seals the key it holds and hands the page the lock to store.
- **The platform** (`packages/ui/src/platform.ts`, `apps/web/src/platform.ts`): `bootCore` learns to say "locked", and to take a password. Add what Settings, the wizard and the screen need: whether there's a lock, setting it, changing it, removing it, erasing. The native app doesn't use `packages/ui`, so this is the web's alone.
- **The unlock screen** (`packages/ui/src/features/onboarding`, shown from `App.tsx` before the core has booted): as the native app's. Erasing is `removeUnreadableDatabase` and deleting the store's records, then a reload. Check what a password manager makes of the field: `autocomplete="current-password"` beside a fixed name for the device may let it fill it, and it must never offer an account's password there.
- **The wizard** (`packages/ui/src/features/onboarding`, where `recovery-key` is a step): the same last step as the native app's, on the browser's first server.
- **Settings** (`features/overlays/Settings.tsx`, where `platform.keyWarning` shows): the same switch, change and turning off. The warning that the key is in the browser's storage changes while the lock is on, under a new key.
- **Check:** whether anything of the web's needs the key before the screen, such as `apps/web/src/notifications.ts` and the one-tab rule in `tab.ts`.
- **Where the format is:** `packages/core/src/device-lock.ts`, as `@zuna/core/device-lock`, which neither `ZunaClient` nor `ServerSession` uses, so the core is still given nothing but the key: there the core's own tests hold it to the vector, which `packages/ui` has no tests to do.
- **Checked:** nothing of the web's reads the key before the screen: `notifications.ts` and `tab.ts` don't, and a tab only gets as far as the screen once it holds the one-tab lock. The password field is named with `autocomplete="current-password"` beside a hidden username, "Zuna device", so that a password manager files it apart from an account's; what any password manager makes of it hasn't been tried.
- **Tests:** the format against the vector, and a step in `apps/web/test/web-check.mjs`, in each browser: set it in the wizard, reload, wrong, right, change, off, on again in Settings, erase.

## Text

`onboarding.unlock.title`, `.button`, `.wrongPassword`, `.erase` and `.eraseTitle` are the iPhone's and say what's meant here too. Everything else gets new keys, as the iPhone's speak of a phone that restarted and of an account's password: the screen's lead, the erase question, the wizard's step, the setting and its dialogs. Every new key is translated in every catalog in the same commit (`docs/TRANSLATING.md`, `npm run i18n`).

## Docs, in the commits that make them true

- `docs/SECURITY_DETAILS.md`: the paragraphs on sensitive local data and the web's key, and "Limits". `SECURITY.md` briefly.
- `docs/DESKTOP_APP.md` and `docs/WEB.md`.
- `CLAUDE.md`: the exception (decision 1).
- `.agents/FEATURE_PARITY.md`: a row for the device password (the native app and the web; the iPhone has a lock of its own, always on, with the accounts' passwords), a Known gap for whichever of the two isn't built yet, and `zuna-bot` under "Not possible or pointless there".
- `apps/site`, if it says anything of how keys are kept on a device: nothing was found by a search for "keychain" and "device key" in `apps/site/src`.

## Order

One small commit each, pushed, with its checks run first:

1. `desktop`: the lock's file and its vector, with tests, used by nothing yet.
2. `desktop`: starting locked, the unlock screen, erasing.
3. `desktop`: the setting: on, change, off.
4. `desktop`: the wizard's question.
5. `web`: the lock, the unlock screen and the setting, with the check's step.
6. `web`: the wizard's question.

Steps 2 to 6 each add something a person sees, so each carries its texts, its docs and its parity rows. Until step 3 nothing can make a lock, so step 2 is tested with one its tests write.
