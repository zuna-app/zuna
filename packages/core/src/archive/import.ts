// Opening a backup into an archive's own database (docs/BACKUPS_PLAN.md, "Opening one"): one pass
// over every frame, each record checked as a message that came decrypted is, since whoever holds
// the key can write a backup that says anything. One record that fails is dropped and counted, not
// the whole backup; a frame that doesn't open ends it.

import * as wasm from "@zuna/crypto";
import { fromBase64, fromUtf8, utf8 } from "../encoding";
import type { LocalDb } from "../db";
import { plainName } from "../hidden";
import { mediaIn } from "../media";
import { indexTokens, mediaTag } from "../search";
import { DB_LABEL, readStoredBody, type StoredBody } from "../session/shared";
import { MEDIA_KINDS } from "../media";
import type { BotInfo, GroupKind, GroupRole, Profile, Role } from "../types";
import { parseChannelDetails, parseGroupDetails, parseProfile } from "../validate";
import { BackupReader, chunkOf, DamagedBackup, FRAME_CHUNK, recordsOf } from "../backup/format";
import { BODY_KEYS, type BackupBody, type Coverage, type GroupRecord, type MetaRecord, type UserRecord } from "../backup/records";

/** An ID as servers and apps make them. */
export const ID = /^[0-9a-f]{32}$/;
/** A message's ID, or a notice's, which a device names itself. */
const MESSAGE = /^(?:[0-9a-f]{32}|sys-[0-9a-f]{1,32})$/;
const FILE_ID = /^[0-9a-f]{1,64}$/;
/** The most of each an archive takes: far past any server's, and short of what would fill a disk for nothing. */
export const LIMITS = { users: 200_000, groups: 200_000, members: 100_000, records: 20_000_000, files: 2_000_000, chunks: 1 << 24, reactions: 2000 };
/** A chunk as the server held it: a mebibyte sealed, and a little. */
const MAX_CHUNK = (1 << 20) + 256;
const ICON_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const MAX_ICON = 1 << 20;

/** The archive's tables: what its readers need, and nothing a server's database keeps for keys or sending. */
export const ARCHIVE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, data BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, kind TEXT NOT NULL, data BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS messages (
    row_id INTEGER PRIMARY KEY,
    group_id TEXT NOT NULL,
    id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    sender TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    pinned_at INTEGER,
    body BLOB NOT NULL,
    UNIQUE (group_id, id)
  );
  CREATE INDEX IF NOT EXISTS messages_order ON messages(group_id, seq, row_id);
  CREATE INDEX IF NOT EXISTS messages_pinned ON messages(group_id, pinned_at) WHERE pinned_at IS NOT NULL;
  CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, chunks INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS chunks (file_id TEXT NOT NULL, idx INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (file_id, idx));
  CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(tokens, content='', contentless_delete=1);
  CREATE TABLE IF NOT EXISTS media (row_id INTEGER NOT NULL, group_id TEXT NOT NULL, kind TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (row_id, kind));
  CREATE INDEX IF NOT EXISTS media_group ON media(group_id, kind);
