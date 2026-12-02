// Shapes shared between the client core and the UI.

/** A role's ID: one of the built-in roles', or one a server's admins made. */
export type Role = string;
/** The roles every server has: its owner, Admin, which may do everything, and Member, which everyone else holds. */
export type BuiltinRole = "owner" | "admin" | "member";
export type GroupRole = "admin" | "member";

/** What a role may do on the whole server (docs/PERMISSIONS_PLAN.md). */
export type ServerPermission =
  | "server.manage"
  | "channels.manage"
  | "sounds.manage"
  | "emotes.manage"
  | "invites.create"
  | "invites.manage"
  | "members.ban"
  | "reports.view"
  | "groups.create"
  | "bots.create";

/** What a role may do in a channel, which a channel can allow or refuse it there. */
export type ChannelPermission =
  | "channel.view"
  | "messages.send"
  | "messages.files"
  | "messages.react"
  | "messages.pin"
  | "messages.moderate"
  | "slow.exempt"
  | "voice.join"
  | "voice.speak"
  | "voice.camera"
  | "voice.screen"
  | "voice.sounds"
  | "voice.watch"
  | "voice.moderate";

export type Permission = ServerPermission | ChannelPermission;

/**
 * What this person may do on a server: their role's permissions, and "roles.manage" for its owner
 * and admins, who alone manage roles, give them, set channels' permissions and manage listed bots.
 */
export type SelfPermission = ServerPermission | "roles.manage";

/**
 * What this person may do in a conversation. In a channel it's what their role may there. In a
 * group, its admins may do everything, and "group.manage" is theirs alone: removing people, making
 * admins, disappearing messages and deleting it. In a direct message, everyone writes, sends files,
 * reacts and pins.
 */
/**
 * What a group's roster lets its members who aren't admins do: write, react and send files,
 * pin, add people, and change the group's name, description and picture.
 */
export type GroupMay = "send" | "pin" | "add" | "details";

export type ConversationPermission =
  | "messages.send"
  | "messages.files"
  | "messages.react"
  | "messages.pin"
  | "messages.moderate"
  | "slow.exempt"
  | "group.add"
  | "group.details"
  | "group.manage";

/** One of a server's roles, as anyone on it sees it. */
export interface RoleView {
  id: Role;
  /** Which built-in role it is, or null for one of the server's own. */
  builtin: BuiltinRole | null;
  /** What it's called: the built-in roles' in the person's language, or empty if what the server gave couldn't be read or checked. */
  name: string;
  /** One of the fixed palette's colours, by number, or 0 for none. */
  colour: number;
  /** Its place, 0 the highest: the owner, Admin, the server's own as its admins put them, then Member. */
  position: number;
  permissions: Permission[];
  /** The name and colour couldn't be read or checked, so they aren't shown. */
  unreadable: boolean;
}

/** What a channel says of a role there: what it allows and refuses beyond the role's own permissions. */
export interface ChannelOverride {
  allowed: ChannelPermission[];
  refused: ChannelPermission[];
}
export type GroupKind = "dm" | "group" | "channel";
export type ChannelType = "text" | "voice";

export interface ServerInfo {
  name: string;
  version: string;
  has_icon: boolean;
  claimed: boolean;
  registration: "invite" | "open";
  max_upload_mb: number;
  /** How many bots one person may have. */
  max_bots: number;
  retention_days: number;
  emote_set_id: string;
  emote_set_name: string;
  user_count: number;
  community_key?: string;
  /** Whether this server has a media server, without which voice channels can't be joined. */
  voice?: number;
  /** Whether direct messages and groups can have calls there. Absent on one that can't. */
  calls?: number;
  /** What its admins say about sharing a screen. Absent for anyone not signed in. */
  screen_share?: ScreenRules;
}

/**
 * How much of the disk a server's data is on is free, which only its admins are told. It's
 * "low" while there's still room but not much, and "full" once nobody can send files.
 */
export interface StorageStatus {
  /** Bytes. */
  free: number;
  total: number;
  level: "ok" | "low" | "full";
}

/**
 * What a server's admins say about sharing a screen. Whether anyone may share, with sound, and
 * how many at once hold whatever an app does, and who may in a voice channel is their role's
 * "voice.screen" there. The limits are about media the server can't see, so apps keep to them
 * themselves.
 */
export interface ScreenRules {
  on: boolean;
  sound: boolean;
  /** Server admins aren't held to the limits, though sharing being off still goes for them. */
  admins_exempt: boolean;
  /** How many may share at once, or 0 for no limit. */
  max_per_channel: number;
  max_per_server: number;
  /** The most a share may use, or 0 for no limit. */
  max_height: number;
  max_fps: number;
  max_kbps: number;
}

