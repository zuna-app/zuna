# Telegram in Zuna: plan

Someone links their Telegram account to Zuna on a device. From then on their Telegram chats sit under an icon of their own in the rail, beside the servers: direct messages and groups, with notifications, read and written in Zuna, while the people on the other side use Telegram and see nothing different. Zuna is a third-party Telegram client there and nothing more: no Zuna chat is joined to a Telegram one, and no Zuna server ever hears of it. This page is what was found, the design, what's assumed until the owner says otherwise, and the order to build it in. "Where it stands" at the end says what's built: on 2026-11-13, steps 2 to 8, for the native desktop app on Windows, on 2026-11-14 on Linux and macOS, and the same day steps 9 and 10, for the iPhone and iPad, whose TDLib moved into the app on 2026-11-15.

```
the interface ── call("telegram", …) / CoreEvent ──▶ the core
                                                      │   packages/core/src/telegram: turns TDLib's chats and
                                                      │   messages into the core's own shapes, and checks them
                                                      │ JSON
                                             the broker, in the app
                                                      │   a list of what may be asked, the key to the engine's
                                                      │   database, files in and out, and the only door out
                                                      │ a pipe
                              zuna-telegram: a process of its own, boxed in by the system
                                                      │   TDLib, Telegram's own client library. No key of Zuna's,
                                                      │   no file but its own folder, no network of its own
                                                      │ MTProto, through the door, to Telegram's addresses only
                                                   Telegram
```

That's the desktop. On the iPhone and iPad there's no process of its own and no box: TDLib runs in the app's own process, beside Zuna's keys, by the owner's decision of 2026-11-15, and the rest is the same ("On the iPhone and iPad" says why, and what that gives up).

## What "safe" means here

Four things, in this order. Where two pull apart, the earlier one wins.

1. **Zuna's own promises stay as they are.** Telegram's code runs where none of Zuna's keys, messages or sessions are, on every system but the iPhone and iPad, where it runs in the app by the owner's decision of 2026-11-15 ("No box: TDLib in the app"). No Zuna server stores, relays or learns anything about Telegram, not even that an account is linked. Nobody can take a Telegram chat for an end-to-end encrypted one.
2. **The Telegram account stays the person's.** Its session never leaves the device and is sealed there. Linking needs no password typed where it could be sent. Zuna behaves as Telegram's terms ask, so that using it doesn't cost someone their account.
3. **What comes from Telegram is untrusted,** as what arrives decrypted from a Zuna server is: checked before anything shows it, and parsed by the engine in a place where a break lands on nothing of Zuna's, but on the iPhone and iPad, where it lands in the app.
4. **The person knows what they agreed to:** what Telegram learns, what isn't encrypted, and what Zuna won't do there.

## What Telegram asks

