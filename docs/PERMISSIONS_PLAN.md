# Roles and permissions: plan

This is the plan for whoever builds it, written on 2026-12-02 from a reading of the code, with nothing run. Where it says "check", it wasn't. It takes the place of "Admin-controlled permissions" in [ROADMAP.md](ROADMAP.md).

Read [SEALED_SENDER.md](SEALED_SENDER.md) first: most of what's hard here follows from the server not knowing who wrote what.

## What it is

A server's owner and admins make roles, each a name, a colour and a set of permissions, and give each person one. A channel can change what a role may do in it, and say which roles see it at all. A group's admins say what its members may do.

## What's there today

- **Three fixed roles on a server,** `owner`, `admin` and `member`, in `users.role`, and the server's word. Only the owner changes them (`handleSetRole`), and an admin acts only on members (`canModerate`).
- **Everything an admin does is behind one wrapper,** `admin` in `server/internal/api/server.go`, or `isServerAdmin` inside a route: channels, sounds, settings, the emote set, bans, reports, voice moderation, listed bots.
- **Four rules that are permissions already,** each made its own way: `allow_member_invites`, `allow_member_bots`, `screen_share.who` (everyone, admins or nobody) and a channel's `admin_only`.
- **A channel's admins are the server's:** `group_members.role` is `admin` there for whoever is one on the server (`JoinChannel`, `SetChannelRoles`), and the apps read it for slow mode and for deleting someone else's message.
- **A group has admins and members** in its roster, signed and in its MLS context (`packages/core/src/roster.ts`). Admins add and remove people, set its name and picture, and delete others' messages. Anyone pins.
- **Nothing a member adds to a conversation names them to the server,** so a rule about who may write, react or pin can't be the server's to hold. Slow mode is held by the apps for that reason (`slowModeHolds`, `cameTooSoon`).

## Decisions

The owner's, of 2026-12-02, but 9 to 16, which are this plan's and can be overruled.

1. **Roles of a server's own making, as Discord's, and one for each person.** Nobody holds two, so no two roles ever disagree about someone.
2. **Three levels:** the whole server, a channel, and a group.
3. **What a role decides:** making channels, text and voice, banning, making invites, pinning, making groups, writing in channels, moderating, and whatever else is worth handing to a role. "Permissions" below is the list.
4. **Who has which role, and what a role may do, is the server's word,** as who's an admin is today. The server holds people to whatever goes by a named route. The apps hold them to the rest, as they do to slow mode: an honest app keeps its own person to the rules, and hides what a changed one sent past them.
5. **A channel says which roles see it.** That takes the place of "admin-only", which goes, and of the decision in `CLAUDE.md` that there are no other private channels.
6. **The owner and the built-in Admin manage roles,** and nobody else ever does. A custom role can't make, change or give roles, so no role can raise itself.
7. **Roles show:** a role's name and colour beside its people, in channels, in profiles and in member lists, which are sorted by role.
8. **A bot has no role.** It has what the default role has, and writes in the channels it was given, though they're read-only to the default role.
9. **No backward compatibility,** as before a first stable release and by the owner's word for this change: old routes, settings and columns' meanings go. Migrations still carry a server's data over.
10. **Three built-in roles stay:** Owner, one person, who may do everything; Admin, which holds every permission and can't be edited or deleted; and the default role, Member, which everyone without another has, and whose permissions can be edited.
11. **Roles are in an order:** Owner, Admin, the custom ones as the admins put them, Member. Someone acts on another person, to ban them, mute them for everyone, disconnect them or change their role, only from a role above theirs. Only the owner gives or takes Admin.
12. **A channel's own permissions are set by the owner and admins alone,** as they're a role's permissions in one place. `channels.manage` covers a channel's name, topic, order, limits, slow mode and deleting it.
13. **A role's name and colour are sealed with the community key and signed,** as a channel's name is. The server sees a role's permissions and order, never what it's called.
14. **A colour is one of a fixed palette,** kept as a number, so each app draws it readable in its own theme.
15. **A bot is given only channels the default role sees.** Today it's never given an admin-only one.
16. **Voice permissions are the last step,** as the owner didn't pick them and they stand apart from the rest. Screen sharing's "who" moves to a permission in the first step either way, as it's one already.

`CLAUDE.md`'s "Decisions to keep" changes with 5 and 8 in the commits that build them.

## Roles

