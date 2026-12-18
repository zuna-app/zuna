import { t } from "../i18n";
// ServerSession, in part (see base.ts): what everyone on the server shares: the soundboard, the emotes, and its administration.

import * as wasm from "@zuna/crypto";
import type { ApiBot, ApiMessage, ApiRole, ApiSound, FileShare } from "../api";
import { botProofInput, botSetupLink, inviteLink, ownerKeyHash } from "../account";
import { checkEnvelope, frameSigned, lastingKeyFromSeed, randomId, readSigned, sealEnvelope } from "../crypto";
import { equalBytes, fromBase64, toBase64, toBase64Url } from "../encoding";
import { decodeFrameData } from "../socket";
import type { PinnedHead } from "../transparency";
import { openSoundDetails, sealSoundDetails } from "../soundboard";
import { openRoleDetails, sealRoleDetails } from "../roles";
import { builtinRole, manages, parsePermissions, PERMISSIONS } from "../permissions";
import { prepareSound, readWav } from "../sounds";
import { parseEmoteRef, parsePlay, parseRoleDetails, parseSoundDetails, type RoleDetails } from "../validate";
import type { AvatarRef, BanView, BotAdd, BotView, ChannelOverride, Emote, EmoteRef, EmoteSet, Invite, MessageBody, MessageSignal, Permission, Role, RoleView, SoundView, StorageStatus } from "../types";
import { BOT_SETUPS, PLAY_FRESH_MS, type BotSetups, type CachedRole, type CachedSound } from "./shared";
import { SessionChannels } from "./channels";

export abstract class SessionServer extends SessionChannels {
  // --- Roles: managing them ---

  /**
   * Takes on the roles the server lists, in its order, believing only the names and colours of its
   * own that a device of its owner or an admin signed. The built-in ones keep their places whatever
   * it says: the owner, Admin, the server's own, then Member.
   */
  protected applyRoles(list: ApiRole[], save = true): void {
    const own = list.filter((role) => !builtinRole(role.id));
    this.roleOrder = ["owner", "admin", ...own.map((role) => role.id), "member"];
    this.rolePermissions = new Map(list.map((role) => [role.id, parsePermissions(role.permissions) ?? []]));
    const versions = this.getKv<Record<string, number>>("role_versions") ?? {};
    const taken = this.getKv<Record<string, string>>("role_taken") ?? {};
    const reread = () => this.applyRoles(this.listedRoles());
    const sealed = own.map((role) => ({ ...role, details: role.details ?? "" }));
    const next: Map<string, CachedRole> = this.takeSignedDetails("role", sealed, this.roles, versions, taken, openRoleDetails, parseRoleDetails, reread);
    this.roles = next;
    if (!save) return;
    this.setKv("roles", list);
    this.setKv("role_versions", versions);
    this.setKv("role_taken", taken);
    // What everyone may do, and whose role is above whose, may all have changed with them.
    this.emit({ type: "roles", serverId: this.serverId });
    this.emit({ type: "users", serverId: this.serverId });
    if (this.channelsOn) {
      this.applyChannels([...this.channels.values()].map((channel) => channel.api));
      void this.joinChannels();
    }
    this.emitConversations();
    this.signSharedAgain("role", next.values(), (id) => this.roles.get(id), reread, (id) => this.updateRole(id, {}));
  }

  /** The roles as the server last listed them, in its order. */
  protected listedRoles(): ApiRole[] {
    return this.roleOrder.map((id) => ({ id, details: this.roles.get(id)?.api.details, permissions: this.rolePermissions.get(id) ?? [] }));
  }

  protected async syncRoles(): Promise<void> {
    const roles = await this.api.roles();
    this.rolesRead = true;
    this.applyRoles(roles);
  }

