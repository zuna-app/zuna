// ServerSession, in part (see base.ts): roles, and what everyone may do by them.

import { CHANNEL_PERMISSIONS, effective, EVERYONE_IN_A_CHAT, GROUP_ADMIN, inConversation, manages, parseOverride, SERVER_PERMISSIONS } from "../permissions";
import type { ChannelOverride, ChannelPermission, ConversationPermission, Permission, Role, SelfPermission } from "../types";
import type { CachedGroup } from "./shared";
import { SessionChanges } from "./changes";

export abstract class SessionRoles extends SessionChanges {
  // --- Roles ---

  /** Someone's role, as the server says, or Member's for someone it hasn't said of. */
  protected roleOf(userId: string): Role {
    return this.users.get(userId)?.role ?? (userId === this.account.userId ? this.account.role : "member");
  }

  /** What a role holds on the whole server, or Member's for one that isn't there (any more). */
  protected heldBy(role: Role): Permission[] {
    return this.rolePermissions.get(role) ?? this.rolePermissions.get("member") ?? [];
  }

  /** A role's place, 0 the highest. One the server doesn't list is Member's. */
  protected placeOf(role: Role): number {
    const place = this.roleOrder.indexOf(role);
    return place >= 0 ? place : this.roleOrder.indexOf("member");
  }

  /** What a channel says of a role there, if anything. */
  protected overrideFor(channelId: string, role: Role): ChannelOverride | null {
    const said = this.channels.get(channelId)?.api.permissions?.[role];
    return said ? parseOverride(said) : null;
  }

  /** What a channel says of each role, as it's shown. */
  protected overridesOf(channelId: string): Record<Role, ChannelOverride> {
    const out: Record<Role, ChannelOverride> = {};
    for (const role of Object.keys(this.channels.get(channelId)?.api.permissions ?? {})) {
      const override = this.overrideFor(channelId, role);
      if (override) out[role] = override;
    }
    return out;
  }

  /**
   * What someone may do in a channel, or on the whole server without one, as the server says things
   * stand now. A bot has no role: it may do what Member may, and this device knows which channels a
   * bot was given only when it's that bot.
   */
  protected mayIn(userId: string, channelId?: string | null): Set<Permission> {
    const self = userId === this.account.userId;
    const bot = self ? !!this.account.bot : !!this.users.get(userId)?.bot;
    const role = bot ? "member" : this.roleOf(userId);
    const override = channelId ? this.overrideFor(channelId, role) : null;
    return effective(role, this.heldBy(role), override, bot ? { given: self && !!channelId && this.channels.has(channelId) } : undefined);
  }

  /** What this person may do on the server, for the apps, which work out none of it themselves. */
  protected selfMay(): SelfPermission[] {
    const held = this.mayIn(this.account.userId);
    const may: SelfPermission[] = SERVER_PERMISSIONS.filter((name) => held.has(name));
    if (!this.account.bot && manages(this.roleOf(this.account.userId))) may.push("roles.manage");
    return may;
  }

  /** What this person may do in a channel. */
  protected channelMay(channelId: string): ChannelPermission[] {
    const held = this.mayIn(this.account.userId, channelId);
    return CHANNEL_PERMISSIONS.filter((name) => held.has(name));
  }

  /** What this person may do in a conversation, for the apps. */
  protected conversationMay(group: CachedGroup): ConversationPermission[] {
    if (group.removedAt) return [];
    if (group.kind === "channel") return inConversation(this.mayIn(this.account.userId, group.id));
    if (group.kind === "group" && this.isGroupAdmin(group, this.account.userId)) return [...GROUP_ADMIN];
    return [...EVERYONE_IN_A_CHAT];
  }

  /** Whether someone may delete others' messages and drop their reactions there: a group's admins, or whoever's role may in a channel. */
  protected moderates(group: CachedGroup, userId: string): boolean {
    if (group.kind === "group") return this.isGroupAdmin(group, userId);
    return group.kind === "channel" && this.mayIn(userId, group.id).has("messages.moderate");
  }

  /** Whether a channel's slow mode doesn't hold someone back. */
  protected slowExempt(group: CachedGroup, userId: string): boolean {
    return group.kind === "channel" && this.mayIn(userId, group.id).has("slow.exempt");
  }

  /**
   * Whether someone sees a channel by their role, as the server says. Someone this device hasn't
   * been told of yet counts as seeing it: the server's word is what decides, and its roster is it.
   */
  protected sees(userId: string, channelId: string): boolean {
    const user = this.users.get(userId);
    if (!user || user.bot) return true;
    return this.mayIn(userId, channelId).has("channel.view");
  }

  /** Whether this person's role is above someone's, so that what their role may do to people reaches them. Never the owner, themselves, or someone gone. */
  protected outranks(userId: string): boolean {
    if (userId === this.account.userId) return false;
    const user = this.users.get(userId);
    const theirs = user?.bot ? "member" : this.roleOf(userId);
    if (theirs === "owner" || user?.deleted || this.account.bot) return false;
    return this.placeOf(this.roleOf(this.account.userId)) < this.placeOf(theirs);
  }
}
