# Roles and permissions

A server's owner and admins make roles, each a name, a colour and a set of permissions, and give each person one. A channel can change what a role may do in it, and say which roles see it at all. A group's admins say what its members may do. It was built on 2026-12-02, in seven steps, from a plan that took the place of "Admin-controlled permissions" in [ROADMAP.md](ROADMAP.md).

Read [SEALED_SENDER.md](SEALED_SENDER.md) first: most of what's hard here follows from the server not knowing who wrote what.

## Decisions

The owner's, of 2026-12-02, and those the plan took where the owner didn't say.

1. **Roles of a server's own making, as Discord's, and one for each person.** Nobody holds two, so no two roles ever disagree about someone.
2. **Three levels:** the whole server, a channel, and a group.
3. **Who has which role, and what a role may do, is the server's word,** as who's an admin was. The server holds people to whatever goes by a named route. The apps hold them to the rest, as to slow mode: an honest app keeps its own person to the rules, and hides what a changed one sent past them.
4. **A channel says which roles see it.** That took the place of "admin-only".
5. **The owner and the built-in Admin manage roles,** and nobody else ever does. A custom role can't make, change or give roles, so no role can raise itself.
6. **Roles show:** a role's name and colour beside its people, in channels, in profiles and in member lists, which are sorted by role.
7. **A bot has no role.** It has what Member has, and writes, with files, in the channels it was given, though they're read-only to Member. It's given only channels Member sees, never moderates or manages, and brings nobody into a group.
8. **Roles are in an order:** Owner, Admin, the custom ones as the admins put them, Member. Someone acts on another person, to ban them, mute them for everyone, disconnect them, stop their share or change their role, only from a role above theirs. Only the owner gives or takes Admin.
9. **A role's name and colour are sealed with the community key and signed,** as a channel's name is. The server sees a role's permissions and order, never what it's called. A colour is one of twelve, kept as a number, so each app draws it readable in its own theme.

## Roles

| Role | Who | Permissions | Can be |
|---|---|---|---|
| Owner | The one person who set the server up | Everything, and what's the owner's alone: giving and taking Admin, shortening how long messages are kept | Nothing |
| Admin | Whoever the owner makes one | Every permission, and managing roles, channels' permissions and listed bots | Given and taken, by the owner |
| A custom role | Whoever an admin gives it | What its admins chose | Made, renamed, coloured, ordered, edited and deleted |
| Member | Everyone else, and every bot | What the admins chose | Edited |

- `users.role` holds a role's ID: `owner`, `admin`, `member`, or a custom role's, which its maker's app picks.
- A deleted role's people become members.
- At most 50 custom roles on a server.

## Permissions

A role's value is used everywhere. In a channel, the ones marked "Channel" can be changed for a role: allowed, refused, or left as the role has them. A text channel's dialog leaves voice's out. Names go on the wire; the server keeps them as bits, in this order (`Perm` in `server/internal/store/roles.go`, `PERMISSIONS` in `packages/core/src/permissions.ts`).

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
| `messages.files` | Send files there | Channel | Apps |
| `messages.react` | React to messages | Channel | Apps |
| `messages.pin` | Pin and unpin | Channel | Apps |
| `messages.moderate` | Delete someone else's message, and drop a reaction that opens for nobody | Channel | Server, and the apps for whose deletion counts |
| `slow.exempt` | Write without waiting for slow mode | Channel | Apps |
| `voice.join` | Come into a voice channel | Channel | Server |
| `voice.speak` | Use the microphone there | Channel | Server |
| `voice.camera` | Turn the camera on | Channel | Server |
| `voice.screen` | Share a screen | Channel | Server |
| `voice.sounds` | Play the soundboard, which takes `voice.speak` too, as a sound is heard as a voice is | Channel | Server |
| `voice.watch` | Start and control a video watched together | Channel | Server, and the apps for whose change counts |
| `voice.moderate` | Mute someone for everyone, disconnect them, stop their share, and come in past a channel's limit | Channel | Server |

- **Not permissions, and the owner's and admins' alone:** roles, giving them, a channel's permissions, listed bots and their channels. `roles.manage` in the core's `may` stands for this.
- **Not permissions, and everyone's:** direct messages, calls, and one's own profile. A call holds nobody to a role.
- **Member on a new server** holds `channel.view`, `messages.send`, `messages.files`, `messages.react`, `messages.pin`, `groups.create` and the voice ones but `voice.moderate` (`MemberDefault`). A server brought over kept what its members had: its two settings and screen sharing's "who" became Member's permissions.
- **Every interface reads what this person may from the core,** and works none of it out: `may` in `getSelf`, a conversation's and a channel's `may`, `outranked` on each person, and `memberMay` on a group.

## Who holds whom to what

**The server, for whatever names its sender.** Each route asks for its permission (`permitted`, `managing`, `mayIn` in `server/internal/api/roles.go`). A changed app gets `403`.

**The apps, for what's sealed.** A message, an edit, a reaction, a pin and an unpin carry no sender the server can see. So:

- **An app holds its own person:** it shows no composer, no pin and no reaction where they may not, and the core refuses a send before it's queued (`assertMay` in `session/sending.ts`), and fails what waits in the outbox once it's no longer allowed.
- **Every other app judges what arrives,** by the signature inside it, which says who, and the rules as they were when the server took it. What its author wasn't allowed is kept out of sight, counted nowhere and told to nobody, as a message that came too soon for slow mode is (`withhold`). A pin or unpin not allowed changes nothing. A reaction not allowed isn't shown or counted.
- **A moderator's deletion counts** only if the device that signed it was someone's who held `messages.moderate` in that channel then. Otherwise the message is hidden as deleted and kept for 30 days, as an unproven deletion is.
- **Tokens bound what a changed app can add,** and anyone with `messages.moderate` can have the server drop it.
- **Files are the apps' to hold,** as an upload names nobody either: a changed app can upload one where its role may not send files, which nobody's app shows.

### The rules, as they were

A message is judged by the rules of its own time, never today's. Otherwise taking someone's role would hide everything they wrote from a device that fetches it later, and giving someone a role would show what they sent before they had it.

The server keeps a **rules log** (`rules_log`): every change to a role's permissions, to who holds which role, to a role being deleted, to a channel's permissions, to a bot's channels and to a channel's slow mode, each with the server's time and a number, written in the transaction that makes the change (`appendRules` in `server/internal/store/roles.go`), and a socket frame with how far it has come. An app reads it, keeps it sealed at rest, and asks it what someone could do at a time (`RulesLog` in `packages/core/src/permissions.ts`):

1. Their role then. A bot is a member.
2. Owner and Admin may.
3. In a channel, what the channel said of that role then, if anything. Otherwise what the role held then.
4. A bot may write, with files, in a channel it had been given then.

- **The time is the server's own on the thing:** a message's `created_at`, an edit's `edited_at`, a reaction's `created_at`, a moderator's deletion's `deleted_at`, and a pin's or unpin's `pin_at`, which the server stamps.
- **A margin of two seconds,** as slow mode's: what was allowed two seconds before is allowed, so a message that crossed a change on the wire isn't hidden.
- **Slow mode goes by its own time too,** so a slow mode turned on later doesn't hide what was written before it (`slowAt`).
- **Judged once, as it's taken in.** What was held back for want of the log is tried again as the log holds more (`retryRuled`).
- **Read far enough first.** Each answer that carries messages says how far the log had come (`X-Zuna-Rules`), and the socket says so as it moves. An app that holds less reads the rest before it judges, and what comes live waits for it.
- **The log is the server's word,** as everything about roles is. It's not signed and not in the log of keys.
- **Who's given what of it:** entries about roles and people go to everyone. A channel's go only to those who see the channel now, and someone who comes to see it later asks for its whole history, so a hidden channel's changes say nothing to anyone else.

**Notifications.** `previewPush` in `packages/core/src/push.ts` opens a message without a session, so it judges too, from the log on the device, reading the rest first while it has time. A message not allowed shows nothing; one it couldn't judge in time shows as "New message".

## Channels: their own permissions, and who sees one

A channel keeps, for each role it says anything of, what's allowed and what's refused there (`channel_roles`). With one role each, a person's answer is the channel's for their role, or else the role's own.

- **A read-only channel** refuses Member `messages.send`. A staff channel refuses Member `channel.view`, which the apps call restricted, and its roles keep it.
- **Who sees a channel is judged now, by the server,** not by the log: the list of channels, joining, who's in its voice channel, its key packages and its history.
- **Whoever stops seeing a channel is taken out,** off its roster and out of its voice channel, as their role, their role's permissions, the channel's or the role's deletion changes it (`settleChannels`). Members' apps then take their devices out of its MLS group (`sees`, `applyGroup`), and they get nothing said there from then on, but keep what they had. A device that hasn't had the roles from the server yet, or the channel's permissions, as one just signed in hasn't, takes nobody out by them: until then the server's list is the roster.
- **Whoever comes to see one** is listed it, and their app joins it, and reads its part of the log.
- **A channel's details** are taken only from a device that still stands, of someone whose role holds `channels.manage` now; a sound's by `sounds.manage`, and a role's by the owner's or an admin's (`maySignShared`).

## Groups: what members may do

A group's roster has a list, `may`: what its members who aren't admins may do. Its admins may do everything.

| In `may` | What members may do |
|---|---|
| `send` | Write, react and send files |
| `pin` | Pin and unpin |
| `add` | Add people |
| `details` | Change the name, the description and the picture |

Removing people, making admins, deleting others' messages, disappearing messages, whether history is shared and deleting the group stay the admins'. A roster without the list reads as `send` and `pin`, which a new group starts with.