  /** The server's roles in their order, with what each may do. One of its own whose name couldn't be read or checked is shown without it. */
  getRoles(): RoleView[] {
    return this.roleOrder.map((id, position) => {
      const builtin = builtinRole(id);
      const details = this.roles.get(id)?.details ?? null;
      return {
        id,
        builtin,
        name: builtin === "owner" ? t("roles.owner") : builtin === "admin" ? t("roles.admin") : builtin === "member" ? t("roles.member") : (details?.name ?? ""),
        colour: details?.colour ?? 0,
        position,
        permissions: [...this.mayOfRole(id)],
        unreadable: !builtin && !details,
      };
    });
  }

  /** What a role may do on the whole server and as it stands in channels: everything for the owner and Admin. */
  private mayOfRole(role: Role): Permission[] {
    return manages(role) ? [...PERMISSIONS] : (this.rolePermissions.get(role) ?? []);
  }

  /** Makes a role of the server's own, for the owner or an admin. It goes under the server's own, just above Member. */
  async createRole(input: { name: string; colour?: number; permissions: Permission[] }): Promise<string> {
    const details = parseRoleDetails({ name: input.name, colour: input.colour ?? 0 });
    if (!details) throw new Error(t("errors.aRoleNeedsAName"));
    const permissions = parsePermissions(input.permissions);
    if (!permissions) throw new Error(t("errors.thatRoleIsntValid"));
    const id = randomId();
    await this.api.createRole(id, this.sealRole(id, details, 1), permissions);
    await this.syncRoles();
    return id;
  }

  /** Changes a role's name, colour or what it may do, for the owner or an admin. Member has no name or colour of its own, and the owner's and Admin can't be changed. */
  async updateRole(id: Role, changes: { name?: string; colour?: number; permissions?: Permission[] }): Promise<void> {
    if (manages(id)) throw new Error(t("errors.thatRoleCantBeChanged"));
    const { permissions, ...text } = changes;
    const parsed = permissions === undefined ? undefined : parsePermissions(permissions);
    if (parsed === null) throw new Error(t("errors.thatRoleIsntValid"));
    let sealed: Uint8Array | undefined;
    if (id !== "member" && (text.name !== undefined || text.colour !== undefined || permissions === undefined)) {
      const role = this.roles.get(id);
      if (!role) throw new Error(t("errors.thatRoleIsntValid"));
      const details = parseRoleDetails({ ...role.details, ...text });
      if (!details) throw new Error(t("errors.aRoleNeedsAName"));
      sealed = this.sealRole(id, details, role.version + 1);
    }
    await this.api.updateRole(id, { details: sealed, permissions: parsed ?? undefined });
    await this.syncRoles();
  }

  private sealRole(id: Role, details: RoleDetails, version: number): Uint8Array {
    return sealRoleDetails(this.account.core.communityKey, id, details, version, this.signer, this.account.deviceSecret);
  }

  /** Puts the server's own roles in this order, the first highest, for the owner or an admin. */
  async orderRoles(ids: Role[]): Promise<void> {
    await this.api.orderRoles(ids.filter((id) => !builtinRole(id)));
    await this.syncRoles();
  }

  /** Deletes one of the server's own roles, for the owner or an admin. Whoever held it becomes a member. */
  async deleteRole(id: Role): Promise<void> {
    await this.api.deleteRole(id);
    await this.syncRoles();
  }

  /**
   * Says what a channel allows and refuses each role there, beyond the role's own permissions, for
   * the owner or an admin. A role left out is as its own permissions have it there.
   */
  async setChannelPermissions(channelId: string, permissions: Record<Role, ChannelOverride>): Promise<void> {
    await this.api.setChannelPermissions(channelId, permissions);
    if (this.channelsOn) this.applyChannels((await this.api.channels()).channels);
  }

  // --- Soundboard ---

