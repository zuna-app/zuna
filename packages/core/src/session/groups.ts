import { t } from "../i18n";
// ServerSession, in part (see base.ts): epoch keys, key packages, and what this device keeps of each group.

import * as wasm from "@zuna/crypto";
import { ApiError, decode, type ApiGroup } from "../api";
import {
  CONTENT_LABEL,
  SEND_LABEL,
  checkEnvelope,
  openSignal,
  readSigned,
  readSignedGroupDetails,
  sealSignal,
  signGroupDetails,
  type DeviceCertificate,
  type Signer,
  subkey,
} from "../crypto";
import { equalBytes, fromBase64, toBase64, u64Bytes, utf8 } from "../encoding";
import { DEFAULT_GROUP_MAY, foundingSigner, readFounding, heldRoster, readmitsNobody, readRoster, rosterHash, rosterJump, rosterStep, sealRoster, type HeldRoster, type Founding, type Roster, type RosterContext, type SignedRoster } from "../roster";
import { sealedRows } from "../sendable";
import { parseGroupDetails, parseReadState } from "../validate";
import type { GroupMay } from "../types";
import {
  CLAIM_ATTEMPTS,
  CLAIM_WAIT_MS,
  KEY_PACKAGE_TARGET,
  KEY_PACKAGE_LOW,
  LAST_RESORT_MAX_AGE_MS,
  REMOVED_KEPT_MS,
  KEY_NOT_UPLOADED,
  KEY_UPLOADED,
  KEY_UNPROVEN,
  KEY_VOIDED,
  KIND_WARNING,
  type GroupMeta,
  type CachedGroup,
} from "./shared";
import { SessionRotation } from "./rotation";

const kindName = (kind: "group" | "dm" | "channel") => (kind === "group" ? t("security.aGroup") : kind === "dm" ? t("security.aDirectMessage") : t("security.aChannel"));

/**
 * Why a group's roster can't be taken yet: this account's keys for the group say its manifest
 * names who's in it, and the manifest this device has doesn't. Nothing is wrong, nobody is
 * warned, and it's asked again once the manifest does (`applyManifest`).
 */
export const ROSTER_UNSAID = "none of this account's devices has said who's in it yet";

/**
 * Why a Welcome's roster can't be taken: it's older than the one this account's manifest names,
 * as when another of its devices saw the group change while this one was away. Nothing is wrong
 * and nobody is warned: the join that follows takes the group as it is now, and is checked again.
 */
export const ROSTER_BEHIND = "it's older than the one this account holds";

/** Why a roster can't be taken, in the person's language, for a warning. */
export const reasonText = (refusal: string): string =>
  refusal === ROSTER_UNSAID ? t("security.rosterUnsaid") : refusal === ROSTER_BEHIND ? t("security.rosterOlder") : refusal;

export abstract class SessionGroups extends SessionRotation {
  // --- Epoch keys ---

  protected epochCacheKey(groupId: string, epoch: number): string {
    return `${groupId}:${epoch}`;
  }

  /**
   * Stores an epoch's key. What MLS itself gives is always right. A key from this
   * account's vault or from a grant only fills a gap, and a granted one isn't
   * passed on to the vault until it has opened a properly signed message. The
   * account's own copy takes the place of a granted key nothing has proved yet, and
   * every granted one is kept, with whose device signed it, until one proves itself
   * (`keyThatOpens`), so that a wrong one never stands in the way of a right one.
   */
  protected saveEpochKey(groupId: string, epoch: number, key: Uint8Array, source: "mls" | "vault" | "grant", signer?: string): void {
    const sealed = this.sealLocal("epoch", `${groupId}:${epoch}`, key);
    if (source === "mls") {
      this.epochKeys.set(this.epochCacheKey(groupId, epoch), key);
      this.db.run(`INSERT OR REPLACE INTO epoch_keys(group_id, epoch, key, uploaded, created_at) VALUES(?, ?, ?, ?, ?)`, [groupId, epoch, sealed, KEY_NOT_UPLOADED, Date.now()]);
      return;
    }
    // A key from an undone epoch of the same number, or one a grant gave that nothing proved,
    // is no reason to turn the account's own copy away.
    if (source === "vault" && this.db.get("SELECT 1 FROM epoch_keys WHERE group_id = ? AND epoch = ? AND uploaded IN (?, ?)", [groupId, epoch, KEY_VOIDED, KEY_UNPROVEN])) {
      this.db.run("DELETE FROM epoch_keys WHERE group_id = ? AND epoch = ?", [groupId, epoch]);
      this.epochKeys.delete(this.epochCacheKey(groupId, epoch));
    }
    if (source === "grant" && signer) {
      this.db.run("INSERT OR REPLACE INTO granted_keys(group_id, epoch, signer, key) VALUES(?, ?, ?, ?)", [groupId, epoch, signer, this.sealLocal("granted", `${groupId}:${epoch}:${signer}`, key)]);
    }
    this.db.run(`INSERT OR IGNORE INTO epoch_keys(group_id, epoch, key, uploaded, created_at) VALUES(?, ?, ?, ?, ?)`, [
      groupId,
      epoch,
      sealed,
      source === "vault" ? KEY_UPLOADED : KEY_UNPROVEN,
      Date.now(),
    ]);
  }