export interface InvitePreview {
  url: string;
  code: string;
  communityKey: string | null;
  /** The pin of a server that makes its own certificate, from the link. */
  pin: string | null;
  /** The key the server's log of keys is signed with and the inviter's head of it, as the link carries them, if it does. */
  log?: string | null;
  setup: boolean;
  server: ServerInfo;
}

export interface Invite {
  code: string;
  created_by: string;
  grants_role: string;
  max_uses: number;
  uses: number;
  expires_at: number | null;
  created_at: number;
}

export interface AvatarRef {
  fileId: string;
  key: string;
  prefix: string;
  chunks: number;
  mime: string;
}

export interface Profile {
  displayName: string;
  bio?: string;
  avatar?: AvatarRef | null;
  /** A bot's commands, which typing "/" in a chat it's in offers. */
  commands?: BotCommand[];
}

/** A command a bot answers to: what's typed after the "/", and what it's for. */
export interface BotCommand {
  command: string;
  description: string;
}

/**
 * A button under a bot's message. One with a link opens it, through the same question
 * a link in a message asks. One with data sends that back to the bot when it's pressed.
 */
export interface MessageButton {
  text: string;
  url?: string;
  data?: string;
}

/** How far a contact's identity key has been checked. */
export type TrustState = "unverified" | "verified" | "changed";

/** Who may add a bot to a group, as its owner chose: only them, the server's admins too, or anyone. A private bot's is always its owner. */
export type BotAdd = "owner" | "admins" | "anyone";

/** What makes an account a bot's: one a program runs, which reads everything said in the chats it's in. */
export interface BotInfo {
  ownerId: string;
  /** Everyone on the server sees it. A private one is only there for its owner and for whoever is in a chat with it. */
  listed: boolean;
  add: BotAdd;
}

/** A bot as its owner manages it, or one of the server's admins a listed one. */
export interface BotView {
  /** Its account's ID, from when it's made. */
  id: string;
  username: string;
  ownerId: string;
  listed: boolean;
  add: BotAdd;
  /** Whether it may send files. */
  files: boolean;
  /** The channels a server admin gave it, which are the only ones it joins. */
  channels: string[];
  /** Its program has signed up with its setup link. Until then it has no account. */
  setUp: boolean;
  createdAt: number;
}

export interface UserView {
  id: string;
  username: string;
  role: Role;
  displayName: string;
  bio: string;
  avatar: AvatarRef | null;
  online: boolean;
  lastSeenAt: number | null;
  hidesLastSeen: boolean;
  banned: boolean;
  deleted: boolean;
  trust: TrustState;
  isSelf: boolean;
  /**
   * Whether this person's role is below yours, so that what your role may do to people reaches
   * them: banning, muting for everyone, disconnecting, and for the owner and admins giving a role.
   */
  outranked: boolean;
  /** Set for a bot, which shows a badge wherever its name does, and never as online or last seen. */
  bot: BotInfo | null;
  /** A bot's commands, which typing "/" in a chat it's in offers. Nobody else has any. */
  commands: BotCommand[];
  /** On a linked Telegram account, their first name, which mentioning them by name writes, as Telegram's apps do. */
  firstName?: string;
}

export interface Attachment {
  fileId: string;
  key: string;
  prefix: string;
  chunks: number;
  name: string;
  mime: string;
  size: number;
  width?: number;
  height?: number;
  /** Tiny inline preview shown while the full image loads (data URL). */
  thumb?: string;
  duration?: number;
  /** Recorded in the app, so it plays as a voice message. */
  voice?: boolean;
  /** A voice message's loudness over time: one byte (0 to 255) per bar, base64. */
  waveform?: string;
  /** A video message recorded in the app: square, shown in a circle, playing by itself without sound. */
  round?: boolean;
  /** A sticker, from a linked Telegram account: shown on its own, without a bubble. */
  sticker?: boolean;
  /** A GIF, from a linked Telegram account, which sends them as videos: playing by itself, over and over, without sound. */
  gif?: boolean;
  /**
   * The secret the file was made with, base64, which a message carrying it shows the server,
   * as one forwarding it does too. From then on the server keeps nothing of who uploaded it.
   */
  share?: string;
}

export interface EmoteRef {
  id: string;
  animated?: boolean;
  zeroWidth?: boolean;
  /** Who made the emote on 7TV, kept so it still shows if the set changes. */
  owner?: string;
}