| Role | Who | Permissions | Can be |
|---|---|---|---|
| Owner | The one person who set the server up | Everything, and what's the owner's alone: giving and taking Admin, shortening how long messages are kept | Nothing |
| Admin | Whoever the owner makes one | Every permission, and managing roles and channels' permissions | Given and taken, by the owner |
| A custom role | Whoever an admin gives it | What its admins chose | Made, renamed, coloured, ordered, edited and deleted |
| Member | Everyone else, and every bot | What the admins chose | Edited |

- `users.role` holds a role's ID: `owner`, `admin`, `member`, or a custom role's.
- A deleted role's people become members.
- At most 50 custom roles on a server.

## Permissions

A role's value is used everywhere. In a channel, the ones marked "channel" can be changed for a role: allowed, refused, or left as the role has them.

| Permission | What it lets someone do | Where | Held by |
|---|---|---|---|
| `server.manage` | The server's name and picture, sign-ups, the upload limit, the limits on sharing a screen and on bots | Server | Server |
| `channels.manage` | Make, edit, order and delete channels, text and voice | Server | Server, and the apps for who may sign a channel's details |
| `sounds.manage` | Add, edit and delete the soundboard's sounds | Server | Server, and the apps for who may sign a sound's details |
| `emotes.manage` | Pick the server's emote set | Server | Server |
| `invites.create` | Make invite links, and revoke one's own | Server | Server |
| `invites.manage` | See and revoke anyone's invites | Server | Server |
| `members.ban` | Ban and unban people below one's own role, and see who's banned | Server | Server |
| `reports.view` | See and dismiss reports, but those about oneself | Server | Server |
| `groups.create` | Make a group | Server | Server |
| `bots.create` | Make private bots | Server | Server |
| `channel.view` | See a channel, join it and read it | Channel | Server, and the apps for who's in its MLS group |
| `messages.send` | Write in a channel | Channel | Apps |
| `messages.files` | Send files there | Channel | Apps, and the server as a message takes a file (check) |
| `messages.react` | React to messages | Channel | Apps |
| `messages.pin` | Pin and unpin | Channel | Apps |
| `messages.moderate` | Delete someone else's message, and drop a reaction that opens for nobody | Channel | Server, and the apps for whose deletion counts |
| `slow.exempt` | Write without waiting for slow mode | Channel | Apps |
| `voice.join` | Come into a voice channel | Channel | Server |
| `voice.speak` | Use the microphone there | Channel | Server |
| `voice.camera` | Turn the camera on | Channel | Server |
| `voice.screen` | Share a screen | Channel | Server |
| `voice.sounds` | Play the soundboard | Channel | Server |
| `voice.watch` | Start and control a video watched together | Channel | Server |
| `voice.moderate` | Mute someone for everyone, disconnect them, stop their share, and come in past a channel's limit | Channel | Server |

- **Making text and voice channels is one permission.** Split it in two only if the owner wants them apart.
- **Not permissions, and the owner's and admins' alone:** roles, giving them, a channel's permissions, listed bots and their channels.
- **Not permissions, and everyone's:** direct messages, as everyone on a server can be messaged, calls, and one's own profile.
- **On a server brought over,** Member gets what members have today, so nothing changes until an admin changes it: `channel.view`, `messages.send`, `messages.files`, `messages.react`, `messages.pin`, `groups.create`, the voice ones but `voice.moderate`, `invites.create` and `bots.create` where their settings were on, and `voice.screen` where sharing was for everyone.

## Who holds whom to what

**The server, for whatever names its sender.** Each `admin` route asks for its permission instead (the table in "Server"). A changed app gets `403`.

**The apps, for what's sealed.** A message, an edit, a reaction, a pin and an unpin carry no sender the server can see. So:

- **An app holds its own person:** it shows no composer, no pin and no reaction where they may not, and the core refuses the send before it's queued.
- **Every other app judges what arrives,** by the signature inside it, which says who, and the rules as they were when the server took it, which the next section gives. What its author wasn't allowed is kept out of sight, counted nowhere and told to nobody, as a message that came too soon for slow mode is (`withhold`). A pin or unpin not allowed changes nothing. A reaction not allowed isn't shown or counted.
- **A moderator's deletion counts** only if the device that signed it was someone's who held `messages.moderate` in that channel then. Otherwise the message is hidden as deleted and kept for 30 days, as an unproven deletion is today.
- **Tokens bound what a changed app can add,** as with slow mode, and anyone with `messages.moderate` can have the server drop it.

