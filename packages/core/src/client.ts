import { t, useCatalog } from "./i18n";
// The top level of the client: the list of joined servers and a session for each.

import * as wasm from "@zuna/crypto";
import {
  login,
  parseServerAddress,
  previewInvite,
  recover,
  register,
  registerBot,
  type AccountState,
} from "./account";
import { serverAddress, Api, ApiError } from "./api";
import { coreFromJson, coreToJson, randomId } from "./crypto";
import type { RotationPlan } from "./generations";
import { equalBytes, fromBase64, fromUtf8, toBase64, toHex, utf8 } from "./encoding";
import { migrate, type DbProvider, type LocalDb, type SqlValue } from "./db";
import type { FileAdapter } from "./files";
import { findLink, findLinkVideo, makeLinkPreview, makeVideoPreview, type WebAdapter } from "./links";
import { ServerSession } from "./session";
import { BACKUP, writeBackup } from "./backup/export";
import { BackupReader, newBackupKey, type BackupSecret, type ByteSource } from "./backup/format";
import { ArchiveSeal, importBackup, type ArchiveMeta } from "./archive/import";
import { ArchiveSession } from "./archive/session";
import type { TelegramAdapter } from "./telegram/engine";
import { TELEGRAM_ID, TelegramSession } from "./telegram/session";
import { ARCHIVE_PREFIX, type CoreEvent, type InvitePreview, type LinkPreview, type MessageBody, type Profile, type ServerEntry, type ServerInfo } from "./types";
import { blobFiles } from "./files";

export const INDEX_DB = "zuna-index";
export const label = (text: string) => utf8(`zuna/local/${text}`);
const toHexId = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** The key a server's local data is sealed with, derived from the device key. */
export const serverKeyFor = (deviceKey: Uint8Array, serverId: string) =>
  wasm.hkdfSha256(deviceKey, new Uint8Array(0), utf8(`zuna/local/server/${serverId}`), 32);

/** A server's local database. */
export const serverDbName = (serverId: string) => `zuna-server-${serverId}`;

/** The key an archive's database and its row in the index are sealed with, derived from the device key. */
export const archiveKeyFor = (deviceKey: Uint8Array, archiveId: string) =>
  wasm.hkdfSha256(deviceKey, new Uint8Array(0), utf8(`zuna/local/archive/${archiveId}`), 32);

/** An archive's local database. */
export const archiveDbName = (archiveId: string) => `zuna-${archiveId}`;

function encodeAccount(account: AccountState): string {
  return JSON.stringify({
    ...account,
    devicePublic: toBase64(account.devicePublic),
    deviceSecret: toBase64(account.deviceSecret),
    certificate: toBase64(account.certificate),
    accountKey: toBase64(account.accountKey),
    sealPublic: toBase64(account.sealPublic),
    sealSecret: toBase64(account.sealSecret),
    sealOlder: account.sealOlder && toBase64(account.sealOlder),
    core: coreToJson(account.core),
  });
}

export function decodeAccount(json: string): AccountState {
  const raw = JSON.parse(json);
  return {
    ...raw,
    devicePublic: fromBase64(raw.devicePublic),
    deviceSecret: fromBase64(raw.deviceSecret),
    certificate: fromBase64(raw.certificate),
    accountKey: fromBase64(raw.accountKey),
    sealPublic: fromBase64(raw.sealPublic),
    sealSecret: fromBase64(raw.sealSecret),
    sealOlder: raw.sealOlder ? fromBase64(raw.sealOlder) : undefined,
    core: coreFromJson(raw.core),
  };
}

const withPin = (account: AccountState, pin: string | null): AccountState => (pin ? { ...account, pin } : account);