/** Where a server wakes this device for new messages: through a push relay, sealed with a key. */
export interface PushSettings {
  /** The relay's address, one the server must allow. */
  relay: string;
  /** The relay's handle for this device. */
  handle: string;
  /** The relay's handle for this device's VoIP token, which calls ring through as phone calls, if it has one. */
  callHandle?: string;
  /** Seals each push, so the relay sees only that one arrived. */
  key: Uint8Array;
  /** The app's own ID for this registration, so it knows which server a push is from. */
  registration: string;
  /**
   * Tell the server which chats are muted, so it skips them, for an app that
   * can't hide notifications itself. Otherwise it's pushed for everything,
   * channels too, and hides what it shouldn't show.
   */
  sendMuted: boolean;
}

export interface MessageBody {
  text?: string;
  replyTo?: string;
  emotes?: Record<string, EmoteRef>;
  attachments?: Attachment[];
  mentions?: string[];
  /** The preview of the first link in the text, made by the sender's device. */
  preview?: LinkPreview;
  forwarded?: ForwardInfo;
  /** When the sender's device sent it (ms), signed with the rest, unlike the server's time. */
  sentAt?: number;
  /** Which edit this is, signed with the rest: higher for each later one, and absent before any. */
  revision?: number;
  /** The message the sender's device sent before this one here, signed with the rest, so a recipient can tell if the server held that one back. */
  after?: EarlierMessage;
  /** How long after it's sent the message disappears, in seconds, signed with the rest. */
  expiresIn?: number;
  /** A place the sender shared, from their device. */
  location?: SharedLocation;
  /** Rows of buttons under the message, which only a bot's are shown with. */
  buttons?: MessageButton[][];
  /** Something for apps to act on. A message with one is shown nowhere. */
  signal?: MessageSignal;
  /** A short hash of the token keys the sender's device holds for each period it spends tokens of, signed with the rest, which apps compare with their own. */
  tokenKeys?: TokenKeysTag[];
  /** The newest head of the server's log of keys the sender's device holds, signed by the server and with the rest, which apps compare with their own. */
  log?: { e: number; n: number; r: string; s: string };
}

/** A period's token keys as a message tells them: the period, and a short hash of its keys. */
export interface TokenKeysTag {
  p: number;
  h: string;
}

/**
 * What a message carries for apps to act on instead of showing it. It goes to a
 * chat's members as every message does, and only whoever it's for does anything.
 */
export type MessageSignal =
  /**
   * From a bot's owner to the bot, in their direct message: what it's called, and who
   * may see and add it. A profile is sealed by the account it belongs to, so the bot
   * sets its own, and it keeps its owner's rules itself, whatever a server says.
   */
  | { type: "bot_settings"; listed?: boolean; add?: BotAdd; profile?: { displayName?: string; bio?: string; avatar?: AvatarRef | null } }
  /**
   * Someone pressed a button under a bot's message: which message, and the data the
   * button holds. It goes to the whole chat, as a chat's messages do, and only the bot
   * acts on it.
   */
  | { type: "button"; message: string; data: string };

/**
 * Where someone's device said they were when they shared it. It travels inside
 * the message, and nothing about it loads a map: only opening it elsewhere does.
 */
export interface SharedLocation {
  /** Degrees north, from -90 to 90. */
  lat: number;
  /** Degrees east, from -180 to 180. */
  lon: number;
  /** How far off it may be, in meters, as the device said. */
  accuracy?: number;
}

/** How long a chat's messages can be set to last, in seconds: an hour, a day, a week and a month. */
export const DISAPPEARING_TIMES: readonly number[] = [3600, 86400, 7 * 86400, 30 * 86400];

/** How long a channel's slow mode can hold each person back between messages, in seconds, as Discord's: 5 seconds to 6 hours. */
export const SLOW_MODE_TIMES: readonly number[] = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 21600];

/** A message a device sent: its ID, its epoch, and when, by that device's clock (ms). */
export interface EarlierMessage {
  id: string;
  epoch: number;
  at: number;
  /** How long that one lasts, in seconds, if it disappears, so a recipient knows not to look for one that's gone. */
  expiresIn?: number;
}

/**
 * A link's preview. The sender's device fetches the page and sends what it
 * found inside the message, so recipients never contact the site and the
 * server never sees the link.
 */
export interface LinkPreview {
  /** The link as it appears in the message's text. */
  url: string;
  title?: string;
  description?: string;
  siteName?: string;
  /** The page's picture, shrunk to a small JPEG, as a data URL. */
  image?: { data: string; width: number; height: number };
}

/** Marks a forwarded message: whose it was on the same server, or nobody named when it came from another server. */
export interface ForwardInfo {
  userId?: string;
}

export interface ReactionView {
  /** The unicode emoji, or an emote's name. */
  key: string;
  emote?: EmoteRef;
  userIds: string[];
}