### The rules, as they were

A message is judged by the rules of its own time, never today's. Otherwise taking someone's role would hide everything they wrote from a device that fetches it later, and giving someone a role would show what they sent before they had it.

The server keeps a **rules log**: every change to a role's permissions, to who holds which role, to a channel's permissions and to a bot's channels, each with the server's time, written in the transaction that makes the change. An app reads it whole, keeps it, and asks it what someone could do at a time:

1. Their role then. A bot is a member.
2. Owner and Admin may.
3. In a channel, what the channel said of that role then, if anything. Otherwise what the role held then.
4. A bot may write, with files, in a channel it had been given then.

- **The time is the server's own on the thing:** a message's `created_at`, an edit's `edited_at`, a reaction's `created_at`, a moderator's deletion's `deleted_at`, and a pin's, for which the server stamps each change of a pin, an unpin too (`pinned_at` is null after one today).
- **A margin of two seconds,** as slow mode's (`SLOW_MODE_MARGIN_MS`): what was allowed two seconds before is allowed, so a message that crossed a change on the wire isn't hidden.
- **Judged once, as it's taken in,** and never again when the rules change later.
- **Read far enough first.** Each answer and frame that carries messages says how far the log had come. An app that holds less reads the rest before it judges.
- **The log is the server's word,** as everything about roles is. It's not signed and not in the log of keys.
- **Who's given what of it:** entries about roles and people go to everyone. A channel's go only to those who see the channel now, and someone who comes to see it later asks for its whole history, so a hidden channel's changes say nothing to anyone else.
- **Slow mode belongs there too (check).** `cameTooSoon` reads the channel's slow mode as it is now, for a page of older messages too, so a slow mode turned on later would hide what was written before it, on a device that fetches it afterwards. If that's so, a channel's entries carry its slow mode, and it's judged by the pace of the time.

**Notifications.** `previewPush` in `packages/core/src/push.ts` opens a message without a session, so it judges too, from the log on the device, and reads the rest first when the answer it fetched the message with says there's more. A message not allowed shows nothing.

## Channels: their own permissions, and who sees one

A channel keeps, for each role it says anything of, what's allowed and what's refused there. With one role each, a person's answer is the channel's for their role, or else the role's own.

- **A read-only channel** refuses Member `messages.send`. A staff channel refuses Member `channel.view` and allows it to the roles it's for.
- **`admin_only` goes.** A channel that was admin-only becomes one that refuses `channel.view` to Member, which no custom role has been allowed.
- **Who sees a channel is judged now, by the server,** not by the log: the list of channels, joining, who's in its voice channel, its key packages and its history requests.
- **Whoever stops seeing a channel is taken out,** off its roster and out of its voice channel, in the transaction that changed it: their role changed, their role's permissions did, the channel's did, or their role was deleted (`takeOutOfChannel`, which does this for admin-only today). Members' apps then take their devices out of its MLS group, as now (`applyGroup`), and they get nothing said there from then on, but keep what they had.
- **Whoever comes to see one** is listed it, and their app joins it, as an admin's does today.
- **The apps count a channel's roster by roles:** only people whose proof of the community key checks out and whose role sees the channel, by the server's word, in place of "only those it names as admins".
- **`group_members.role` means nothing in a channel any more.** Everyone there is a member, and `SetChannelRoles` goes.
- **A channel's details** are taken only from a device that still stands, of someone whose role holds `channels.manage` now, in place of "one of the server's admins" (`maySignShared`). What a device took stands, and is signed again, as today. A sound's go by `sounds.manage`, and a role's by owner or Admin. `takeSignedDetails` and `signSharedAgain` take roles as a third kind.

## Groups: what members may do

A group's roster gains a list, `may`: what its members, who aren't admins, may do. Its admins may do everything, as now.

| In `may` | What members may do | Today |
|---|---|---|
| `send` | Write, react and send files | Everyone |
| `pin` | Pin and unpin | Everyone |
| `add` | Add people | Admins |
| `details` | Change the name, the description and the picture | Admins |

Removing people, making admins, deleting others' messages, disappearing messages and deleting the group stay the admins'. A roster without the list reads as `send` and `pin`.