export interface ZunaClientOptions {
  db: DbProvider;
  /** Protected by the operating system's keychain in the desktop app. */
  deviceKey: Uint8Array;
  deviceName: string;
  onEvent: (event: CoreEvent) => void;
  /** How files are read and returned. Blobs by default. */
  files?: FileAdapter;
  /** How link previews fetch pages. Without it, links have no previews. */
  web?: WebAdapter;
  /** The app shows channels. One that doesn't takes no part in them, so its device does no work for them. */
  channels?: boolean;
  /** The app has calls in direct messages and groups. One that doesn't hears nothing of them. */
  calls?: boolean;
  /** The app lists bots in a section of their own. One that doesn't is given no chat with a bot nobody has written to yet. */
  bots?: boolean;
  /**
   * Trusts the certificate of a server that makes its own by the pin from its
   * links, and no other certificate for that server, until the app closes. It's
   * done before anything reaches the server. A host that can't check a
   * certificate itself, as a browser can't, leaves it out, and can't reach one.
   */
  pinServer?: (url: string, pin: string) => Promise<void>;
  /**
   * How requests that name nobody go, those that add to a conversation without saying who's
   * sending: on a connection of their own, with a TLS session cache of its own, sharing
   * nothing with the session's. A browser decides for itself which connection a request
   * takes, so the web app leaves it out, and they go without credentials.
   */
  sealedFetch?: (url: string, init: RequestInit) => Promise<Response>;
  /**
   * A linked Telegram account's engine, which the host runs apart from the core, behind its
   * broker (docs/TELEGRAM_PLAN.md). Without it, as on the web and in zuna-bot, there's no Telegram.
   */
  telegram?: TelegramAdapter;
  /**
   * The app has calls on the linked Telegram account (docs/TELEGRAM_CALLS_PLAN.md), so a call
   * rings in it and can be made from it. One that doesn't hears nothing of them.
   */
  telegramCalls?: boolean;
  /**
   * The app is held to an app store's rules, as the iPhone's is to Apple's: what TDLib restricts on
   * the linked Telegram account is withheld, and 18+ media unless the account lets it through
   * (`restricted` on TelegramSession).
   */
  telegramRestricted?: boolean;
  /**
   * Telegram pushes this device the linked account's messages while the app is away, as an
   * iPhone's app has it do: what the engine hears of late, catching up, notifies nowhere here
   * (`pushed` on TelegramSession).
   */
  telegramPushed?: boolean;
  /**
   * The engine runs here only to send what's shared, as in the iPhone's share extension
   * (docs/IOS_TELEGRAM_SHARE_PLAN.md): the account's chats aren't read once it's signed in, which
   * would cost the memory it has little of (`sendsOnly` on TelegramSession).
   */
  telegramSendsOnly?: boolean;
}

const PREVIEWS_KEPT = 50;
/** How long what's on this device stays after a server ended its session, unless the person clears it first. */
const SIGNED_OUT_KEPT_MS = 30 * 24 * 3600 * 1000;

/**
 * A database that can stop taking writes, while the app is suspended: another
 * process may use the same data meanwhile, such as the iOS share extension.
 * A write refused means what's in memory may no longer match what's stored.
 */
class PausableDb implements LocalDb {
  paused = false;
  refused = false;

  constructor(private readonly db: LocalDb) {}

  private check(): void {
    if (!this.paused) return;
    this.refused = true;
    throw new Error(t("errors.thisDevicesDataIsBusy"));
  }

  run(sql: string, params?: SqlValue[]): void {
    this.check();
    this.db.run(sql, params);
  }

  all<T = Record<string, SqlValue>>(sql: string, params?: SqlValue[]): T[] {
    return this.db.all<T>(sql, params);
  }

  get<T = Record<string, SqlValue>>(sql: string, params?: SqlValue[]): T | undefined {
    return this.db.get<T>(sql, params);
  }

  transaction<T>(fn: () => T): T {
    this.check();
    return this.db.transaction(fn);
  }

  close(): void {
    this.db.close();
  }
}

export class ZunaClient {
  private sessions = new Map<string, ServerSession>();
  private index!: LocalDb;
  /** Every database the sessions and the index write to, so they can be paused together. */
  private dbs: PausableDb[] = [];
  /** Sessions `reload()` put away, whose late events nobody should hear. */
  private replaced = new WeakSet<ServerSession>();
  private active = false;
  private shownServer: string | null = null;
  private previews = new Map<string, Promise<LinkPreview | null>>();
  private telegram: TelegramSession | null = null;
  /** Backups being made or opened, by the job the app named, and whether each was cancelled. */
  private backupJobs = new Map<string, { cancelled: boolean }>();
  /** The backups opened here, read-only, by their entries' IDs. */
  private archives = new Map<string, ArchiveSession>();

  constructor(private readonly options: ZunaClientOptions) {}

  private pausable(db: LocalDb): PausableDb {
    const pausable = new PausableDb(db);
    this.dbs.push(pausable);
    return pausable;
  }

