// Roles and what they may do (docs/PERMISSIONS_PLAN.md). Who holds which role, and what each
// role may do, is the server's word. This is what the core works out from it, with nothing of
// a session in it.

import type { BuiltinRole, ChannelOverride, ChannelPermission, ConversationPermission, GroupMay, Permission, Role, ServerPermission } from "./types";

export const SERVER_PERMISSIONS: readonly ServerPermission[] = [
  "server.manage",
  "channels.manage",
  "sounds.manage",
  "emotes.manage",
  "invites.create",
  "invites.manage",
  "members.ban",
  "reports.view",
  "groups.create",
  "bots.create",
];

export const CHANNEL_PERMISSIONS: readonly ChannelPermission[] = [
  "channel.view",
  "messages.send",
  "messages.files",
  "messages.react",
  "messages.pin",
  "messages.moderate",
  "slow.exempt",
  "voice.join",
  "voice.speak",
  "voice.camera",
  "voice.screen",
  "voice.sounds",
  "voice.watch",
  "voice.moderate",
];

export const PERMISSIONS: readonly Permission[] = [...SERVER_PERMISSIONS, ...CHANNEL_PERMISSIONS];

const KNOWN = new Set<string>(PERMISSIONS);
const IN_CHANNELS = new Set<string>(CHANNEL_PERMISSIONS);

export const BUILTIN_ROLES: readonly BuiltinRole[] = ["owner", "admin", "member"];

/** The most a bot ever holds, whatever Member does: it never moderates, manages, invites, makes groups or bots, or takes part in voice. */
const BOT_MOST = new Set<Permission>(["channel.view", "messages.send", "messages.files", "messages.react", "messages.pin"]);

/** What a bot may always do in a channel it was given, whatever the channel says of Member. */
export const BOT_CHANNEL: readonly ChannelPermission[] = ["channel.view", "messages.send", "messages.files"];

/** What the conversation's own part of what someone may do in a channel is. */
const IN_CONVERSATIONS: readonly ConversationPermission[] = ["messages.send", "messages.files", "messages.react", "messages.pin", "messages.moderate", "slow.exempt"];

