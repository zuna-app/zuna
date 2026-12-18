// ServerSession, in part (see base.ts): roles, and what everyone may do by them.

import { CHANNEL_PERMISSIONS, effective, EVERYONE_IN_A_CHAT, GROUP_ADMIN, GROUP_MAY_NEEDED, groupMemberMay, inConversation, manages, parseOverride, parseRulesEntry, SERVER_PERMISSIONS } from "../permissions";
import type { ApiMessage } from "../api";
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
    if (group.kind !== "group") return [...EVERYONE_IN_A_CHAT];
    if (this.isGroupAdmin(group, this.account.userId)) return [...GROUP_ADMIN];
    // A bot brings nobody into a chat: it writes to nobody first.
    return groupMemberMay(this.memberMayOf(group)).filter((permission) => !(this.account.bot && permission === "group.add"));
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
   * So does everyone, until this device has the roles and what the channel says of them, as one
   * just signed in doesn't: knowing none of it isn't knowing that only the owner and admins see it,
   * and taking everyone else out of the channel's tree would only have them come straight back.
   */
  protected sees(userId: string, channelId: string): boolean {
    const user = this.users.get(userId);
    if (!user || user.bot || !this.rolesRead || !this.channels.has(channelId)) return true;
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

  // --- The rules log ---
  //
  // What's sealed names nobody to the server, so the apps hold everyone to their roles for it, by the
  // rules of its own time, which the server keeps a log of (docs/PERMISSIONS.md, "The rules, as
  // they were"). Each thing is judged once, as it's taken in, by its time on the server's clock.

  /** Reads the rules log on from where it was, a page at a time, one read at a time. */
  protected syncRules(): Promise<void> {
    this.rulesSync ??= this.readRules().finally(() => {
      this.rulesSync = null;
    });
    return this.rulesSync;
  }

  private async readRules(): Promise<void> {
    let added = false;
    for (let pages = 0; pages < RULES_PAGES; pages++) {
      const from = this.rules.head;
      const answer = await this.api.rules(from);
      const entries = Array.isArray(answer.entries) ? answer.entries : [];
      added = this.keepRules(entries) || added;
      this.rules.head = Math.max(from, Number.isSafeInteger(answer.head) ? answer.head : from);
      this.setKv("rules_head", this.rules.head);
      if (this.rules.head <= from || entries.length < RULES_PAGE) break;
    }
    if (added) this.retryRuled();
  }

  /** Keeps what the server says of the log, each entry once, and says whether any was new. */
  protected keepRules(raw: unknown[]): boolean {
    const entries = raw.flatMap((value) => parseRulesEntry(value) ?? []);
    if (entries.length === 0) return false;
    this.db.transaction(() => {
      for (const entry of entries) this.db.run("INSERT OR IGNORE INTO rules_log(seq, data) VALUES(?, ?)", [entry.seq, this.sealJson("rules", String(entry.seq), entry)]);
    });
    this.rules.add(entries);
    return true;
  }

  /** How far the server said the log had come, by an answer that carried messages or its socket. */
  protected get rulesWanted(): number {
    return Math.max(this.api.rulesSaid, this.rulesHeard);
  }

  /** Whether the log here is behind what the server said, so that what comes now waits for it. */
  protected rulesBehind(): boolean {
    return this.rulesWanted > this.rules.head;
  }

  /** What an answer that carries messages says, once the log is read as far as it said it had come. */
  protected async withRules<T>(answer: Promise<T>): Promise<T> {
    const value = await answer;
    await this.rulesCaughtUp();
    return value;
  }

  /** Reads the log as far as the server said it had come, before what came with that is judged. */
  protected async rulesCaughtUp(): Promise<void> {
    for (let tries = 0; this.rulesBehind() && tries < 3; tries++) {
      try {
        await this.syncRules();
      } catch (error) {
        console.warn("[zuna] reading the rules log", error);
        return;
      }
    }
  }

  /**
   * All a channel's part of the log, once this device comes to see it: what the server said of it
   * before was for those who saw it then, so a newcomer asks for its whole history.
   */
  protected async readChannelRules(channelId: string): Promise<void> {
    const { entries } = await this.api.channelRules(channelId);
    if (Array.isArray(entries) && this.keepRules(entries)) this.retryRuled();
  }

  /**
   * Whether someone could do something in a conversation at a time, by the server's clock: in a
   * channel, as the rules log said of them then, in a group, as its roster said in the epoch it was
   * sealed in, and anywhere else, yes. Before this device holds any of the log, it goes by what
   * their role may now.
   */
  protected couldAt(group: CachedGroup | undefined, userId: string, permission: Permission, time: number, epoch?: number | null): boolean {
    if (group?.kind === "group") return epoch === undefined || epoch === null || this.groupCouldAt(group.id, userId, permission, epoch);
    if (group?.kind !== "channel") return true;
    if (this.rules.empty) return this.mayIn(userId, group.id).has(permission);
    const bot = userId === this.account.userId ? !!this.account.bot : !!this.users.get(userId)?.bot;
    return this.rules.allowed(userId, bot, permission, group.id, time);
  }

  /**
   * Whether someone could do something in a group in an epoch: its admins then could do anything, and
   * its members what its roster let them. Of an epoch this device wasn't there for, nobody is judged.
   */
  protected groupCouldAt(groupId: string, userId: string, permission: Permission, epoch: number): boolean {
    const need = GROUP_MAY_NEEDED[permission as keyof typeof GROUP_MAY_NEEDED];
    if (!need) return true;
    const roster = this.rosterAt(groupId, epoch);
    return !roster || roster.admins.includes(userId) || roster.may.includes(need);
  }

  /**
   * What's held back by the rules (`withhold`), tried again now the log holds more: it was judged by
   * the rules of its time, which the log said less of than it does now.
   */
  protected retryRuled(): void {
    const rows = this.db.all<{ group_id: string; id: string; data: Uint8Array }>("SELECT group_id, id, data FROM withheld WHERE held = 2");
    if (rows.length === 0) return;
    this.db.transaction(() => {
      for (const row of rows) {
        let withheld: { message: ApiMessage };
        try {
          withheld = this.openJson<{ message: ApiMessage }>("withheld", `${row.group_id}/${row.id}`, row.data);
        } catch {
          this.db.run("DELETE FROM withheld WHERE group_id = ? AND id = ?", [row.group_id, row.id]);
          continue;
        }
        this.db.run("DELETE FROM withheld WHERE group_id = ? AND id = ?", [row.group_id, row.id]);
        this.ingest(withheld.message, false);
      }
    });
    this.emitConversations();
  }
}

/** How much of the log a page of it holds, as the server sends it, and the most pages one read takes. */
const RULES_PAGE = 1000;
const RULES_PAGES = 1000;
