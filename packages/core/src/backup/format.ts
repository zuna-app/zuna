// The file a backup is (docs/BACKUPS_PLAN.md, "The file"): a magic, a header that says only how
// to make the key, then frames sealed with STREAM under a key made from it, each up to a little
// over a mebibyte. A frame moved, dropped, repeated or cut off the end doesn't open, and a changed
// header makes a key that opens nothing. This module knows nothing of servers: what the records
// say is export.ts's and import.ts's.

import * as wasm from "@zuna/crypto";
import { concat, fromBase64, fromRecoveryText, fromUtf8, toBase64, toRecoveryText, utf8 } from "../encoding";
import { DEFAULT_KDF } from "../crypto";
import { t } from "../i18n";

/** The first eight bytes of every backup. The digit is the magic's, not the format's version. */
export const MAGIC = utf8("ZUNABKP1");
/** The format's version, which goes up with any change a reader of the one before couldn't follow. */
export const BACKUP_VERSION = 1;
/** The most a frame's records hold before it's sealed: a file's chunk is a frame of its own. */
export const RECORDS_PER_FRAME = 1 << 20;
/** The most any frame may be on disk, which a reader refuses before reading it. */
export const MAX_FRAME = 2 << 20;
/** The longest header a reader takes. */
const MAX_HEADER = 4096;
/** The shortest password a backup takes, as an account's is (`MIN_PASSWORD` in the apps). */
export const MIN_BACKUP_PASSWORD = 8;
/** How long a backup's own key is. */
const KEY_BYTES = 32;
const FRAME_INFO = utf8("zuna backup v1");

/** What a frame's first byte says it holds. */
export const FRAME_RECORDS = 0;
export const FRAME_CHUNK = 1;

/** How a backup's key is given: its own key as text, as it's shown, or a password. */
export type BackupSecret = { key: string } | { password: string };

/** Argon2id's cost for a password, as a header says it. */
export interface BackupKdf {
  alg: "argon2id";
  salt: string;
  memory: number;
  iterations: number;
  parallelism: number;
}

export interface BackupHeader {
  v: number;
  kdf: BackupKdf | null;
  prefix: string;
}

/** Thrown for a key or password that doesn't open a backup, which an app says as such. */
export class WrongBackupSecret extends Error {
  readonly code = "wrong_secret";
  constructor() {
    super(t("errors.backupWrongSecret"));
  }
}

/** Thrown for a file that isn't whole or was changed, or isn't a backup at all. */
export class DamagedBackup extends Error {
  readonly code = "damaged";
  constructor(message = t("errors.backupDamaged")) {
    super(message);
  }
}

/** A new random key for a backup, written as a recovery key is, to show once. */
export function newBackupKey(): string {
  return toRecoveryText(wasm.randomBytes(KEY_BYTES));
}

/** The key text as typed, if it's one: a key of another length is a mistake, said as a wrong key. */
function parseKey(text: string): Uint8Array {
  const key = fromRecoveryText(text);
  if (!key || key.length !== KEY_BYTES) throw new WrongBackupSecret();
  return key;
}

/** The cost a header asks of a password is held to what an app can do: a file could ask for any. */
function checkKdf(kdf: unknown): BackupKdf | null {
  if (kdf === null) return null;
  const value = kdf as Partial<BackupKdf> | undefined;
  const whole = (n: unknown, low: number, high: number) => Number.isSafeInteger(n) && (n as number) >= low && (n as number) <= high;
  if (
    !value ||
    value.alg !== "argon2id" ||
    typeof value.salt !== "string" ||
    !whole(value.memory, 8, 1 << 20) ||
    !whole(value.iterations, 1, 16) ||
    !whole(value.parallelism, 1, 8)
  ) {
    throw new DamagedBackup();
  }
  if (fromBase64(value.salt).length !== 16) throw new DamagedBackup();
  return value as BackupKdf;
}