/**
 * "undecryptable": it doesn't open yet, so who wrote it isn't known either (`senderId` is "").
 * "unverified": its author's device signed it, but couldn't have sent it when it claims.
 * "invalid": it opened, but what's inside isn't a message this app can show.
 * A message nobody it names signed, or from a device this one doesn't know yet, is shown nowhere.
 */
export type MessageStatus = "sending" | "sent" | "failed" | "undecryptable" | "unverified" | "invalid";

export interface SystemEvent {
  type:
    | "member_added"
    | "member_removed"
    | "member_left"
    | "member_rejoined"
    | "device_added"
    | "unexpected_join"
    | "identity_changed"
    | "identity_rotated"
    | "group_created"
    | "timer_changed";
  actorId?: string;
  targetIds?: string[];
  /** For "timer_changed": how long messages now last, in seconds, or 0 for as long as they're kept. */
  seconds?: number;
}

export interface ReplyPreview {
  id: string;
  senderId: string;
  text: string;
  hasAttachment: boolean;
  deleted: boolean;
}

export interface MessageView {
  id: string;
  groupId: string;
  seq: number | null;
  /** Whoever's device signed it, from inside: the server isn't told. "" until it opens. */
  senderId: string;
  createdAt: number;
  editedAt: number | null;
  deletedAt: number | null;
  pinnedAt: number | null;
  pinnedBy: string | null;
  status: MessageStatus;
  text: string;
  emotes: Record<string, EmoteRef>;
  attachments: Attachment[];
  mentions: string[];
  reply: ReplyPreview | null;
  reactions: ReactionView[];
  system: SystemEvent | null;
  preview: LinkPreview | null;
  forwarded: ForwardInfo | null;
  location: SharedLocation | null;
  /** Rows of buttons under a bot's message. Empty under anyone else's. */
  buttons: MessageButton[][];
  uploadProgress?: number;
  /** The time the sender's device signed is far from the server's. */
  timeDiffers?: boolean;
  /** When it disappears from this device (ms), or null if it doesn't. */
  expiresAt: number | null;
}

export interface GroupMemberView {
  userId: string;
  role: GroupRole;
  joinedAt: number;
  /** The server says they're a member, but no device of theirs holds this group's keys. */
  noKeys?: boolean;
  /** A device of theirs holds this group's keys, but the server doesn't list them. */
  notOnRoster?: boolean;
}

/**
 * One row of the conversation list. Everyone on a server can talk to everyone,
 * so a person is a conversation even before the first message is sent.
 */
export interface ConversationView {
  /** `user:<id>` or `group:<id>`. */
  key: string;
  kind: GroupKind;
  groupId: string | null;
  peerId: string | null;
  title: string;
  avatar: AvatarRef | null;
  description: string;
  lastMessage: MessageView | null;
  lastActivityAt: number;
  unread: number;
  /** Whether any of those mention you or reply to you. */
  mentioned: boolean;
  /** How many unread messages in a group mention you or reply to you, and haven't been jumped to. Always 0 in a direct message. */
  unreadMentions: number;
  pinned: boolean;
  muted: boolean;
  /** When a chat muted for a while is heard again (ms), or null. */
  mutedUntil: number | null;
  hidden: boolean;
  /** Marked as unread by hand, as in Telegram, until it's opened. */
  markedUnread: boolean;
  /** Notifies only about messages that mention you or reply to you, though its unread messages still count. */
  mentionsOnly: boolean;
  /** A direct message with someone you blocked. */
  blocked: boolean;
  /** A direct message with a bot. */
  bot: boolean;
  /** The group's membership: empty for a DM that has no group yet. */
  members: GroupMemberView[];
  historyVisible: boolean;
  /** Other members' read positions, used for read ticks. */
  readBy: Record<string, number>;
  ownRead: number;
  ready: boolean;
  /** You're no longer in this conversation. Its messages stay until you clear them, or for a while. */
  removed: boolean;
  /** How long messages sent here now last, in seconds, or 0 if they don't disappear. */
  disappearAfter: number;
  /** In a channel with slow mode: how long each person waits between messages, in seconds, or 0. */
  slowMode: number;
  /** When slow mode lets you send here again (ms), or 0 if it does now. Always 0 for whoever it doesn't hold back. */
  slowUntil: number;
  /** What you may do here. */
  may: ConversationPermission[];
  /** In a group, what its members who aren't admins may do, as its roster says, and null anywhere else. */
  memberMay: GroupMay[] | null;
}

/**
 * A channel anyone on the server can see and join. Its details are sealed with the
 * community key, so the server can't read them. Once joined, it's a conversation.
 */