  /** Takes on what the server lists, believing only the details a device that may sign them signed. */
  protected applySounds(list: ApiSound[], save = true): void {
    const versions = this.getKv<Record<string, number>>("sound_versions") ?? {};
    // Before this device kept what it took, it took what it held.
    const taken = this.getKv<Record<string, string>>("sound_taken") ?? Object.fromEntries((this.getKv<ApiSound[]>("sounds") ?? []).map((sound) => [sound.id, sound.details]));
    const reread = () => this.applySounds([...this.sounds.values()].map((sound) => sound.api));
    const next: Map<string, CachedSound> = this.takeSignedDetails("sound", list, this.sounds, versions, taken, openSoundDetails, parseSoundDetails, reread);
    this.sounds = next;
    if (!save) return;
    this.setKv("sounds", list);
    this.setKv("sound_versions", versions);
    this.setKv("sound_taken", taken);
    this.emit({ type: "sounds", serverId: this.serverId });
    this.signSharedAgain("sound", next.values(), (id) => this.sounds.get(id), reread, (id) => this.updateSound(id, {}));
  }

  /** Someone's devices, role or standing changed, so whoever signed each role's, channel's and sound's details is judged again. */
  protected judgeSharedSigners(): void {
    this.applyRoles(this.listedRoles(), false);
    if (this.channelsOn) this.applyChannels([...this.channels.values()].map((channel) => channel.api));
    if (this.channelsOn || this.callsOn) this.applySounds([...this.sounds.values()].map((sound) => sound.api));
  }

  protected async syncSounds(): Promise<void> {
    if (!this.channelsOn && !this.callsOn) return;
    this.applySounds(await this.api.sounds());
  }

  /** The soundboard, oldest first, without any whose details couldn't be read or checked. */
  getSounds(): SoundView[] {
    const sounds: SoundView[] = [];
    for (const { api, details } of [...this.sounds.values()].sort((a, b) => a.api.created_at - b.api.created_at || a.api.id.localeCompare(b.api.id))) {
      if (details) sounds.push({ id: api.id, name: details.name, emoji: details.emoji, durationMs: details.durationMs });
    }
    return sounds;
  }

  /**
   * Adds a sound, for a server admin, from WAV in one channel at 48 kHz, as each app makes from what's
   * picked. Its silence is cut, it's held to five seconds, and it's made about as loud as the rest.
   */
  async addSound(file: Blob, name: string, emoji = ""): Promise<string> {
    if (!parseSoundDetails({ name, emoji, durationMs: 1, file: { fileId: "0".repeat(32), key: "", prefix: "", chunks: 1 } })) {
      throw new Error(t("errors.aSoundNeedsAName"));
    }
    const { wav, durationMs } = prepareSound(await this.files.read(file, 0, this.files.size(file)));
    const ref = await this.uploadBlob({ size: wav.length, read: async (start, end) => wav.subarray(start, end) });
    const details = parseSoundDetails({ name, emoji, durationMs, file: { fileId: ref.fileId, key: ref.key, prefix: ref.prefix, chunks: ref.chunks } });
    if (!details) throw new Error(t("errors.thatSoundCouldntBeAdded"));
    const id = randomId();
    const sealed = sealSoundDetails(this.account.core.communityKey, id, details, 1, { userId: this.account.userId, deviceId: this.account.deviceId }, this.account.deviceSecret);
    const { sound } = await this.api.createSound(id, sealed, ref.fileId);
    this.sounds.set(id, { api: sound, details, version: 1, signer: this.signer });
    this.applySounds([...this.sounds.values()].map((item) => item.api));
    return id;
  }

  /** Renames a sound, or gives it another emoji, for a server admin. */
  async updateSound(id: string, changes: { name?: string; emoji?: string }): Promise<void> {
    const sound = this.sounds.get(id);
    if (!sound?.details) throw new Error(t("errors.thatSoundIsntOnThe"));
    const details = parseSoundDetails({ ...sound.details, ...changes });
    if (!details) throw new Error(t("errors.aSoundNeedsAName"));
    const version = sound.version + 1;
    const sealed = sealSoundDetails(this.account.core.communityKey, id, details, version, { userId: this.account.userId, deviceId: this.account.deviceId }, this.account.deviceSecret);
    await this.api.updateSound(id, sealed);
    this.sounds.set(id, { api: { ...sound.api, details: toBase64(sealed) }, details, version, signer: this.signer });
    this.applySounds([...this.sounds.values()].map((item) => item.api));
  }