  async open(): Promise<void> {
    this.index = this.pausable(await this.options.db.open(INDEX_DB));
    this.index.run(`CREATE TABLE IF NOT EXISTS servers (
      id TEXT PRIMARY KEY,
      position INTEGER NOT NULL,
      account BLOB NOT NULL,
      name TEXT NOT NULL,
      has_icon INTEGER NOT NULL DEFAULT 0
    )`);
    const columns = this.index.all<{ name: string }>("PRAGMA table_info(servers)").map((column) => column.name);
    if (!columns.includes("signed_out")) {
      this.index.run("ALTER TABLE servers ADD COLUMN signed_out TEXT");
      this.index.run("ALTER TABLE servers ADD COLUMN signed_out_at INTEGER");
    }
    // Whether a Telegram account is linked on this device, and where its icon sits among the
    // servers': nothing of Telegram's own, which stays in its engine.
    this.index.run("CREATE TABLE IF NOT EXISTS telegram (position INTEGER NOT NULL)");
    // The backups opened to read, each with what it says of itself, sealed (docs/BACKUPS_PLAN.md).
    this.index.run("CREATE TABLE IF NOT EXISTS archives (id TEXT PRIMARY KEY, position INTEGER NOT NULL, meta BLOB NOT NULL)");
    // The provider keeps each database open by its name, so one read again is the same.
    this.archives.clear();
    for (const row of this.index.all<{ id: string; meta: Uint8Array }>("SELECT id, meta FROM archives")) {
      try {
        await this.openArchive(row.id, this.openArchiveMeta(row.id, row.meta));
      } catch (error) {
        console.warn(`[zuna] an archive couldn't be opened (${row.id})`, error);
      }
    }
    if (this.index.get("SELECT position FROM telegram") && this.options.telegram && !this.telegram) this.startTelegram(false);
    const rows = this.index.all<{ id: string; account: Uint8Array; signed_out_at: number | null }>("SELECT id, account, signed_out_at FROM servers ORDER BY position");
    for (const row of rows) {
      if (row.signed_out_at && Date.now() - row.signed_out_at > SIGNED_OUT_KEPT_MS) {
        this.index.run("DELETE FROM servers WHERE id = ?", [row.id]);
        await this.options.db.remove(serverDbName(row.id));
        continue;
      }
      // One server that won't open, as with its data damaged, leaves the others to open.
      try {
        const json = fromUtf8(wasm.aeadOpen(this.serverKey(row.id), row.account, label("account")));
        const account = decodeAccount(json);
        // The pin this device kept for it, which no link gave just now.
        if (account.pin) await this.options.pinServer?.(account.serverUrl, account.pin);
        const session = await this.createSession(row.id, account);
        session.start();
      } catch (error) {
        console.warn(`[zuna] a server couldn't be opened (${row.id})`, error);
      }
    }
  }

  /**
   * Whether the person is using this device right now (see ServerSession.setActive), and
   * which server's chats they're looking at. As in Telegram, where only the account in the
   * window in front is online (`Application::hasActiveWindow`), only that server counts;
   * without one, as on a device with one server, every server does.
   */
  setActive(active: boolean, shownServer: string | null = null): void {
    this.active = active;
    this.shownServer = shownServer;
    for (const [serverId, session] of this.sessions) session.setActive(this.activeOn(serverId));
    // Telegram shows the account online only while it's the one in front, as its own apps do.
    this.telegram?.setActive(this.active && this.shownServer === TELEGRAM_ID);
  }

  private activeOn(serverId: string): boolean {
    return this.active && (this.shownServer === null || this.shownServer === serverId);
  }

  private serverKey(serverId: string): Uint8Array {
    return serverKeyFor(this.options.deviceKey, serverId);
  }

  private storedAccount(serverId: string): AccountState {
    const row = this.index.get<{ account: Uint8Array }>("SELECT account FROM servers WHERE id = ?", [serverId])!;
    return decodeAccount(fromUtf8(wasm.aeadOpen(this.serverKey(serverId), row.account, label("account"))));
  }

  private async createSession(serverId: string, account: AccountState): Promise<ServerSession> {
    const db = this.pausable(await this.options.db.open(serverDbName(serverId)));
    migrate(db);
    // A session put away by `reload()` writes through the index it began with, which is paused, and says nothing more.
    const index = this.index;
    const session: ServerSession = new ServerSession(
      serverId,
      account,
      db,
      this.serverKey(serverId),
      (event) => {
        if (!this.replaced.has(session)) this.handle(event);
      },
      this.options.deviceName,
      this.options.files,
      this.options.channels ?? false,
      this.options.calls ?? false,
      this.options.bots ?? false,
      this.options.sealedFetch,
    );
    // Nothing is erased on the server's word: that's for the person to decide.
    session.onSignedOut = (reason) => {
      index.run("UPDATE servers SET signed_out = ?, signed_out_at = COALESCE(signed_out_at, ?) WHERE id = ?", [reason, Date.now(), serverId]);
    };
    session.onSignedIn = () => {
      index.run("UPDATE servers SET signed_out = NULL, signed_out_at = NULL WHERE id = ?", [serverId]);
    };
    session.onAccountChanged = (changed) => {
      const sealed = wasm.aeadSeal(this.serverKey(serverId), utf8(encodeAccount(changed)), label("account"));
      index.run("UPDATE servers SET account = ? WHERE id = ?", [sealed, serverId]);
    };
    if (this.options.web) {
      const web = this.options.web;
      session.linkPreview = (url) => this.linkPreview(url);
      session.videoPreview = (id) => makeVideoPreview(web, id);
      if (web.download) session.linkVideo = (url, maxBytes) => findLinkVideo(web, url, maxBytes);
    }
    session.setActive(this.activeOn(serverId));
    this.sessions.set(serverId, session);
    return session;
  }

