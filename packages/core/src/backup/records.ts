// What a backup's frames say, record by record (docs/BACKUPS_PLAN.md, "The file"): `meta` first,
// then `user`s, `group`s, each group's `message`s by sequence number, a `file` before each file's
// chunks, and `missing` last where files couldn't be had. Version 1 of the format. Everything here
// is what the exporting device held, as it opened it; a reader checks every record (import.ts) as
// it would a message that came decrypted.

import type { AvatarRef, BotInfo, ChannelType, GroupKind, GroupRole, Profile, Role } from "../types";
import type { StoredBody } from "../session/shared";

/** How much of one conversation the device held when it made the backup: what it read of its feed, of how much there was. */
export interface Coverage {
  group: string;
  held: number;
  total: number;
}

export interface MetaRecord {
  t: "meta";
  /** The backup's own, random: the same backup opened twice is one archive. */
  id: string;
  /** When it was made (ms). */
  createdAt: number;
  /** The version of the app that made it. */
  app: string;
  server: {
    name: string;
    url: string;
    /** The server's picture, base64, as it served it, or null. */
    icon: string | null;
    iconMime: string | null;
  };
  account: { userId: string; username: string };
  /** Whether files' chunks are in it. Without them, each file is its name and size. */
  files: boolean;
  /** The device couldn't reach the server, or was signed out, so it didn't catch up first. */
  offline: boolean;
  coverage: Coverage[];
}

export interface UserRecord {
  t: "user";
  id: string;
  username: string;
  role: Role;
  profile: Profile;
  bot: BotInfo | null;
  deleted: boolean;
}

export interface GroupRecord {
  t: "group";
  id: string;
  kind: GroupKind;
  peerId: string | null;
  name: string;
  description: string;
  avatar: AvatarRef | null;
  createdAt: number;
  members: { userId: string; role: GroupRole; joinedAt: number }[];
  /** A channel's own details, which a group's name and picture stand for elsewhere. */
  channel: { type: ChannelType; topic: string; category: string; position: number } | null;
}

/** What of a stored body goes in: what's shown, never an item key, a reaction's own or the log's head. */
export type BackupBody = Pick<
  StoredBody,
  "text" | "replyTo" | "emotes" | "attachments" | "mentions" | "preview" | "forwarded" | "sentAt" | "location" | "buttons" | "reactions" | "system"
>;

export interface MessageRecord {
  t: "message";
  group: string;
  id: string;
  seq: number;
  sender: string;
  createdAt: number;
  editedAt: number | null;
  pinnedAt: number | null;
  pinnedBy: string | null;
  body: BackupBody;
}

/** A file whose chunks follow, as the server held them, still sealed with the file's own key. */
export interface FileRecord {
  t: "file";
  id: string;
  chunks: number;
}

/** How many files were to go in that the server no longer had, which is known only at the end. */
export interface MissingRecord {
  t: "missing";
  files: number;
}

export type BackupRecord = MetaRecord | UserRecord | GroupRecord | MessageRecord | FileRecord | MissingRecord;

/** The keys of a stored body a backup keeps, in the order they're written. */
export const BODY_KEYS = ["text", "replyTo", "emotes", "attachments", "mentions", "preview", "forwarded", "sentAt", "location", "buttons", "reactions", "system"] as const;

/** What of a body goes in a backup. */
export function backupBody(body: StoredBody): BackupBody {
  const out: Record<string, unknown> = {};
  for (const key of BODY_KEYS) if (body[key] !== undefined) out[key] = body[key];
  // The secret a file was made with lets whoever holds it hand the file on at its server, which an archive never does.
  if (body.attachments) out.attachments = body.attachments.map(({ share: _, ...attachment }) => attachment);
  return out as BackupBody;
}