`;

/** A message as the archive keeps it, sealed to its row. */
export interface ArchivedMessage {
  sender: string;
  createdAt: number;
  editedAt: number | null;
  pinnedAt: number | null;
  pinnedBy: string | null;
  body: BackupBody;
}

/** What the index keeps of an archive, sealed: what its entry in the sidebar shows, and what it says of itself. */
export interface ArchiveMeta {
  id: string;
  createdAt: number;
  app: string;
  name: string;
  url: string;
  icon: string | null;
  account: { userId: string; username: string };
  files: boolean;
  /** The device that made it hadn't read every conversation to its end. */
  incomplete: boolean;
  offline: boolean;
  filesMissing: number;
  /** Records that didn't pass the checks, and were left out. */
  dropped: number;
}

/** Seals and opens what an archive keeps, under its key from the device key, each to its row. */
export class ArchiveSeal {
  constructor(private readonly key: Uint8Array) {}
  seal(name: string, row: string, value: unknown): Uint8Array {
    return wasm.aeadSeal(this.key, utf8(JSON.stringify(value)), DB_LABEL(`archive/${name}`, row));
  }
  open<T>(name: string, row: string, data: Uint8Array): T {
    return JSON.parse(fromUtf8(wasm.aeadOpen(this.key, data, DB_LABEL(`archive/${name}`, row))));
  }
  /** The key search words and kinds of media are hashed with, as a server's are with its own. */
  get searchKey(): Uint8Array {
    return wasm.hkdfSha256(this.key, new Uint8Array(0), utf8("zuna/local/archive-search"), 32);
  }
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const isTime = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isTimeOrNull = (value: unknown): value is number | null => value === null || isTime(value);
const text = (value: unknown, max: number): string | null => (typeof value === "string" && value.length <= max ? plainName(value) : null);
const ROLES = new Set<Role>(["owner", "admin", "member"]);
const GROUP_ROLES = new Set<GroupRole>(["admin", "member"]);
const KINDS = new Set<GroupKind>(["dm", "group", "channel"]);

/** The meta record, which every backup starts with: anything else first isn't a backup that can be read. */
export function checkMeta(value: unknown): MetaRecord | null {
  if (!isObject(value) || value.t !== "meta" || typeof value.id !== "string" || !ID.test(value.id) || !isTime(value.createdAt)) return null;
  const server = value.server;
  const account = value.account;
  if (!isObject(server) || !isObject(account)) return null;
  const name = text(server.name, 1024);
  const url = text(server.url, 2048);
  const app = text(value.app, 64);
  const userId = typeof account.userId === "string" && ID.test(account.userId) ? account.userId : null;
  const username = text(account.username, 64);
  if (name === null || url === null || app === null || userId === null || username === null || typeof value.files !== "boolean") return null;
  let icon: string | null = null;
  let iconMime: string | null = null;
  if (typeof server.icon === "string" && typeof server.iconMime === "string" && ICON_MIMES.has(server.iconMime) && server.icon.length <= Math.ceil(MAX_ICON / 3) * 4 && /^[A-Za-z0-9+/]*={0,2}$/.test(server.icon)) {
    icon = server.icon;
    iconMime = server.iconMime;
  }
  const coverage: Coverage[] = Array.isArray(value.coverage)
    ? value.coverage
        .slice(0, LIMITS.groups)
        .filter((item): item is Coverage => isObject(item) && typeof item.group === "string" && ID.test(item.group) && isTime(item.held) && isTime(item.total))
        .map((item) => ({ group: item.group, held: item.held, total: item.total }))
    : [];
  return { t: "meta", id: value.id, createdAt: value.createdAt, app, server: { name, url, icon, iconMime }, account: { userId, username }, files: value.files, offline: value.offline === true, coverage };
}

function checkBot(value: unknown): BotInfo | null {
  if (!isObject(value) || typeof value.ownerId !== "string" || !ID.test(value.ownerId) || typeof value.listed !== "boolean") return null;
  const add = value.add === "admins" || value.add === "anyone" ? value.add : "owner";
  return { ownerId: value.ownerId, listed: value.listed, add };
}

export function checkUser(value: Record<string, unknown>): UserRecord | null {
  if (typeof value.id !== "string" || !ID.test(value.id)) return null;
  const username = text(value.username, 64);
  const profile: Profile | null = parseProfile(value.profile);
  if (username === null || !profile || !ROLES.has(value.role as Role)) return null;
  return { t: "user", id: value.id, username, role: value.role as Role, profile, bot: checkBot(value.bot), deleted: value.deleted === true };
}

export function checkGroup(value: Record<string, unknown>): GroupRecord | null {
  if (typeof value.id !== "string" || !ID.test(value.id) || !KINDS.has(value.kind as GroupKind) || !isTime(value.createdAt)) return null;
  const kind = value.kind as GroupKind;
  const peerId = kind === "dm" && typeof value.peerId === "string" && ID.test(value.peerId) ? value.peerId : null;
  if (kind === "dm" && !peerId) return null;
  if (!Array.isArray(value.members) || value.members.length > LIMITS.members) return null;
  const members = value.members.flatMap((member) =>
    isObject(member) && typeof member.userId === "string" && ID.test(member.userId) && GROUP_ROLES.has(member.role as GroupRole) && isTime(member.joinedAt)
      ? [{ userId: member.userId, role: member.role as GroupRole, joinedAt: member.joinedAt }]
      : [],
  );
  if (kind === "channel") {
    const channel = value.channel;
    if (!isObject(channel) || (channel.type !== "text" && channel.type !== "voice") || !Number.isSafeInteger(channel.position)) return null;
    const details = parseChannelDetails({ name: value.name, topic: channel.topic || undefined, category: channel.category || undefined });
    if (!details) return null;
    return {
      t: "group", id: value.id, kind, peerId: null, name: details.name, description: details.topic ?? "", avatar: null, createdAt: value.createdAt, members,
      channel: { type: channel.type, topic: details.topic ?? "", category: details.category ?? "", position: channel.position as number },
    };
  }
  const details = parseGroupDetails({ name: value.name || undefined, description: value.description || undefined, avatar: value.avatar ?? undefined });
  if (!details) return null;
  return { t: "group", id: value.id, kind, peerId, name: details.name ?? "", description: details.description ?? "", avatar: details.avatar ?? null, createdAt: value.createdAt, members, channel: null };
}

/** A message's body as validate.ts reads any other, holding only what an archive shows. */
export function checkBody(id: string, value: unknown): BackupBody | null {
  if (!isObject(value)) return null;
  const parsed: StoredBody | null = readStoredBody({ id }, value as StoredBody);
  // Something to act on is shown nowhere, and what disappears never went in a backup.
  if (!parsed || parsed.signal || parsed.expiresIn) return null;
  if ((parsed.reactions?.length ?? 0) > LIMITS.reactions) return null;
  const out: Record<string, unknown> = {};
  for (const key of BODY_KEYS) if (parsed[key] !== undefined) out[key] = parsed[key];
  return out as BackupBody;
}

export interface ImportProgress {
  (read: number, total: number): void;
}

/**
 * Reads every frame of a backup into an archive's database, which is empty. Throws for a backup
 * that's damaged, cut off or doesn't start with its meta, and for a cancel; the caller then
 * removes the database. Gives what the index keeps of it.
 */
export async function importBackup(
  reader: BackupReader,
  size: number,
  db: LocalDb,
  seal: ArchiveSeal,
  progress: ImportProgress,
  cancelled: () => boolean,
  onCancel: () => Error,
): Promise<ArchiveMeta> {
  db.run(ARCHIVE_SCHEMA);
  const searchKey = seal.searchKey;
  const mediaTags = new Map(MEDIA_KINDS.map((kind) => [kind, mediaTag(searchKey, kind)]));
  let meta: MetaRecord | null = null;
  const users = new Set<string>();
  const groups = new Map<string, GroupKind>();
  /** Files named, and the chunks of each that came. */
  const files = new Map<string, { chunks: number; came: Set<number> }>();
  let records = 0;
  let dropped = 0;
  let missing = 0;
  let current: string | null = null;

  const record = (value: unknown) => {
    if (++records > LIMITS.records) throw new DamagedBackup();
    if (!meta) {
      meta = checkMeta(value);
      if (!meta) throw new DamagedBackup();
      return;
    }
    if (!isObject(value)) return void dropped++;
    switch (value.t) {
      case "user": {
        const user = users.size < LIMITS.users ? checkUser(value) : null;
        if (!user || users.has(user.id)) return void dropped++;
        users.add(user.id);
        db.run("INSERT INTO users(id, data) VALUES(?, ?)", [user.id, seal.seal("user", user.id, user)]);
        return;
      }
      case "group": {
        const group = groups.size < LIMITS.groups ? checkGroup(value) : null;
        if (!group || groups.has(group.id)) return void dropped++;
        groups.set(group.id, group.kind);
        db.run("INSERT INTO groups(id, kind, data) VALUES(?, ?, ?)", [group.id, group.kind, seal.seal("group", group.id, group)]);
        return;
      }
      case "message": {
        // Only in a conversation the file named, from someone it named.
        if (typeof value.group !== "string" || !groups.has(value.group) || typeof value.sender !== "string" || !users.has(value.sender)) return void dropped++;
        if (typeof value.id !== "string" || !MESSAGE.test(value.id) || !Number.isSafeInteger(value.seq) || (value.seq as number) < 0) return void dropped++;
        if (!isTime(value.createdAt) || !isTimeOrNull(value.editedAt) || !isTimeOrNull(value.pinnedAt)) return void dropped++;
        const pinnedBy = typeof value.pinnedBy === "string" && users.has(value.pinnedBy) ? value.pinnedBy : null;
        const body = checkBody(value.id, value.body);
        if (!body) return void dropped++;
        const kept: ArchivedMessage = { sender: value.sender, createdAt: value.createdAt, editedAt: value.editedAt ?? null, pinnedAt: value.pinnedAt ?? null, pinnedBy, body };
        const row = `${value.group}/${value.id}`;
        const exists = db.get("SELECT 1 AS x FROM messages WHERE group_id = ? AND id = ?", [value.group, value.id]);
        if (exists) return void dropped++;
        db.run("INSERT INTO messages(group_id, id, seq, sender, created_at, pinned_at, body) VALUES(?, ?, ?, ?, ?, ?, ?)", [
          value.group, value.id, value.seq as number, value.sender, value.createdAt, kept.pinnedAt, seal.seal("message", row, kept),
        ]);
        const rowId = db.get<{ id: number }>("SELECT last_insert_rowid() AS id")!.id;
        const words = [body.text ?? "", ...(body.attachments ?? []).map((item) => item.name)].join(" ");
        const tokens = indexTokens(searchKey, words);
        if (tokens) db.run("INSERT INTO search(rowid, tokens) VALUES(?, ?)", [rowId, tokens]);
        for (const [kind, count] of mediaIn(body)) db.run("INSERT INTO media(row_id, group_id, kind, count) VALUES(?, ?, ?, ?)", [rowId, value.group, mediaTags.get(kind)!, count]);
        return;
      }
      case "file": {
        if (typeof value.id !== "string" || !FILE_ID.test(value.id) || files.has(value.id) || files.size >= LIMITS.files) return void dropped++;
        if (!Number.isSafeInteger(value.chunks) || (value.chunks as number) < 1 || (value.chunks as number) > LIMITS.chunks) return void dropped++;
        files.set(value.id, { chunks: value.chunks as number, came: new Set() });
        current = value.id;
        return;
      }
      case "missing": {
        if (Number.isSafeInteger(value.files) && (value.files as number) >= 0) missing += Math.min(value.files as number, LIMITS.files);
        return;
      }
      default:
        dropped++;
    }
  };

  const read = { done: 0 };
  for await (const frame of reader.frames()) {
    if (cancelled()) throw onCancel();
    read.done = frame.offset + frame.length;
    db.transaction(() => {
      if (frame.plain[0] === FRAME_CHUNK) {
        const chunk = chunkOf(frame.plain);
        const file = files.get(chunk.fileId);
        // A chunk only of the file just named, in its place, and no larger than the server's.
        if (!file || chunk.fileId !== current || chunk.index >= file.chunks || file.came.has(chunk.index) || chunk.bytes.length > MAX_CHUNK) return void dropped++;
        file.came.add(chunk.index);
        db.run("INSERT INTO chunks(file_id, idx, data) VALUES(?, ?, ?)", [chunk.fileId, chunk.index, chunk.bytes.slice()]);
      } else {
        for (const value of recordsOf(frame.plain)) record(value);
      }
    });
    progress(read.done, size);
  }
  if (!meta) throw new DamagedBackup();
  // A file is kept whole or not at all: one with chunks missing reads as missing.
  db.transaction(() => {
    for (const [id, file] of files) {
      if (file.came.size === file.chunks) db.run("INSERT INTO files(id, chunks) VALUES(?, ?)", [id, file.chunks]);
      else {
        db.run("DELETE FROM chunks WHERE file_id = ?", [id]);
        missing++;
      }
    }
  });
  const m = meta as MetaRecord;
  const incomplete = m.coverage.some((item) => groups.has(item.group) && item.held < item.total);
  return {
    id: m.id,
    createdAt: m.createdAt,
    app: m.app,
    name: m.server.name,
    url: m.server.url,
    icon: m.server.icon && m.server.iconMime ? `data:${m.server.iconMime};base64,${m.server.icon}` : null,
    account: m.account,
    files: m.files,
    incomplete,
    offline: m.offline,
    filesMissing: missing,
    dropped,
  };
}

/** A data URL's bytes, as the index keeps the server's picture. */
export const iconBytes = (url: string): Uint8Array => fromBase64(url.slice(url.indexOf(",") + 1));