  /** Takes a sound off the soundboard, for a server admin. */
  async deleteSound(id: string): Promise<void> {
    await this.api.deleteSound(id);
    this.sounds.delete(id);
    this.applySounds([...this.sounds.values()].map((item) => item.api));
  }

  /** A sound's file, fetched once and checked to be the WAV every sound is, for playing. */
  soundFile(id: string): Promise<Blob> {
    const details = this.sounds.get(id)?.details;
    if (!details) return Promise.reject(new Error(t("errors.thatSoundIsntOnThe")));
    const { file } = details;
    let fetched = this.soundFiles.get(file.fileId);
    if (!fetched) {
      fetched = this.downloadFile({ ...file, mime: "audio/wav" }).then(async (blob) => {
        if (!readWav(await this.files.read(blob, 0, this.files.size(blob)))) throw new Error(t("errors.thatSoundsFileIsDamaged"));
        return blob;
      });
      fetched.catch(() => this.soundFiles.delete(file.fileId));
      this.soundFiles.set(file.fileId, fetched);
    }
    return fetched;
  }

  /**
   * Plays a sound to everyone else in the voice channel or call this device is in, who each play its
   * file themselves. What's sent says which sound, under the room's key, and names who played it.
   */
  async playSound(channelId: string, soundId: string): Promise<void> {
    if (!this.sounds.get(soundId)?.details) throw new Error(t("errors.thatSoundIsntOnThe"));
    if (this.activeVoice?.channelId !== channelId || !this.hasMlsGroup(channelId)) throw new Error(t("errors.joinVoiceToPlay"));
    // In a voice channel, the soundboard is for whoever's role may play it, and speak, as a sound is heard as their voice is; anyone in a call may.
    const may = this.isCall(channelId) ? null : this.mayIn(this.account.userId, channelId);
    if (may && (!may.has("voice.sounds") || !may.has("voice.speak"))) throw new Error(t("errors.yourRoleCantPlaySounds"));
    await this.cleanBeforeSignal(channelId);
    const epoch = this.rememberCurrentEpochKey(channelId);
    const key = this.epochKey(channelId, epoch);
    if (!key) throw new Error(t("errors.thisDeviceCantPlaySounds"));
    const play = { sound: soundId, user: this.account.userId, at: Date.now(), nonce: randomId() };
    const sealed = frameSigned(epoch, sealEnvelope(key, this.account.deviceSecret, "play", channelId, this.account.userId, epoch, play, this.signer));
    await (this.isCall(channelId) ? this.api.playCallSound(channelId, sealed) : this.api.playSound(channelId, sealed));
  }

  /**
   * Someone else in the room played a sound. It plays here only if it opens under the room's key, was
   * played by whom the server says, and is new: the server handing it on again plays nothing.
   */
  protected onSoundFrame(data: { channel_id: string; user_id: string; data: string }): void {
    if (this.activeVoice?.channelId !== data.channel_id || data.user_id === this.account.userId || this.isBlocked(data.user_id)) return;
    // Signed by the device that played it, so that nobody else in the room can say who did.
    const signed = readSigned(decodeFrameData(data.data));
    const key = signed && this.epochKey(data.channel_id, signed.epoch);
    if (!signed || !key) return;
    const checked = checkEnvelope<unknown>(key, "play", data.channel_id, data.user_id, signed.epoch, signed.envelope, (signer) => this.deviceKey(signer));
    const play = checked.state === "signed" && checked.signer.userId === data.user_id ? parsePlay(checked.value) : null;
    if (!play || play.user !== data.user_id || !this.sounds.get(play.sound)?.details) return;
    const now = Date.now();
    for (const [nonce, seen] of this.playsSeen) {
      if (now - seen > PLAY_FRESH_MS) this.playsSeen.delete(nonce);
    }
    if (Math.abs(now - play.at) > PLAY_FRESH_MS || this.playsSeen.has(play.nonce)) return;
    this.playsSeen.set(play.nonce, now);
    this.emit({ type: "sound", serverId: this.serverId, channelId: data.channel_id, userId: data.user_id, soundId: play.sound });
  }