  private handle(event: CoreEvent): void {
    if (event.type === "settings") this.saveServerInfo(event.serverId, event.info);
    this.options.onEvent(event);
  }

  private saveServerInfo(serverId: string, info: ServerInfo): void {
    this.index.run("UPDATE servers SET name = ?, has_icon = ? WHERE id = ?", [info.name, info.has_icon ? 1 : 0, serverId]);
  }

  /** Where a new icon goes in the rail: after every other. */
  private nextPosition(): number {
    return Math.max(
      ...["servers", "telegram", "archives"].map((table) => this.index.get<{ next: number }>(`SELECT COALESCE(MAX(position), 0) + 1 AS next FROM ${table}`)?.next ?? 1),
    );
  }

  private async addAccount(account: AccountState, isNewDevice: boolean, plan?: RotationPlan): Promise<string> {
    const existing = this.listServers().find((server) => server.url === account.serverUrl);
    if (existing) {
      // An account never begins with another key, so what's here isn't given up for a server that says it did.
      if (existing.userId === account.userId && !equalBytes(this.storedAccount(existing.id).core.rootPublic, account.core.rootPublic)) {
        throw new Error(t("errors.whatTheServerSentFor"));
      }
      await this.forgetServer(existing.id);
    }
    const serverId = randomId();
    const sealed = wasm.aeadSeal(this.serverKey(serverId), utf8(encodeAccount(account)), label("account"));
    const info = await new Api(account.serverUrl).info();
    const position = this.nextPosition();
    this.index.run("INSERT INTO servers(id, position, account, name, has_icon) VALUES(?, ?, ?, ?, ?)", [
      serverId,
      position,
      sealed,
      info.name,
      info.has_icon ? 1 : 0,
    ]);
    const session = await this.createSession(serverId, account);
    if (isNewDevice) await session.prepareNewDevice();
    if (plan) {
      // Stored until it's done: if the network is what's in the way, it finishes later.
      await session.rotate(plan).catch(async (error) => {
        if (error instanceof ApiError && error.retryable) return;
        await this.forgetServer(serverId);
        throw error;
      });
    }
    session.start();
    return serverId;
  }

  // --- Joining ---

  /**
   * Has the host trust a server's own certificate, by its pin. A link can't change
   * the pin of a server this device is on: anybody could send one, and its key
   * would be trusted for that server as soon as it was pasted.
   */
  private async pin(url: string, pin: string): Promise<void> {
    if (!this.options.pinServer) {
      throw new Error(t("errors.thisServerUsesItsOwn"));
    }
    // By its address alone, whatever port or path the link adds: the hosts trust a pin for an
    // address, so another one for it would be trusted for the server this device is on there.
    const host = new URL(url).hostname;
    const known = this.listServers().find((server) => server.url && new URL(server.url).hostname === host && (server.address.split("#pin=")[1] ?? null) !== pin);
    if (known) {
      throw new Error(t("errors.otherCertificate", { server: known.name }));
    }
    await this.options.pinServer(url, pin);
  }

  /** A server's address from what someone entered, which can be reached once this returns. */
  private async reach(address: string): Promise<{ url: string; pin: string | null }> {
    const reached = parseServerAddress(address);
    if (reached.pin) await this.pin(reached.url, reached.pin);
    return reached;
  }

  previewInvite(link: string): Promise<InvitePreview> {
    return previewInvite(link, (url, pin) => this.pin(url, pin));
  }

  async serverInfo(address: string): Promise<ServerInfo> {
    return new Api((await this.reach(address)).url).info();
  }

  async register(invite: InvitePreview, username: string, password: string, profile: Profile): Promise<{ serverId: string; recoveryKey: string }> {
    if (invite.pin) await this.pin(invite.url, invite.pin);
    const result = await register({ invite, serverUrl: invite.url, username, password, profile });
    const serverId = await this.addAccount(withPin(result.account, invite.pin), true);
    return { serverId, recoveryKey: result.recoveryKey };
  }

  /**
   * Signs a bot up through its setup link, on the machine that runs it. What comes back
   * with it is its recovery key, the only way back in if its data is lost.
   */
  async registerBot(link: string): Promise<{ serverId: string; recoveryKey: string }> {
    const result = await registerBot(link, (url, pin) => this.pin(url, pin));
    const serverId = await this.addAccount(withPin(result.account, result.pin), true);
    return { serverId, recoveryKey: result.recoveryKey };
  }