  /**
   * Another key handed on for an epoch whose held one, which nothing has proved, doesn't open
   * `opens`: one that does is put in its place and returned. Only for a granted key: the
   * account's own and what MLS gives are right.
   */
  protected keyThatOpens(groupId: string, epoch: number, opens: (key: Uint8Array) => boolean): Uint8Array | null {
    const held = this.epochKey(groupId, epoch);
    if (!held || !this.db.get("SELECT 1 FROM epoch_keys WHERE group_id = ? AND epoch = ? AND uploaded = ?", [groupId, epoch, KEY_UNPROVEN])) return null;
    const rows = this.db.all<{ signer: string; key: Uint8Array }>("SELECT signer, key FROM granted_keys WHERE group_id = ? AND epoch = ?", [groupId, epoch]);
    for (const row of rows) {
      const key = this.openLocal("granted", `${groupId}:${epoch}:${row.signer}`, row.key);
      if (equalBytes(key, held) || !opens(key)) continue;
      this.db.run("UPDATE epoch_keys SET key = ? WHERE group_id = ? AND epoch = ? AND uploaded = ?", [this.sealLocal("epoch", `${groupId}:${epoch}`, key), groupId, epoch, KEY_UNPROVEN]);
      this.epochKeys.set(this.epochCacheKey(groupId, epoch), key);
      return key;
    }
    return null;
  }

  /**
   * A granted key opened a properly signed message, so it's real enough to keep for other devices.
   * Whoever's device handed on another key for the same epoch handed on a wrong one, and the person
   * is told whose. A newcomer to a channel whose history now opens stops waiting for it.
   */
  protected keyProvedItself(groupId: string, epoch: number): void {
    const ref = this.epochCacheKey(groupId, epoch);
    if (this.provenEpochs.has(ref)) return;
    this.provenEpochs.add(ref);
    if (!this.db.get("SELECT 1 FROM epoch_keys WHERE group_id = ? AND epoch = ? AND uploaded = ?", [groupId, epoch, KEY_UNPROVEN])) return;
    this.db.run("UPDATE epoch_keys SET uploaded = ? WHERE group_id = ? AND epoch = ? AND uploaded = ?", [KEY_NOT_UPLOADED, groupId, epoch, KEY_UNPROVEN]);
    const proven = this.epochKey(groupId, epoch);
    const rows = this.db.all<{ signer: string; key: Uint8Array }>("SELECT signer, key FROM granted_keys WHERE group_id = ? AND epoch = ?", [groupId, epoch]);
    this.db.run("DELETE FROM granted_keys WHERE group_id = ? AND epoch = ?", [groupId, epoch]);
    for (const row of rows) {
      const key = this.openLocal("granted", `${groupId}:${epoch}:${row.signer}`, row.key);
      if (proven && equalBytes(key, proven)) continue;
      const [userId] = row.signer.split("/");
      const name = this.users.get(userId ?? "")?.profile.displayName;
      this.warnOnce(`wrong-grant/${groupId}/${row.signer}`, name ? t("security.wrongGrant", { name }) : t("security.someoneWrongGrant"), userId ?? "");
    }
    this.historyArrived(groupId, epoch);
  }

  protected joinedEpoch(groupId: string): number | null {
    const row = this.db.get<{ epoch: Uint8Array }>("SELECT epoch FROM joined_epochs WHERE group_id = ?", [groupId]);
    // Joined at the very start, as far as anything that doesn't open says, so every message is checked.
    const sealed = sealedRows.joined;
    return row ? this.openValue(sealed.name, sealed.row(groupId), row.epoch, sealed.careful) : null;
  }

  protected setJoinedEpoch(groupId: string, epoch: number): void {
    this.db.run("INSERT OR REPLACE INTO joined_epochs(group_id, epoch) VALUES(?, ?)", [groupId, this.sealJson("joined", groupId, epoch)]);
  }

  protected epochKey(groupId: string, epoch: number): Uint8Array | null {
    const cacheKey = this.epochCacheKey(groupId, epoch);
    const cached = this.epochKeys.get(cacheKey);
    if (cached) return cached;
    const row = this.db.get<{ key: Uint8Array }>("SELECT key FROM epoch_keys WHERE group_id = ? AND epoch = ?", [groupId, epoch]);
    if (!row) return null;
    const key = this.openLocal("epoch", `${groupId}:${epoch}`, row.key);
    this.epochKeys.set(cacheKey, key);
    return key;
  }

  /**
   * Makes sure the key held for the current epoch is the one MLS gives. Nothing
   * is ever encrypted under a key from anywhere else, so a key someone planted
   * in advance is found out as soon as its epoch arrives, instead of being used.
   */
  protected rememberCurrentEpochKey(groupId: string): number {
    const groupBytes = utf8(groupId);
    const epoch = this.mls.epoch(groupBytes);
    // An epoch an external join may yet lose has no key to keep: one kept here would stand in the way of the
    // real one, for that epoch's messages and anything sealed under it, and nothing is sealed under it meanwhile.
    // Nor has a Welcome whose roster isn't taken on yet (`welcomesUnchecked`), which nothing is sealed under either.
    if (this.confirmedEpochs.get(groupId) === epoch || this.externalJoins.has(groupId) || this.welcomesUnchecked.has(groupId)) return epoch;
    this.noteArrivals(groupId);
    const real = this.mls.exportSecret(groupBytes, CONTENT_LABEL, u64Bytes(epoch), 32);
    const stored = this.epochKey(groupId, epoch);
    if (!stored || !equalBytes(stored, real)) {
      const voided = !!this.db.get("SELECT 1 FROM epoch_keys WHERE group_id = ? AND epoch = ? AND uploaded = ?", [groupId, epoch, KEY_VOIDED]);
      this.saveEpochKey(groupId, epoch, real, "mls");
      if (stored && !voided) {
        this.emit({
          type: "security",
          serverId: this.serverId,
          userId: "",
          message: t("security.plantedKey"),
        });
      }
    }
    this.confirmedEpochs.set(groupId, epoch);
    this.noteRosterAt(groupId, epoch);
    return epoch;
  }