function backupKey(secret: BackupSecret, kdf: BackupKdf | null): Uint8Array {
  if ("key" in secret) {
    if (kdf) throw new WrongBackupSecret();
    return parseKey(secret.key);
  }
  if (!kdf) throw new WrongBackupSecret();
  return wasm.argon2id(utf8(secret.password.normalize("NFKC")), fromBase64(kdf.salt), kdf.memory, kdf.iterations, kdf.parallelism, KEY_BYTES);
}

const u32 = (n: number) => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n);
  return out;
};
const readU32 = (bytes: Uint8Array, at: number) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(at);

/** Everything before the frames, as written, which the frame key is bound to. */
function preamble(header: Uint8Array): Uint8Array {
  return concat(MAGIC, u32(header.length), header);
}

function frameKey(key: Uint8Array, preambleBytes: Uint8Array): Uint8Array {
  return wasm.hkdfSha256(key, wasm.sha256(preambleBytes), FRAME_INFO, 32);
}

// --- Writing ---

/** Where a backup's bytes go, a part at a time. */
export interface ByteSink {
  append(bytes: Uint8Array): Promise<void>;
}

/** What the writer is told of the password's cost: the account's, unless a test asks for less. */
export interface WriterOptions {
  kdf?: { memory: number; iterations: number; parallelism: number };
}

/**
 * Writes a backup to a sink, a frame at a time. Records gather until a frame is full; a file's
 * chunk is a frame of its own. One frame is always held back, so the last one written can say it's
 * the last, which a file cut off after any other frame then lacks.
 */
export class BackupWriter {
  private index = 0;
  private held: Uint8Array | null = null;
  private records: Uint8Array[] = [];
  private recordBytes = 0;
  private finished = false;

  private constructor(
    private readonly sink: ByteSink,
    private readonly key: Uint8Array,
    private readonly prefix: Uint8Array,
  ) {}

  /** Checks the secret, writes the header, and gives a writer for the rest. */
  static async start(sink: ByteSink, secret: BackupSecret, options: WriterOptions = {}): Promise<BackupWriter> {
    let kdf: BackupKdf | null = null;
    if ("password" in secret) {
      if ([...secret.password.normalize("NFKC")].length < MIN_BACKUP_PASSWORD) throw new Error(t("errors.backupPasswordTooShort", { min: MIN_BACKUP_PASSWORD }));
      kdf = { alg: "argon2id", salt: toBase64(wasm.randomBytes(16)), ...(options.kdf ?? DEFAULT_KDF) };
    }
    const key = backupKey(secret, kdf);
    const prefix = wasm.randomBytes(15);
    const header: BackupHeader = { v: BACKUP_VERSION, kdf, prefix: toBase64(prefix) };
    const before = preamble(utf8(JSON.stringify(header)));
    await sink.append(before);
    return new BackupWriter(sink, frameKey(key, before), prefix);
  }

  /** Adds a record, any JSON value. */
  async record(value: unknown): Promise<void> {
    const json = utf8(JSON.stringify(value));
    if (json.length + 5 > RECORDS_PER_FRAME) throw new Error(t("errors.backupRecordTooLarge"));
    if (this.recordBytes + json.length + 4 > RECORDS_PER_FRAME) await this.flushRecords();
    this.records.push(u32(json.length), json);
    this.recordBytes += json.length + 4;
  }

  /** Adds one chunk of a file, as the server holds it, after the records written so far. */
  async chunk(fileId: string, index: number, bytes: Uint8Array): Promise<void> {
    const id = utf8(fileId);
    if (id.length > 255 || !Number.isSafeInteger(index) || index < 0 || index > 0xffffffff) throw new Error(t("errors.backupRecordTooLarge"));
    await this.flushRecords();
    await this.frame(concat(new Uint8Array([FRAME_CHUNK, id.length]), id, u32(index), bytes));
  }