- **It's in the roster,** so it's signed by an admin's device, the same for every member, and only a commit changes it. Unlike a server's roles, the server has no say in it.
- **`rosterStep` learns one more step:** a member may add people, and change nothing else, while the roster before it has `add`. `rosterJump` follows. Going back a version (`readmitsNobody`) must also give members nothing they didn't have.
- **`HeldRoster` and the account's manifest** (`rosters` in `manifest.ts`) carry `may`, as judging the next roster takes it.
- **The server mirrors it** from an admin's commit alone, as it does a group's admins (`Admins` in `server/internal/store/commits.go`), into `groups.member_may`. It takes a member's commit that adds people only while `add` is there, and keeps a member's copy of the details only while `details` is.
- **The apps judge by epoch,** not by any log: the roster changes only by a commit, and everything sent names its epoch. A device keeps what each group's roster said from each epoch it saw, and judges a message, a pin and a signed name by the roster of their epoch. Of epochs from before it was there, whose keys someone handed on, nobody is judged.
- **A bot** is still added only by whoever its owner allows (`MayBeAddedBy`), and still checks for itself (`noteIfUnwanted`).

A direct message has no rules.

## Bots

- A bot holds no role, as now: giving one is refused.
- It may do what Member may, and never moderates or manages.
- In a channel an admin gave it, it writes and sends files whatever the channel says of Member. The rules log has an entry for each change of a bot's channels, so its messages are judged as anyone's.
- It's given only channels Member sees.
- `zuna-bot` answers `getChatMember` and `getChatAdministrators` from the real permissions, and a send that isn't allowed fails as Telegram's does.

## What the server learns, and what it can do

- **Nothing of who writes.** No sealed route changes, and none learns a sender.
- **It sees** each role's permissions and place, who holds which, and each channel's permissions, as it sees a channel's rules today. Never a role's name or colour.
- **It can give anyone any role,** which everyone sees, as roles show. Given one, they see the channels it sees and may sign what it may.
- **It can serve a rules log of its own making.** That hides allowed messages from devices that haven't taken them in, which keeping the messages back does already, or shows what its own rules refused, which is only ever a member's own writing. It can't make anyone write, or change what was written.
- **In a group it can do neither,** as the roster is the members'.
- **A changed app** can post what its role may not. Honest apps hide it, tokens bound it, and it stays on the server until a moderator drops it.

## Server

New: `server/internal/store/roles.go` and `server/internal/api/roles.go`.

- **Tables,** at the end of `migrations` and of `postgresMigrations`: `roles` (ID, sealed details, place, permissions), `channel_roles` (channel, role, allowed, refused), `rules_log` (sequence, time, kind, subject, value), and the columns `groups.member_may` and a pin's time on `messages`. The same migration writes the built-in roles, moves `allow_member_invites`, `allow_member_bots` and `screen_share.who` into Member's permissions, turns each admin-only channel into one Member doesn't see, sets every channel member's role to `member`, and starts the rules log with all of it at time 0.
- **`screen_share.who` becomes on or off.** Its limits and `admins_exempt` stay.
- **One question, asked everywhere:** may this person do this, here. `SessionByToken` brings the role's permissions with the session, so no route asks twice and several servers on one PostgreSQL agree.
- **Two wrappers in place of `admin`:** one that takes a permission, and one for the owner and admins. Both ask for the device's proof on anything that isn't a `GET`, as `admin` does.
- **Every change appends to the rules log in its own transaction,** and tells every socket how far the log has come.

| Today | Becomes |
|---|---|
| `POST`, `PATCH`, `DELETE /api/channels`, and their order | `channels.manage` |
| A channel's voice routes: disconnect, mute, stop a share | `voice.moderate` there, from a role above theirs |
| `/api/sounds` | `sounds.manage` |
| `PATCH /api/admin/settings`, `PUT /api/admin/icon` | `server.manage`, and the owner to shorten retention |
| `PUT /api/admin/emote-set` | `emotes.manage` |
| `PUT /api/admin/users/{id}/role` | Owner and admins, any role's ID, by decision 11 |
| Ban, unban, the list of bans | `members.ban`, from a role above theirs |
| `/api/admin/reports` | `reports.view` |
| Making an invite, `allow_member_invites` | `invites.create` |
| Seeing and revoking everyone's invites | `invites.manage` |
| `POST /api/groups` | `groups.create` |
| Making a bot, `allow_member_bots` | `bots.create` |
| Listed bots, `PUT /api/bots/{id}/channels`, a listed bot's key packages (`ClaimKeyPackages`) | Owner and admins |
| The list of channels, `JoinChannel`, `admin_only` | `channel.view` |
| Deleting someone else's message in a channel (`handleDeleteMessage`) | `messages.moderate` there. In a group, the roster's admins, as now |
| A room's token (`handleVoiceToken`), `MayBeInRoom`, `sourcesFor` | `voice.join`, and `voice.speak` and `voice.camera` for the sources |
| Sharing a screen (`screen.go`) | `voice.screen` |
| A channel's limit on people, passed by admins | `voice.moderate` |