  /** `address` is the server's, with its pin if it makes its own certificate, or any link to it. */
  async login(address: string, username: string, password: string): Promise<string> {
    const { url, pin } = await this.reach(address);
    const { account, plan } = await login(url, username, password);
    return this.addAccount(withPin(account, pin), true, plan);
  }

  async recover(address: string, username: string, recoveryKey: string, newPassword: string): Promise<string> {
    const { url, pin } = await this.reach(address);
    const { account, plan } = await recover(url, username, recoveryKey, newPassword);
    return this.addAccount(withPin(account, pin), true, plan);
  }

  // --- Servers ---

  listServers(): ServerEntry[] {
    const rows = this.index.all<{ id: string; account: Uint8Array; name: string; has_icon: number; signed_out: string | null; position: number }>(
      "SELECT id, account, name, has_icon, signed_out, position FROM servers ORDER BY position",
    );
    const servers = rows.flatMap((row): (ServerEntry & { position: number })[] => {
      let account;
      try {
        account = JSON.parse(fromUtf8(wasm.aeadOpen(this.serverKey(row.id), row.account, label("account"))));
      } catch {
        // Its account won't open, so there's nothing to list it by. The rest still are.
        return [];
      }
      return [
        {
          kind: "server",
          id: row.id,
          url: account.serverUrl,
          address: serverAddress(account.serverUrl, account.pin),
          name: row.name,
          hasIcon: row.has_icon !== 0,
          username: account.username,
          userId: account.userId,
          role: this.sessions.get(row.id)?.getSelf().role ?? account.role,
          signedOut: row.signed_out ?? null,
          position: row.position,
        },
      ];
    });
    const linked = this.telegram ? this.index.get<{ position: number }>("SELECT position FROM telegram") : undefined;
    if (linked && this.telegram) {
      const self = this.telegram.getSelf();
      servers.push({ kind: "telegram", id: TELEGRAM_ID, url: "", address: "", name: "Telegram", hasIcon: false, username: self.username, userId: self.userId, role: "member", signedOut: null, position: linked.position });
    }
    for (const row of this.index.all<{ id: string; position: number }>("SELECT id, position FROM archives")) {
      const archive = this.archives.get(row.id);
      if (!archive) continue;
      const { meta } = archive;
      servers.push({
        kind: "archive",
        id: row.id,
        url: "",
        address: meta.url,
        name: meta.name,
        hasIcon: false,
        username: meta.account.username,
        userId: meta.account.userId,
        role: "member",
        signedOut: null,
        archive: { createdAt: meta.createdAt, files: meta.files, incomplete: meta.incomplete || meta.offline, filesMissing: meta.filesMissing, icon: meta.icon },
        position: row.position,
      });
    }
    return servers.sort((a, b) => a.position - b.position).map(({ position: _, ...entry }) => entry);
  }

  reorderServers(ids: string[]): void {
    this.index.transaction(() => {
      ids.forEach((id, position) =>
        id === TELEGRAM_ID
          ? this.index.run("UPDATE telegram SET position = ?", [position])
          : this.index.run(`UPDATE ${id.startsWith(ARCHIVE_PREFIX) ? "archives" : "servers"} SET position = ? WHERE id = ?`, [position, id]),
      );
    });
  }

  session(serverId: string): ServerSession {
    const session = this.sessions.get(serverId);
    if (!session) throw new Error(t("errors.thatServerIsntConnected"));
    return session;
  }

  /** An opened backup's session, which `rpc.ts` reaches under its entry's ID. */
  archive(id: string): ArchiveSession {
    const archive = this.archives.get(id);
    if (!archive) throw new Error(t("errors.backupNotOpen"));
    return archive;
  }

  /** The linked Telegram account's session, which `rpc.ts` reaches under `TELEGRAM_ID`. */
  get telegramSession(): TelegramSession {
    if (!this.telegram) throw new Error(t("errors.noTelegramAccountIsLinked"));
    return this.telegram;
  }

  // --- Telegram ---

  /** Whether this app can link a Telegram account: its host runs the engine. */
  telegramAvailable(): boolean {
    return !!this.options.telegram;
  }

  /**
   * Starts linking a Telegram account on this device, whose steps come as `telegram` events.
   * Once Telegram lets it in, its icon goes in the rail after the servers', and stays there while
   * it's linked. One account at a time, and nothing of it reaches a Zuna server.
   */
  linkTelegram(): void {
    if (!this.options.telegram) throw new Error(t("errors.thisAppCantUseTelegram"));
    if (this.telegram) return;
    this.startTelegram(true);
  }

