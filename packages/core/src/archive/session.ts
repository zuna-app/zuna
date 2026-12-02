// An opened backup, read-only (docs/BACKUPS_PLAN.md, "Reading one"). It has only what reads, each
// with the name and result ServerSession gives it, so the apps' screens call it unchanged, and
// nothing that sends, changes, joins or connects: it opens no connection at all. What it holds is
// what its file said, checked as it came in (import.ts), and proves nothing about who said what.

import * as wasm from "@zuna/crypto";
import { fromBase64 } from "../encoding";
import type { LocalDb, SqlValue } from "../db";
import type { FileAdapter } from "../files";
import { t } from "../i18n";
import { MEDIA_KINDS } from "../media";
import { mediaTag, queryTokens } from "../search";
import { PAGE_SIZE, TIME_DIFFERS_MS } from "../session/shared";
import type {
  ChannelView,
  ConnectionState,
  ConversationView,
  EmoteRef,
  EmoteSet,
  MediaCounts,
  MediaKind,
  MessageView,
  Preferences,
  ReplyPreview,
  Role,
  RoleView,
  SearchResult,
  SelfPermission,
  ServerInfo,
  UserView,
} from "../types";
import type { GroupRecord, UserRecord } from "../backup/records";
import { ARCHIVE_SCHEMA, type ArchivedMessage, type ArchiveMeta, ArchiveSeal } from "./import";

interface Row {
  row_id: number;
  group_id: string;
  id: string;
  seq: number;
  sender: string;
  created_at: number;
  pinned_at: number | null;
  body: Uint8Array;
}

const NO_PREFERENCES: Preferences = { pinned: [], hidden: [], muted: [], sendReadReceipts: false };

export class ArchiveSession {
  private readonly seal: ArchiveSeal;
  private readonly searchKey: Uint8Array;
  private readonly mediaTags: Map<MediaKind, string>;
  private users = new Map<string, UserRecord>();
  private groups = new Map<string, GroupRecord>();

  constructor(
    /** The entry's ID, as the sidebar and `rpc.ts` know it. */
    readonly id: string,
    readonly meta: ArchiveMeta,
    private readonly db: LocalDb,
    key: Uint8Array,
    private readonly files: FileAdapter,
  ) {
    this.seal = new ArchiveSeal(key);
    this.searchKey = this.seal.searchKey;
    this.mediaTags = new Map(MEDIA_KINDS.map((kind) => [kind, mediaTag(this.searchKey, kind)]));
    db.run(ARCHIVE_SCHEMA);
    for (const row of db.all<{ id: string; data: Uint8Array }>("SELECT id, data FROM users")) {
      try {
        this.users.set(row.id, this.seal.open<UserRecord>("user", row.id, row.data));
      } catch {
        // One that doesn't open, as with something outside Zuna changing it, is nobody.
      }
    }
    for (const row of db.all<{ id: string; data: Uint8Array }>("SELECT id, data FROM groups")) {
      try {
        this.groups.set(row.id, this.seal.open<GroupRecord>("group", row.id, row.data));
      } catch {
        // As above.
      }
    }
  }

  // --- What the apps read of every server, as an archive has it ---

  getSelf(): { userId: string; username: string; role: Role; deviceId: string; may: SelfPermission[] } {
    return { userId: this.meta.account.userId, username: this.meta.account.username, role: "member", deviceId: "", may: [] };
  }

  /** A server's roles come from its server, which an archive never asks. */
  getRoles(): RoleView[] {
    return [];
  }

  /** An archive is never connected, and never connects. */
  getConnectionState(): ConnectionState {
    return "offline";
  }

  /** A server's details come from its server, which an archive never asks. */
  getInfo(): ServerInfo | null {
    return null;
  }

  getPreferences(): Preferences {
    return NO_PREFERENCES;
  }

  /** Emotes show by their names: their pictures are the server's. */
  getEmotes(): EmoteSet {
    return { set_id: "", set_name: "", emotes: [] };
  }

  emotesIn(_text: string): Record<string, EmoteRef> {
    return {};
  }