export interface ChannelView {
  id: string;
  type: ChannelType;
  /** `group:<id>`, as a conversation's key. */
  key: string;
  /** What it's called, or empty if what the server gave couldn't be read or checked. */
  name: string;
  topic: string;
  /** The heading it goes under, or empty for the usual one. */
  category: string;
  /** For a voice channel: how good its audio is, in kbit/s, or 0 for the usual. */
  bitrate: number;
  position: number;
  /** For a voice channel: how many people fit, or 0 for no limit. */
  userLimit: number;
  /** For a voice channel: how many may share a screen at once, 0 for what the server's rules say, or -1 for nobody. */
  screenLimit: number;
  /** For a voice channel: whether the soundboard plays there. */
  sounds: boolean;
  /** For a voice channel: whether people may watch YouTube together there. */
  watch: boolean;
  /** Whether Member doesn't see it, so that only the roles it's for see it and may be in it. Nobody else is told it's there. */
  restricted: boolean;
  /** What it says of each role, by role. */
  permissions: Record<Role, ChannelOverride>;
  /** What you may do there. */
  may: ChannelPermission[];
  /** Slow mode: how long each person waits between messages, in seconds, or 0 for off. It doesn't hold back whoever's role is exempt there. */
  slowMode: number;
  /** The details couldn't be read or checked, so they aren't shown. */
  unreadable: boolean;
  /** Null until this device has joined it, which it does by itself. */
  conversation: ConversationView | null;
}

/**
 * The YouTube video a voice channel or a call watches together, as this device holds it. Each
 * device that watches plays it from YouTube itself, and only once its person pressed Watch.
 */
export interface WatchView {
  /** New each time a video is put on where nothing was. Pressing Watch is for one session. */
  session: string;
  video: WatchVideoView;
  playing: boolean;
  /** Milliseconds into the video at `at`. */
  position: number;
  /** When that was, by this device's clock, in ms. While it plays, it's now at `position + (Date.now() - at) * rate`. */
  at: number;
  /** 0.25 to 2, as YouTube's player offers. */
  rate: number;
  /** Who made the last change, in their device's word. */
  changedBy: string;
}

export interface WatchVideoView {
  /** YouTube's ID for it. */
  id: string;
  /** Who put it on. */
  startedBy: string;
  /** What the device that put it on found about it, or empty. */
  title: string;
  author: string;
  /** A small picture of it, as a data URL. */
  image?: { data: string; width: number; height: number };
}

/** A sound on the server's soundboard. */
export interface SoundView {
  id: string;
  name: string;
  /** An emoji to show with it, or empty. */
  emoji: string;
  durationMs: number;
}

/** Someone's device in a voice channel or a call, as it says. */
export interface VoiceMember {
  /** The voice channel, or the conversation whose call it is. */
  channelId: string;
  userId: string;
  deviceId: string;
  muted: boolean;
  deafened: boolean;
  /** Muted by an admin, which LiveKit itself enforces. */
  serverMuted: boolean;
  camera: boolean;
  screen: boolean;
  /** When they came in (ms). */
  since: number;
}

/** What this device is doing in a voice channel, for everyone to see, or in a call, for the conversation to see. */
export interface VoiceUpdate {
  muted: boolean;
  deafened: boolean;
  camera: boolean;
  screen: boolean;
}

/**
 * A call in a direct message or a group, from when someone comes into it until the last one
 * leaves. Who's in it are the voice members with its conversation's group ID.
 */
export interface CallView {
  groupId: string;
  startedBy: string;
  /** When it started (ms). */
  startedAt: number;
  /** People whose devices it's ringing, until they answer or decline, or a while passes. */
  ringing: string[];
  /** People who declined it. */
  declined: string[];
}

/** How to reach a voice channel's room. The token only lets this device in: media keys come from MLS. */
export interface VoiceAccess {
  url: string;
  token: string;
  identity: string;
  /** An admin has muted this person, or in a voice channel their role may not speak there, so the microphone won't be let through. */
  serverMuted: boolean;
}

/** Being let share a screen, which holds a place until it's given back. */
export interface ScreenAccess {
  /** The computer's sound may go with it. */
  sound: boolean;
}

export interface Emote {
  id: string;
  name: string;
  animated: boolean;
  zero_width: boolean;
  width: number;
  height: number;
  owner: string;
}

export interface EmoteSet {
  set_id: string;
  set_name: string;
  emotes: Emote[];
}

export interface Preferences {
  pinned: string[];
  hidden: string[];
  /** Chats muted until they're unmuted, by conversation key. */
  muted: string[];
  /** Chats muted for a while: conversation key -> when it ends (ms). */
  mutedUntil?: Record<string, number>;
  /** Chats marked as unread by hand, by conversation key. */
  markedUnread?: string[];
  /** Chats that notify only about messages that mention you or reply to you, by conversation key. */
  mentionsOnly?: string[];
  /** People whose messages are kept out of sight, unread counts and notifications, by user ID. Nobody else learns of it. */
  blocked?: string[];
  /** People this account has reported to the server's admins, by user ID, so that each is reported once. */
  reported?: string[];
  sendReadReceipts: boolean;
}