New routes: the roles' list, making, editing, ordering and deleting one, a channel's permissions, the rules log, and one channel's part of it.

Check: a role's edit that takes `channel.view` from many people takes them all out in one transaction, which under PostgreSQL may run more than once.

## Core

- **`packages/core/src/permissions.ts`,** new: the permissions' names, and the judging over a log, with nothing of a session in it, so `push.ts` uses it too.
- **`types.ts`:** `Role` is an ID. `RoleView` is a role's ID, which built-in it is if any, its name, colour, place and permissions. A server's view lists its roles. Every conversation's view says what this person may do there (`may`), and a server's own what they may do on it, so no interface works a permission out for itself. A Telegram account's chats and an archive's fill it as their own rules say.
- **The session:** a part of its own, before `ingest.ts`, which judges by it: reading and keeping the log, the roles, and the question. Its public methods are the roles' (list, make, edit, order, delete), `setServerRole` taking any role, a channel's permissions, and a group's `may`.
- **`ingest.ts`:** messages, edits, reactions (`readReactions`), pins (`pinState`) and moderators' deletions are judged. `cameTooSoon` and `slowModeHolds` go by `slow.exempt`.
- **`sending.ts`:** a send not allowed is refused with a text of its own, and what waits in the outbox when a role changes fails the same way.
- **`channels.ts`:** `maySignShared` by permission, a channel's roster by `channel.view`, `adminOnly` gone from making and editing one.
- **`roster.ts`, `manifest.ts`, `changes.ts`, `management.ts`:** a group's `may`, and the roster of each epoch.
- **`validate.ts`:** a role's details, a channel's permissions and the log's entries, as what arrives is untrusted.
- **`db.ts`:** the log, and each group's rosters by epoch, at the end of `MIGRATIONS`. Neither goes in a backup.

## Interfaces

All three, each matching the others: the web (`packages/ui`), the native app (`apps/desktop/src/ui`) and the iPhone (`apps/ios/Zuna`).

**New**

- **Roles, in a server's settings,** for the owner and admins: the list in order, dragged to reorder, and a role's editor with its name, its colour and its permissions as switches in groups. Beside `ServerSettings.tsx`, `ui/server_settings/` and `ServerSettingsView.swift`.
- **Giving a role:** a picker in the Members section's menu, in place of "Make admin" and "Remove admin".
- **A channel's permissions:** a part of the channel dialog (`ChannelDialog.tsx`, `ui/overlays/channel.rs`, `ChannelEditor.swift`) in place of the admin-only switch: pick a role, then each channel permission as allowed, refused or as the role has it.
- **What members can do, in a group's details,** for its admins: four switches (`SidePanel.tsx`, `ui/side_panel/group.rs`, `ConversationDetails.swift`).
- **A role beside its people:** the colour on names in channels, the role in a profile, and a channel's member list in sections by role, in the roles' order, then Online and Offline.
- **A channel someone may not write in** shows a line in place of the composer.

**Changed**

Every place that asks whether someone is an admin asks the core's `may` instead. Each app has one helper for a server's admin (`isServerAdmin` in `lib/roles.ts`, `ServerState::is_admin`, `AppModel.ServerState.isAdmin`), and writes "is the owner, or they're a member" out by hand for bans, the member menu and voice moderation, which becomes one comparison of roles' places. Pinning and making a group have no check at all today, and gain one.

## What has to change together

Beside the rows of `CLAUDE.md`'s table that this already falls under:

| What | Also |
|---|---|
| `types.ts` | `Models.swift`, `models.rs` |
| Every new public method | `rpc.ts`, its line in `packages/plugin-sdk/src/surface.ts`, all `"never"`, `CoreAPI.swift`, and the native app's `call("…")` strings |
| Every text | `packages/i18n/locales`, every catalog, in the same commit |
| What a bot may do | `joining.ts`, `mayAddBot`, `may_add`, `docs/BOTS.md` |
| Who may have a room's token | `MayBeInRoom` |
| The test server | `createWorld` in `packages/core/test/dev-bots.ts`: a custom role, a read-only channel and a staff channel, with `WORLD_VERSION` and `catchUp` |
| `SECURITY.md`, `docs/SECURITY_DETAILS.md` | Channels, "Who's in a conversation", what a server can do, sealed sender's "held by the apps" |
| `docs/ARCHITECTURE.md`, `docs/SEALED_SENDER.md`, `docs/ROADMAP.md` | As they describe admins, admin-only channels and slow mode |
| `CLAUDE.md` | The decisions on channels and bots, the rules the core depends on that name admins, and the server's wrappers |
| `.agents/FEATURE_PARITY.md` | The rows on channels, admin-only, slow mode, member lists, voice moderation, pins, groups' details, invites, bots and server administration, in each commit |
| `apps/site` | Whatever it says of roles, admins or private channels |

## Tests

- **Server, in Go:** each route against each role, as a table. The migration from a server with admins, the two settings and an admin-only channel. Roles' order: nobody acts on a role at or above their own, and no custom role reaches a roles route. In SQLite and with `ZUNA_TEST_POSTGRES`.
- **Core, `packages/core/test/permissions.test.ts`,** real clients against a real server, each an attack or a promise:
  - A changed app writes in a read-only channel: nobody shows it, a device that signs in later doesn't either, and no phone is told.
  - Someone's role is taken: what they wrote before still shows, for a newcomer too. What they send after doesn't.
  - A pin, a reaction and an edit from someone not allowed change nothing.
  - A deletion by someone without `messages.moderate` erases nothing.
  - A message that crossed a change by less than the margin shows.
  - Someone who stops seeing a channel is out of its MLS group and reads nothing new. Someone who comes to see it joins.
  - A channel's details are taken from a device whose role holds `channels.manage`, and from no other.
  - A server that hands out a made-up log: what it can and can't make an app do, as "What the server learns" says.
  - A group: a member adds people only while the roster says so, the server refuses the commit otherwise, and an app refuses the roster if the server lets it through. A pin from before `pin` was taken stays.
  - A bot writes in a read-only channel it was given, and nowhere else.
- **`roster.ts`:** `rosterStep`, `rosterJump` and `readmitsNobody` with `may`, as unit tests.
- **With `ZUNA_TEST_JUNK_SENDERS=1`,** as nothing may read a sender from the server.
- **Interfaces:** the web's check, the native app's tests, and the iPhone's UI tests, for the roles' editor, giving a role, a channel's permissions and a read-only channel. `mac-voice-check.mjs` and `linux-voice-check.mjs` for the voice permissions.

## Order

Each step is many small commits, and leaves `main` working.

1. **Roles on the server and in the core.** The tables and the migration, the question, the wrappers, every `admin` route moved to its permission, the rules log written and served, roles' routes, `may` in the core's views, and the three interfaces reading `may` where they read a role. Nothing new to see but the three settings gone. Admin-only still works, as a channel's `channel.view`, set by the old switch.
2. **Roles in the interfaces.** The Roles section, giving a role, names and colours, member lists by role.
3. **What the apps hold, for the whole server.** Reading and keeping the log, judging what arrives, holding one's own person, notifications: `messages.send`, `messages.files`, `messages.react`, `messages.pin`, `messages.moderate`, `slow.exempt`.
4. **Channels' own permissions.** Every channel permission for every role, the dialog, taking people out and letting them in, bots where they're given, and the admin-only switch removed.
5. **Groups.** `may` in the roster, the server's mirror, rosters by epoch, the switches.
6. **Voice.** `voice.join`, `voice.speak`, `voice.camera`, `voice.sounds`, `voice.watch`, in the token and the room's sources.
7. **The documents,** whatever the commits above left: this file becomes `docs/PERMISSIONS.md`, saying what was built.

## To check

- Whether `cameTooSoon` judges older pages by today's slow mode ("The rules, as they were").
- Whether the server can refuse a file as a sealed message takes it, by its uploader's role, without learning more than it does today.
- How long the notification extension has to read the rest of the log, and what it shows if it runs out: nothing of the message, as for one it can't open.
- What a role's change does to someone in a voice channel: their sources are changed in the room as a screen's are (`UpdateParticipant`), or they're taken out.
- Whether the roster's new field needs anything of `crypto/src/mls.rs`, which keeps the roster as bytes.
