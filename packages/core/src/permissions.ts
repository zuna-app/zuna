// Roles and what they may do (docs/PERMISSIONS_PLAN.md). Who holds which role, and what each
// role may do, is the server's word. This is what the core works out from it, with nothing of
// a session in it.

import type { BuiltinRole, ChannelOverride, ChannelPermission, ConversationPermission, Permission, Role, ServerPermission } from "./types";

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

/** What everyone may do in a direct message, and every member of a group, but its admins' own. */
export const EVERYONE_IN_A_CHAT: readonly ConversationPermission[] = ["messages.send", "messages.files", "messages.react", "messages.pin"];

/** What a group's admins may do there: everything. */
export const GROUP_ADMIN: readonly ConversationPermission[] = [...EVERYONE_IN_A_CHAT, "messages.moderate", "slow.exempt", "group.add", "group.details", "group.manage"];