  /**
   * The current epoch's send key, which sealed requests are signed with, as every member of
   * the epoch can make it. It comes straight from the MLS exporter, as a call's key does, and
   * is never stored or handed on, so holding old content keys gives no way to write.
   */
  protected sendKey(groupId: string): { epoch: number; secret: Uint8Array; public: Uint8Array } {
    const groupBytes = utf8(groupId);
    const epoch = this.mls.epoch(groupBytes);
    const secret = this.mls.exportSecret(groupBytes, SEND_LABEL, u64Bytes(epoch), 32);
    return { epoch, secret, public: wasm.signingPublic(secret) };
  }

  protected allEpochKeys(groupId: string): Record<number, string> {
    const rows = this.db.all<{ epoch: number; key: Uint8Array }>("SELECT epoch, key FROM epoch_keys WHERE group_id = ?", [groupId]);
    return Object.fromEntries(rows.map((row) => [row.epoch, toBase64(this.openLocal("epoch", `${groupId}:${row.epoch}`, row.key))]));
  }

  // --- Key packages ---

  protected async topUpKeyPackages(): Promise<void> {
    const status = await this.api.keyPackageStatus();
    const needOneTime = status.count < KEY_PACKAGE_LOW ? KEY_PACKAGE_TARGET - status.count : 0;
    // A device without one counts as stale too, as the server says 0 for when it was made.
    const lastResortStale = Date.now() - status.last_resort_at > LAST_RESORT_MAX_AGE_MS;
    if (needOneTime === 0 && !lastResortStale) return;
    const packages: Uint8Array[] = [];
    for (let i = 0; i < needOneTime; i++) packages.push(this.mls.generateKeyPackage(false));
    const lastResort = lastResortStale ? this.mls.generateKeyPackage(true) : undefined;
    this.saveMls();
    await this.api.addKeyPackages(packages, lastResort);
  }

