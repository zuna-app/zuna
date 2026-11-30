// Making a backup of one server's chats (docs/BACKUPS_PLAN.md, "Making one"): catching up on every
// conversation first, then what the device holds of it, record by record, and files' chunks as the
// server holds them, through a sink the host gives, a frame at a time.

import { ApiError } from "../api";
import { toBase64 } from "../encoding";
import { t } from "../i18n";
import type { FileSink } from "../files";
import { BackupWriter, type BackupSecret, type WriterOptions } from "./format";
import type { Coverage, FileRecord, GroupRecord, MessageRecord, MetaRecord, MissingRecord, UserRecord } from "./records";

/** What a server's session gives a backup to read (`ServerSession[BACKUP]`), which nothing else reaches. */
export const BACKUP: unique symbol = Symbol("backup");

/** How many messages are read at once: each page is one read of the database. */
export const MESSAGES_PER_PAGE = 500;

/** A file a backup carries: its ID, and how many chunks the server holds of it. */
export interface FileRef {
  fileId: string;
  chunks: number;
}

export interface BackupSource {
  /** The server and the account, as the device knows them. */
  self(): { userId: string; username: string; serverUrl: string; serverName: string };
  /** Reads every conversation's feed to its end. False if the server couldn't be reached or the device is signed out. */
  catchUp(progress: (done: number, total: number) => void, cancelled: () => boolean): Promise<boolean>;
  /** The server's picture, or null. */
  icon(): Promise<{ bytes: Uint8Array; mime: string } | null>;
  users(): UserRecord[];
  groups(): GroupRecord[];
  coverage(): Coverage[];
  /** A page of a group's messages after a place in it, in order, with the place to go on from. */
  messages(groupId: string, after: { seq: number; row: number }, limit: number): { records: MessageRecord[]; next: { seq: number; row: number } | null };
  /** How many messages there are to write, and the files they and the pictures hold. */
  estimate(): { messages: number; files: FileRef[]; bytes: number };
  /** One chunk of a file as the server holds it, sealed. */
  chunk(fileId: string, index: number): Promise<Uint8Array>;
}

/** What making a backup is doing, as `backup_progress` events say it. */
export type BackupStage = "catching_up" | "messages" | "files" | "reading";

export interface ExportOptions {
  /** Whether files' chunks go in. */
  files: boolean;
  /** The app's version, which `meta` names. */
  app: string;
  /** Says how far along it is. */
  progress(stage: BackupStage, done: number, total: number): void;
  /** Whether the person cancelled. */
  cancelled(): boolean;
  /** The writer's options: only tests ask for a cheaper password. */
  writer?: WriterOptions;
}

export interface ExportResult {
  messages: number;
  files: number;
  filesMissing: number;
  /** Whether the device caught up first, or wrote what it had. */
  caughtUp: boolean;
}

/** Thrown when the person cancels, which removes what was written. */
export class BackupCancelled extends Error {
  readonly code = "cancelled";
  constructor() {
    super(t("errors.backupCancelled"));
  }
}

/** A backup's own random ID, as `meta` carries it. */
export const backupId = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/**
 * Writes one server's backup to `sink`, which it finishes, or aborts on any failure or a cancel.
 * `id` is the backup's own, random.
 */
export async function writeBackup(source: BackupSource, sink: FileSink, secret: BackupSecret, id: string, options: ExportOptions): Promise<ExportResult> {
  const check = () => {
    if (options.cancelled()) throw new BackupCancelled();
  };
  try {
    const writer = await BackupWriter.start(sink, secret, options.writer);
    const caughtUp = await source.catchUp((done, total) => options.progress("catching_up", done, total), options.cancelled);
    check();
    const self = source.self();
    const icon = caughtUp ? await source.icon().catch(() => null) : null;
    const estimate = source.estimate();
    const users = source.users();
    const groups = source.groups();
    const meta: MetaRecord = {
      t: "meta",
      id,
      createdAt: Date.now(),
      app: options.app,
      server: { name: self.serverName, url: self.serverUrl, icon: icon ? toBase64(icon.bytes) : null, iconMime: icon?.mime ?? null },
      account: { userId: self.userId, username: self.username },
      files: options.files,
      offline: !caughtUp,
      coverage: source.coverage(),
    };
    await writer.record(meta);
    for (const user of users) await writer.record(user);
    for (const group of groups) await writer.record(group);

    let written = 0;
    const files = new Map<string, number>();
    const note = (ref: { fileId: string; chunks: number } | null | undefined) => {
      if (ref && !files.has(ref.fileId)) files.set(ref.fileId, ref.chunks);
    };
    for (const user of users) note(user.profile.avatar);
    for (const group of groups) note(group.avatar);
    options.progress("messages", 0, estimate.messages);
    for (const group of groups) {
      let after: { seq: number; row: number } | null = { seq: -1, row: 0 };
      while (after) {
        check();
        const page = source.messages(group.id, after, MESSAGES_PER_PAGE);
        for (const record of page.records) {
          await writer.record(record);
          for (const attachment of record.body.attachments ?? []) note(attachment);
        }
        written += page.records.length;
        options.progress("messages", written, Math.max(written, estimate.messages));
        after = page.next;
      }
    }

    let missing = 0;
    let done = 0;
    if (options.files) {
      const total = [...files.values()].reduce((sum, chunks) => sum + chunks, 0);
      options.progress("files", 0, total);
      for (const [fileId, chunks] of files) {
        check();
        // The first chunk is fetched before the file is named, so a file the server no longer has
        // leaves nothing behind it. One that goes partway through stays short, which reads as missing.
        let first: Uint8Array;
        try {
          first = await source.chunk(fileId, 0);
        } catch (error) {
          if (!(error instanceof ApiError) || (error.status !== 404 && error.status !== 403 && error.status !== 410)) throw error;
          missing++;
          done += chunks;
          continue;
        }
        const record: FileRecord = { t: "file", id: fileId, chunks };
        await writer.record(record);
        await writer.chunk(fileId, 0, first);
        options.progress("files", ++done, total);
        for (let index = 1; index < chunks; index++) {
          check();
          try {
            await writer.chunk(fileId, index, await source.chunk(fileId, index));
          } catch (error) {
            if (!(error instanceof ApiError) || (error.status !== 404 && error.status !== 403 && error.status !== 410)) throw error;
            missing++;
            done += chunks - index;
            break;
          }
          options.progress("files", ++done, total);
        }
      }
    }
    // How many files couldn't be had is known only now, so it goes in a last record of its own.
    if (missing > 0) await writer.record({ t: "missing", files: missing } satisfies MissingRecord);
    await writer.finish();
    return { messages: written, files: options.files ? files.size - missing : 0, filesMissing: missing, caughtUp };
  } catch (error) {
    await sink.abort().catch(() => undefined);
    throw error;
  }
}