  // --- Emotes ---

  async refreshEmotes(): Promise<void> {
    const set = await this.api.emotes();
    // Only ones with an ID that can go in an address, as the app asks the server for each picture.
    set.emotes = (Array.isArray(set.emotes) ? set.emotes : []).filter((emote) => parseEmoteRef(emote) && typeof emote.name === "string");
    this.emoteSet = set;
    this.setKv("emotes", set);
    this.emit({ type: "emotes", serverId: this.serverId });
  }

  getEmotes(): EmoteSet {
    return this.emoteSet;
  }

  emoteUrl(id: string, size: 1 | 2 | 3 | 4 = 2): string {
    return this.api.emoteUrl(id, size);
  }

  /** The emotes used in a text, recorded so a message keeps rendering if the set changes. */
  emotesIn(text: string): Record<string, EmoteRef> {
    const byName = new Map<string, Emote>(this.emoteSet.emotes.map((emote) => [emote.name, emote]));
    const out: Record<string, EmoteRef> = {};
    for (const word of text.split(/\s+/)) {
      const emote = byName.get(word);
      if (emote) out[word] = { id: emote.id, animated: emote.animated, zeroWidth: emote.zero_width, owner: emote.owner };
    }
    return out;
  }

  // --- Administration ---

  invites(): Promise<Invite[]> {
    return this.api.invites();
  }

  async createInvite(maxUses: number, expiresInSeconds: number): Promise<string> {
    // Before the server makes it, as a link with no head isn't made.
    const head = await this.headForNewLink();
    const { code } = await this.api.createInvite(maxUses, expiresInSeconds);
    return inviteLink(this.account.serverUrl, code, this.account.core.communityKey, this.account.pin, head);
  }

  async linkForInvite(code: string): Promise<string> {
    return inviteLink(this.account.serverUrl, code, this.account.core.communityKey, this.account.pin, await this.headForNewLink());
  }

  revokeInvite(code: string): Promise<unknown> {
    return this.api.revokeInvite(code);
  }

  async updateServerSettings(body: Record<string, unknown>): Promise<void> {
    // Open sign-ups have no invite link to carry the key, so an admin who turns
    // them on is choosing to hand the community key to the server.
    if (body.registration === "open") {
      body = { ...body, community_key: toBase64Url(this.account.core.communityKey) };
    }
    await this.api.updateSettings(body);
  }

  async updateServerIcon(image: Blob): Promise<unknown> {
    return this.api.updateIcon(await this.files.read(image, 0, this.files.size(image)));
  }

  setEmoteSet(set: string): Promise<{ set_id: string; set_name: string; count: number }> {
    return this.api.setEmoteSet(set);
  }

  /** Gives someone a role, for the owner or an admin, from a role above theirs. Only the owner gives or takes Admin. */
  setServerRole(userId: string, role: Role): Promise<unknown> {
    return this.api.setRole(userId, role);
  }

  banUser(userId: string): Promise<unknown> {
    return this.api.ban(userId);
  }

  unbanUser(userId: string): Promise<unknown> {
    return this.api.unban(userId);
  }

  /** Who is banned, when and by whom, the latest first. For admins. */
  async getBans(): Promise<BanView[]> {
    const { bans } = await this.api.bans();
    return bans.map((ban) => ({ userId: ban.user_id, bannedAt: ban.banned_at, bannedBy: ban.banned_by }));
  }

  serverUrl(): string {
    return this.account.serverUrl;
  }