  /**
   * The server lets one person take another's key packages only so often, so
   * that nobody can use up someone's one-time packages. Past that, as when
   * adding the same person to many groups at once, it waits for the next one.
   */
  protected async claimWithPatience(userId: string, groupId: string): Promise<{ device_id: string; data: string }[]> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.api.claimKeyPackages(userId, groupId);
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 429 || attempt >= CLAIM_ATTEMPTS) throw error;
        await new Promise((resolve) => setTimeout(resolve, CLAIM_WAIT_MS));
      }
    }
  }

  /**
   * Claims key packages for a user's devices, to bring them into the chat `groupId`,
   * keeping only ones their identity key vouches for.
   */
  protected async claimKeyPackages(userId: string, groupId: string, exceptDevice?: string): Promise<{ deviceId: string; data: Uint8Array }[]> {
    // While what the log says of them can't be read, none of their devices is known to still be theirs.
    if (this.keptBack(userId)) throw new ApiError(0, "unchecked_member", t("errors.couldntCheckMembersYet"));
    const user = await this.ensureUser(userId, true);
    if (!user) return [];
    // A device of theirs counts only by the key they're pinned to, never one the server lists: with none yet, none does.
    const pinned = this.pinnedIdentity(userId);
    if (!pinned) return [];
    // A generation the log names comes first, so that their devices are checked as they are now.
    if (userId !== this.account.userId && this.loggedGeneration(userId) > this.headGeneration(userId)) {
      await this.followChain(userId).catch((error) => console.warn("[zuna] following a chain of keys", error));
    }
    const claimed = await this.claimWithPatience(userId, groupId);
    const valid: { deviceId: string; data: Uint8Array }[] = [];
    for (const item of claimed) {
      if (item.device_id === exceptDevice) continue;
      const data = decode(item.data);
      let credential: Uint8Array;
      try {
        credential = this.mls.keyPackageCredential(data);
      } catch {
        continue;
      }
      // Certificates are public, so one in a package proves nothing unless the
      // package really signs with the key that certificate names.
      const standing = this.certificateStanding(userId, pinned, credential);
      const known = user.devices.get(item.device_id);
      const genuine =
        !!standing?.carried &&
        standing.cert.userId === userId &&
        standing.cert.deviceId === item.device_id &&
        !!known &&
        !known.revoked &&
        equalBytes(this.mls.keyPackageSignatureKey(data), standing.cert.signatureKey);
      if (!genuine) {
        this.emit({
          type: "security",
          serverId: this.serverId,
          userId,
          message: t("security.theServerOfferedADevice", { name: user.profile.displayName }),
        });
        continue;
      }
      valid.push({ deviceId: item.device_id, data });
    }
    return valid;
  }

  // --- Groups: state ---

  protected dmWith(userId: string): CachedGroup | undefined {
    for (const group of this.groups.values()) {
      if (group.kind === "dm" && group.peerId === userId) return group;
    }
    return undefined;
  }

  protected warnOnce(key: string, message: string, userId = ""): void {
    if (this.warnedLeaves.has(key)) return;
    this.warnedLeaves.add(key);
    this.emit({ type: "security", serverId: this.serverId, userId, message });
  }

  /** The two people of a DM, or the one, for saved messages. */
  protected dmPeople(group: CachedGroup): string[] {
    return [...new Set([this.account.userId, group.peerId ?? this.account.userId])];
  }

  /** Whether this device has been part of a group, so that a server saying it never started is wrong. */
  protected startedHere(groupId: string): boolean {
    if (this.joinedEpoch(groupId) !== null) return true;
    if (this.db.get("SELECT 1 FROM epoch_keys WHERE group_id = ? LIMIT 1", [groupId])) return true;
    return this.hasMlsGroup(groupId) && this.mlsEpoch(groupId) > 0;
  }

  /**
   * Starting a group over would mean believing the server about who's in it, with
   * nothing to compare it with, so a group that has already started never does.
   */
  protected refuseRewind(groupId: string): void {
    if (!this.startedHere(groupId)) return;
    this.warnOnce(`rewind/${groupId}`, t("security.theServerClaimedOneOf"));
    throw new Error(t("errors.conversationInvalidResponse"));
  }

  protected refuseDoubtful(groupId: string): void {
    if (this.groups.get(groupId)?.doubtful) throw new Error(t("errors.conversationTooManyPeople"));
  }

  protected applyGroup(api: ApiGroup): CachedGroup {
    const previous = this.groups.get(api.id);
    const selfId = this.account.userId;
    // What a conversation is, and for a DM who it's with, is settled when it's first seen: from
    // what this account's vault kept its keys under, when it holds any, which the server can't
    // write. Only where there's nothing else does the server's word count, and the conversation's
    // own MLS state is held to it as soon as this device joins (rosterRefusal). A DM is between two people.
    const vaulted = this.vaultKind(api.id);
    const known = vaulted && vaulted !== "disputed" ? vaulted : null;
    const kind = previous?.kind ?? known?.kind ?? api.kind;
    if (kind !== api.kind) this.warnOnce(`kind/${api.id}`, t(KIND_WARNING));
    const others = [...new Set(api.members.map((member) => member.user_id))].filter((id) => id !== selfId);
    let peerId: string | null = null;
    let doubtful = false;
    if (kind === "dm") {
      if (previous && !previous.doubtful) {
        peerId = previous.peerId;
      } else if (known?.peerId) {
        peerId = known.peerId;
      } else {
        // Someone banned or gone is off the list, but not out of the conversation.
        peerId = others[0] ?? api.dm_users?.find((id) => id !== selfId) ?? previous?.peerId ?? selfId;
        doubtful = others.length > 1;
      }
      if (others.some((id) => id !== peerId)) {
        this.warnOnce(`dm-roster/${api.id}`, t("security.theServerListedSomeoneElse"));
      }
    }
    let listed = api.members.filter((member) => kind !== "dm" || member.user_id === selfId || member.user_id === peerId);
    if (kind === "channel") {
      // Nobody without the community key can be on a channel's roster, and leaving them
      // off it means they're taken out of its tree, whatever the server says.
      const held = listed.filter((member) => this.holdsCommunityKey(api.id, member.user_id, member.proof));
      if (held.length !== listed.length) this.warnOnce(`channel-roster/${api.id}/${listed.length - held.length}`, t("security.theServerListedSomeoneIn"));
      listed = held;
      // A channel is for those whose role sees it, by the server's word, as its roster is. Anyone else there,
      // such as someone whose role just stopped seeing it, is taken out of its tree.
      listed = listed.filter((member) => this.sees(member.user_id, api.id));
    }
    const group: CachedGroup = {
      id: api.id,
      kind,
      peerId,
      epoch: api.epoch,
      seq: api.seq,
      meta: previous?.meta ?? {},
      metaBlob: api.meta,
      metaEpoch: api.meta_epoch,
      metaVersion: previous?.metaVersion ?? 0,
      createdAt: api.created_at,
      members: listed.map((member) => ({ userId: member.user_id, role: member.role, joinedAt: member.joined_at })),
      roster: previous?.roster,
      rosterBefore: previous?.rosterBefore,
      serverAdmins: listed.filter((member) => member.role === "admin").map((member) => member.user_id),
      readStates: Object.fromEntries(listed.map((member) => [member.user_id, member.read_state])),
      readBy: previous?.readBy ?? {},
      ownRead: previous?.ownRead ?? 0,
      readSent: previous?.readSent,
      // The server listing us as a member means we're in it after all.
      removedAt: null,
      pendingRemovals: previous?.pendingRemovals,
      doubtful,
      historyWanted: listed.filter((member) => member.history_wanted).map((member) => member.user_id),
    };
    // Someone who stopped waiting for a channel's history and asks again is answered again.
    for (const asked of this.historyHandedOn) {
      const [groupId, userId] = asked.split("/");
      if (groupId === api.id && !group.historyWanted?.includes(userId!)) this.historyHandedOn.delete(asked);
    }
    this.showRosterRoles(group);
    // Who's listed decides whose leaves are stale, so the tree is checked again before anything's sent.
    const membersOf = (members: CachedGroup["members"]) => members.map((member) => member.userId).sort().join(",");
    if (!previous || membersOf(previous.members) !== membersOf(group.members) || previous.doubtful !== group.doubtful) this.cleanEpochs.delete(api.id);
    this.groups.set(api.id, group);
    this.checkSendKey(api.id, api.epoch, api.send_key);
    this.refreshGroupSecrets(group);
    this.persistGroup(group);
    if (group.historyWanted?.length) this.scheduleHistoryGrants(group.id);
    return group;
  }

  /** This device, as what it signs names it. */
  protected get signer(): Signer {
    return { userId: this.account.userId, deviceId: this.account.deviceId };
  }

  /**
   * A group's admins are whoever its roster names, which MLS holds, and both people in a direct
   * message are its admins. Nobody is a channel's: what someone may do there is their role's.
   */
  protected isGroupAdmin(group: CachedGroup, userId: string): boolean {
    if (group.kind === "group") return !!this.rosterOf(group)?.roster.admins.includes(userId);
    return group.kind === "dm" && group.members.find((member) => member.userId === userId)?.role === "admin";
  }

  /** What a group's members who aren't admins may do now, as its roster says, or what a roster that doesn't say means. */
  protected memberMayOf(group: CachedGroup): GroupMay[] {
    return this.rosterOf(group)?.roster.may ?? [...DEFAULT_GROUP_MAY];
  }

  /**
   * Keeps what a group's roster said in an epoch this device took on: what was sent in it is judged
   * by that, never by today's (`rosterAt`). The roster only changes by a commit, so an epoch has one.
   */
  protected noteRosterAt(groupId: string, epoch: number): void {
    if (this.groups.get(groupId)?.kind !== "group") return;
    const bytes = this.rosterIn(groupId);
    const roster = bytes && readRoster(groupId, bytes);
    if (!roster) return;
    const { admins, may } = roster.roster;
    this.db.run("INSERT OR IGNORE INTO group_rosters(group_id, epoch, data) VALUES(?, ?, ?)", [groupId, epoch, this.sealJson("roster", `${groupId}:${epoch}`, { admins, may })]);
  }

  /**
   * Who a group's admins were and what its members could do in an epoch, as its roster said then,
   * or null for one this device wasn't there for, such as one whose keys it was handed, where
   * nobody is judged.
   */
  protected rosterAt(groupId: string, epoch: number): { admins: string[]; may: GroupMay[] } | null {
    const cacheKey = `${groupId}:${epoch}`;
    const cached = this.rostersAt.get(cacheKey);
    if (cached) return cached;
    const row = this.db.get<{ data: Uint8Array }>("SELECT data FROM group_rosters WHERE group_id = ? AND epoch = ?", [groupId, epoch]);
    if (!row) return null;
    const held = this.openJson<{ admins: string[]; may: GroupMay[] }>("roster", `${groupId}:${epoch}`, row.data);
    this.rostersAt.set(cacheKey, held);
    return held;
  }

  protected rosterOf(group: CachedGroup): SignedRoster | null {
    if (!group.roster) return null;
    const cached = this.rosters.get(group.id);
    if (cached?.text === group.roster) return cached.signed;
    const signed = readRoster(group.id, fromBase64(group.roster));
    this.rosters.set(group.id, { text: group.roster, signed });
    return signed;
  }

  /**
   * Whether someone was let into a group: its roster names them. Being on the server's
   * list isn't enough, since the server can put anyone there. Before this device holds
   * a roster nobody is turned away, but it doesn't send anything either (ensureTreeClean).
   */
  protected admitted(group: CachedGroup, userId: string): boolean {
    if (group.kind !== "group") return true;
    const roster = this.rosterOf(group);
    return !roster || roster.roster.members.includes(userId);
  }

  /** In a group, the roles shown are the roster's. */
  protected showRosterRoles(group: CachedGroup): void {
    const roster = group.kind === "group" ? this.rosterOf(group) : null;
    if (!roster) return;
    group.members = group.members.map((member) => ({ ...member, role: roster.roster.admins.includes(member.userId) ? "admin" : "member" }));
  }

  protected rosterIn(groupId: string): Uint8Array | undefined {
    return this.mls.roster(utf8(groupId)) ?? undefined;
  }

  protected setRoster(groupId: string, bytes: Uint8Array): void {
    const group = this.groups.get(groupId);
    if (!group || (group.roster && equalBytes(fromBase64(group.roster), bytes))) return;
    group.rosterBefore = group.roster;
    group.roster = toBase64(bytes);
    this.showRosterRoles(group);
    this.cleanEpochs.delete(groupId);
    this.persistGroup(group);
    // This account's other devices, and any it signs in on later, hold the group to this.
    this.sayRostersSoon();
  }

  protected rosterContext(group: CachedGroup, prev: HeldRoster, next: SignedRoster): RosterContext {
    const listed = new Set(group.members.map((member) => member.userId));
    return { adminPresent: prev.roster.admins.some((id) => listed.has(id)), signerServerAdmin: !!group.serverAdmins?.includes(next.roster.by.userId) };
  }

  /** Who signed a roster or charter, if this device doesn't know their device yet. */
  protected unknownRosterSigner(groupId: string, bytes: Uint8Array | undefined): string | null {
    const founding = bytes && readFounding(groupId, bytes);
    const by = founding ? foundingSigner(founding) : null;
    return by && !this.users.get(by.userId)?.devices.has(by.deviceId) ? by.userId : null;
  }

  /**
   * Why a conversation's MLS context can't become `bytes`, what MLS now holds, or null if it can.
   * A group's has its roster, and a DM's or a channel's its charter (roster.ts), which say what it
   * is: what this device holds it as has to be that, whatever the server calls it. It runs between
   * applying a change and keeping it, so it only uses what's already known. `committer` made the
   * change; without one, it came with a conversation joined, or joined again.
   */
  protected rosterRefusal(groupId: string, bytes: Uint8Array | undefined, committer: DeviceCertificate | null): string | null {
    const group = this.groups.get(groupId);
    if (!group) return null;
    const founding = bytes ? readFounding(groupId, bytes) : null;
    if (founding && founding.kind !== group.kind) return t("security.rosterWrongKind", { kind: kindName(founding.kind), expected: kindName(group.kind) });
    if (group.kind !== "group") return this.charterRefusal(group, bytes, founding);
    const held = this.rosterOf(group);
    if (!bytes) return held ? "it took the group's roster away" : "the group has no roster";
    if (held && equalBytes(bytes, held.bytes)) return null;
    const next = readRoster(groupId, bytes);
    if (!next) return t("security.rosterUnreadable");
    const { userId, deviceId } = next.roster.by;
    const device = this.users.get(userId)?.devices.get(deviceId);
    if (!device || device.revoked || !next.signedBy(device.signatureKey)) return t("security.rosterUnsigned");
    if (committer && (committer.userId !== userId || committer.deviceId !== deviceId)) return t("security.rosterSignedByOther");
    if (!held) return this.firstRosterRefusal(group, next);
    // A change this device took on may have been undone since, as one nobody else could apply. Going back
    // never lets anyone in again, or makes anyone an admin again: whoever holds an older roster with
    // their name in it could otherwise hand it to a device that's joining again.
    if (!committer && group.rosterBefore && equalBytes(bytes, fromBase64(group.rosterBefore)) && readmitsNobody(next.roster, held.roster)) return null;
    const before = heldRoster(held);
    const context = this.rosterContext(group, before, next);
    return committer ? rosterStep(before, next, context) : rosterJump(before, next, context);
  }

  /**
   * Why a device that holds no roster for a group can't take on `next`, as a new device can't for
   * any of its account's groups. What it's held to is the account's own word, from the manifest,
   * which the server can't write: the same roster, or one that follows from it. A group whose keys
   * in the vault say the manifest names who's in it, with nothing in the manifest this device has,
   * waits for that (`ROSTER_UNSAID`). A group that's new to the whole account is taken as it comes,
   * as is one whose keys were all put in the vault before devices said who's in their groups: no
   * device of the account may be left that ever will, as after a recovery, or one may be on an app
   * from before then, and waiting for it left the group without a name, and nothing could be sent.
   */
  protected firstRosterRefusal(group: CachedGroup, next: SignedRoster): string | null {
    const said = this.manifest?.rosters?.[group.id];
    // Out of the group as the account last knew it, so being let in again is as new as the first time.
    if (said && !said.m.includes(this.account.userId)) return null;
    if (said) {
      const held: HeldRoster = { roster: { group: group.id, version: said.v, admins: said.a, members: said.m, may: said.y ?? [...DEFAULT_GROUP_MAY] }, hash: said.h };
      if (next.roster.version < said.v) return ROSTER_BEHIND;
      return rosterJump(held, next, this.rosterContext(group, held, next));
    }
    return this.vaultRostersSaid().has(group.id) ? ROSTER_UNSAID : null;
  }

  /**
   * Why a DM's or a channel's charter can't be `bytes`. It's written once, when the conversation
   * starts, so it never changes from the one this device holds. A DM's names its two people, and
   * one of them signed it. One started before charters has none, and its keys only ever go with
   * what this account's vault kept them under (`vaultKind`).
   */
  protected charterRefusal(group: CachedGroup, bytes: Uint8Array | undefined, founding: Founding | null): string | null {
    const held = group.roster ? fromBase64(group.roster) : null;
    if (held) return bytes && equalBytes(bytes, held) ? null : "what it says it is was changed";
    if (!bytes) return null;
    if (!founding || founding.kind === "group") return t("security.rosterKindUnreadable");
    const { charter } = founding.signed;
    if (group.kind === "dm") {
      const people = this.dmPeople(group);
      if (charter.people.length !== people.length || people.some((id) => !charter.people.includes(id))) return t("security.rosterBetweenOthers");
      if (!charter.people.includes(charter.by.userId)) return t("security.rosterNotStarted");
    }
    // Whoever started it may have signed out of that device since: it was theirs when it signed, as for a message.
    const key = this.deviceKey(charter.by);
    return key && founding.signed.signedBy(key) ? null : "it isn't signed by a device of whoever it names";
  }

  /** The next version of a group's roster, signed by this device. */
  protected nextRoster(groupId: string, change: Pick<Roster, "admins" | "members"> & { may?: GroupMay[] }): Uint8Array {
    const group = this.groups.get(groupId);
    const held = group && this.rosterOf(group);
    if (!held) throw new Error(t("errors.couldntCheckGroupMembers"));
    const by = { userId: this.account.userId, deviceId: this.account.deviceId };
    return sealRoster({ group: groupId, version: held.roster.version + 1, admins: change.admins, members: change.members, may: change.may ?? held.roster.may, prev: rosterHash(held.bytes), by }, this.account.deviceSecret);
  }

  /** Decrypts whatever group metadata and read positions the keys held allow. */
  protected refreshGroupSecrets(group: CachedGroup): void {
    if (group.metaBlob && group.metaEpoch !== null) {
      const verified = this.verifiedMetaBlobs.get(group.id);
      const stillValid =
        !!verified &&
        verified.blob === group.metaBlob &&
        verified.epoch === group.metaEpoch &&
        (group.metaVersion ?? 0) > 0 &&
        this.maySignDetails(group, verified.signerUser, group.meta, verified.epoch) &&
        !(this.users.get(verified.signerUser)?.devices.get(verified.signerDevice)?.revoked ?? true);
      if (!stillValid) {
        const key = this.epochKey(group.id, group.metaEpoch);
        if (key) this.acceptGroupDetails(group, openSignal<unknown>(key, "meta", group.id, fromBase64(group.metaBlob)));
      }
    }
    for (const [userId, state] of Object.entries(group.readStates)) {
      if (!state) continue;
      const cacheKey = `${group.id}/${userId}`;
      if (this.verifiedReadStates.get(cacheKey) === state) continue;
      if (this.applyReadState(group, userId, fromBase64(state))) {
        this.verifiedReadStates.set(cacheKey, state);
      }
    }
  }

  /**
   * Takes on a group's details if an admin's device signed them and they aren't
   * older than what's held. Anyone with an epoch key could write some, and the
   * server could serve old ones. What doesn't hold up, an admin's app replaces.
   */
  protected acceptGroupDetails(group: CachedGroup, opened: unknown): void {
    if (opened === null) return;
    const signed = readSignedGroupDetails(group.id, opened);
    if (!signed) {
      this.resealIfAdmin(group);
      return;
    }
    if (signed.version < (group.metaVersion ?? 0)) return;
    const device = this.users.get(signed.signer.userId)?.devices.get(signed.signer.deviceId);
    if (!device) {
      // Not known yet. Looked up, and read again once that's done.
      void this.ensureUser(signed.signer.userId, true)
        .then((user) => {
          if (user?.devices.has(signed.signer.deviceId) && this.groups.get(group.id) === group) {
            this.refreshGroupSecrets(group);
            this.persistGroup(group);
            this.emitConversations();
          }
        })
        .catch(() => undefined);
      return;
    }
    const details = parseGroupDetails(signed.details);
    // From the device of an admin, or of a member the roster let change them, that's still theirs: a removed
    // one, which whoever has it holds the group's old keys on, signs nothing new, and an admin's app writes them again.
    if (!details || device.revoked || !this.maySignDetails(group, signed.signer.userId, details, group.metaEpoch) || !signed.signedBy(device.signatureKey)) {
      this.resealIfAdmin(group);
      return;
    }
    const timerChanged = (details.disappearAfter ?? 0) !== this.disappearAfter(group);
    group.meta = details;
    group.metaVersion = signed.version;
    if (group.metaBlob && group.metaEpoch !== null) {
      this.verifiedMetaBlobs.set(group.id, {
        blob: group.metaBlob,
        epoch: group.metaEpoch,
        signerUser: signed.signer.userId,
        signerDevice: signed.signer.deviceId,
      });
    }
    if (timerChanged) this.noteTimerChange(group.id, signed.signer.userId, details.disappearAfter ?? 0);
  }

  /**
   * Whether a group's details someone signed stand: an admin's do, and a member's while the roster of
   * the epoch they're sealed in let members change them, if they leave how long messages last and
   * whether history is shared as this device holds them, which stay the admins'. A device that holds
   * no details of the group yet takes a member's whole, as it has nothing to hold them to.
   */
  protected maySignDetails(group: CachedGroup, userId: string, details: GroupMeta, epoch: number | null): boolean {
    if (this.isGroupAdmin(group, userId)) return true;
    if (group.kind !== "group" || !this.rosterOf(group)?.roster.members.includes(userId)) return false;
    const then = epoch === null ? null : this.rosterAt(group.id, epoch);
    if (then?.admins.includes(userId)) return true;
    if (!(then?.may ?? this.memberMayOf(group)).includes("details")) return false;
    if ((group.metaVersion ?? 0) === 0) return true;
    return (details.disappearAfter ?? 0) === (group.meta.disappearAfter ?? 0) && (details.historyVisible ?? false) === (group.meta.historyVisible ?? false);
  }

  protected resealIfAdmin(group: CachedGroup): void {
    if (group.kind === "group" && !group.removedAt && this.isGroupAdmin(group, this.account.userId) && this.hasMlsGroup(group.id)) {
      setTimeout(() => this.resealMeta(group.id), 0);
    }
  }

  /** Seals a group's details for an epoch, signed by this device. Whether history is shared goes with them. */
  protected sealGroupDetails(groupId: string, key: Uint8Array, epoch: number, meta: GroupMeta, version: number): Uint8Array {
    const signer = { userId: this.account.userId, deviceId: this.account.deviceId };
    const group = this.groups.get(groupId);
    const details: GroupMeta = { ...meta, historyVisible: meta.historyVisible ?? (group ? this.sharesHistory(group) : false) };
    return sealSignal(key, "meta", groupId, epoch, signGroupDetails(groupId, details, version, signer, this.account.deviceSecret));
  }

  /**
   * Whether someone added to a group gets its history. That's an admin's signed
   * choice, never the server's word, so without the details an admin signed, it's no.
   */
  protected sharesHistory(group: CachedGroup): boolean {
    return group.meta.historyVisible ?? false;
  }

  /**
   * A member who joined without a Welcome can't open metadata sealed for an
   * older epoch, so an admin seals it again to keep the group's name visible.
   */
  protected resealMeta(groupId: string): void {
    const group = this.groups.get(groupId);
    if (!group || Object.keys(group.meta).length === 0 || group.removedAt) return;
    if (!this.isGroupAdmin(group, this.account.userId) || !this.hasMlsGroup(groupId) || this.resealing.has(groupId)) return;
    // Under the current key, so whoever shouldn't hold it goes first, as before anything else this device encrypts.
    if (this.cleanEpochs.get(groupId) !== this.mlsEpoch(groupId)) {
      void this.withLock(groupId, async () => {
        await this.ensureTreeClean(groupId);
        if (this.cleanEpochs.get(groupId) === this.mlsEpoch(groupId)) this.resealMeta(groupId);
      }).catch((error) => console.warn("[zuna] resealing group details", error));
      return;
    }
    const epoch = this.rememberCurrentEpochKey(groupId);
    const version = Math.max(group.metaVersion ?? 0, 1);
    group.metaVersion = version;
    this.persistGroup(group);
    const sealed = this.sealGroupDetails(groupId, this.epochKey(groupId, epoch)!, epoch, group.meta, version);
    this.resealing.add(groupId);
    void this.api
      .setGroupMeta(groupId, sealed, epoch)
      .catch((error) => console.warn("[zuna] resealing group details", error))
      .finally(() => this.resealing.delete(groupId));
  }

  protected applyReadState(group: CachedGroup, userId: string, sealed: Uint8Array): boolean {
    if (sealed.length < 5) return false;
    let seq: number | null = null;
    const signed = readSigned(sealed);
    if (signed) {
      const key = this.epochKey(group.id, signed.epoch);
      if (!key) return false;
      const checked = checkEnvelope<unknown>(key, "read", group.id, userId, signed.epoch, signed.envelope, (signer) => this.deviceKey(signer));
      seq = checked.state === "signed" && checked.signer.userId === userId ? parseReadState(checked.value) : null;
    } else {
      // Unsigned, it can only be this account's own, sealed to its key so its other
      // devices keep up.
      if (sealed[0] !== 1 || userId !== this.account.userId) return false;
      const body = sealed.subarray(1);
      // A position sealed to this account stays as it was until it's next written, so
      // it may be under an older key. The worst a stolen one can do is mark things read.
      for (const key of [this.account.accountKey, ...Object.values(this.account.core.olderKeys)]) {
        if (seq === null) seq = parseReadState(openSignal<unknown>(subkey(key, "read"), "read", group.id, body));
      }
    }
    if (seq === null) return false;
    if (userId === this.account.userId) {
      group.ownRead = Math.max(group.ownRead, seq);
      // It came from the server, so the server has it.
      if (group.readSent !== undefined) group.readSent = Math.max(group.readSent, seq);
    } else {
      group.readBy[userId] = Math.max(group.readBy[userId] ?? 0, seq);
    }
    return true;
  }

  /**
   * The server says this person is no longer in a conversation. This device stops
   * taking part, but keeps what it has: the server's word is no reason to erase
   * anything, and it may turn out to be wrong. It goes when the person clears it,
   * or after a while.
   */
  protected markRemoved(groupId: string): void {
    const group = this.groups.get(groupId);
    if (!group || group.removedAt) return;
    group.removedAt = Date.now();
    this.persistGroup(group);
    this.forgetMlsState(groupId);
    this.forgetCall(groupId);
    this.emitConversations();
  }

  protected forgetMlsState(groupId: string): void {
    this.welcomesUnchecked.delete(groupId);
    this.db.run("DELETE FROM welcomes_unchecked WHERE group_id = ?", [groupId]);
    this.confirmedEpochs.delete(groupId);
    this.cleanEpochs.delete(groupId);
    this.treeUsersCache.delete(groupId);
    const timer = this.reconcileTimers.get(groupId);
    if (timer) clearTimeout(timer);
    this.reconcileTimers.delete(groupId);
    try {
      this.mls.deleteGroup(utf8(groupId));
      this.saveMls();
    } catch (error) {
      console.warn("[zuna] removing group state", error);
    }
  }

  /** Erases a conversation from this device, because the person asked. */
  protected removeGroupLocally(groupId: string): void {
    this.groups.delete(groupId);
    this.db.transaction(() => {
      this.db.run("DELETE FROM search WHERE rowid IN (SELECT row_id FROM messages WHERE group_id = ?)", [groupId]);
      this.db.run("DELETE FROM media WHERE group_id = ?", [groupId]);
      this.db.run("DELETE FROM messages WHERE group_id = ?", [groupId]);
      this.groupSummaries.delete(groupId);
      this.db.run("DELETE FROM groups WHERE id = ?", [groupId]);
      this.db.run("DELETE FROM epoch_keys WHERE group_id = ?", [groupId]);
      this.db.run("DELETE FROM joined_epochs WHERE group_id = ?", [groupId]);
      this.db.run("DELETE FROM epoch_starts WHERE group_id = ?", [groupId]);
      this.db.run("DELETE FROM device_departures WHERE group_id = ?", [groupId]);
      this.db.run("DELETE FROM device_arrivals WHERE group_id = ?", [groupId]);
      this.db.run("DELETE FROM group_rosters WHERE group_id = ?", [groupId]);
    });
    this.forgetMlsState(groupId);
    this.emitConversations();
  }

  /** Clears a conversation this person was removed from, from this device. */
  forgetConversation(groupId: string): void {
    if (this.groups.get(groupId)?.removedAt) this.removeGroupLocally(groupId);
  }

  protected forgetOldRemovedGroups(): void {
    for (const group of [...this.groups.values()]) {
      if (group.removedAt && Date.now() - group.removedAt > REMOVED_KEPT_MS) this.removeGroupLocally(group.id);
    }
  }

  protected emitConversations(): void {
    this.emit({ type: "conversations", serverId: this.serverId });
  }

  protected hasMlsGroup(groupId: string): boolean {
    return this.mls.hasGroup(utf8(groupId));
  }

  protected mlsEpoch(groupId: string): number {
    return this.mls.epoch(utf8(groupId));
  }
}