/** Whether a chat is muted now. */
export function isMuted(prefs: Partial<Pick<Preferences, "muted" | "mutedUntil">>, key: string, now = Date.now()): boolean {
  return (prefs.muted ?? []).includes(key) || (prefs.mutedUntil?.[key] ?? 0) > now;
}

/** Whether a chat notifies only about messages that mention you or reply to you: it's muted, or set to mentions only. */
export function onlyMentionsNotify(prefs: Partial<Pick<Preferences, "muted" | "mutedUntil" | "mentionsOnly">>, key: string, now = Date.now()): boolean {
  return isMuted(prefs, key, now) || (prefs.mentionsOnly ?? []).includes(key);
}

/** What someone can be reported to a server's admins for. */
export type ReportReason = "spam" | "harassment" | "inappropriate" | "other";

export const REPORT_REASONS: readonly ReportReason[] = ["spam", "harassment", "inappropriate", "other"];

/**
 * Someone reported to a server's admins, as the admins see it: how often, what for
 * and when last. Never what was said, which the server can't read, nor who reported them.
 */
export interface ReportView {
  userId: string;
  count: number;
  reasons: ReportReason[];
  lastAt: number;
}

/** Someone banned from a server, as its admins see it: when, and by which admin. */
export interface BanView {
  userId: string;
  bannedAt: number;
  /** The admin's user ID, or empty when the server doesn't know it. */
  bannedBy: string;
}

export interface DeviceView {
  id: string;
  createdAt: number;
  lastSeenAt: number;
  isCurrent: boolean;
  name: string;
}

/**
 * What a server says it keeps about the account (`exportServerData`): its answer, to save
 * as it came, and the same in plain words, section by section, to show.
 */
export interface ServerDataExport {
  /** The server's answer, laid out to read, which saving writes. */
  json: string;
  /** A name to save it under. */
  fileName: string;
  sections: ServerDataSection[];
}

export interface ServerDataSection {
  id: string;
  title: string;
  /** What this part is, in plain words. */
  about: string;
  rows: ServerDataRow[];
}

/**
 * What the server can do with one thing: `readable` it reads, `encrypted` it holds and
 * can't open, `public` is a public key or a signature, there for anyone to check,
 * `withheld` it keeps and the export gives only the size of, and `none` it doesn't keep.
 */
export type ServerDataKind = "readable" | "encrypted" | "public" | "withheld" | "none";

export interface ServerDataRow {
  label: string;
  value: string;
  kind: ServerDataKind;
  /** More about it, for a line under it. */
  note?: string;
}

/**
 * A device that signed in to this account after this one did, which this device asks the person
 * about until they say whether it was them (`answerNewDevice`).
 */
export interface NewDevice {
  id: string;
  name: string;
  /** When it signed in, as the server says. */
  createdAt: number;
  /** Which of the account's secrets it signed in with, as its proof shows, if this device can tell. */
  secret: "password" | "recovery" | null;
}

export interface SearchResult {
  message: MessageView;
  conversationKey: string;
}

/** What a chat's details list on their own, as Telegram does: its photos, files, links and so on. */
export type MediaKind = "photo" | "video" | "file" | "audio" | "voice" | "link";

/** How many of each kind a chat holds. A message with links counts once, however many it has. */
export type MediaCounts = Record<MediaKind, number>;

/**
 * Where linking a Telegram account stands, as the linking screens show it: a QR code to scan,
 * a phone number, its code, a password, or why it stopped. Telegram is a third party, and its
 * chats aren't end-to-end encrypted (docs/TELEGRAM_PLAN.md).
 */
export type TelegramLink =
  | { step: "starting" }
  | { step: "qr"; link: string }
  | { step: "phone" }
  /** `via` is where the code went: "telegram", "sms", "call", "fragment" or "other". */
  | { step: "code"; phone: string; length: number; via: string; canResend: boolean }
  | { step: "email"; pattern: string; length: number }
  | { step: "password"; hint: string }
  /** The number isn't on Telegram, and nobody signs up from Zuna. */
  | { step: "signup" }
  | { step: "ready" }
  | { step: "failed"; reason: string }
  /** Unlinked, here or by a session ended from another device, and whether Telegram was told. */
  | { step: "unlinked"; signedOut: boolean };

/** Where a call on the linked Telegram account stands, as its screen shows it. */
export type TelegramCallState = "calling" | "ringing" | "connecting" | "on" | "over";

