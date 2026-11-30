// A live session with one server: everything between the UI and the network.
//
// The rule that keeps this reliable: all MLS operations on a group run one at a
// time under that group's lock, and commits are only applied in server order.
// Any device whose state can't be repaired by that simply rejoins the group
// with an external commit, so a bad state never ends a conversation.
//
// ServerSession is written in parts, in session/, each a class that extends the one
// before it. base.ts lists them, and holds the state they share.

import { BACKUP, type BackupSource, type FileRef } from "./backup/export";
import { backupBody, type GroupRecord, type MessageRecord, type UserRecord } from "./backup/records";
import { SessionLifecycle } from "./session/lifecycle";
import { retried, type MessageRow } from "./session/shared";

export { rotationTiming, tokenTiming, voiceTiming } from "./session/shared";

/** The messages a backup carries: sent, opened, and neither deleted nor disappearing. */
const KEPT = `status = 'sent' AND body IS NOT NULL AND seq IS NOT NULL AND deleted_at IS NULL AND unproven_delete_at IS NULL AND expires_at IS NULL`;

export class ServerSession extends SessionLifecycle {
  /**
   * What a backup reads of this server (backup/export.ts). A symbol's, so it's no method the
   * interface or a plugin can name: only ZunaClient.exportBackup reaches it.
   */
  [BACKUP](): BackupSource {
    return {
      self: () => ({ userId: this.account.userId, username: this.account.username, serverUrl: this.account.serverUrl, serverName: this.info?.name ?? "" }),
      catchUp: async (progress, cancelled) => {
        if (this.signedOutReason || this.stopped) return false;
        const groups = [...this.groups.values()].filter((group) => !group.removedAt && !group.doubtful);
        let done = 0;
        progress(0, groups.length);
        try {
          for (const group of groups) {
            if (cancelled()) return true;
            await this.syncGroup(group.id);
            progress(++done, groups.length);
          }
        } catch (error) {
          console.warn("[zuna] catching up before a backup", error);
          return false;
        }
        return !this.signedOutReason;
      },
      icon: async () => (this.info?.has_icon ? this.api.icon() : null),
      users: () => [...this.users.values()].map((user): UserRecord => ({ t: "user", id: user.id, username: user.username, role: user.role, profile: user.profile, bot: user.bot ?? null, deleted: user.deleted })),
      groups: () =>
        [...this.groups.values()]
          .filter((group) => !group.doubtful)
          .map((group): GroupRecord => {
            const channel = group.kind === "channel" ? this.channels.get(group.id) : undefined;
            return {
              t: "group",
              id: group.id,
              kind: group.kind,
              peerId: group.peerId,
              name: channel ? (channel.details?.name ?? "") : (group.meta.name ?? ""),
              description: channel ? (channel.details?.topic ?? "") : (group.meta.description ?? ""),
              avatar: group.kind === "channel" ? null : (group.meta.avatar ?? null),
              createdAt: group.createdAt,
              members: group.members.map((member) => ({ userId: member.userId, role: member.role, joinedAt: member.joinedAt })),
              channel: channel ? { type: channel.api.type, topic: channel.details?.topic ?? "", category: channel.details?.category ?? "", position: channel.api.position } : null,
            };
          }),
      coverage: () => [...this.groups.values()].filter((group) => !group.doubtful).map((group) => ({ group: group.id, held: Math.min(this.syncedSeq(group.id), group.seq), total: group.seq })),
      messages: (groupId, after, limit) => {
        // Nobody blocked here is shown in the archive either: it keeps no list of whom.
        const blocked = this.notFromBlocked("sender_user");
        const rows = this.db.all<MessageRow>(
          `SELECT * FROM messages WHERE group_id = ? AND ${KEPT} AND (seq > ? OR (seq = ? AND row_id > ?))${blocked.sql}
           ORDER BY seq, row_id LIMIT ?`,
          [groupId, after.seq, after.seq, after.row, ...blocked.params, limit],
        );
        const records = rows.flatMap((row): MessageRecord[] => {
          let body;
          try {
            body = this.storedBody(row);
          } catch {
            return [];
          }
          if (!body) return [];
          return [
            {
              t: "message",
              group: row.group_id,
              id: row.id,
              seq: row.seq!,
              sender: row.sender_user,
              createdAt: row.created_at,
              editedAt: row.edited_at,
              pinnedAt: row.pinned_at,
              pinnedBy: row.pinned_by,
              body: backupBody(body),
            },
          ];
        });
        const last = rows.at(-1);
        return { records, next: rows.length < limit || !last ? null : { seq: last.seq!, row: last.row_id } };
      },
      estimate: () => {
        const blocked = this.notFromBlocked("sender_user");
        const messages = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM messages WHERE ${KEPT}${blocked.sql}`, blocked.params)?.n ?? 0;
        const files = new Map<string, FileRef & { size: number }>();
        const note = (ref: { fileId: string; chunks: number; size?: number } | null | undefined) => {
          if (ref && !files.has(ref.fileId)) files.set(ref.fileId, { fileId: ref.fileId, chunks: ref.chunks, size: ref.size ?? ref.chunks * 1024 });
        };
        for (const user of this.users.values()) note(user.profile.avatar);
        for (const group of this.groups.values()) note(group.meta.avatar);
        // Only the messages that hold something, by the index of what each holds.
        const rows = this.db.all<MessageRow>(
          `SELECT * FROM messages WHERE ${KEPT}${blocked.sql} AND row_id IN (SELECT row_id FROM media WHERE kind IN (${[...this.mediaTags.values()].map(() => "?").join(",")}))`,
          [...blocked.params, ...this.mediaTags.values()],
        );
        for (const row of rows) {
          try {
            for (const attachment of this.storedBody(row)?.attachments ?? []) note(attachment);
          } catch {
            // One that doesn't open holds nothing to count.
          }
        }
        const refs = [...files.values()];
        return { messages, files: refs.map(({ fileId, chunks }) => ({ fileId, chunks })), bytes: refs.reduce((sum, ref) => sum + ref.size, 0) };
      },
      chunk: (fileId, index) => retried(() => this.api.downloadChunk(fileId, index, (1 << 20) + 256)),
    };
  }
}