  /** Where the server's disk stands, which only its admins are told, or null for anyone else. */
  getStorage(): StorageStatus | null {
    return this.storage;
  }

  /** Asks where the disk stands while this person is one of the server's admins, and forgets it once they aren't. */
  protected async syncStorage(): Promise<void> {
    const role = this.getSelf().role;
    this.setStorage(role === "owner" || role === "admin" ? storageFrom(await this.api.storage()) : null);
  }

  /** What the server says as the disk runs out, fills or has room again, which it tells its admins alone. */
  protected onStorageFrame(data: unknown): void {
    const role = this.getSelf().role;
    if (role === "owner" || role === "admin") this.setStorage(storageFrom(data));
  }

  protected setStorage(storage: StorageStatus | null): void {
    const before = this.storage;
    if (before === storage || (before && storage && before.free === storage.free && before.total === storage.total && before.level === storage.level)) return;
    this.storage = storage;
    this.emit({ type: "storage", serverId: this.serverId, storage });
  }

  // --- Bots ---

  protected botView(bot: ApiBot): BotView {
    return {
      id: bot.id,
      username: bot.username,
      ownerId: bot.owner_id,
      listed: bot.listed,
      add: bot.add === "admins" || bot.add === "anyone" ? bot.add : "owner",
      files: bot.files,
      channels: bot.channels ?? [],
      setUp: bot.set_up,
      createdAt: bot.created_at,
    };
  }

  /** This person's bots, the ones still to be set up too, and for a server admin every listed bot. */
  async getBots(): Promise<BotView[]> {
    return (await this.api.bots()).map((bot) => this.botView(bot));
  }

  /**
   * Makes a bot, and the link its program is set up with, on the machine that will run
   * it: `zuna-bot init "<link>"`. The link works once, for an hour, and is the only
   * time it's shown: it holds a key made for it alone, which this device keeps the
   * other half of, to know the bot that signs up is the one the link made.
   */
  async createBot(input: { username: string; name?: string; listed?: boolean; add?: BotAdd; files?: boolean }): Promise<{ bot: BotView; link: string }> {
    const listed = input.listed ?? false;
    const head = await this.headForNewLink();
    const created = await this.api.createBot({ username: input.username, listed, add: listed ? (input.add ?? "owner") : "owner", files: input.files ?? true });
    if (created.bot.owner_id !== this.account.userId || created.bot.username.toLowerCase() !== input.username.toLowerCase()) {
      throw new Error(t("errors.theBotWasntCreatedBecause"));
    }
    return { bot: this.botView(created.bot), link: this.setupLinkFor(created.bot, created.code, head, input.name) };
  }

  /** A new setup link for a bot that hasn't been set up yet, which ends the one before. */
  async newBotLink(botId: string): Promise<string> {
    const head = await this.headForNewLink();
    const renewed = await this.api.renewBotSetup(botId);
    return this.setupLinkFor(renewed.bot, renewed.code, head);
  }

  protected setupLinkFor(bot: ApiBot, code: string, head: PinnedHead, name?: string): string {
    // A lasting key the link carries the seed of, so it's 32 bytes there.
    const seed = wasm.randomBytes(32);
    const keys = lastingKeyFromSeed(seed);
    const setups = this.getKv<BotSetups>(BOT_SETUPS) ?? {};
    const called = name?.trim() || setups[bot.id]?.name || bot.username;
    setups[bot.id] = { key: toBase64(keys.publicKey), name: called };
    this.setKv(BOT_SETUPS, setups);
    const view = this.botView(bot);
    return botSetupLink(this.account.serverUrl, code, this.account.core.communityKey, this.account.pin, {
      id: bot.id,
      username: bot.username,
      name: called,
      seed,
      ownerId: this.account.userId,
      ownerKeyHash: ownerKeyHash(this.account.core.rootPublic),
      listed: view.listed,
      add: view.add,
    }, head);
  }