- **It's in the roster,** so it's signed by an admin's device, the same for every member, and only a commit changes it (`setGroupMay`). The server has no say in it.
- **`rosterStep` lets a member add people,** and change nothing else, while the roster before it has `add`. `rosterJump` follows, and going back a version (`readmitsNobody`) gives members nothing they didn't have.
- **`HeldRoster` and the account's manifest** (`y` in `rosters`) carry it.
- **The server keeps a copy** from an admin's commit alone (`groups.member_may`, `server/internal/store/groupmay.go`), and refuses a member's commit that adds anyone while it says no, and a bot's that adds anyone at all, and a member's details while it says no.
- **The apps judge by epoch,** not by any log: each device keeps, sealed, what the roster said in each epoch it took part in (`group_rosters`, `rosterAt`), and judges a message, an edit, a reaction, a pin and signed details by the roster of the epoch they were sealed in. Of an epoch it wasn't there for, nobody is judged.
- **Whoever a member adds gets nothing from before,** as only an admin hands on history.
- **A member's details** count only if they leave how long messages last and whether history is shared as the device holds them; a device that holds none yet takes them whole.

A direct message has no rules.

## Voice

In a voice channel, a call being everyone's:

- **`voice.join`** is in the room's token, and checked again whenever someone comes into the room, as a token outlives what let someone have it (`admitted` in `admission.go`).
- **`voice.speak` and `voice.camera`** are what LiveKit lets someone publish (`sourcesFor`). A role that may publish nothing at all says so with `canPublish` false, as no source named is any to LiveKit. The core says muted where the role may not speak, which the apps keep apart from an admin's mute.
- **A change to a role or a channel's permissions** takes out whoever may no longer join, and tells LiveKit again what the rest may publish (`settleVoice`).
- **`voice.sounds`** is the soundboard's route's, with `voice.speak`.
- **`voice.watch`** is a change to what's watched. Anyone in the room may ask what's on, which the server passes on marked as asking, and from which nobody takes anything else; and apps take a change only from someone whose role may, by the server's word.

## Bots

- A bot holds no role: giving one is refused.
- It may do what Member may, never moderates or manages, and brings nobody into a group.
- In a channel an admin gave it, it writes and sends files whatever the channel says of Member. The rules log has an entry for each change of a bot's channels, so its messages are judged as anyone's.
- It's given only channels Member sees.
- `zuna-bot` answers `getChat`'s `permissions` and `getChatMember` from the real permissions, and a send it may not make answers "not enough rights", as Telegram's does.

## What the server learns, and what it can do

- **Nothing of who writes.** No sealed route changed, and none learns a sender.
- **It sees** each role's permissions and place, who holds which, each channel's permissions, and a copy of what each group's members may. Never a role's name or colour.
- **It can give anyone any role,** which everyone sees, as roles show. Given one, they see the channels it sees and may sign what it may.
- **It can serve a rules log of its own making.** That hides allowed messages from devices that haven't taken them in, which keeping the messages back does already, or shows what its own rules refused, which is only ever a member's own writing. It can't make anyone write, or change what was written.
- **In a group it can do neither,** as the roster is the members'.
- **A changed app** can post what its role may not. Honest apps hide it, tokens bound it, and it stays on the server until a moderator drops it.

## Where it is

| Part | Where |
|---|---|
| Roles, the question, the rules log, channels' permissions | `server/internal/store/roles.go`, `server/internal/api/roles.go` |
| What a group's members may, on the server | `server/internal/store/groupmay.go`, `ApplyCommit` in `server/internal/store/commits.go`, `handleGroupMeta` |
| Voice | `server/internal/api/voice.go`, `screen.go`, `sounds.go`, `watch.go`, `admission.go` |
| The names, the log's judging | `packages/core/src/permissions.ts` |
| The session's part | `// --- Roles ---` in `packages/core/src/session/roles.ts`; roles' methods in `session/server.ts` |
| A group's roster | `packages/core/src/roster.ts`, `noteRosterAt` and `rosterAt` in `session/groups.ts` |
| The web | `features/overlays/RolesSection.tsx`, `features/voice/ChannelPermissions.tsx`, `MembersMayRows` in `features/chat/SidePanel.tsx`, `lib/roles.ts` |
| The native app | `ui/server_settings/roles.rs`, `ui/overlays/channel.rs`, `ui/side_panel/group.rs`, `voice/` |
| The iPhone | `Settings/RolesView.swift`, `Shared/Roles.swift`, `Channels/ChannelEditor.swift`, `Details/ConversationDetails.swift`, `ZunaModels/Roles.swift`, `Voice/VoiceModel.swift` |

## Tests

- **Server, in Go,** in SQLite and PostgreSQL: each route against each role, roles' order, the rules log and who's given what of it, channels' permissions, taking people out, a group's members (`TestAGroupsMembersMayWhatItsRosterLets`) and voice (`TestVoiceIsHeldToEachRolesPermissions`), in `roles_test.go`, `channels_test.go`, `groupmay_test.go` and `voice_roles_test.go`.
- **Core,** real clients against a real server, each an attack or a promise: `permissions.test.ts` (a read-only channel, the rules of their time, what changes a message, a group), `roles.test.ts`, `rules-log.test.ts`, `small-parts.test.ts` for the roster's steps, `watch.test.ts` and `soundboard.test.ts`.
- **Interfaces:** the web's check in Chromium (the roles' editor, giving a role, a read-only channel, a channel's permissions, a group's members, joining a voice channel refused), the native app's tests, and the iPhone's UI tests (`ChannelsTests`, `DetailsTests`, `VoiceTests`) and `test:ios:voice`.