  getVoiceMembers(): never[] {
    return [];
  }

  getCalls(): never[] {
    return [];
  }

  getSounds(): never[] {
    return [];
  }

  getNewDevices(): never[] {
    return [];
  }
  /** A backup's server's disk is nothing to this device. */
  getStorage(): null {
    return null;
  }

  unreadMentions(_groupId: string, _after: number): { id: string; seq: number }[] {
    return [];
  }

  /** The archive has nobody else's server to ask: it's whatever its file says. */
  serverUrl(): string {
    return "";
  }

  getUsers(): UserView[] {
    const self = this.meta.account.userId;
    return [...this.users.values()].map((user) => ({
      id: user.id,
      username: user.username,
      role: user.role,
      displayName: user.profile.displayName || user.username,
      bio: user.profile.bio ?? "",
      avatar: user.profile.avatar ?? null,
      online: false,
      lastSeenAt: null,
      hidesLastSeen: true,
      banned: false,
      deleted: user.deleted,
      trust: "unverified",
      isSelf: user.id === self,
      // A backup is read, never acted on.
      outranked: false,
      bot: user.bot,
      commands: [],
    }));
  }

  getConversations(): ConversationView[] {
    return [...this.groups.values()]
      .filter((group) => group.kind !== "channel")
      .map((group) => this.conversationOf(group))
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt || a.title.localeCompare(b.title));
  }

  getChannels(): ChannelView[] {
    return [...this.groups.values()]
      .filter((group) => group.kind === "channel" && group.channel)
      .sort((a, b) => a.channel!.position - b.channel!.position)
      .map((group) => ({
        id: group.id,
        type: group.channel!.type,
        key: `group:${group.id}`,
        name: group.name,
        topic: group.channel!.topic,
        category: group.channel!.category,
        bitrate: 0,
        position: group.channel!.position,
        userLimit: 0,
        screenLimit: 0,
        sounds: false,
        watch: false,
        restricted: false,
        permissions: {},
        may: [],
        slowMode: 0,
        unreadable: false,
        conversation: this.conversationOf(group),
      }));
  }

  private conversationOf(group: GroupRecord): ConversationView {
    const last = this.db.get<Row>("SELECT * FROM messages WHERE group_id = ? ORDER BY seq DESC, row_id DESC LIMIT 1", [group.id]);
    const lastMessage = last ? this.view(last) : null;
    let title = group.name || t("chat.unknown");
    let avatar = group.avatar;
    if (group.kind === "dm" && group.peerId) {
      const peer = this.users.get(group.peerId);
      title = group.peerId === this.meta.account.userId ? t("chat.savedMessages") : peer?.profile.displayName || peer?.username || t("chat.unknown");
      avatar = peer?.profile.avatar ?? null;
    }
    return {
      key: group.kind === "dm" ? `user:${group.peerId}` : `group:${group.id}`,
      kind: group.kind,
      groupId: group.id,
      peerId: group.peerId,
      title,
      avatar,
      description: group.description,
      lastMessage,
      lastActivityAt: lastMessage?.createdAt ?? group.createdAt,
      unread: 0,
      mentioned: false,
      unreadMentions: 0,
      pinned: false,
      muted: false,
      mutedUntil: null,
      hidden: false,
      markedUnread: false,
      mentionsOnly: false,
      blocked: false,
      bot: group.kind === "dm" && !!group.peerId && !!this.users.get(group.peerId)?.bot,
      members: group.members,
      historyVisible: false,
      readBy: {},
      ownRead: Number.MAX_SAFE_INTEGER,
      ready: true,
      removed: false,
      disappearAfter: 0,
      slowMode: 0,
      slowUntil: 0,
      may: [],
      memberMay: null,
    };
  }

  // --- Reading messages ---

  private opened(row: Row): ArchivedMessage | null {
    try {
      return this.seal.open<ArchivedMessage>("message", `${row.group_id}/${row.id}`, row.body);
    } catch {
      return null;
    }
  }

  private view(row: Row): MessageView {
    const kept = this.opened(row);
    const body = kept?.body ?? {};
    const view: MessageView = {
      id: row.id,
      groupId: row.group_id,
      seq: row.seq,
      senderId: row.sender,
      createdAt: row.created_at,
      editedAt: kept?.editedAt ?? null,
      deletedAt: null,
      pinnedAt: kept?.pinnedAt ?? null,
      pinnedBy: kept?.pinnedBy ?? null,
      status: kept ? "sent" : "invalid",
      text: body.text ?? "",
      emotes: body.emotes ?? {},
      attachments: body.attachments ?? [],
      mentions: body.mentions ?? [],
      reply: body.replyTo ? this.replyPreview(row.group_id, body.replyTo) : null,
      reactions: body.reactions ?? [],
      system: body.system ?? null,
      preview: body.preview ?? null,
      forwarded: body.forwarded ?? null,
      location: body.location ?? null,
      buttons: body.buttons && this.users.get(row.sender)?.bot ? body.buttons : [],
      expiresAt: null,
    };
    if (body.sentAt !== undefined && Math.abs(body.sentAt - (view.editedAt ?? view.createdAt)) > TIME_DIFFERS_MS) view.timeDiffers = true;
    return view;
  }

  private replyPreview(groupId: string, id: string): ReplyPreview {
    const row = this.db.get<Row>("SELECT * FROM messages WHERE group_id = ? AND id = ?", [groupId, id]);
    const kept = row && this.opened(row);
    // One the backup doesn't have reads as deleted: an archive can't go and fetch it.
    if (!row || !kept) return { id, senderId: "", text: "", hasAttachment: false, deleted: true };
    return {
      id,
      senderId: row.sender,
      text: kept.body.text?.slice(0, 200) || (kept.body.location ? "📍 Location" : ""),
      hasAttachment: (kept.body.attachments?.length ?? 0) > 0,
      deleted: false,
    };
  }

  async loadMessages(groupId: string, before?: number): Promise<{ messages: MessageView[]; hasMore: boolean }> {
    const rows = this.db
      .all<Row>(
        `SELECT * FROM messages WHERE group_id = ? AND seq < ? ORDER BY seq DESC, id LIKE 'sys-%' DESC, row_id DESC LIMIT ?`,
        [groupId, before ?? Number.MAX_SAFE_INTEGER, PAGE_SIZE + 1],
      )
      .reverse();
    const hasMore = rows.length > PAGE_SIZE;
    if (hasMore) {
      const cut = rows.shift()!.seq;
      while (rows[0]?.seq === cut) rows.shift();
    }
    return { messages: rows.map((row) => this.view(row)), hasMore };
  }

  async loadAround(groupId: string, seq: number): Promise<MessageView[]> {
    const rows = this.db.all<Row>(
      `SELECT * FROM (
         SELECT * FROM messages WHERE group_id = ? AND seq <= ? ORDER BY seq DESC LIMIT ?
       ) UNION SELECT * FROM (
         SELECT * FROM messages WHERE group_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?
       ) ORDER BY seq ASC`,
      [groupId, seq, PAGE_SIZE / 2 + 1, groupId, seq, PAGE_SIZE / 2],
    );
    return rows.map((row) => this.view(row));
  }

  async loadNewer(groupId: string, after: number): Promise<{ messages: MessageView[]; hasMore: boolean }> {
    const rows = this.db.all<Row>(`SELECT * FROM messages WHERE group_id = ? AND seq > ? ORDER BY seq ASC, id LIKE 'sys-%' ASC, row_id ASC LIMIT ?`, [groupId, after, PAGE_SIZE + 1]);
    const hasMore = rows.length > PAGE_SIZE;
    if (hasMore) {
      const cut = rows.pop()!.seq;
      while (rows.at(-1)?.seq === cut) rows.pop();
    }
    return { messages: rows.map((row) => this.view(row)), hasMore };
  }

  async messageById(groupId: string, id: string): Promise<MessageView | null> {
    const row = this.db.get<Row>("SELECT * FROM messages WHERE group_id = ? AND id = ?", [groupId, id]);
    return row ? this.view(row) : null;
  }

  async loadPins(groupId: string): Promise<MessageView[]> {
    return this.db.all<Row>("SELECT * FROM messages WHERE group_id = ? AND pinned_at IS NOT NULL ORDER BY pinned_at DESC", [groupId]).map((row) => this.view(row));
  }

  search(query: string, groupId?: string, limit = 50): SearchResult[] {
    const match = queryTokens(this.searchKey, query);
    if (!match) return [];
    const params: SqlValue[] = [match];
    let filter = "";
    if (groupId) {
      filter = " AND m.group_id = ?";
      params.push(groupId);
    }
    params.push(limit);
    const rows = this.db.all<Row>(`SELECT m.* FROM search s JOIN messages m ON m.row_id = s.rowid WHERE search MATCH ?${filter} ORDER BY m.created_at DESC LIMIT ?`, params);
    return rows.map((row) => {
      const group = this.groups.get(row.group_id);
      return { message: this.view(row), conversationKey: group?.kind === "dm" ? `user:${group.peerId}` : `group:${row.group_id}` };
    });
  }

  /** Everything an archive has is all it will ever have, so its search is as whole as it gets. */
  searchCoverage(): { done: number; total: number } {
    return { done: 1, total: 1 };
  }

  mediaCounts(groupId: string): MediaCounts {
    const counts = Object.fromEntries(MEDIA_KINDS.map((kind) => [kind, 0])) as MediaCounts;
    const rows = this.db.all<{ kind: string; count: number }>("SELECT kind, SUM(count) AS count FROM media WHERE group_id = ? GROUP BY kind", [groupId]);
    for (const row of rows) {
      const kind = MEDIA_KINDS.find((item) => this.mediaTags.get(item) === row.kind);
      if (kind) counts[kind] = Number(row.count);
    }
    return counts;
  }

  loadMedia(groupId: string, kind: MediaKind, before?: number, limit = PAGE_SIZE): { messages: MessageView[]; hasMore: boolean } {
    const rows = this.db.all<Row>(
      `SELECT m.* FROM media d JOIN messages m ON m.row_id = d.row_id WHERE d.group_id = ? AND d.kind = ? AND m.seq < ? ORDER BY m.seq DESC LIMIT ?`,
      [groupId, this.mediaTags.get(kind) ?? "", before ?? Number.MAX_SAFE_INTEGER, limit + 1],
    );
    return { messages: rows.slice(0, limit).map((row) => this.view(row)), hasMore: rows.length > limit };
  }

  // --- Files ---

  /** A file from the backup, opened with its own key as a download is. One the backup doesn't hold says so. */
  async downloadFile(ref: { fileId: string; key: string; prefix: string; chunks: number; mime?: string }, onProgress?: (loaded: number, total: number) => void): Promise<Blob> {
    const parts: Uint8Array[] = [];
    for (let index = 0; index < ref.chunks; index++) {
      parts.push(this.openChunk(ref, index));
      onProgress?.(index + 1, ref.chunks);
    }
    return this.files.assemble(parts, ref.mime ?? "application/octet-stream");
  }

  async downloadChunk(ref: { fileId: string; key: string; prefix: string; chunks: number; mime?: string }, index: number): Promise<Blob> {
    if (!Number.isSafeInteger(index) || index < 0 || index >= ref.chunks) throw new Error(t("errors.thisFileIsIncomplete"));
    return this.files.assemble([this.openChunk(ref, index)], ref.mime ?? "application/octet-stream");
  }

  private openChunk(ref: { fileId: string; key: string; prefix: string; chunks: number }, index: number): Uint8Array {
    const file = this.db.get<{ chunks: number }>("SELECT chunks FROM files WHERE id = ?", [ref.fileId]);
    const chunk = this.db.get<{ data: Uint8Array }>("SELECT data FROM chunks WHERE file_id = ? AND idx = ?", [ref.fileId, index]);
    if (!file || !chunk || file.chunks !== ref.chunks) throw new Error(t("errors.backupFileMissing"));
    return wasm.streamOpen(fromBase64(ref.key), fromBase64(ref.prefix), index, index === ref.chunks - 1, chunk.data);
  }
}