  /**
   * Changes who may see and add a bot, and whether it sends files. The server keeps
   * these, and the bot keeps the first two itself, so its owner's app tells it too.
   */
  async updateBot(botId: string, changes: { listed?: boolean; add?: BotAdd; files?: boolean }): Promise<BotView> {
    const bot = this.botView(await this.api.updateBot(botId, changes));
    if (bot.setUp && bot.ownerId === this.account.userId && (changes.listed !== undefined || changes.add !== undefined)) {
      await this.tellBot(botId, { type: "bot_settings", listed: bot.listed, add: bot.add });
    }
    return bot;
  }

  /**
   * Changes what a bot is called, what it says about itself, or its picture. A profile is
   * sealed by the account it belongs to, so this asks the bot, in its owner's direct
   * message with it, and the bot sets it: at once if it's running, or when it next is.
   */
  async updateBotProfile(botId: string, changes: { displayName?: string; bio?: string }, avatarBlob?: Blob | null): Promise<void> {
    const profile: NonNullable<Extract<MessageSignal, { type: "bot_settings" }>["profile"]> = { ...changes };
    let files: FileShare[] | undefined;
    if (avatarBlob) {
      // Uploaded as a file of that message's, so the bot may fetch it, and then keep its own copy.
      const { share, ...ref } = await this.uploadBlob(this.whole(avatarBlob), undefined, false, true);
      const avatar: AvatarRef = { ...ref, mime: this.files.type(avatarBlob) || "image/webp" };
      profile.avatar = avatar;
      files = [{ id: ref.fileId, secret: fromBase64(share!) }];
    } else if (avatarBlob === null) {
      profile.avatar = null;
    }
    await this.tellBot(botId, { type: "bot_settings", profile }, files);
  }

  /** Says something to a bot as its owner, in their direct message, which is started if it has to be. */
  protected async tellBot(botId: string, signal: MessageSignal, files?: FileShare[]): Promise<void> {
    if (this.users.get(botId)?.bot?.ownerId !== this.account.userId) throw new Error(t("errors.onlyABotsOwnerCan"));
    await this.sendSignal(await this.groupIdForKey(`user:${botId}`), signal, files);
  }

  /** Deletes a bot for good: its owner's to do, and any server admin's for a listed one. It's taken out of all its chats. */
  async deleteBot(botId: string): Promise<void> {
    await this.api.deleteBot(botId);
    const setups = this.getKv<BotSetups>(BOT_SETUPS) ?? {};
    if (setups[botId]) {
      delete setups[botId];
      this.setKv(BOT_SETUPS, setups);
    }
  }

  /** Gives a listed bot exactly these channels, for a server admin. It joins them by itself, and leaves any taken away. */
  async setBotChannels(botId: string, channelIds: string[]): Promise<BotView> {
    return this.botView(await this.api.setBotChannels(botId, channelIds));
  }

  /**
   * Marks a bot this device made a setup link for as verified, once it has signed up with
   * a key that link vouches for. The link held a key the server never saw, and the bot
   * signed its identity key with it, so there's nothing to compare by eye. A bot that
   * signed up with any other key isn't the one that was set up, and its owner is told.
   */
  protected async checkBotProofs(): Promise<void> {
    const setups = this.getKv<BotSetups>(BOT_SETUPS);
    if (!setups) return;
    let verified = false;
    for (const [botId, setup] of Object.entries(setups)) {
      const proof = this.botProofs.get(botId);
      const user = this.users.get(botId);
      if (!proof || !user?.bot || user.bot.ownerId !== this.account.userId) continue;
      if (!wasm.verify(fromBase64(setup.key), botProofInput(botId, user.identityKey), fromBase64(proof))) {
        this.warnOnce(`bot-proof/${botId}`, t("security.botKeyMismatch", { name: setup.name }), botId);
        continue;
      }
      this.db.transaction(() => {
        this.db.run("INSERT OR REPLACE INTO pinned_identities(user_id, identity_key) VALUES(?, ?)", [botId, this.sealPin(botId, user.identityKey)]);
        this.db.run("INSERT OR REPLACE INTO verified(user_id, identity_key) VALUES(?, ?)", [botId, this.sealVerified(botId, user.identityKey)]);
        this.noteUnsavedTrust({ verified: botId });
        this.setVerifiedPosition(botId, this.headGeneration(botId));
      });
      this.refreshTrust(botId);
      delete setups[botId];
      verified = true;
    }
    if (!verified) return;
    this.setKv(BOT_SETUPS, setups);
    this.emit({ type: "users", serverId: this.serverId });
    this.emitConversations();
  }