/** Whether a role is the owner's or Admin, who may do everything and alone manage roles. */
export function manages(role: Role | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

export function builtinRole(role: Role): BuiltinRole | null {
  return (BUILTIN_ROLES as readonly string[]).includes(role) ? (role as BuiltinRole) : null;
}

/** The permissions a list names, in their order, or null if it names one there isn't. */
export function parsePermissions(value: unknown): Permission[] | null {
  if (!Array.isArray(value) || value.some((name) => typeof name !== "string" || !KNOWN.has(name))) return null;
  const named = new Set<string>(value as string[]);
  return PERMISSIONS.filter((name) => named.has(name));
}

/** What a channel says of a role, or null if it's not what a channel can say. */
export function parseOverride(value: unknown): ChannelOverride | null {
  if (typeof value !== "object" || value === null) return null;
  const { allowed, refused } = value as { allowed?: unknown; refused?: unknown };
  const a = parsePermissions(allowed ?? []);
  const r = parsePermissions(refused ?? []);
  if (!a || !r || [...a, ...r].some((name) => !IN_CHANNELS.has(name)) || a.some((name) => r.includes(name))) return null;
  return { allowed: a as ChannelPermission[], refused: r as ChannelPermission[] };
}

/**
 * What someone with a role may do, where a channel says this of it, if anything. The owner and
 * Admin may do everything. A bot holds no role: it may do what Member may, never more than a bot
 * ever may, and writes with files in a channel it was given whatever the channel says of Member.
 */
export function effective(role: Role, held: readonly Permission[], override?: ChannelOverride | null, bot?: { given: boolean }): Set<Permission> {
  if (!bot && manages(role)) return new Set(PERMISSIONS);
  const may = new Set<Permission>(held);
  if (override) {
    for (const name of override.refused) may.delete(name);
    for (const name of override.allowed) may.add(name);
  }
  if (!bot) return may;
  for (const name of may) if (!BOT_MOST.has(name)) may.delete(name);
  if (bot.given) for (const name of BOT_CHANNEL) may.add(name);
  return may;
}

/** The part of what someone may do in a channel that's about its conversation. */
export function inConversation(may: Set<Permission>): ConversationPermission[] {
  return IN_CONVERSATIONS.filter((name) => may.has(name as Permission));
}

/** What everyone may do in a direct message. */
export const EVERYONE_IN_A_CHAT: readonly ConversationPermission[] = ["messages.send", "messages.files", "messages.react", "messages.pin"];

/** What a group's admins may do there: everything. */
export const GROUP_ADMIN: readonly ConversationPermission[] = [...EVERYONE_IN_A_CHAT, "messages.moderate", "slow.exempt", "group.add", "group.details", "group.manage"];

/** What in a group's roster lets its members do each thing there. What isn't named is the admins' alone, or anyone's. */
export const GROUP_MAY_NEEDED: Readonly<Partial<Record<ConversationPermission, GroupMay>>> = {
  "messages.send": "send",
  "messages.files": "send",
  "messages.react": "send",
  "messages.pin": "pin",
  "group.add": "add",
  "group.details": "details",
};

/** What a group's members who aren't admins may do there, by what its roster lets them. */
export const groupMemberMay = (may: readonly GroupMay[]): ConversationPermission[] =>
  (Object.entries(GROUP_MAY_NEEDED) as [ConversationPermission, GroupMay][]).filter(([, need]) => may.includes(need)).map(([permission]) => permission);

// --- The rules log ---
//
// What's sealed names nobody to the server, so the apps hold everyone to their roles for it, each
// by the rules of its own time: the server keeps a log of every change to who may do what, at its
// time, which an app reads whole and asks (docs/PERMISSIONS_PLAN.md, "The rules, as they were").

/** One entry of the rules log, as the server writes it (server/internal/store/roles.go), each the whole of what it says of its subject. */
export type RulesEntry =
  | { seq: number; at: number; kind: "role"; role: string; permissions: Permission[] }
  | { seq: number; at: number; kind: "role_gone"; role: string }
  | { seq: number; at: number; kind: "user"; user: string; role: string }
  | { seq: number; at: number; kind: "channel"; channel: string; role: string; allowed: ChannelPermission[]; refused: ChannelPermission[] }
  | { seq: number; at: number; kind: "bot"; channel: string; bot: string; given: boolean }
  | { seq: number; at: number; kind: "slow"; channel: string; seconds: number };

const ID_LIKE = /^[A-Za-z0-9_-]{1,64}$/;
const isTime = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** An entry of the rules log, or null if it isn't one, as what the server sends is untrusted. */
export function parseRulesEntry(value: unknown): RulesEntry | null {
  if (typeof value !== "object" || value === null) return null;
  const e = value as Record<string, unknown>;
  const id = (key: string) => typeof e[key] === "string" && ID_LIKE.test(e[key] as string);
  if (!isTime(e.seq) || e.seq === 0 || !isTime(e.at)) return null;
  const base = { seq: e.seq, at: e.at };
  switch (e.kind) {
    case "role": {
      const permissions = parsePermissions(e.permissions);
      return id("role") && permissions ? { ...base, kind: "role", role: e.role as string, permissions } : null;
    }
    case "role_gone":
      return id("role") ? { ...base, kind: "role_gone", role: e.role as string } : null;
    case "user":
      return id("user") && id("role") ? { ...base, kind: "user", user: e.user as string, role: e.role as string } : null;
    case "channel": {
      const override = parseOverride({ allowed: e.allowed, refused: e.refused });
      return id("channel") && id("role") && override ? { ...base, kind: "channel", channel: e.channel as string, role: e.role as string, ...override } : null;
    }
    case "bot":
      return id("channel") && id("bot") && typeof e.given === "boolean" ? { ...base, kind: "bot", channel: e.channel as string, bot: e.bot as string, given: e.given } : null;
    case "slow":
      return id("channel") && isTime(e.seconds) ? { ...base, kind: "slow", channel: e.channel as string, seconds: e.seconds } : null;
  }
  return null;
}

/** What was allowed this long before something still is, so that a message that crossed a change on the wire isn't hidden. */
export const RULES_MARGIN_MS = 2000;

interface Stamped<T> {
  at: number;
  seq: number;
  value: T;
}

/** Puts a change in its place in time, after those it came after. */
function insert<T>(map: Map<string, Stamped<T>[]>, key: string, item: Stamped<T>): void {
  const list = map.get(key) ?? [];
  let i = list.length;
  while (i > 0 && (list[i - 1]!.at > item.at || (list[i - 1]!.at === item.at && list[i - 1]!.seq > item.seq))) i--;
  if (list[i - 1]?.seq === item.seq) return;
  list.splice(i, 0, item);
  map.set(key, list);
}

/** What a list says at a time: its last change at or before it. */
function at<T>(list: Stamped<T>[] | undefined, time: number): T | undefined {
  if (!list) return undefined;
  for (let i = list.length - 1; i >= 0; i--) if (list[i]!.at <= time) return list[i]!.value;
  return undefined;
}

/**
 * The rules log as this device holds it, asked what someone could do at a time: their role then (a bot
 * is a member), everything for the owner and Admin, what a channel said of that role then if anything,
 * or else what the role held then, and for a bot, writing with files in a channel it had been given.
 */
export class RulesLog {
  /** How far it's been read. */
  head = 0;
  private users = new Map<string, Stamped<string>[]>();
  private roles = new Map<string, Stamped<Permission[] | null>[]>();
  private overrides = new Map<string, Stamped<ChannelOverride | null>[]>();
  private bots = new Map<string, Stamped<boolean>[]>();
  private slow = new Map<string, Stamped<number>[]>();
  private seqs = new Set<number>();

  /** Takes entries in, in any order, each once. */
  add(entries: Iterable<RulesEntry>): void {
    for (const e of entries) {
      if (this.seqs.has(e.seq)) continue;
      this.seqs.add(e.seq);
      const stamp = { at: e.at, seq: e.seq };
      switch (e.kind) {
        case "role":
          insert(this.roles, e.role, { ...stamp, value: e.permissions });
          break;
        case "role_gone":
          insert(this.roles, e.role, { ...stamp, value: null });
          break;
        case "user":
          insert(this.users, e.user, { ...stamp, value: e.role });
          break;
        case "channel":
          insert(this.overrides, `${e.channel}/${e.role}`, { ...stamp, value: e.allowed.length || e.refused.length ? { allowed: e.allowed, refused: e.refused } : null });
          break;
        case "bot":
          insert(this.bots, `${e.channel}/${e.bot}`, { ...stamp, value: e.given });
          break;
        case "slow":
          insert(this.slow, e.channel, { ...stamp, value: e.seconds });
          break;
      }
    }
  }

  /** Whether it holds anything at all, before which nobody is judged. */
  get empty(): boolean {
    return this.seqs.size === 0;
  }

  roleAt(userId: string, time: number): Role {
    return at(this.users.get(userId), time) ?? "member";
  }

  /** What someone could do at a time, there or on the whole server. */
  mayAt(userId: string, bot: boolean, channelId: string | null, time: number): Set<Permission> {
    const role = bot ? "member" : this.roleAt(userId, time);
    // A role not there then, or deleted, is Member's, as its people were.
    const held = at(this.roles.get(role), time) ?? null;
    const effectiveRole = held === null && !manages(role) ? "member" : role;
    const perms = effectiveRole === role ? (held ?? []) : (at(this.roles.get("member"), time) ?? []);
    const override = channelId ? (at(this.overrides.get(`${channelId}/${effectiveRole}`), time) ?? null) : null;
    const given = bot && !!channelId && !!at(this.bots.get(`${channelId}/${userId}`), time);
    return effective(effectiveRole, perms, override, bot ? { given } : undefined);
  }

  /**
   * Whether someone was allowed something at a time, or at any moment in the margin before it: what
   * was allowed two seconds before is allowed, so that what crossed a change on the wire isn't hidden.
   */
  allowed(userId: string, bot: boolean, permission: Permission, channelId: string | null, time: number): boolean {
    const from = time - RULES_MARGIN_MS;
    const times = new Set<number>([time, from]);
    const role = this.roleAt(userId, time);
    const lists = [this.users.get(userId), this.roles.get(role), this.roles.get("member"), ...(channelId ? [this.overrides.get(`${channelId}/${role}`), this.overrides.get(`${channelId}/member`), this.bots.get(`${channelId}/${userId}`)] : [])];
    for (const list of lists) for (const change of list ?? []) if (change.at > from && change.at < time) times.add(change.at);
    for (const when of times) if (this.mayAt(userId, bot, channelId, when).has(permission)) return true;
    return false;
  }

  /** A channel's slow mode at a time, in seconds. */
  slowAt(channelId: string, time: number): number {
    return at(this.slow.get(channelId), time) ?? 0;
  }
}