  /**
   * Signs the Telegram account out, which ends its session at Telegram if it can, and erases
   * everything of it on this device either way. Says whether Telegram was told: if it wasn't,
   * the session is ended from another device.
   */
  async unlinkTelegram(): Promise<{ signedOut: boolean }> {
    const session = this.telegram;
    if (!session) {
      this.index.run("DELETE FROM telegram");
      return { signedOut: false };
    }
    const signedOut = await session.unlink();
    return { signedOut };
  }

  private startTelegram(linking: boolean): void {
    const adapter = this.options.telegram!;
    const session: TelegramSession = new TelegramSession(adapter, {
      linking,
      calls: this.options.telegramCalls === true,
      restricted: this.options.telegramRestricted === true,
      pushed: this.options.telegramPushed === true,
      sendsOnly: this.options.telegramSendsOnly === true,
      files: this.options.files,
      onEvent: (event) => {
        if (this.telegram === session) this.options.onEvent(event);
      },
      // Linked once Telegram lets it in, and its icon goes after the servers'.
      onLinked: () => {
        if (this.telegram !== session) return;
        const position = this.index.get<{ next: number }>("SELECT COALESCE(MAX(position), 0) + 1 AS next FROM servers")?.next ?? 1;
        this.index.transaction(() => {
          this.index.run("DELETE FROM telegram");
          this.index.run("INSERT INTO telegram(position) VALUES(?)", [position]);
        });
      },
      // Unlinked here, or its session ended from another device: nothing of it stays.
      onGone: () => {
        if (this.telegram !== session) return;
        this.telegram = null;
        this.index.run("DELETE FROM telegram");
        this.options.onEvent({ type: "conversations", serverId: TELEGRAM_ID });
      },
    });
    this.telegram = session;
    session.setActive(this.active && this.shownServer === TELEGRAM_ID);
    session.start();
  }

  // --- Messages across servers ---

  /** The first link in a draft that can have a preview. */
  findLink(text: string): string | null {
    return findLink(text);
  }

  /**
   * Makes a link's preview on this device, which fetches the page, so only
   * when the person allows link previews. Recent ones are remembered while
   * someone types.
   */
  linkPreview(url: string): Promise<LinkPreview | null> {
    const web = this.options.web;
    if (!web) return Promise.resolve(null);
    let preview = this.previews.get(url);
    if (!preview) {
      const made: Promise<LinkPreview | null> = makeLinkPreview(web, url).catch(() => {
        // A timeout or a moment offline isn't the page's answer, so the next ask tries again.
        if (this.previews.get(url) === made) this.previews.delete(url);
        return null;
      });
      preview = made;
      this.previews.set(url, preview);
      if (this.previews.size > PREVIEWS_KEPT) this.previews.delete(this.previews.keys().next().value!);
    }
    return preview;
  }

  /**
   * Forwards messages to a conversation on any server, in the order given. On
   * the same server each says whose it was and shares its files. On another
   * server it only says it's forwarded, since its author isn't known there,
   * and its files are uploaded there again.
   */
  async forwardMessages(fromServerId: string, groupId: string, ids: string[], toServerId: string, toKey: string): Promise<void> {
    // Telegram's chats aren't end-to-end encrypted, and a Zuna chat's messages never go there, nor
    // Telegram's into one: copying text is the person's own act.
    if (fromServerId === TELEGRAM_ID && toServerId === TELEGRAM_ID) return this.telegramSession.forwardMessages(groupId, ids, toKey);
    if (fromServerId === TELEGRAM_ID || toServerId === TELEGRAM_ID) throw new Error(t("errors.nothingIsForwardedBetweenZuna"));
    const source = this.session(fromServerId);
    // All of them are checked before any is sent.
    const originals = ids.map((id) => ({ id, ...source.forwardable(groupId, id) }));
    if (fromServerId === toServerId) {
      for (const original of originals) source.forwardMessage(groupId, original.id, toKey);
      return;
    }
    const target = this.session(toServerId);
    for (const { id: _, senderId: __, attachments, ...original } of originals) {
      const body: MessageBody = { ...original, forwarded: {} };
      if (!attachments?.length) {
        target.sendMessage(toKey, body);
        continue;
      }
      const files = [];
      for (const { fileId, key, prefix, chunks, ...details } of attachments) {
        files.push({ ...details, blob: await source.downloadFile({ fileId, key, prefix, chunks, mime: details.mime }) });
      }
      await target.sendWithAttachments(toKey, files, body);
    }
  }

  // --- Backups ---