  /** Does what a message that's shown nowhere asks, if it's this device's to do. */
  protected takeSignal(message: ApiMessage, body: MessageBody, from: string): void {
    const signal = body.signal;
    if (signal?.type === "bot_settings") {
      // One at a time, in the order they came.
      void this.withLock("bot-settings", () => this.obeyOwner(message, from, body.sentAt ?? message.created_at, signal)).catch((error) => console.warn("[zuna] taking on a bot's settings", error));
    }
    if (signal?.type === "button" && this.account.bot && this.hearsChat(message.group_id)) {
      // Only for a button this bot's own message has, with the data that button holds.
      const row = this.messageRow(message.group_id, signal.message);
      const own = row?.sender_user === this.account.userId && row.deleted_at === null ? this.toMessageView(row).buttons : [];
      if (!own.some((buttons) => buttons.some((button) => button.data === signal.data))) return;
      this.emit({ type: "button", serverId: this.serverId, groupId: message.group_id, messageId: signal.message, userId: from, data: signal.data, id: message.id });
    }
  }

  /**
   * A bot takes on what its owner's app asks of it, in its direct message with its owner
   * and from nobody else: who may see and add it, which it keeps itself from then on, and
   * its profile, which only it can seal. An older ask than the last one it took changes nothing.
   */
  protected async obeyOwner(message: ApiMessage, from: string, at: number, signal: Extract<MessageSignal, { type: "bot_settings" }>): Promise<void> {
    const rules = this.account.bot;
    const group = this.groups.get(message.group_id);
    if (!rules || from !== rules.ownerId || group?.kind !== "dm" || group.peerId !== rules.ownerId) return;
    // Only an owner whose key the setup link gave, so a server can't name one.
    const pinned = this.pinnedIdentity(rules.ownerId);
    if (!rules.ownerKey || !pinned || !equalBytes(pinned, fromBase64(rules.ownerKey))) return;
    if (signal.listed !== undefined || signal.add !== undefined) {
      if (at > (this.getKv<number>("bot_rules_at") ?? 0)) {
        this.setKv("bot_rules_at", at);
        const listed = signal.listed ?? rules.listed;
        // A private bot is its owner's alone to add.
        const add = listed ? (signal.add ?? rules.add) : "owner";
        this.account = { ...this.account, bot: { ...rules, listed, add } };
        this.onAccountChanged?.(this.account);
      }
    }
    if (signal.profile && at > (this.getKv<number>("bot_profile_at") ?? 0)) {
      this.setKv("bot_profile_at", at);
      const { avatar, ...text } = signal.profile;
      await this.updateProfile(text, avatar ? await this.downloadFile(avatar) : avatar);
    }
  }
}

/** Where the disk stands, as the server put it, or null when that makes no sense. */
function storageFrom(data: unknown): StorageStatus | null {
  const value = data as Partial<StorageStatus> | null;
  if (!value || (value.level !== "ok" && value.level !== "low" && value.level !== "full")) return null;
  const { free, total } = value;
  if (typeof free !== "number" || typeof total !== "number" || !(free >= 0) || !(total >= 0) || !Number.isFinite(free) || !Number.isFinite(total)) return null;
  return { free, total, level: value.level };
}