  /** Writes what's left, the last frame saying it's the last. */
  async finish(): Promise<void> {
    if (this.finished) return;
    await this.flushRecords();
    // A backup with nothing in it still ends with a frame that says so.
    const last = this.held ?? new Uint8Array([FRAME_RECORDS]);
    this.held = null;
    await this.write(last, true);
    this.finished = true;
  }

  private async flushRecords(): Promise<void> {
    if (this.records.length === 0) return;
    // Copied one by one: a frame of many small records is more parts than a call takes arguments.
    const plain = new Uint8Array(1 + this.recordBytes);
    plain[0] = FRAME_RECORDS;
    let at = 1;
    for (const part of this.records) {
      plain.set(part, at);
      at += part.length;
    }
    this.records = [];
    this.recordBytes = 0;
    await this.frame(plain);
  }

  private async frame(plain: Uint8Array): Promise<void> {
    if (this.finished) throw new Error("The backup is already finished.");
    const before = this.held;
    this.held = plain;
    if (before) await this.write(before, false);
  }

  private async write(plain: Uint8Array, last: boolean): Promise<void> {
    const sealed = wasm.streamSeal(this.key, this.prefix, this.index++, last, plain);
    if (sealed.length > MAX_FRAME) throw new Error(t("errors.backupRecordTooLarge"));
    await this.sink.append(concat(u32(sealed.length), sealed));
  }
}

// --- Reading ---

/** A backup's bytes, read by offset. */
export interface ByteSource {
  size: number;
  read(start: number, end: number): Promise<Uint8Array>;
}

/** One frame as it was read: where it is, so a file's chunk can be read again by it alone. */
export interface Frame {
  index: number;
  /** Where its sealed bytes start, after their length. */
  offset: number;
  length: number;
  last: boolean;
  plain: Uint8Array;
}

/** A frame's records, each as its JSON parsed, or null where one doesn't parse. */
export function recordsOf(plain: Uint8Array): unknown[] {
  if (plain[0] !== FRAME_RECORDS) throw new DamagedBackup();
  const out: unknown[] = [];
  let at = 1;
  while (at < plain.length) {
    if (at + 4 > plain.length) throw new DamagedBackup();
    const length = readU32(plain, at);
    at += 4;
    if (at + length > plain.length) throw new DamagedBackup();
    try {
      out.push(JSON.parse(fromUtf8(plain.subarray(at, at + length))));
    } catch {
      out.push(null);
    }
    at += length;
  }
  return out;
}

/** A frame's chunk of a file: which file, which chunk, and the chunk as the server held it. */
export function chunkOf(plain: Uint8Array): { fileId: string; index: number; bytes: Uint8Array } {
  if (plain[0] !== FRAME_CHUNK || plain.length < 6) throw new DamagedBackup();
  const idLength = plain[1]!;
  if (2 + idLength + 4 > plain.length) throw new DamagedBackup();
  const fileId = fromUtf8(plain.subarray(2, 2 + idLength));
  const index = readU32(plain, 2 + idLength);
  return { fileId, index, bytes: plain.subarray(2 + idLength + 4) };
}

/**
 * Reads a backup: the header first, then the frames, in order, once. `open` makes the key and
 * opens the first frame, which says whether the key or password is right before anything's kept.
 */
export class BackupReader {
  private constructor(
    private readonly source: ByteSource,
    /** The key every frame opens with, which the archive keeps to read files later. */
    readonly frameKey: Uint8Array,
    readonly prefix: Uint8Array,
    /** Where the first frame starts. */
    private readonly start: number,
    private readonly first: Frame,
  ) {}