/** Why a call on the linked Telegram account ended. */
export type TelegramCallEnd =
  /** Declined by the other person, or by this person on any of their devices. */
  | "declined"
  /** Never answered: rung out, or given up on by whoever called. */
  | "missed"
  | "hungUp"
  /** Answered on another of this person's devices. */
  | "elsewhere"
  /** The two lost each other partway through. */
  | "disconnected"
  /** It couldn't connect at all. */
  | "failed"
  /** The other person's app speaks a version or a way of carrying calls Zuna doesn't. */
  | "unsupported"
  /** Telegram gave it no relay Zuna will use. */
  | "noRelay"
  /** It was moved into a group call, which only Telegram's own apps join. */
  | "groupCall"
  /** The device's proxy carries no UDP, which a call needs. */
  | "proxy";

/**
 * A call on the linked Telegram account: one at a time, with one person, by voice or with the
 * camera (docs/TELEGRAM_CALLS_PLAN.md). Its media runs in the interface, which the core tells
 * what to do in `telegram_call_media` events.
 */
export interface TelegramCallView {
  /** TDLib's number for it. */
  id: number;
  /** The private chat's group ID, which is the chat's own. */
  groupId: string;
  userId: string;
  outgoing: boolean;
  video: boolean;
  state: TelegramCallState;
  /** The other person's app is ringing, as Telegram says. */
  received: boolean;
  /** When the two first connected (ms), for how long it's been. */
  connectedAt: number | null;
  /**
   * The four emoji the call's key comes to, once the two apps agreed it: if the other person
   * sees the same four, nobody in between can listen.
   */
  emoji: string[];
  /** What the other person's app says of itself. */
  remote: { muted: boolean; camera: boolean; screen: boolean; lowBattery: boolean };
  ended: TelegramCallEnd | null;
  /** Why it ended, in words, once it has. */
  endedText: string;
  /** Telegram asks how the call was, which is asked once it's over (`rateCall`). */
  rate: boolean;
}

/** A relay for a Telegram call: TURN, at one of Telegram's addresses, which the host checks. */
export interface TelegramCallServer {
  urls: string[];
  username: string;
  password: string;
}

/**
 * What a Telegram call's peer connection is to do, in order. The interface does each, one after
 * the other, and tells the core what comes of them.
 */
export type TelegramCallMedia =
  /** Makes the peer connection, relaying through these servers alone. The caller opens the data channel. */
  | { do: "open"; servers: TelegramCallServer[]; caller: boolean }
  /** Makes an offer with at least this many transceivers taking each kind, and hands it to `callOffer`, then sets what that gives back. */
  | { do: "offer"; receive: { audio: number; video: number } }
  /** Sets the other side's answer to the offer. `tracks` says what each section it sends is, by MID. */
  | { do: "answer"; sdp: string; tracks: Record<string, "audio" | "video"> }
  /** Adds one of the other side's candidates. */
  | { do: "candidate"; candidate: string; mid: string; index: number }
  /** Sends this over the data channel. */
  | { do: "send"; text: string }
  /** The other side's app took none of the codecs this stream goes in: a shared screen goes in H.264 alone. */
  | { do: "refused"; stream: "screen" }
  /** Closes everything of the call's. */
  | { do: "close" };

/** The server ID a linked Telegram account goes by, everywhere a server's does. */
export const TELEGRAM_ID = "telegram";

/** What a rail icon is: a server, the Telegram account linked on this device, or a backup opened to read. */
export type ServerKind = "server" | "telegram" | "archive";

/** What every archive's ID begins with, so that it's never taken for a server's (`rpc.ts`). */
export const ARCHIVE_PREFIX = "archive-";

/** What an opened backup says of itself, for its entry in the sidebar and its banner. */
export interface ArchiveInfo {
  /** When the backup was made (ms). */
  createdAt: number;
  /** Whether files' chunks are in it. */
  files: boolean;
  /** The device that made it hadn't read every conversation to its end, or couldn't reach the server. */
  incomplete: boolean;
  /** Files that were to be in it but aren't. */
  filesMissing: number;
  /** The server's picture as a data URL, or null. */
  icon: string | null;
}

export interface ServerEntry {
  kind: ServerKind;
  id: string;
  url: string;
  /** What to enter to sign in on another device: the url, with the pin of a server that makes its own certificate. */
  address: string;
  name: string;
  hasIcon: boolean;
  username: string;
  userId: string;
  role: Role;
  /** The server ended this device's session, and why. What's on this device stays until you decide. */
  signedOut: string | null;
  /** Set for an opened backup, and only for one. */
  archive?: ArchiveInfo;
}