  /** A new key for a backup, to show once, as a recovery key is shown. */
  newBackupKey(): string {
    return newBackupKey();
  }

  /** Whether this app can make backups: its host writes files a part at a time. */
  backupsAvailable(): boolean {
    return !!this.options.files?.sink;
  }

  /** How much a backup of a server would hold, to say before it's made: messages, and files with their size. */
  backupEstimate(serverId: string): { messages: number; files: number; bytes: number } {
    const estimate = this.session(serverId)[BACKUP]().estimate();
    return { messages: estimate.messages, files: estimate.files.length, bytes: estimate.bytes };
  }

  /**
   * Makes a backup of one server's chats (docs/BACKUPS_PLAN.md), sealed with its own key or a
   * password, into a new file in the app's protected cache, which the app then moves where the
   * person chose. It catches up on every conversation first, where it can. `job` names it in its
   * `backup_progress` events and to `cancelBackup`, which removes what was written.
   */
  async exportBackup(serverId: string, secret: BackupSecret, options: { files: boolean; job: string; app: string }): Promise<{ file: Blob; messages: number; files: number; filesMissing: number; caughtUp: boolean }> {
    const files = this.options.files;
    if (!files?.sink) throw new Error(t("errors.backupNotHere"));
    const source = this.session(serverId)[BACKUP]();
    const job = { cancelled: false };
    this.backupJobs.set(options.job, job);
    try {
      const sink = await files.sink("zunabackup", "application/octet-stream");
      const result = await writeBackup(source, sink, secret, toHex(wasm.randomBytes(16)), {
        files: options.files,
        app: options.app,
        cancelled: () => job.cancelled,
        progress: (stage, done, total) => this.options.onEvent({ type: "backup_progress", serverId, job: options.job, stage, done, total }),
      });
      return { file: await sink.finish(), ...result };
    } finally {
      this.backupJobs.delete(options.job);
    }
  }

  /** Whether a backup is opened with a password, rather than its own key, which the app asks for accordingly. */
  async backupNeedsPassword(source: Blob): Promise<boolean> {
    return BackupReader.needsPassword(this.byteSource(source));
  }

  /**
   * Opens a backup to read, as an entry of its own in the sidebar, never merged into a server's
   * chats. Every record is checked as it comes in, and one that fails is left out and counted.
   * The same backup opened again is the one entry it already has (`already`). Nothing of the key
   * or password is kept, and nothing is fetched or sent: an archive opens no connection.
   */
  async openBackup(source: Blob, secret: BackupSecret, job: string): Promise<{ id: string; already: boolean; dropped: number }> {
    const bytes = this.byteSource(source);
    const reader = await BackupReader.open(bytes, secret);
    const running = { cancelled: false };
    this.backupJobs.set(job, running);
    // Its ID comes from its meta, which is only known once it's read, so it's read into a database of its own first.
    const staging = `${ARCHIVE_PREFIX}${toHexId(wasm.randomBytes(16))}`;
    const key = archiveKeyFor(this.options.deviceKey, staging);
    const db: LocalDb = await this.options.db.open(archiveDbName(staging));
    try {
      const meta = await importBackup(
        reader,
        bytes.size,
        db,
        new ArchiveSeal(key),
        (done, total) => this.options.onEvent({ type: "backup_progress", serverId: staging, job, stage: "reading", done, total }),
        () => running.cancelled,
        () => new Error(t("errors.backupCancelled")),
      );
      const id = `${ARCHIVE_PREFIX}${meta.id}`;
      if (this.archives.has(id)) {
        await this.options.db.remove(archiveDbName(staging));
        return { id, already: true, dropped: meta.dropped };
      }
      // Kept under the staging name's key: the archive's ID is the backup's own, which says nothing of where it's kept.
      this.index.run("INSERT INTO archives(id, position, meta) VALUES(?, ?, ?)", [id, this.nextPosition(), this.sealArchiveMeta(id, { ...meta, store: staging })]);
      this.archives.set(id, new ArchiveSession(id, meta, this.pausable(db), key, this.options.files ?? blobFiles));
      return { id, already: false, dropped: meta.dropped };
    } catch (error) {
      await this.options.db.remove(archiveDbName(staging));
      throw error;
    } finally {
      this.backupJobs.delete(job);
    }
  }

  /** Removes an opened backup from this device: its entry and what it read in. The file someone saved isn't touched. */
  async closeArchive(id: string): Promise<void> {
    const row = this.index.get<{ meta: Uint8Array }>("SELECT meta FROM archives WHERE id = ?", [id]);
    this.archives.delete(id);
    this.index.run("DELETE FROM archives WHERE id = ?", [id]);
    if (!row) return;
    try {
      await this.options.db.remove(archiveDbName(this.openArchiveMeta(id, row.meta).store));
    } catch (error) {
      console.warn("[zuna] removing an archive's data", error);
    }
  }