Read on 2026-11-13: the [API terms](https://core.telegram.org/api/terms), [creating an application](https://core.telegram.org/api/obtaining_api_id), [authorization](https://core.telegram.org/api/auth), [QR login](https://core.telegram.org/api/qr-login) and [push](https://core.telegram.org/api/push-updates).

| Telegram says | What follows |
|---|---|
| Every app gets its own `api_id` (2.1), and one phone number holds one. Notices of a breach go to that account, and after 10 days without a fix the app's access ends (4) | One `api_id` for Zuna, on an account the team reads. If Telegram withdraws it, the rail stops for everyone at once: nothing else in Zuna may depend on it |
| A published `api_hash` is limited on the server (`API_ID_PUBLISHED_FLOOD`) | It's never in the repository. "The api_id" below |
| The basic features of Telegram's own apps must work as expected, for the person and for those they write to, and nobody may be made to install an app to see what was sent (1.3) | What Zuna sends is ordinary Telegram messages. What it can't show yet says so and stays intact. Leaving channels out is the one place this could be read against us: "Risks" |
| No acting without the person's knowledge, no keeping self-destructing content, no hiding that a message was read, that someone is typing or online (1.4) | Read marks, typing and online go out as Telegram's apps send them. No setting, and no plugin, changes that on this rail |
| Nothing from Telegram may train or feed a model (1.5) | Nothing of the rail reaches a plugin or leaves the device |
| People must know the app uses Telegram's API, in its description and its introduction (2.2) | The linking screen says so, and so do the site and the app's descriptions |
| The app's title may not hold "Telegram", and the app may not use Telegram's logo (2.3, 2.4) | The rail's icon is Zuna's own drawing, named "Telegram" only where it labels the connection |
| An app that shows channels must show their sponsored messages (3.3) | No channels, so none |
| Accounts that sign in through unofficial apps are "put under observation", and some are banned by mistake | The linking screen says so before anything is sent. "Risks" says what lowers it |
| A login code by SMS may not be sent for a third-party app. Codes sent inside Telegram, by email, and QR codes work | QR first |
| A login code in a message from Telegram's own account (777000) is to be made useless once someone forwards or captures it | Nothing is forwarded out of that chat |

## Decisions

Asked for on 2026-11-13:

- **Zuna as a client of the person's own Telegram account,** shown as an icon of its own in the rail, like a server.
- **Direct messages and groups. No channels.**
- **Notifications too,** and everything in step with Telegram, one to one.
- **As safe as it can be made.**
- **On the iPhone and iPad too,** asked later the same day.

What this plan assumes until the owner answers. Each is a question at the end.

1. **The native desktop app first, then the iPhone and iPad.** The web app gets none.
2. **The engine is TDLib,** Telegram's own library, pinned and built from source.
3. **Each device links by itself.** No Telegram session is shared between a person's devices or kept by any server.
4. **One Telegram account on a device.**
5. **The engine comes with the app,** as a program beside it that only a linked device ever starts.
6. **No plugin reaches the rail,** with any permission.
7. **Secret chats and calls are left out** of the first version. One-to-one calls have a plan of their own since 2026-11-16, [TELEGRAM_CALLS_PLAN.md](TELEGRAM_CALLS_PLAN.md), and are in the desktop app since then, and in the iPhone and iPad app since 2026-11-17. They're the exception to the third rule of "What safe means": what the other person's app sends in a call is parsed in the app's own process, once the person has started or answered that call.
8. **On an iPhone, TDLib runs inside the app,** from iOS 18, as the app does. From 2026-11-14 it ran in a second process of the app's own, which needed iOS 26, until iOS was found to end that process at 35 MB, and on 2026-11-15 the owner chose the app's own process, knowing what it gives up ("On the iPhone and iPad"). On every other system TDLib never runs inside the app.
9. **An iPhone's pushes come from Telegram through Apple, with names and text,** as they have to work, encrypted to a key on the phone, which Telegram allows a third-party app once TDLib is patched to ask (since 2026-12-18), so Apple reads none of them.

What follows from "one to one": **Telegram holds the only copy.** The core keeps no Telegram message in its own databases. Every list and chat is read from the engine, whose database is a cache of Telegram's, so there's nothing of Zuna's to fall out of step.

## Where Telegram's code runs

### The engine: TDLib

[TDLib](https://github.com/tdlib/td) is the client library Telegram writes itself, and builds its Bot API on. It does the protocol, the sign-in, the cache and the order of updates, and is spoken to in JSON: requests in, updates out.

- **Why not a smaller library.** The terms ask that basic features work as in Telegram's apps, accounts on unofficial clients are watched, and the protocol changes several times a year. Telegram's own engine is the safest thing for the account. A Rust or TypeScript MTProto library is memory-safe and small, and each is one person's reading of the protocol, behind it by months, without secret chats.
- **What it costs.** A large C++ program that parses whatever Telegram's servers and other people send. That's why it runs in a box, and why nothing of Zuna's is in the box with it, on every system but the iPhone and iPad.
- **Pinned and built from source,** at a commit with its hash checked, by `scripts/tdlib.mjs`, as FFmpeg and LiveKit are. OpenSSL and zlib, which it needs, are pinned with it. Its license is Boost's, which fits the AGPL.
- **Kept current.** Telegram turns old protocol versions away, so the pin moves every few months, as LiveKit's does. A build whose TDLib is too old should say so on the rail, and leave the rest of the app untouched, which isn't built yet.

### A process of its own, in a box

On the desktop, `zuna-telegram` is a program in the app's workspace (`apps/desktop/telegram`), as `zuna-watch` is, so the app itself links none of TDLib. The app starts it once the window is up, only on a device with a linked account. A device that never links one never runs it and never contacts Telegram.

It gets:

- **A folder of its own** in the data folder (`telegram/`): TDLib's database and the files it downloads.
- **A pipe to the app,** in length-prefixed JSON, as a plugin's host has (`plugins/protocol.rs`).
- **The key to its database,** over the pipe, each time it starts.

And the system holds it to that, from the first version. The plugins' host was planned with a box "later"; this is where one is built, in `apps/desktop/src/platform/sandbox.rs`, and the plugins' host takes it in a commit of its own after.

| | What's denied | With |
|---|---|---|
| Every system | Zuna's data folder, the keychain, the rest of the disk, other processes, starting a program, the camera, microphone and screen, the network | |
| Windows | | An AppContainer with no capabilities, in a job object |
| Linux | | Landlock for files, seccomp for system calls, a network namespace of its own where the kernel allows one |
| macOS | | Seatbelt, with a profile of the engine's own, under the hardened runtime |
| iPhone and iPad | Nothing | No box: TDLib runs in the app's own process ("On the iPhone and iPad") |

Which calls do that on each desktop system is from memory, and is the first thing tried ("What has to be shown first").

A break in TDLib then lands in a process that holds one thing worth having: the Telegram session it was already running. On the iPhone and iPad it lands in the app, and on everything the app holds.

### The door

The engine has no network of its own. A small relay inside its process, ours and in Rust, gives TDLib a SOCKS5 address on the process's own loopback, which TDLib takes as a proxy, and carries each connection over the pipe to the app. The app opens the real connection.

- **Only to Telegram.** The door connects to an address only if it's in the ranges Telegram publishes ([cidr.txt](https://core.telegram.org/resources/cidr.txt), nine IPv4 and five IPv6 ranges on 2026-11-13), which the app carries, on the ports Telegram uses. A name is refused: Telegram's data centers are reached by address.
- **TDLib's ways around a block are refused with the rest.** When it can't reach Telegram it asks Google's and other companies' servers where Telegram went. Those aren't Telegram's addresses, so the door refuses them. Someone whose network blocks Telegram sets a proxy for the device.
- **With a proxy set on the device** ([SOCKS5.md](SOCKS5.md)), the door goes through it like every other connection, and with the proxy gone it connects to nothing.
- **The engine refuses by itself** what would let TDLib past the door (`REFUSED` in its `main.rs`: proxies and parameters), whatever the broker passes.
- **If a system's box can't allow even its own loopback,** the app opens each connection and hands the engine the connected socket instead, which takes a small patch to TDLib and needs no right to connect at all.

### The broker

`apps/desktop/src/telegram/` is the other end of the pipe, in the app. It starts and stops the process, keeps the door, and stands between the core and the engine.

- **A list of what may be asked.** Only the TDLib functions on it pass. The list is one file (`packages/core/src/telegram/functions.json`), which the desktop's broker and the iPhone's are both built from, and which nothing changes while the app runs. Not on it, whatever asks: deleting the account, changing its password, number or login email, ending other sessions, payments, importing contacts, setting a proxy, raw queries. The account's life stays in Telegram's own apps, as an account's life stays out of plugins' reach.
- **A limit on how fast.** A fault in the adapter can't become a flood, which is what Telegram bans for.
- **Deadlines and sizes.** A frame too large or an engine that stops answering ends the process. It's started again, and after three failures in a row it stays off and the rail says why.
- **Files.** What the person attaches is read by the app and written to the engine a part at a time, so the engine never needs to see the disk. What it downloads, the app reads from the engine's folder.

### The adapter, in the core

`packages/core/src/telegram/` turns TDLib's objects into the core's own (`ConversationView`, `MessageView`, `UserView`) and the interface's calls into TDLib's. A `TelegramSession` answers the calls a `ServerSession` does, for the part of them Telegram has, under the server ID `telegram`, and sends the same `CoreEvent`s.

- **Why in the core.** Every interface already reaches "a server" through `call(server, method, args)` and hears `CoreEvent`s. An account that answers the same calls with the same shapes gets the list, the chat, search, the pins drawer, notifications and the unread badge without a second copy of each, and another platform would get the mapping whole.
- **It maps and nothing else.** It imports nothing of `crypto.ts` or `session/`, opens no connection, and reaches the engine only through an adapter the host passes (`ZunaClientOptions.telegram`), as `web` and `files` are passed. A host that passes none, such as the web app or `zuna-bot`, has no Telegram.
- **What the engine says is checked** in `packages/core/src/telegram/map.ts` before anything shows it, apart from `validate.ts`, which is about Zuna's own messages: lengths, counts, kinds, numbers in range. An update of a kind the adapter doesn't know is dropped and logged, never passed on.
- **Calls of its own list.** `rpc.ts` gets a third list beside `CLIENT_METHODS` and `SESSION_METHODS`, and `ServerEntry` a `kind`, so an interface hides what a Telegram account hasn't got: channels, voice, calls, verification, emotes, the soundboard, a server's settings.

## Linking an account

**Where:** Settings, in a tab called Connections, and the plus at the foot of the rail, which offers "Connect Telegram" beside joining a server.

**First, a screen that says what this is,** before anything is sent to Telegram:

> **Use Telegram in Zuna**
>
> Zuna will sign in to your Telegram account as another device, using Telegram's API. Zuna isn't made by Telegram.
>
> - **These chats aren't end-to-end encrypted.** Telegram keeps them on its servers, as it does for its own apps. Zuna's servers never see them.
> - **Telegram learns** that you use Zuna, this device's address, its system and when you're online.
> - **Telegram watches accounts that use other apps,** and sometimes limits one by mistake. Link an account you've had for a while.
> - Channels, video chats in groups and secret chats stay in Telegram's own app.

On an iPhone the screen adds how notifications arrive: from Telegram through Apple, encrypted for the phone, so that Apple can't read them.

**Then a QR code.** The person scans it with Telegram on their phone (Settings, Devices, Link Desktop Device). No phone number and no code is typed into Zuna, and it's one of the ways Telegram lists for third-party apps, where a code by SMS isn't. An account with two-step verification is asked for its password next: the engine proves it knows it without sending it (SRP).

**On an iPhone a phone number comes first,** as asked on 2026-11-14, since a phone can't scan its own screen: its code comes in Telegram's app on the same phone or another device. The QR code is the other way there, and **the same code is also a button,** "Confirm in Telegram". It opens the code's own `tg://login` address, which Telegram on that phone answers by asking whether to let the new device in. The QR stays beside it, for a Telegram on another device.

**A phone number and a code are the fallback,** under "Use a phone number instead". The code arrives in Telegram on another device, or by email.

**No account is made here.** A number Telegram doesn't know is told to sign up in Telegram's app first.

**What Telegram is told about the device:** the app's name and version, and the system's name. No model, no system version, and English as the language.

**The other devices hear of it:** Telegram shows "New login" on them and lists Zuna under Devices, where it can be ended at any time.

**Unlinking,** in Connections: the engine signs out, which ends the session at Telegram, then its folder is erased and its key forgotten. With no connection the folder is erased all the same, and the screen says to end the session from another device.

**A session ended from another device** erases the engine's folder too, as TDLib does by itself. This is unlike a Zuna server, on whose word nothing local is erased: someone who ends a session from their phone, as after losing a laptop, means for what it held to go.

## What's kept on the device

| What | Where | How |
|---|---|---|
| The session's key, the chats and the messages TDLib caches | TDLib's database in `telegram/` | Encrypted by TDLib under a random 32-byte key |
| That key | Beside the app's other sealed secrets | Sealed with the device key, so a copied disk holds no session |
| Photos, files and pictures the engine downloaded | `telegram/files` | In the clear, as TDLib writes them, until unlinking erases the folder. Nothing caps or empties them yet |
| That an account is linked, and where its icon sits | The core's index, in a `telegram` table, so that it orders with the servers | Written once Telegram lets the account in, so a link left half done leaves no icon. Nothing a server sees |

Nothing of Telegram's goes into the core's databases, the vault, the search index, a server's export of the person's data, or any request to a Zuna server.

**Search asks Telegram,** as its own apps do, and the engine's cache. Zuna's own index holds none of it.

## What the rail shows

### Chats

| In Telegram | In Zuna |
|---|---|
| A private chat, Saved Messages | A direct message |
| A chat with a bot | A direct message with the bot badge |
| A basic group, a supergroup | A group |
| A channel that broadcasts | Not listed. A message forwarded from one shows its name as any forward does |
| A secret chat | Not listed in the first version |
| A group with topics | Listed and readable. Writing there comes with topics, later |
| The archive | A row at the top of the list, as in Telegram. Folders are left out |
| Pinned chats, muted chats, chats marked unread, drafts | Telegram's own, kept in step both ways |

The list is the chats the account has, not everyone on a server. Someone new is found by username or among Telegram's contacts. The phone's address book is never read or sent: a computer has none, and the function isn't on the broker's list.

### Messages

| Kind | First version | Later |
|---|---|---|
| Text with bold, italic, strike, code, quotes, spoilers, links and mentions | Both ways, through the markup the app has. "@" mentions someone by their first name, as Telegram's apps do, so people with no username can be mentioned too: the markup holds it as Telegram's Markdown does, `[name](tg://user?id=…)`, which only a Telegram chat draws, as the name | Custom emoji, shown as the emoji they stand for until then, and one sent alone as its picture, as a sticker is |
| Replies, edits, reactions, pins, forwards inside Telegram | Both ways. Pins in the drawer | |
| Deleting | For everyone where Telegram allows it, otherwise for the person alone, and the menu says which | |
| Photos, videos, albums, files | Both ways. Nothing downloads until it's on screen, and large files wait for a click | |
| Voice and video messages | Both ways, through the recorder the app has | |
| Stickers | Still pictures, received and sent from the person's own sets, and found by emoji or word among those and public sets, as Telegram's apps search them | Animated ones |
| GIFs | Received and played. No search, here either | |
| Link previews | Telegram's. Telegram's server fetches the page, as for its own apps, so the device contacts no site and the app's own preview maker is off on this rail | |
| Locations and contacts | Shown as Zuna's are. No map loads | Sending a location |
| A bot's buttons | Buttons that answer in the chat. One that opens a link shows the address first | |
| Polls, games, payments, gifts, mini apps | A line that says what it is, and "Open in Telegram" | Polls |
| Messages that delete themselves on a timer | Shown, with the timer, and gone when Telegram says | Setting the timer |
| Photos and videos to be seen once | A line that says so, and "Open in Telegram". Never downloaded | Showing them as Telegram does |
| Joins, leaves, new titles and the like | The app's own system lines | |
| Calls | Telegram's line for each: which way, by voice or video, how long, or missed, declined or cancelled. Calls with one person are made and taken in the desktop app and on the iPhone and iPad ([TELEGRAM_CALLS_PLAN.md](TELEGRAM_CALLS_PLAN.md)) | A click on the line to call back |

What the person sends passes the same pipeline as anywhere in Zuna: the Privacy switch that takes metadata out of photos applies here too.

### Groups

Making a group, adding and removing people, its name and picture, leaving, and joining by an invite link come in step 8. Admin rights, bans and slow mode are shown where they limit the person and aren't edited in the first version.

## Kept apart from Zuna's chats

- **The rail's icon is not a server's.** It's a drawing of Zuna's own, with the same pill and unread badge.
- **Every chat says where it is.** Where a Zuna chat has its verification and lock, a Telegram chat says "Telegram" and, on hover, "Not end-to-end encrypted. Telegram keeps these messages." The composer says "Message on Telegram".
- **Nothing is forwarded across.** The forward picker on the Telegram rail lists Telegram's chats, and a server's lists that server's. `forwardMessages` refuses when either end is Telegram. Copying text is the person's own act.
- **No plugin reaches it.** Every `TelegramSession` method is `"never"` in `packages/plugin-sdk/src/surface.ts`. The broker for plugins gives them no event from this rail (`for_plugins`), and no filter or decoration runs there. A plugin that held back read marks would be the "ghost mode" Telegram forbids, and one that reads messages and reaches the internet would carry Telegram's off the device.
- **No bot of Zuna's and no server's emotes** exist there. An emote's name typed on this rail is text.
- **A notification says "(Telegram)"** after the person's or the group's name, so it's never taken for a Zuna chat's. With no names shown it says only "Zuna", as a server's does.

## Notifications, read marks and being online

- **While the app runs,** in a window or in the tray, the engine stays connected, and a new message becomes the same `notify` event a server's does, drawn by the same code (`state/notify.rs`).
- **Telegram decides what notifies:** its own mutes, mentions and silent messages, as TDLib says them of each new message. TDLib's notification groups aren't turned on. The app's own notification settings apply on top.
- **Nothing read already notifies, and what the engine hears of late waits.** The engine tells of every message that came while it wasn't listening as new, once it's back: after the computer slept, or the network was gone. One it hears of while it catches up, or more than 20 seconds after it was sent by Telegram's clock (`getOption unix_time`, as a group's messages can come after the engine says it has caught up), notifies only once the engine is online, 2 seconds later, and only if it's still unread and still there then: the word that a chat was read on another device comes after its messages, and Telegram's own apps wait for it too (`maybeNotify` and `telegramNotifyTiming` in `session.ts`).
- **Reading goes both ways.** A chat read in Zuna is read in Telegram, so the phone goes quiet, and one read on the phone takes its notification back in Zuna.
- **A computer isn't pushed.** Closing the window keeps the app running in the tray unless that's turned off, and it notifies from there, as it does for a server's chats. With the app quit, nothing notifies on that computer, as with Telegram's own desktop app, and the phone still does.
- **An iPhone is pushed** while the app isn't open, which is a design of its own, below.
- **Online follows the window:** the account shows as online while Zuna's window is in front with the Telegram rail showing, which is `setActive`'s rule for servers. Connected in the tray isn't online.
- **Muting a chat in Zuna mutes it in Telegram,** everywhere, and the other way. That's what one to one means, and the menu says "Mute on Telegram".

## On the iPhone and iPad

Everything above the engine is the same. The adapter runs in the core, as on the desktop. The account sits in the list of servers (`Shell/ServerListView.swift`) with its own icon and, on a phone, has a Telegram tab of its own (`TelegramTab` in `Shell/MainView.swift`), and its chats use the screens the app has. What differs is where TDLib runs, the door, and notifications.

### No box: TDLib in the app

An iPhone app can't start a program. On the iPhone and iPad TDLib runs inside the app, beside Zuna's keys, which this plan's first rule forbids everywhere else. That's the one exception, made by the owner on 2026-11-15, knowing what it gives up:

- **A fault in TDLib is a fault in the process that holds Zuna's keys:** the device key, every group's MLS state, the messages decrypted to be shown, and every server's session. TDLib is a large C++ program that parses what Telegram's servers and strangers send, and code that took it over would have all of that.
- **The door stops being a wall.** It still carries every connection TDLib is told to make, to Telegram's ranges alone and through the device's proxy ("The door"), but code that had taken the process over could open a socket of its own, as the app may.
- **TDLib ends its process on purpose when its own checks fail,** and that process is now Zuna. A database it ends the app over would end it at every start, so the broker keeps count ("The marks starts leave").
- **What the helper had as an enhanced security extension is gone:** pointer authentication, the hardened heap and, on phones that have it, memory tagging. The app isn't built that way. TDLib keeps what its own compilation gives it: typed allocation of what C allocates, stack variables set to zero and libc++'s checks of bounds (`HARDENING_C` in `scripts/tdlib.mjs`).

How it came to that. iOS 26 lets an app declare an extension point of its own and start its own extension in a separate process ([app extension points](https://developer.apple.com/documentation/extensionfoundation/adding-support-for-app-extensions-to-your-app), [enhanced security helper extensions](https://developer.apple.com/documentation/xcode/creating-enhanced-security-helper-extensions), read on 2026-11-13). From 2026-11-14 TDLib ran in one, `ZunaTelegram`, in a container of its own, holding nothing of Zuna's. Apple's stricter sandbox for such a process, `EnhancedSecurity`, couldn't hold TDLib at all: asked from inside on an iPhone (iOS 27.0.1, 2026-11-14), it refused writing any file, binding or connecting any socket, its loopback included, socket pairs and kqueues, and descriptors the app sent over XPC never arrived. So the helper ran in an extension's ordinary sandbox, which kept it from Zuna's data, its app group and keychain, and not from the network. Then an iPhone 17 Pro Max's log (iOS 27.0.1, TestFlight build 1559, 2026-11-15) showed why a linked account hung on "Connecting" each time the app came back, for seconds or minutes:

- **iOS ended the helper for memory.** It was given `ExternalExtension_NonUI (35)`, and the kernel logged `exceeded mem limit: ActiveHard 35 MB (fatal)`: 24 of its 29 starts in four hours ended that way, most within 250 ms, and one return to the app took 13 starts and two minutes. TDLib alone takes 20 to 24 MB, in the simulator on a test account with one chat (`footprint`).
- **Apple says that limit can't be raised** ([developer forums](https://developer.apple.com/forums/thread/852862)).
- **iOS also ended the helper at every suspension,** `0xDEAD10CC`, for the locks TDLib holds on `td.binlog` and `db.sqlite`: an extension has no folder where a lock may be held while it's suspended. So every return was a cold start into that limit.

What was turned down the same day: keeping the helper and declaring its extension point with `UserInterface()`. A throwaway app on that phone showed such an extension gets `ExternalExtension_UI (400)`, 400 MB, and is reached over `NSXPCConnection` with no view shown. It says the extension shows an interface when it shows none, which App Review's guideline 2.5.1 could be held against, and the number is nothing Apple documents.

- **Linked in when a build is given Telegram's api_id:** `apps/ios/telegram.yml`, which `project.yml` takes in then (`ZUNA_TELEGRAM`, set by `iosTelegram` in `scripts/tdlib.mjs`), links TDLib into a framework of its own, `ZunaTD`, which the app embeds and the share extension can link too, with only TDLib's JSON interface exported (`apps/ios/TDLib/exported-symbols.txt`), and builds the app's Swift with `ZUNA_TELEGRAM`, so that a build without one needs no TDLib. TDLib's C functions reach Swift as a module of their own (`apps/ios/TDLib`), which only `Zuna/Telegram/TDLibEngine.swift` imports.
- **The broker is `ZunaHost/TelegramBridge.swift`,** the desktop's again in Swift, with the same list from the same file and the same limits, over an engine the app hands it (`TelegramEngine`): `TDLibEngine` over TDLib's JSON client in the app, a fake in the tests, so that `ZunaHost` still builds and is tested on a Mac without TDLib. One client at a time: a new one is made only once the one before said it closed, as two on one folder fight over its database's lock.
- **From iOS 18, as the app is.** Nothing needs iOS 26 any more, and TDLib is built for the app's own deployment target. It has only been run on iOS 26 and 27, as no older simulator was on the Mac it was built on.
- **iOS suspends the app, and TDLib with it.** Nothing is told to TDLib as the app leaves the screen (`CoreRuntime.setTelegramOutOfSight`, from `didEnterBackground` and `didBecomeActive` in `CoreController.swift`), and nothing is started while it's out of sight, not even for an app iOS started in the background for a message's push, whose account waits for the app to come on screen. The one exception is a call's push: the call the system holds keeps the app running, so TDLib starts out of sight for it (`TelegramBridge.callPushed`, [TELEGRAM_CALLS_PLAN.md](TELEGRAM_CALLS_PLAN.md), An iPhone ringing with Zuna closed). While the app itself runs out of sight, as in a call, TDLib runs too. Coming back, the door looks at its listener at once, and then TDLib is told the network changed (`setNetworkType`), which TDLib's documentation says to call whenever it does "even if the network type remains the same", as it opens every connection again: that's what has the account online a second after the app is back (`TelegramBridge.wake`). The app coming back on screen, or its network coming back, also has the core start an engine that isn't running (`TelegramSession.nudge`). Since 2026-11-22 TDLib is also closed as the app goes to sleep, once its time out of sight is over, before it lets go of the core's lock, the core told at once that it went, and started again as it takes the lock back (`TelegramBridge.letGo` and `takeBack`, `goToSleep`, `wakeUp` and `LockKeeper.closeFirst`): step 3 of [IOS_TELEGRAM_SHARE_PLAN.md](IOS_TELEGRAM_SHARE_PLAN.md), so that the share extension can open its database. A file being handed to TDLib as it closes is handed over again from the start when the next one asks (`generate` in `packages/core/src/telegram/session.ts`). In the simulator a close took 23 ms, left none of TDLib's files open, and TDLib was back online a second after the app was.
- **What can't start isn't tried again by itself.** There's no folder that comes back by itself, as the helper's container did. TDLib not taking its parameters, which is where it opens its database, has its client closed and the core told why (`zunaFailed`, without `retrying`), and it's started again when the core asks. A database that the key kept here doesn't open is erased, with that key, only while no account is linked, and one more start then makes another; a linked account's never is. A linked account whose database isn't here isn't started at all, so that TDLib makes no empty one, which the core would take for the account let go: it stays linked, and Connections says to unlink and link again. And a key file that's there and can't be read is no reason to make another, nor to erase anything (`KeyProblem`).

### The marks starts leave

A TDLib that ended the app at every start would leave the person no way to reach Settings and unlink. So each start leaves a mark in TDLib's folder (`start-marks.json`) before TDLib is given its parameters, and takes it back once TDLib has opened its database and said where the account stands, or once its client closed. TDLib's last words before it ends the process on purpose (`td_set_log_message_callback`, at level 0) leave the mark again, with what it said, whenever they come. After two starts in a row left theirs, the next isn't made: the core is told why, with TDLib's last words if there were any (`zunaFailed`, without `retrying`), and Unlink, which erases the folder with its marks, is the way out. The marks hold across launches, and across the core asking again as the app comes back, which isn't the person acting (`StartMarks` in `ZunaHost/TelegramBridge.swift`). The app ended by iOS, or by its person, in the moment between a mark and the database counts too, which would take two such ends in a row. A Debug build ends itself as TDLib would at that moment when launched with `-ZunaTelegramEndAtStart YES`, for the checks.

### The door

One piece in the app, `ZunaHost/TelegramDoor.swift`: a SOCKS5 relay on the app's own loopback, which TDLib is told to use (`addProxy`, before its parameters), and the connections it opens outward (`NWConnection`), by address, to Telegram's ranges and ports only, through the device's proxy when one is set, and nowhere while that can't be reached. It takes only a username and password made for each start, compared in time that doesn't depend on where they differ, and neither end holds more than one part the other hasn't taken.

It holds an honest TDLib to that, and nothing more: TDLib runs in the app's process, which may open any socket, so code that had taken it over could connect past the door and the proxy. That was already so in the helper's ordinary sandbox, as a phone showed on 2026-11-14.

iOS takes back the sockets of a process it suspended when it likes, and a listener it took back listens no more, though the process goes on (Apple's TN2277, "Socket Resource Reclaim"). So the door's listener is made again whenever it fails, or is found with an error or refusing to listen, which it's looked at for every 5 seconds, and at once when the app comes back: on the same port, which TDLib knows, or on another, which TDLib is then told. The simulator never takes sockets back, so a Debug build does it on asking (`telegramReclaim`, `docs/IOS_TESTING.md`).

### What's kept

As on the desktop: TDLib's database under a random key, which the app seals with the device key and gives TDLib as it starts. The sealed key is kept where the app's other secrets are, not in the keychain group the other extensions share. TDLib's folder is `telegram` beside the core's data in the App Group (`TelegramSetup.folder`), made by the broker, protected until the phone is first unlocked and left out of backups, under the core's lock: whichever process holds the lock, the app or the share extension, may open it, and closes TDLib before it lets go ([IOS_TELEGRAM_SHARE_PLAN.md](IOS_TELEGRAM_SHARE_PLAN.md)). iOS ends a process it suspends with a lock held in the App Group, as TDLib holds its database's while it runs, so TDLib never runs into a suspension there. Until 2026-11-22 it was `Library/Application Support/telegram` in the app's own container, where a lock may be held, as one log line on 2026-11-15 named; the app moves a folder left there once, with the lock held, before TDLib first starts (`TelegramSetup.moveFolder`). The interface reads a file TDLib downloaded where TDLib keeps it, once the broker has found it a file inside that folder with every link followed (`TelegramBridge.file`). Unlinking erases the folder once TDLib's client has closed.

Nothing was carried over from the helper's container, which the app can't read: an account linked before 2026-11-15 reads as linked with no database, and is unlinked and linked again.

### Notifications

While the app is open the engine is connected, and notifications are made on the phone as on the desktop. The rest of the time they're pushed, and they have to work as Telegram's own do: asked on 2026-11-13. What came while the app was away, which the engine hears of as new as it catches up, was pushed already, or left unpushed by Telegram as read on another device, so the app notifies of none of it: the app tells the core Telegram pushes it (`telegramPushed`), and the core then drops what the engine hears of late, where a computer's waits ("Nothing read already notifies" above). Until 2026-11-19 the app showed each such message unless a push was known to have shown it, so opening the app brought notifications of messages hours old, read elsewhere since. What a push showed and the app hears of as it comes, the two a moment apart, still shows once: not while its notification is there, nor once the person cleared it, as the extension remembers what it showed, each under a tag made with the device key (`TelegramPush.shown`). A push that comes while the app shows the same message itself shows nothing.

Nothing on the phone can fetch a message for a notification. The engine can't run in the notification extension, which iOS gives little memory and half a minute, and TDLib's database opens in one process at a time. So the message has to be in the push.

**Telegram pushes each message through Apple, straight to the phone, with the sender's name and the text in it, encrypted to a key on the phone.** That's how its API notifies any third-party iPhone app (read on its page on pushes), so it works wherever Telegram's own pushes do, with the app closed or the phone locked. No Zuna server takes part, the relay included.

- **Set up by the owner, and again each year:** a push certificate for Zuna's app, added to the application's settings at my.telegram.org, beside the `api_id`. It must be a certificate for the one bundle, `chat.zuna.mobile`, never the team's key the relay uses, which reaches every app the team has.
- **The certificate is Apple's "Apple Push Notification service SSL (Sandbox & Production)",** made on Apple's developer site for that one App ID from a signing request, whose private key goes to Telegram with it: that key is what lets Telegram's servers sign in to Apple as a sender for Zuna's app. It works beside the relay's key, which stays where it is. Apple's push certificates last about a year, from memory, and when one runs out Telegram's pushes stop for every linked iPhone with nothing to say so, so its renewal goes in the calendar a month ahead. Revoking it on Apple's site cuts Telegram off at once.
- **Registering.** When an account is linked the app gives Telegram its push token, through the engine (`registerDevice`), and again each time the app starts, as Telegram asks. Unlinking takes it back. A phone that never linked gives Telegram nothing.
- **Encrypted.** The token goes with `encrypt`, as the VoIP token does, which TDLib allows only for VoIP and Android, so Zuna patches the iPhone's TDLib (`apps/ios/patches/tdlib.patch`, applied by `scripts/tdlib.mjs --ios`): `encrypt` on `deviceTokenApplePush`, and `getPushEncryptionKeys`, which hands the broker the key TDLib made for it. Telegram then sends every push as an alert that only says, in English, "You have a new message", with what it's about in `p`, encrypted as MTProto 2.0 encrypts an end-to-end packet; the broker gives the keys to the app, which keeps them in the Keychain, readable from the phone's first unlock, as the extension opens each push with them (`ZunaHost/TelegramPushCrypto.swift`, held to TDLib's own test of its decryption). Unlinking erases them. Seen on a phone on 2026-12-18: unencrypted, a chat read elsewhere came as a background push without even `content-available`, which iOS hands to neither the app nor the extension, so its notifications stayed until the app opened; encrypted, it came as an alert, which the extension is always handed.
- **Showing.** What `p` holds is laid out as Telegram's own app reads it: a message names no kind, only its server's alert, with the sender and the text, and the chat and the message beside it, as seen on a phone on 2026-12-18, while the quiet kinds are named (`loc-key`), a chat read with how far. An unencrypted push names a kind of message and its words (`loc_key`, `loc_args`), which the app carries the sentences for. Where the extension runs, it shows it as "Telegram", under the chat's name, and keeps the app's badge the app's own count. Where it doesn't, iOS shows Telegram's alert as it came, which names nobody. Before the phone's first unlock the keys can't be read, so a push can say only that something came, which may be a chat read elsewhere: it shows so, counted nowhere, and the app opens its chat from it, or takes it away as its chat is read, once it can read it.
- **Telling them apart.** The extension knows a push of Telegram's from a server's by its shape. None can stand in for a server's, which is sealed with a key Telegram doesn't have.
- **What's pushed is Telegram's to decide,** as for its own app: a muted chat isn't, and a silent message makes no sound.
- **Taking back.** Telegram's quiet pushes, that a chat was read or a message deleted elsewhere, remove the notifications at once, and what they counted in the badge: a read chat's up to the message it was read to, and the deleted messages' (`TelegramPush.clear`). They come as alerts, as every encrypted push does, so the extension is handed each, and with Apple's filtering entitlement shows nothing for it, nor for any other push that shows nothing in Telegram's own app, such as a muted chat's message. A chat read comes with `READ_HISTORY`, or in Telegram's own test of TDLib with no kind and only how far it was read, which is taken the same way. What's left goes once the app opens and the engine catches up.
- **Opening one** opens that chat on the Telegram account in Zuna.
- **Calls are registered for apart,** with the app's VoIP token, encrypted, while this device takes Telegram's calls, and ring through CallKit with Zuna closed ([TELEGRAM_CALLS_PLAN.md](TELEGRAM_CALLS_PLAN.md), An iPhone ringing with Zuna closed).

What one looks like:

| | Title | Under it |
|---|---|---|
| A direct message | Anna Kowalska (Telegram) | See you at 8? |
| A group | Weekend trip (Telegram) | Anna: See you at 8? |
| A photo, a voice message and the like | As above | Telegram's own sentence for it, such as "Anna sent you a photo" |

- **Each says "(Telegram)" after the chat's name,** as on the desktop, and wears Zuna's icon and name, as iOS shows every notification under the app it was sent to. With no names shown it says "Zuna", with "Telegram" in the line under it.
- **The chat's picture,** the person's or the group's, as the list shows it, or its initials. The extension shares nothing with the engine, where the pictures are, so the app keeps those of the top 100 chats, small, as it lists them, in the App Group, each sealed with a key made from the device key under a name that doesn't say whose (`Zuna/Shared/TelegramPictures.swift`, `Zuna/Telegram/TelegramPictureKeeper.swift`), and unlinking erases them. A chat the app hasn't listed, or a push before the phone's first unlock with the Zuna password, has its initials.
- **Tapping one opens Zuna,** on the Telegram account, at that message. What the engine's database already held shows at once, and the rest as it catches up.
- **Replying from the notification** comes later, as it needs the app woken to start the engine.
- **Someone with Telegram's own app on the same phone gets each message twice,** once from each app, as each is a device of the account's and Telegram pushes to both. iOS's settings turn one app's notifications off, and the linking screen says so.
- **If the extension doesn't run,** iOS shows Telegram's alert by itself: "You have a new message", in English, without the chat or Telegram's count on the badge.

What it costs:

- **Telegram holds a certificate that can send notifications to Zuna's app,** on phones whose token it has, which are the linked ones. One sent outside the usual shape would show as written, under Zuna's name.
- **A patch to TDLib.** TDLib asks Telegram to encrypt pushes for Android and for calls, and not ordinary pushes to an iPhone: `deviceTokenApplePush` has no `encrypt`, read in TDLib's schema on 2026-11-13, and Telegram's page on pushes names only FCM and VoIP. Until 2026-12-18 the token went as it was and Apple's push service carried the names and text of Telegram messages to linked iPhones. The patch, a field and a function, is made again whenever TDLib's pin moves.
- **The keys are on the phone, outside TDLib's database,** in the Keychain beside the keys a server's pushes are sealed with, readable from the first unlock since the phone started, as a push comes to a locked phone too, and on this device alone. Whoever reads them reads the account's pushes, which the notification extension shows on the lock screen anyway.

What was considered and left:

- **Empty pushes through Zuna's relay.** Telegram can knock on an HTTPS address with nothing but a number ("simple push", read on its page). `zuna-push` could take the knock and pass on a push saying only "New message on Telegram". Apple would read nothing and Telegram would hold no certificate, but the notification would have no sender and no text, and the relay would learn when a phone's Telegram account gets a message: the first thing any service of Zuna's would learn of Telegram. It could come later as a switch for whoever would rather have that.
- **Fetching in the background.** iOS wakes an app for a quiet push only as often as it likes, and not at all once the person has closed the app, so nothing can rest on it.
- **Apple's pushes for calls,** which Telegram does encrypt. iOS requires each to ring as a call.

### Building it

- **TDLib for the iPhone** is built from the same pin by the same script, on a Mac (`node scripts/tdlib.mjs --ios`), with OpenSSL, into `apps/ios/.deps/tdlib`: static libraries for phones and for the simulator, arm64, for the app's own deployment target, which the script reads from `apps/ios/project.yml`. With typed allocation of what C allocates, stack variables set to zero and libc++'s checks of bounds, and not C++'s typed `new` and `delete`, which call operators of libc++'s that nothing says which iOS first has, and one the app's oldest iOS lacked would keep the whole app from starting there. OpenSSL's assembly is left out, as it has been since a slice whose signed pointers it isn't written for. zlib is the system's. It took 10 minutes on this Mac. `IOS_PATHS` in `scripts/release.mjs` has the script.
- **The arm64e slice went with the helper,** on 2026-11-15, and with it `LSMinimumSystemVersion` 26.5 in the app's Info.plist, which App Store Connect asked for (ITMS-91305) from nightly 1489, as an app holding such a slice starts on no Mac before macOS 26.5.
- **A new extension** means a line in `PROFILES` in `scripts/ios-dist.mjs`, an App Store profile in the `testflight` environment, the upload step's secrets in `release.yml`, and its capabilities on the developer site, as "What has to change together" in `CLAUDE.md` says of any. Telegram needs none of that now: it adds nothing to sign.
- **The core's host gains one native,** the pipe to the engine (`apps/ios/core-bundle/src/natives.d.ts`), which `ZunaHost` and the desktop's host both give.
- **The App Store's description says** that Zuna can use Telegram's API and isn't Telegram's, as the terms ask.
- **Swift can't be compiled without a Mac,** so a commit made without one says so.

### Sharing into a Telegram chat

From another app's share sheet, sent before it closes, as to a Zuna chat, since 2026-11-22 ([IOS_TELEGRAM_SHARE_PLAN.md](IOS_TELEGRAM_SHARE_PLAN.md)). While the app is awake it sends what the share extension hands it, starting TDLib for it out of sight if it must (`ShareInbox`, `TelegramBridge.startForShare`). While it sleeps the extension sends it itself: TDLib's database is in the App Group, under the core's lock, which the extension then holds, and its broker starts TDLib only from Send until sent, registers nothing with Telegram and keeps marks of its own (`inShareExtension`), with 80 MB of memory left at least (`ShareCore.withTelegram`). It lists the account's chats from a sealed copy the app writes as it goes to sleep, without what was said in them (`ShareInbox.keepTelegramTargets`).

## The api_id

- **One for Zuna,** made at my.telegram.org on a Telegram account the team reads, as that's where Telegram writes about a breach. Only the owner can do this.
- **Never in the repository.** Release builds get `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` from the repository's Actions secrets and compile them in, in `release.yml`'s windows, linux, macos and ios jobs. Not an environment's: a build job takes no environment, as their deployments are what says which apps to build. Anyone can take them out of a release, as out of any open Telegram client. Keeping them out of git is what Telegram asks.
- **A build without them has no Connect button.** Someone building Zuna themselves makes their own.
- **Development and the checks use Telegram's test servers,** with the developer's own `api_id` in the environment.

## How it's tested

**Telegram's test servers.** Telegram keeps three data centers for testing, and wipes them from time to time, so nothing private goes there. An account there needs a real phone number and can only be made in one of Telegram's own mobile apps: the documented numbers of the form `99966XYYYY` were turned off in October 2024 ("Where it stands"). So the checks can't make their accounts for each run, and how `telegram-check.mjs` gets its two is still open.

| Where | What runs |
|---|---|
| Core | The adapter's tests on TDLib's JSON as recorded from the test servers: every kind in the tables above, and one test that lists every update TDLib's pinned version has, so a new one fails there. A fake engine (`packages/core/test/fake-tdlib.ts`) that speaks TDLib's JSON, for the rest of the suite and for the interface's tests |
| The door and the broker | Unit tests: an address off the list, a name, a function off the list, a frame too large, a flood |
| The box | `zuna-telegram --probe`, in test builds only, tries to read the app's data folder, open a socket, and start a program. Each must fail, on each desktop system. The iPhone has no box |
| Desktop | `apps/desktop/test/telegram-check.mjs`: two copies of the app and two test accounts. Linking by code and by QR, a message each way, an edit, a reaction, a photo, a voice message, a notification and its taking back, unlinking, and a session ended from the other side |
| Nothing leaks | A recorder, as [SOCKS5.md](SOCKS5.md) has: every address the engine's connections went to is in Telegram's ranges, and the test Zuna server got no request it wouldn't have got without Telegram |
| Other systems | As the app itself: built and run where there's a machine, and the commit says which weren't |
| iPhone | `npm run test:ios` with the fake engine behind the core. `test:ios:ui`: linking and a chat against the fake. The broker on a fake engine, and the door on the Mac's loopback (`TelegramBridgeTests`). TDLib against Telegram's test servers in the simulator. Pushes on a real iPhone by hand, as a simulator gets none from Telegram |

## The order to build it in

Each step is a commit or a few, pushed when its checks pass.

1. **Show what has to be shown first** (below), as a throwaway. Nothing committed but what it found, written here.
2. `scripts/tdlib.mjs` and `apps/desktop/telegram`: TDLib pinned and built, and `zuna-telegram` speaking JSON over a pipe.
3. `platform/sandbox.rs`: the box, on each system, with the probe.
4. The broker and the door: the process's life, the list, the limits, the sealed key.
5. The adapter in the core, with the fake engine: linking, the list, history, text both ways, read marks, typing.
6. The interface: Connections, the linking screens, the rail's icon, the list and the chat with what a Telegram account lacks hidden, the marks, notifications. `telegram-check.mjs`. This is the first nightly with it, and a minor one.
7. Media: photos, videos, files, voice and video messages, stickers. Then edits, deletes, reactions, pins, replies, forwards, drafts, mutes, search.
8. Groups: making one, people, names, pictures, leaving, invite links.
9. The iPhone's engine: TDLib built for iOS, the broker in Swift, the door. In a helper extension at first, and in the app since 2026-11-15. It can start once step 5 has settled what the engine and the core say to each other.
10. The iPhone's interface: Connections, linking, the account in the list of servers, the chats, the marks, and notifications while the app is open.
11. The iPhone's pushes, through Apple and readable by it. Built on 2026-11-14, and encrypted, with chats read elsewhere taken back at once, since 2026-12-18.
12. Later, each on its own: topics, polls, animated stickers, the archive's folders, secret chats, sharing into Telegram on the iPhone.
13. The docs under "What changes with it", in the commits that make each true.

Until step 10 is pushed, `.agents/FEATURE_PARITY.md` lists the iPhone as a Known gap.

## What has to be shown first

From memory or from reading, not run. Each could change the design.

- **That TDLib builds from a pinned commit** on Windows, Linux and macOS, how long it takes, how much memory, and how many megabytes it adds to an installer.
- **That each system's box can be made** from an unprivileged process: no files but one folder, no network, no child process. Windows' AppContainer and loopback inside it, Linux's namespaces where a distribution limits them, and a macOS profile under the hardened runtime and notarization are the doubtful ones.
- **That TDLib runs through a SOCKS5 proxy with everything else refused,** including what it does when its fallbacks to other companies' servers fail.
- **Whether a file in a group ever comes from a server outside Telegram's published ranges.** Telegram's content delivery servers hold popular channels' media, and a forward could point at one. If so, such a file says it can't be loaded here.
- **That TDLib's database key covers the session's key** as well as the messages.
- **That linking by QR works with a fresh `api_id`,** and what Telegram does to a real account that links one.
- **That TDLib's own account of what should notify** is enough for the app's notifications, taking back included.

On the iPhone:

- **Where TDLib can keep a folder.** In a helper's own container's Application Support, outside the enhanced security sandbox, which allows none (2026-11-14). Since 2026-11-15 in the app's own container, where iOS lets a suspended app hold a lock, as one line of a phone's log said, which a phone still has to show.
- **Whether TDLib can open a socket of its own,** which decides how much the door is worth there. In the helper it could (2026-11-14), and in the app it can.
- **That TDLib and OpenSSL build and run under enhanced security.** In the helper, on a phone, 2026-11-14, TDLib started and connected in a Debug build with the hardened process's entitlements. Moot since 2026-11-15: the app isn't built that way.
- **How much memory iOS gives a helper:** 35 MB (`ExternalExtension_NonUI`), which Apple says can't be raised, against 20 to 24 MB for TDLib alone, and iOS ended it at 35 MB on most starts, read from an iPhone's log on 2026-11-15. So TDLib moved into the app, whose limit there was 3376 MB.
- **That files can pass between the app and the helper** without going through memory whole. Moot since 2026-11-15: the interface reads TDLib's files where they are.
- **Whether Telegram encrypts an ordinary push to an iPhone for a third-party app.** It does, once TDLib is patched to ask, as above: tried on a phone on 2026-12-18, and every push came as an encrypted alert.
- **What exactly Telegram sends Apple for a third-party app,** and whether it lets the notification extension run.
- **That opening a `tg://login` address** makes Telegram on the same phone ask to let the device in.
- **What my.telegram.org takes for Apple's pushes:** answered on 2026-11-17: the certificate made on Apple's site for Zuna's app, which names its `.voip` topic too ([TELEGRAM_CALLS_PLAN.md](TELEGRAM_CALLS_PLAN.md)).

## What changes with it

In the commit that makes each true:

- `CLAUDE.md`, "Decisions to keep": a rail icon is a server or the linked Telegram account. Telegram is the second third party an app contacts, after YouTube, and only on a device that linked an account. No plugin reaches it. "What has to change together": TDLib's pin, the list of Telegram's ranges, the broker's list with the adapter's calls, and `types.ts` with the adapter. `APP_PATHS` and `CRATES` in `scripts/release.mjs` for the new crate and script.
- `SECURITY.md` and `docs/SECURITY_DETAILS.md`: a section on Telegram, saying what isn't encrypted, what Telegram learns, and what the box holds.
- `apps/site`: the privacy page, that the app contacts Telegram once an account is linked, and wherever the site lists what the app does, that it uses Telegram's API, as the terms ask.
- `docs/TELEGRAM.md`, for people: linking, what's there, what isn't.
- `docs/RELEASES.md` and the installers: `zuna-telegram` beside the app, signed and notarized on macOS.
- `.agents/FEATURE_PARITY.md`: a section for it, the web under "One platform, by design", and the iPhone as a Known gap until its steps are pushed.
- For the iPhone: `apps/ios/project.yml` and `apps/ios/telegram.yml` ("Building it" above), `IOS_PATHS`, `ZunaModels` and `CoreAPI.swift` for the adapter's calls, `docs/IOS_TESTING.md`, the App Store's description, and in `CLAUDE.md` that the notification extension shows Telegram's pushes and what tells them from a server's.
- `docs/ROADMAP.md`.

## Risks

- **Telegram limits or bans someone's account.** It watches accounts on unofficial apps, and new accounts and new `api_id`s most. What lowers it: TDLib, which behaves as Telegram's own apps; QR linking from an app already trusted; nothing done that the person didn't do; the broker's limit; honest details of the app. What the app can't do is promise. The linking screen says so.
- **Telegram withdraws the `api_id`,** after a notice and 10 days. The rail stops for everyone until it's settled.
- **Leaving channels out could be read as breaking 1.3,** which asks that basic features work. If Telegram says so, the answer is to list channels, read-only, with their sponsored messages, which is a step of its own.
- **TDLib has a hole.** It's C++ reading what strangers send. The box is for this: what's reachable from inside is the Telegram account alone.
- **Someone takes a Telegram chat for an encrypted one.** The icon, the header and the composer each say otherwise.
- **The pin goes stale** and Telegram turns the build away. Moving it is routine work every few months.
- **The download grows** by TDLib's size, for everyone, linked or not.
- **Telegram holds a push certificate for Zuna's iPhone app.** Whoever took it from Telegram could show a notification under Zuna's name on linked phones. It can't read anything, can't reach a phone that never linked, and can't pass for a server's push.
- **Telegram's pushes to linked iPhones are encrypted for the phone** since 2026-12-18, and before that Apple could read them. The linking screen says how they come.
- **The push certificate runs out,** about once a year, and every linked iPhone goes quiet until a new one is uploaded.
- **On the iPhone and iPad TDLib runs beside Zuna's keys,** by the owner's decision of 2026-11-15 ("No box: TDLib in the app"): a fault in it is a fault in the process that holds them, the door holds only an honest TDLib, and TDLib ending its process on purpose ends Zuna, which the marks keep from happening at every start.
- **Telegram on iOS 18 to 25 has never been run,** as no simulator older than iOS 26 was at hand.

## Left out

- **A bridge on a server,** as Matrix bridges are. It would hold the Telegram session and read every message on a machine that today holds only ciphertext, and tell the server who writes to whom and when.
- **Channels,** as asked, with stories.
- **Video chats in groups and conference calls.** One-to-one calls are in [TELEGRAM_CALLS_PLAN.md](TELEGRAM_CALLS_PLAN.md), built in the desktop app and the iPhone's.
- **Secret chats,** in the first version. They're tied to the device that started them, so none from the phone could show anyway.
- **Making a Telegram account, deleting one, and its privacy and security settings.** Telegram's own apps.
- **More than one Telegram account.**
- **Payments, gifts, mini apps, games, Premium's extras.**
- **Scheduled messages and GIF search,** which Zuna doesn't have either.
- **Forwarding between Zuna and Telegram.**
- **Telegram for plugins,** even behind a permission.
- **The web app.** A page can't start a process or box one in, and the session would sit where the web app's own data does, which anyone who copies the browser's profile can read.
- **Pushes to a computer whose app is quit.**
- **Other networks.** The broker and the adapter aren't made general before there's a second one to fit.

## Questions for the owner

1. **The `api_id` and the push certificate.** Which Telegram account holds them? The `api_id` has to be made by hand at my.telegram.org, and its two values added to the repository's Actions secrets. The same page takes the certificate Telegram pushes to iPhones with, which has to be for Zuna's one bundle.
2. **Where TDLib runs on an iPhone.** Answered on 2026-11-15: in the app, from iOS 18, as iOS ends a helper at 35 MB ("No box: TDLib in the app").
3. **Readable pushes.** Apple carried the names and text of Telegram messages to linked iPhones until 2026-12-18, when the iPhone's TDLib was patched to have Telegram encrypt them.
4. **The web app.** Assumed: never.
5. **The icon.** Telegram's terms forbid its logo "for your app". A rail icon may not be what they mean, and the safe reading is a drawing of our own. Assumed: our own.
6. **Channels.** Assumed out, as asked, with the risk above.
7. **Secret chats.** TDLib can do them, and they'd be the one end-to-end encrypted thing on the rail. Assumed: later.
8. **The engine with the app, or fetched on first linking.** With the app, everyone's download grows. Fetched, it needs a signed download of its own, as updates have, and an iPhone app can't fetch code at all. Assumed: with the app.
9. **Plugins.** Assumed: never on this rail.

## Where it stands

Built on 2026-11-13, for the native desktop app, and run on Windows: steps 2 to 8. On 2026-11-14 step 3 on Linux and on macOS, and the rest run on each, and steps 9 and 10 for the iPhone and iPad. Step 11, the iPhone's pushes, was built the same day, with the push certificate the owner uploaded to Telegram. On 2026-11-15 TDLib moved out of its extension and into the iPhone app ("No box: TDLib in the app").

- **Step 2.** `scripts/tdlib.mjs` builds TDLib 1.8.70 (master at `c8828d5`), OpenSSL 3.5.9, zlib 1.3.2 and gperf 3.1 from sources checked against their SHA-256, as static libraries with the static C runtime. On Windows it uses a native Perl on `PATH` or fetches Strawberry Perl's portable build, unpacking only Perl, and NASM. The whole build took 9 minutes on this 16-thread machine, at 12 compilers, and 922 MB on disk. `apps/desktop/telegram` is `zuna-telegram`, linking it: 43 MB as a debug build.
- **Step 4.** `apps/desktop/src/telegram`: the broker, the door and the list, with the database key sealed beside the app's other secrets (`telegram-key.sealed`). A rate of 100 requests a second, bursts of 500; a watchdog every 30 seconds; three restarts in a row before it stays off. The door goes through the proxy set in Privacy (`host/net.rs`), and every connection through it ends when that changes.
- **Step 5.** `packages/core/src/telegram`: the engine's requests and answers, the mapping and its checks, Telegram's entities as Zuna's markup both ways, and `TelegramSession`, with the fake engine in `packages/core/test/fake-tdlib.ts` and 32 tests in `telegram.test.ts`.
- **Step 6.** The plus and Connections link by QR, or a phone number, its code and the account's password; the rail's icon, a chat that says "Telegram" and isn't encrypted, text, read marks, typing, reactions, pins, mutes, Telegram's pins of chats, its archive as the hidden chats, drafts kept on Telegram, avatars, and notifications.
- **Step 7.** Photos, videos, GIFs, files, audio, voice and video messages both ways, and albums of up to ten. A file sent is written to TDLib a part at a time as it asks (`inputFileGenerated`, then `writeGeneratedFilePart`), under a name made for the send with the file's own after it, which TDLib names the file by; one it asks for that no send made is refused. A download is TDLib's file, handed on only from inside its folder. Still stickers, the account's sets in the picker's Stickers tab, and an animated one as its still thumbnail or its emoji. Forwarding between Telegram's chats, deleting as Telegram allows (for everyone, or for oneself alone, saying so), a bot's buttons, and a chat's media, counted and paged.
- **Step 8.** Making a group, adding and removing people, its name and picture, an invite link, joining by one (checked first, so a channel or a paid group is refused before joining), and leaving. Its members show with their usernames, from `getBasicGroupFullInfo` or a supergroup's recent members.
- **Releases, on Windows.** `release.yml`'s windows job passes the repository's `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` to `npm run dist:windows`, which then builds the engine, puts it in the installer and signs it with the app; without them it builds without Telegram, as before. TDLib comes from what `tdlib.yml` saves on main (`.github/actions/tdlib`), or is built in the job. The linux job does the same with `npm run dist:linux`, which puts the engine in every package, and TDLib from `tdlib.yml`'s, and the macos job with `node scripts/macos-app.mjs release`, which puts it in the bundle's `Contents/MacOS`, where the notarize job signs it with the Developer ID as code of its own, and TDLib from `tdlib.yml`'s. The ios job passes them to `node scripts/ios-dist.mjs archive`, which links TDLib built for phones into the app (`apps/ios/telegram.yml`). Not yet: `telegram-check.mjs`.
- **Step 3, on Windows.** `apps/desktop/src/platform/sandbox.rs` starts the engine in an AppContainer of its own with no capabilities, one for each data folder (`Zuna.Telegram.<hash>`), which is granted that folder alone. Only its three pipes are inherited; it has no console, may start no process, and runs with strict handle checks, no extension points, no fonts but the system's, and no images from a share or of low integrity. Its job object ends it with the app, holds it to one process and 4 GB, and keeps it from the clipboard, the desktop and other processes' windows. Unlinking deletes the container. `zuna-telegram --probe`, in builds with the `probe` feature, tries from inside what the box must refuse, and `platform::sandbox`'s test runs it with `ZUNA_TELEGRAM_PROBE`: on Windows the app's files, the home folder, the internet by address and by name, Telegram's own addresses and starting a program were each refused by the system, and its folder and its own loopback worked.
- **Step 3, on Linux.** Made of what the kernel gives any program, in two halves (`platform/sandbox.rs`). The app's, between fork and exec, with everything made before the fork: no new privileges; namespaces of its own for a user, the network and System V IPC, whose loopback it brings up for the door; its parent's death as a SIGKILL, set after the namespaces, whose new credentials would clear it, from one thread that lasts as long as the app, as the signal goes when the thread that started the engine does; no core dump and 4 GB of data; Landlock, which lets it open its folder and its own program and nothing else, and from kernel 6.12 keeps its signals and abstract sockets inside; and every other descriptor of the app's closed on exec (`close_range`). The engine's, on its one thread, with the door's port bound and before anything is read (`telegram/src/lockdown.rs`): not dumpable; Landlock for TCP from kernel 6.7, no port to bind and none to connect to but the door's, which with moving files between its own folders is all that layer allows; and seccomp, which refuses starting a program, making a process, ptrace and reaching into other processes, namespaces and mounts, io_uring, BPF, kernel modules and keys, any socket but TCP over IPv4 and IPv6, and any signal but to itself. Without namespaces, as where a distribution keeps them from programs, Landlock for TCP holds it to its port, and without either, or without Landlock, the app offers no Telegram (`sandbox::supported`). The engine is linked whole, C library and all (`crt-static`, built for the target by name so that the build's own macros aren't), as its box lets it read no file of the system's; and takes the system's random numbers by the call itself, as the `getrandom` crate looks for glibc's function by name, which such a program can't find, and then reads /dev/urandom. `node scripts/linux-app.mjs probe` runs the probe, made as this system makes the box and as each it can stand in for (`spawn_as`, and `--landlock` for the engine's half): Ubuntu from 24.04, with no namespaces and Landlock 4, and Debian 12, with namespaces and Landlock 2. On kernel 7.3 it found its folder, a move between its own folders, the system's random numbers and its loopback allowed, and the app's files, the home folder, the internet by address and by name, Telegram's own addresses, another port, UDP, a local socket, a signal and ptrace to the app, a namespace, a process and starting a program each refused, and it not dumpable.
- **Step 3, on macOS.** Seatbelt, the kernel's sandbox, with a profile of the engine's own (`telegram/src/seatbelt.rs`), which the engine applies to itself through `sandbox_init_with_parameters` on its one thread, with the door's port bound and before anything is read: everything refused but its folder, by its real name, as Seatbelt follows no link on the way to a path (`/var` is `/private/var`), so the broker names it so; the system's random numbers and the null device; its own loopback at the door's port alone, out and in; its own signals and what it is; and the kernel's facts it asks for, its processors, memory and page size and the system's kind and version, by name. Before that, no core dump, `PT_DENY_ATTACH`, and a kqueue on the app's process that ends it the moment the app goes, as Windows' job and Linux's signal do. The app's half (`platform/sandbox.rs`): `posix_spawn` with `POSIX_SPAWN_CLOEXEC_DEFAULT`, so the engine keeps its three pipes and nothing else of the app's, an empty environment and its signals as a new program's; then the app waits, up to 15 seconds, until `sandbox_check` says from outside that the engine is boxed, may not read the app's data folder and may not make a process, and only then lets the broker send the start and the database's key. Both calls are libsystem_sandbox's, as Chromium and Firefox use them, and looked up as the app runs, so a macOS without them has no Telegram rather than no app (`sandbox::supported`). The App Sandbox, the entitlement, was the other way, and left: it lets a program have the network all or nothing, so the door's loopback would have meant the right to connect anywhere, and it keeps a program's files in a container of its own in the person's Library. The engine goes in the bundle's `Contents/MacOS`, signed before the bundle under the hardened runtime with no entitlement in any build, not even a development build's `get-task-allow` (`HELPERS` in `scripts/macos-dist.mjs`). `node scripts/macos-app.mjs probe` runs the probe, which on macOS 27 found its folder, a move between its own folders, the system's random numbers and its loopback allowed, and the app's files, the home folder, the internet by address and by name, Telegram's own addresses, another port, UDP, a local socket, a signal and ptrace to the app, a process, starting a program, and eight of the system's services (the keychain's two, the clipboard, the window server, TCC, the name server, the directory of people and Launch Services) each refused.
- **Steps 9 and 10, on the iPhone and iPad.** TDLib built for iOS (`scripts/tdlib.mjs --ios`), in a helper extension until 2026-11-15 and in the app since (`Zuna/Telegram/TDLibEngine.swift`), the broker in Swift (`ZunaHost/TelegramBridge.swift`: the list from `functions.json`, which the core bundle's build copies beside the core, 100 requests a second with bursts of 500, the key sealed beside the app's other secrets as `telegram-key.sealed`, and the marks starts leave), the door through the proxy set in Privacy (`ZunaHost/TelegramDoor.swift`), and the interface: Connect Telegram from the plus in the list of servers and in Settings, Connections, the linking screens with the QR code, Confirm in Telegram, a phone number, its code and the password, the account in the list of servers with a drawing of Zuna's own, on a phone a Telegram tab of its own, a chat that says "Telegram" with an open lock and "Message on Telegram", Settings that send the account's own to Telegram's app, unlinking, and notifications while the app is open, under "Telegram". The rest is the core's, so the iPhone has what the desktop does where its screens already ask for it.

What was run on Linux, on 2026-11-14, against Telegram's test servers with the account made in Telegram's phone app, linked by QR from it on a CachyOS desktop under KWin, kernel 7.3, whose Landlock is version 11:

- **The box held in a run,** read from `/proc`: user, network and IPC namespaces apart from the app's, no new privileges, a seccomp filter, 4 GB of data, no core, and its descriptors closed to the person, as it isn't dumpable. The app's connections went to the test server and to `149.154.167.40:443`, inside Telegram's ranges, and nowhere else.
- **Linking by QR, and the account back by itself** each time the app started again. Ended with the app within 0.2 s of its being killed, and started again by the broker when the engine alone was killed, that one ended with the app too.
- **In Saved Messages:** sending with markup, editing, pinning, a draft, forwarding, deleting for oneself (which is all Telegram allows there), reading, search, a photo, an album of two with a caption, a file keeping its name, a video, a voice message and a video message, each with Telegram's own ID once sent, downloading a file back from the engine's folder, and the chat's media counted. A reaction was refused by Telegram there, as on Windows.
- **Groups:** making one with nobody else, renaming it, writing in it, a link to invite people, hiding it, which archives it in Telegram, and back, muting and unmuting, pinning it, and leaving it.
- **Unlinking:** the session ended at Telegram (`signedOut`), and the engine's folder, its key and the rail's icon gone.
- **The box as Ubuntu makes it,** on 2026-11-14: in a VM of Ubuntu 24.04's own cloud image, kernel 6.8.0-147, whose AppArmor keeps namespaces from programs (`apparmor_restrict_unprivileged_userns` 1), the app found it could have none and the probe, run as an ordinary user with the VM on the internet, found the same as here, the network refused by Landlock alone. And here, with the box made that way, an account linked by QR, and text, an edit and every kind of file sent and one downloaded.
- **What that run found wrong, put right:** the engine's own layer of Landlock, made for TCP alone, refused TDLib's moves from its `temp` into place, as every layer refuses moving a file between folders unless it allows it, so every file sent or downloaded failed; the engine couldn't make the door's secret, as above; an engine left running after the app was killed held TDLib's database for 10 seconds; and a basic group left stayed in the list, which now goes as in Telegram's apps (`deleteChatHistory`, from this account's list alone, which is all `functions.json` lets it do). The last is the core's, so Windows has it too.
- **Not run on Linux against Telegram:** linking by a phone number and its code, anything with a second person (a message arriving, notifications and their taking back, typing, read marks seen, a bot's buttons), stickers sent, avatars, joining by a link, and a session ended from another device. The linking dialog's screens were seen, not checked by the test control, which takes no screenshot on Linux.

What was run on macOS, on 2026-11-14, against Telegram's test servers with the same account, linked by QR from Telegram's phone app on a Mac with Apple silicon and macOS 27, as a development build ("Zuna Dev") under the hardened runtime, driven by the test control:

- **The box held in a run,** asked of the system from outside with `sandbox_check`: boxed, the home folder's files and the app's sealed key refused it, and no process. `lsof` found it holding its three pipes, its door on `127.0.0.1`, its own loopback connection to it, TDLib's kqueues and socket pairs and its database, and nothing else; the app's connections went to `149.154.175.10:443` while linking and `149.154.167.40:443` after, inside Telegram's ranges, and nowhere else.
- **Linking by QR, and the account back by itself** when the app started again. The engine ended 0.03 s after the app was killed, and the broker started it again, boxed, when the engine alone was killed.
- **In Saved Messages:** sending with markup, editing, pinning, a picture with a caption, a file keeping its name, both downloaded back from the engine's folder byte for byte, a draft kept on Telegram and shown in the message box, search and reading, each with Telegram's own ID once sent.
- **Not run on macOS against Telegram:** linking by a phone number, anything with a second person, voice and video messages, stickers, groups, unlinking, a session ended elsewhere, and a release build signed with the Developer ID and notarized, which the release workflow does.

What was run on the iPhone, on 2026-11-14, against Telegram's test servers with the account linked on the desktop, linked again by QR from Telegram's phone app, in the simulator of an iPhone 17 Pro on iOS 26.0, built with Xcode 27.1:

- **What step 1 found:** the SDK has it all from iOS 26: `AppExtensionPoint` with `EnhancedSecurity`, `AppExtensionPoint.Monitor`, `AppExtensionProcess` and `makeXPCSession`, and Xcode writes the extension point from the app's code into `Extensions/Zuna.appexpt`. Xcode's template gives the extension the hardened process's entitlements (its heap, checked allocations, `platform-restrictions-string` 2) and builds it for arm64 and arm64e. `XPCDictionary` can carry an open file, by XPC's own call before iOS 27. An extension's bundle needs a version, or the simulator won't install the app. The simulator runs such an extension in no box at all: it read the app's folder, reached the internet by address and by name, and started a program, so it shows only that the pieces work together.
- **Linking by QR, and the account back by itself** when the app started again; Saved Messages' history from the desktop with its markup, a pin, a picture, a file and a video message, the picture and the video copied out of the helper's folder; sending text, once, as the message Telegram numbered takes the place of the one being sent (`replaces`, which the iPhone hadn't read, so it showed both); and a picture sent from the iPhone, written to TDLib a part at a time.
- **Step 11, pushes:** the broker gives Telegram the app's push token as the account signs in and each time the helper starts (`registerDevice`, the broker's own, as `logOut` is, with `is_app_sandbox` for a development build), which Telegram took, from the simulator with a made-up token as its push service couldn't connect. Telegram's pushes were taken to be in the shape its page on pushes gives, with the kind in `loc-key` and what it's about in `custom`; the extension words them as `TelegramPush` does, checked on its own against each shape, and iOS words them by itself from the sentences in `en.lproj/Localizable.strings`, which `apps/ios/scripts/telegram-push-texts.mjs` writes from Telegram's own list (190 kinds, read on 2026-11-14), seen in the simulator through `simctl push`, which skips the extension. Seen on a phone on 2026-11-15, in its log: Telegram's own pushes come with `mutable-content`, so the extension runs, with a thread and a category of Telegram's (`r`, `c`), and with no `loc-key` in the alert, so `TelegramPush` took them for no one's, and they showed as Telegram's server worded them, with no picture. It now reads the kind beside `aps` too, as Telegram's own app does, or, with none, the alert's own title and text, and logs the field names of a push it can't place; which of those a real push takes is still to be read from a phone's log.
- **On a phone, on 2026-11-14,** an iPhone 17 Pro Max with iOS 27.0.1: TestFlight's nightly 1489, which carried the helper in the enhanced security sandbox, said "Telegram's engine couldn't open its door", as the helper couldn't make its folder. Debug builds over USB then asked the box from inside (`telegramProbe`, gone with the helper): "No box: TDLib in the app" says what the enhanced security sandbox refused, and what the extension's ordinary one did is in [SECURITY_DETAILS.md](SECURITY_DETAILS.md), "Telegram". In the ordinary one the helper made its folder, TDLib started and reached Telegram's test servers through the door, and linking asked for a phone number.
- **Not run on the iPhone:** linking an account on a phone, by either way; unlinking and erasing the helper's folder; anything with a second person, notifications among it; voice and video messages, stickers, groups, forwarding and the rest of steps 7 and 8, which the core has and the iPhone's screens use as far as they already ask; and a TestFlight build with the helper in the ordinary sandbox.

What was run on the iPhone on 2026-11-15, with TDLib moved into the app, in the same simulator against Telegram's test servers, built with Xcode 27.1:

- **The state everyone who linked before is in:** the account linked in the helper's container, its key in the app group, the core saying linked. The broker started nothing ("a linked account with no database here"), Connections said why and to unlink and link again, and unlinking erased the key and said nothing was signed out, as nothing was running.
- **The marks:** two launches with `-ZunaTelegramEndAtStart YES` that began linking ended the app as TDLib would, each leaving its mark, the second with TDLib's last words; the third launch's start wasn't made, and the linking screen said why, with those words. Try again, which unlinks, erased them, and the next start was made.
- **TDLib in the app:** linking from nothing opened TDLib's database in the app's own container (`Library/Application Support/telegram`), took back its mark, and reached Telegram's test servers through the door: a connection from the app to `149.154.175.10:443`, TDLib's on the door's loopback port, and the QR code shown. The app's footprint was 87 MB, 98 at its peak.
- **The door at wake:** its sockets taken with the app away (`telegramReclaim`), it listened again on the same port 0.5 seconds after the app came back, before its own look, and TDLib connected through it again.
- **Checked by `TelegramBridgeTests`** on a fake engine: the door before the parameters, a start out of sight made as the app comes back, refused parameters with nothing of a linked account erased, a linked account with no database, stopping, unlinking and one client at a time, the marks, and `setNetworkType` after the door's look; and the door's SOCKS5 on the Mac's loopback: no method but the password, a wrong password, a name, an address or port not Telegram's.
- **A linked account, linked again by QR from Telegram's phone app:** Saved Messages' history with its pictures, a file, a video, a voice and a video message, each read where TDLib keeps it (`files/photos`, `files/documents` in its folder); the door's sockets taken (`telegramReclaim`), connecting 1.5 seconds later and online again 5.6 seconds after, on the same port and the same client; a minute away and back, online throughout, as the simulator doesn't suspend the app, with the same client and every connection opened again after `setNetworkType`; a message with markup and a file sent to Saved Messages, each with Telegram's own ID; and unlinking it while it ran, which signed out at Telegram in about a second and left neither TDLib's folder, its key, nor a connection.
- **Not run:** anything on a phone, where only iOS suspends the app, ends it for a lock and limits its memory; and iOS 18 to 25.

What step 1 found, on Windows:

- **TDLib builds from a pinned commit,** in the time above, with gperf 3.1 (3.3 needs gnulib's build) and OpenSSL's assembly through NASM.
- **TDLib runs through the door with everything else refused.** A proxy added before `setTdlibParameters` takes effect before TDLib first connects (`Td::init_options_and_network` runs queued proxy requests as soon as its connection maker exists). Linking reached test DC 1 (149.154.175.10) and moved to test DC 2 (149.154.167.40) for a phone number, both inside Telegram's ranges, with nothing else asked of the door.
- **A fresh `api_id` gets a QR link** from the test servers (`tg://login?token=…`).
- **Every test number's documented code was refused, because Telegram turned those numbers off.** `99966XYYYY` with `XXXXX`, on each of the three test DCs, with and without a `+`, and fresh numbers among them: `PHONE_CODE_INVALID` each time. Telegram's page on signing in still describes them, but they stopped working in October 2024 for every client, TDLib's own command line among them ([tdlib/td#3083](https://github.com/tdlib/td/issues/3083)). TDLib's maintainer wrote there in January 2026 that they were turned off for abuse: an account on the test servers now needs a real phone number, and can only be made in one of Telegram's own mobile apps, from the iPhone app's debug menu or the Android beta. What Zuna asks of TDLib is as its pinned schema has it, so nothing here is at fault, and no other number or code will do. "How it's tested" above waits on how the checks get their accounts. So no account could be linked with them. No account was made: the steps stop before `registerUser`, which the broker's list doesn't have.
- **An account made in Telegram's own app links, and its chats work.** With one made on the test servers from Telegram's phone app, with a real number, on 2026-11-13: linking by QR, scanned from that app; the account back by itself when the app starts again, with its history; a chat arriving while the app runs; and in Saved Messages, sending with markup, editing and pinning, each showing as Telegram has it. A reaction there was refused by Telegram, and the app said so. Not run against Telegram: linking by a phone number and its code, the account's password, anything with a second person (a message each way, read marks, typing, notifications), groups, unlinking, and a session ended from another device. Those were checked against the fake engine alone.
- **That run found three things wrong, now put right:** the app said "end-to-end encrypted" with the linked account in front and no chat open, and in a chat with nothing in it; Saved Messages went by the account's own name, as TDLib titles it; and the message box offered a voice and a video message and took dropped files, none of which it could send. One is left: reactions are offered where Telegram takes none, as in Saved Messages, and its refusal is all that says so.
- **Steps 6 to 8 against Telegram,** with the same account, in Saved Messages: a photo, an album of two with a caption in bold, a file keeping its name, a sticker from the account's set, forwarding, deleting, a draft kept across a restart of the app, the chat's media counted, and a link to join that leads nowhere. Not run against Telegram: voice and video messages, videos, avatars, groups, archiving, buttons and anything with a second person. Archiving Saved Messages is refused by Telegram, as in its apps, so the app doesn't offer it there.
- **That run found four things wrong, now put right:** a draft went as `inputMessageText`, where this TDLib takes `draftMessageContentText`, and joining by a link answers with a `chatJoinResult`, not the chat, both read again against the pinned `td_api.tl` with every other request; a file sent took the name made for its send; and a photo sent stays in TDLib's folder as it was sent, a PNG, though Telegram calls every photo a JPEG, so the app now decodes a picture by its own first bytes.
- **TDLib takes no phone number once it has shown a QR code** (`AuthManager::set_phone_number`), so "Use a phone number instead" begins the half-done link again.
- **Each system's box can be made, on Windows,** from the unprivileged app: an AppContainer with no capabilities still lets a process reach its own loopback, so the door needs no patch to TDLib. Two things it needed: no console, as a console's host is a process of its own, which the box doesn't start (`STATUS_DLL_INIT_FAILED` otherwise), and `TEMP`, `TMP`, `LOCALAPPDATA` and `USERPROFILE` in the environment it's given, which Windows points at the container's own as it starts it (`ERROR_ENVVAR_NOT_FOUND` otherwise). Win32k stays reachable: OpenSSL links user32. The job ends the engine within half a second of the app quitting, so an update's installer never finds it running.

A stored account that asks to sign in again, as after its key couldn't be opened, is erased.

What was read, on 2026-11-13: Telegram's pages named under "What Telegram asks" and its published ranges. TDLib's getting-started page, and in its schema (`td_api.tl`) the functions this plan leans on: its SOCKS5 proxy, its database key, QR linking, its notification groups, files written a part at a time, that signing out erases what's local, and the push tokens, where only Android's and the one for calls can ask for encryption. Apple's pages on extension points and enhanced security helper extensions. In this repository `packages/core/src/client.ts`, `rpc.ts` and `types.ts`, `apps/desktop/src/ui/rail.rs`, `state/mod.rs`, `plugins/process.rs`, `scripts/ffmpeg.mjs`, `apps/ios/project.yml`, the iPhone app's entitlements and `ZunaNotifications/NotificationService.swift`, the plugins' plan, since built ([PLUGINS.md](PLUGINS.md)), and [SOCKS5.md](SOCKS5.md).

From memory, and checked in step 1: TDLib's fallbacks when Telegram is blocked, what it needs to build and its license, each desktop system's calls for the box, that Telegram's own iPhone app asks for encrypted pushes, that a `tg://login` address opens Telegram on the same phone, what iOS gives a notification extension, and that iOS makes each push for a call ring.