export type ConnectionState = "connecting" | "syncing" | "online" | "offline";

export interface SafetyCheck {
  emoji: { emoji: string; name: string }[];
  trust: TrustState;
  /** What those emoji cover, to hand back to `markVerified` if they match. */
  covers: string;
}

export interface Progress {
  loaded: number;
  total: number;
}

/** Everything the core pushes to the UI. */
export type CoreEvent =
  | { type: "connection"; serverId: string; state: ConnectionState }
  | { type: "conversations"; serverId: string }
  /** The channels changed. */
  | { type: "channels"; serverId: string }
  /** Someone's device came, went or changed in a voice channel. */
  | { type: "voice"; serverId: string; channelId: string; userId: string; deviceId: string; member: VoiceMember | null }
  /** Who's in the voice channel this device is in changed, so its media key did too. */
  | { type: "voice_key"; serverId: string; channelId: string }
  /** This device has been taken out of a voice channel. */
  | { type: "voice_ended"; serverId: string; channelId: string; reason: string }
  /** This device's screen share has been stopped: "stopped" by an admin, or by a change to the "rules". */
  | { type: "screen_ended"; serverId: string; channelId: string; reason: string }
  /** A call in a conversation started, changed whom it's ringing, or ended (null). */
  | { type: "call"; serverId: string; groupId: string; call: CallView | null }
  /** The calls going on were caught up on, so ask again for them and who's in them. */
  | { type: "calls"; serverId: string }
  | {
      type: "message";
      serverId: string;
      message: MessageView;
      isNew: boolean;
      /**
       * The message this one takes the place of, where it was: one sent to the linked Telegram
       * account, under the number Telegram gave it. Never set for a server's.
       */
      replaces?: string;
    }
  | { type: "message_removed"; serverId: string; groupId: string; id: string }
  | { type: "message_moved"; serverId: string; fromGroupId: string; message: MessageView }
  | { type: "users"; serverId: string }
  | { type: "presence"; serverId: string; userId: string; online: boolean; lastSeenAt: number | null }
  | { type: "typing"; serverId: string; groupId: string; userId: string }
  /** Whether the person is using another of their devices, where notifications go instead. */
  | { type: "activity"; serverId: string; elsewhere: boolean }
  | { type: "read"; serverId: string; groupId: string; userId: string; seq: number }
  | { type: "settings"; serverId: string; info: ServerInfo }
  /** Where the server's disk stands, for its admins: null for anyone else, or before it's known. */
  | { type: "storage"; serverId: string; storage: StorageStatus | null }
  /** The server's roles changed, or what they may do, so ask again for them. */
  | { type: "roles"; serverId: string }
  | { type: "emotes"; serverId: string }
  /** The soundboard changed. */
  | { type: "sounds"; serverId: string }
  /** Someone else in the voice channel or call this device is in played a sound. */
  | { type: "sound"; serverId: string; channelId: string; userId: string; soundId: string }
  /** What the voice channel or call this device is in watches together changed, or it stopped: null. */
  | { type: "watch"; serverId: string; channelId: string; watch: WatchView | null }
  | { type: "preferences"; serverId: string }
  | { type: "signed_out"; serverId: string; reason: string }
  /** A session that seemed to be over is working after all. */
  | { type: "signed_in"; serverId: string }
  | { type: "security"; serverId: string; userId: string; message: string }
  /** Every device the person is asked about now on this server, whenever that changes. */
  | { type: "new_devices"; serverId: string; devices: NewDevice[] }
  /** For a bot: someone pressed a button under one of its messages. `id` is the press's own, which is new each time. */
  | { type: "button"; serverId: string; groupId: string; messageId: string; userId: string; data: string; id: string }
  /**
   * A new message to tell the person about. `inUse` is whether the server took this device to
   * be in use when the message came, which is when it pushes a phone nothing: the phone shows
   * it itself then, and leaves it to the push otherwise.
   */
  | { type: "notify"; serverId: string; title: string; body: string; conversationKey: string; groupId: string; messageId: string; inUse: boolean }
  /** Where linking the Telegram account stands changed. */
  | { type: "telegram"; serverId: string; link: TelegramLink }
  /** The linked Telegram account's call changed, or there's none any more (null). One that ended comes once more, as over, first. */
  | { type: "telegram_call"; serverId: string; call: TelegramCallView | null }
  /** How far a backup being made or opened is (`exportBackup`, `openBackup`), by the job the app named. */
  | { type: "backup_progress"; serverId: string; job: string; stage: "catching_up" | "messages" | "files" | "reading"; done: number; total: number }
  /** What the Telegram call's peer connection is to do next. */
  | { type: "telegram_call_media"; serverId: string; callId: number; media: TelegramCallMedia };