  private byteSource(source: Blob): ByteSource {
    const files = this.options.files ?? blobFiles;
    return { size: files.size(source), read: (start, end) => files.read(source, start, end) };
  }

  private sealArchiveMeta(id: string, meta: ArchiveMeta & { store: string }): Uint8Array {
    return wasm.aeadSeal(this.serverKey(id), utf8(JSON.stringify(meta)), label("archive"));
  }

  private openArchiveMeta(id: string, sealed: Uint8Array): ArchiveMeta & { store: string } {
    return JSON.parse(fromUtf8(wasm.aeadOpen(this.serverKey(id), sealed, label("archive"))));
  }

  private async openArchive(id: string, meta: ArchiveMeta & { store: string }): Promise<void> {
    const db = this.pausable(await this.options.db.open(archiveDbName(meta.store)));
    this.archives.set(id, new ArchiveSession(id, meta, db, archiveKeyFor(this.options.deviceKey, meta.store), this.options.files ?? blobFiles));
  }

  /** Stops a backup being made or opened, which keeps nothing of it. */
  cancelBackup(job: string): void {
    const running = this.backupJobs.get(job);
    if (running) running.cancelled = true;
  }

  /**
   * Signs out of a server and erases everything stored for it on this device.
   * This, and signing in again, are the only things that erase it: the person's
   * own decisions.
   */
  async leaveServer(serverId: string): Promise<void> {
    await this.sessions.get(serverId)?.signOut();
    await this.forgetServer(serverId);
  }

  /** Deletes the account on a server, and then everything stored for it on this device. */
  async deleteAccount(serverId: string, password: string): Promise<void> {
    await this.session(serverId).deleteAccount(password);
    await this.forgetServer(serverId);
  }

  private async forgetServer(serverId: string): Promise<void> {
    const session = this.sessions.get(serverId);
    session?.stop();
    this.sessions.delete(serverId);
    this.index.run("DELETE FROM servers WHERE id = ?", [serverId]);
    await this.options.db.remove(serverDbName(serverId));
  }

  nudge(): void {
    for (const session of this.sessions.values()) session.nudge();
    this.telegram?.nudge();
  }

  /**
   * The language the app shows, by its tag, with its catalog from packages/i18n/locales, so
   * that what the core words itself, its errors and notifications, and the server's messages
   * read the same. English needs no catalog. The interface is told to read every server's chats and
   * people again, as what the core words in them, such as a chat with oneself, reads differently now.
   */
  setLanguage(tag: string, catalog: unknown): void {
    useCatalog(tag, catalog);
    const servers = [...this.sessions.keys(), ...(this.telegram ? [TELEGRAM_ID] : []), ...this.archives.keys()];
    for (const serverId of servers) {
      this.options.onEvent({ type: "conversations", serverId });
      this.options.onEvent({ type: "users", serverId });
    }
  }

  /**
   * Closes every connection while the app can't run (an iOS app in the
   * background), and takes no writes until `resume()`, since the share
   * extension may use the same data meanwhile.
   */
  suspend(): void {
    for (const session of this.sessions.values()) session.suspend();
    for (const db of this.dbs) db.paused = true;
  }

  /**
   * Reconnects after `suspend()` and catches up on what happened meanwhile.
   * If something tried to write while suspended, such as a send that was
   * still under way, everything is read again first, as in `reload()`, and
   * this says so.
   */
  async resume(): Promise<boolean> {
    if (this.dbs.some((db) => db.refused)) {
      await this.reload();
      return true;
    }
    for (const db of this.dbs) db.paused = false;
    for (const session of this.sessions.values()) session.resume();
    return false;
  }

  /**
   * Reads everything again from this device's databases and reconnects, for
   * an app that was suspended while another process used them, such as the
   * iOS share extension: what it held in memory, its MLS groups above all,
   * may be behind what's stored. Work left over from before can't write.
   */
  async reload(): Promise<void> {
    for (const session of this.sessions.values()) {
      session.stop();
      this.replaced.add(session);
    }
    for (const db of this.dbs) db.paused = true;
    this.sessions.clear();
    this.dbs = [];
    await this.open();
  }

  /**
   * Stops for good, as when the app quits: the person shows as offline at once, rather than
   * after the server's linger for a connection lost, as Telegram's desktop app says so before
   * it quits (`Updates::isQuitPrevent`).
   */
  stop(): void {
    for (const session of this.sessions.values()) {
      session.setActive(false);
      session.stop();
    }
    this.telegram?.setActive(false);
    this.telegram?.stop();
  }
}