  /** The header, which says only how the key is made: it's read without one. */
  static async header(source: ByteSource): Promise<{ header: BackupHeader; preamble: Uint8Array }> {
    if (source.size < MAGIC.length + 4) throw new DamagedBackup(t("errors.backupNotOne"));
    const start = await source.read(0, MAGIC.length + 4);
    if (!MAGIC.every((byte, i) => start[i] === byte)) throw new DamagedBackup(t("errors.backupNotOne"));
    const length = readU32(start, MAGIC.length);
    if (length === 0 || length > MAX_HEADER || MAGIC.length + 4 + length > source.size) throw new DamagedBackup();
    const raw = await source.read(MAGIC.length + 4, MAGIC.length + 4 + length);
    let parsed: Partial<BackupHeader>;
    try {
      parsed = JSON.parse(fromUtf8(raw));
    } catch {
      throw new DamagedBackup();
    }
    if (!parsed || typeof parsed !== "object") throw new DamagedBackup();
    // One made by a newer app is said as such, not as damage.
    if (Number.isSafeInteger(parsed.v) && (parsed.v as number) > BACKUP_VERSION) throw new DamagedBackup(t("errors.backupTooNew"));
    if (parsed.v !== BACKUP_VERSION || typeof parsed.prefix !== "string") throw new DamagedBackup();
    const header: BackupHeader = { v: parsed.v, kdf: checkKdf(parsed.kdf), prefix: parsed.prefix };
    if (fromBase64(header.prefix).length !== 15) throw new DamagedBackup();
    return { header, preamble: concat(start, raw) };
  }

  /** Whether a backup is opened with a password, rather than its own key. */
  static async needsPassword(source: ByteSource): Promise<boolean> {
    return (await BackupReader.header(source)).header.kdf !== null;
  }

  static async open(source: ByteSource, secret: BackupSecret): Promise<BackupReader> {
    const { header, preamble: before } = await BackupReader.header(source);
    const key = frameKey(backupKey(secret, header.kdf), before);
    const prefix = fromBase64(header.prefix);
    // The first frame is the one a wrong key fails on. A first frame that's damaged reads the same.
    const first = await readFrame(source, key, prefix, before.length, 0, () => new WrongBackupSecret());
    return new BackupReader(source, key, prefix, before.length, first);
  }

  /** Every frame, in order, ending with the last, or throwing where the file is damaged or cut off. */
  async *frames(): AsyncGenerator<Frame> {
    let frame = this.first;
    for (;;) {
      yield frame;
      const next = frame.offset + frame.length;
      if (frame.last) {
        if (next !== this.source.size) throw new DamagedBackup();
        return;
      }
      if (next >= this.source.size) throw new DamagedBackup();
      frame = await readFrame(this.source, this.frameKey, this.prefix, next, frame.index + 1);
    }
  }

  /** Where the frames begin, for a reader that only wants to know how far along it is. */
  get framesStart(): number {
    return this.start;
  }
}

/**
 * Reads and opens the frame at `at`, which has to be the `index`th: as not the last, and failing
 * that as the last. Neither opening means it was changed, moved, or isn't from this backup.
 */
async function readFrame(source: ByteSource, key: Uint8Array, prefix: Uint8Array, at: number, index: number, unopened: () => Error = () => new DamagedBackup()): Promise<Frame> {
  if (at + 4 > source.size) throw new DamagedBackup();
  const length = readU32(await source.read(at, at + 4), 0);
  if (length === 0 || length > MAX_FRAME || at + 4 + length > source.size) throw new DamagedBackup();
  const sealed = await source.read(at + 4, at + 4 + length);
  const opened = openFrame(key, prefix, index, sealed);
  if (!opened) throw unopened();
  return { index, offset: at + 4, length, last: opened.last, plain: opened.plain };
}

/** Opens one sealed frame, as not the last or as the last, or gives null. */
export function openFrame(key: Uint8Array, prefix: Uint8Array, index: number, sealed: Uint8Array): { plain: Uint8Array; last: boolean } | null {
  for (const last of [false, true]) {
    try {
      return { plain: wasm.streamOpen(key, prefix, index, last, sealed), last };
    } catch {
      // Not this one.
    }
  }
  return null;
}
