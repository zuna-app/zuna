// The backup's file (src/backup/format.ts), in the core alone: a round trip, then everything that
// must not open, and the fixture of each version ever written, which must keep opening. No server
// takes part. `UPDATE_BACKUP_FIXTURES=1` writes the fixture of the current version again.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as wasm from "@zuna/crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { loadCrypto } from "./helpers";
import {
  BACKUP_VERSION,
  BackupReader,
  BackupWriter,
  chunkOf,
  DamagedBackup,
  FRAME_CHUNK,
  MAGIC,
  MAX_FRAME,
  recordsOf,
  WrongBackupSecret,
  newBackupKey,
  type BackupSecret,
  type ByteSource,
} from "../src/backup/format";
import { concat, toBase64, utf8 } from "../src/encoding";
import { FIXTURE_FILE, fixtureRecords } from "./backup-fixture";

/** The cheapest Argon2id there is, for the tests that don't measure it. */
const CHEAP = { memory: 8, iterations: 1, parallelism: 1 };

async function write(secret: BackupSecret, fill: (writer: BackupWriter) => Promise<void>, kdf: typeof CHEAP | null = CHEAP): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  const writer = await BackupWriter.start({ append: async (bytes) => void parts.push(bytes.slice()) }, secret, kdf ? { kdf } : {});
  await fill(writer);
  await writer.finish();
  return concat(...parts);
}

const source = (bytes: Uint8Array): ByteSource => ({ size: bytes.length, read: async (start, end) => bytes.slice(start, end) });

/** Everything a backup holds, in order: records, and chunks as `[fileId, index, bytes]`. */
async function readAll(bytes: Uint8Array, secret: BackupSecret): Promise<unknown[]> {
  const reader = await BackupReader.open(source(bytes), secret);
  const out: unknown[] = [];
  for await (const frame of reader.frames()) {
    if (frame.plain[0] === FRAME_CHUNK) {
      const chunk = chunkOf(frame.plain);
      out.push([chunk.fileId, chunk.index, [...chunk.bytes]]);
    } else out.push(...recordsOf(frame.plain));
  }
  return out;
}

/** Where each frame starts and ends in a file, read without opening it. */
function frameBounds(bytes: Uint8Array): { start: number; end: number }[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = MAGIC.length + 4 + view.getUint32(MAGIC.length);
  const out = [];
  while (at < bytes.length) {
    const length = view.getUint32(at);
    out.push({ start: at, end: at + 4 + length });
    at += 4 + length;
  }
  return out;
}

beforeAll(loadCrypto);

let KEY: { key: string };
beforeAll(() => {
  KEY = { key: newBackupKey() };
});
const big = (n: number, fill: number) => new Uint8Array(n).fill(fill);

/** Several frames: records, a chunk, more records, a chunk, then records again. */
async function several(secret: BackupSecret = KEY): Promise<Uint8Array> {
  return write(secret, async (writer) => {
    await writer.record({ t: "meta", n: 1 });
    await writer.chunk("aa", 0, big(1000, 1));
    await writer.record({ t: "user", n: 2 });
    await writer.chunk("aa", 1, big(500, 2));
    await writer.record({ t: "group", n: 3 });
  });
}

describe("a backup's file", () => {
  it("reads back what was written, in order, records and chunks", async () => {
    const bytes = await several();
    expect(await readAll(bytes, KEY)).toEqual([{ t: "meta", n: 1 }, ["aa", 0, [...big(1000, 1)]], { t: "user", n: 2 }, ["aa", 1, [...big(500, 2)]], { t: "group", n: 3 }]);
    expect(frameBounds(bytes)).toHaveLength(5);
  });

  it("puts many records in a frame, and starts another once it's full", async () => {
    const record = { text: "x".repeat(100_000) };
    const bytes = await write(KEY, async (writer) => {
      for (let i = 0; i < 25; i++) await writer.record({ ...record, i });
    });
    const records = await readAll(bytes, KEY);
    expect(records).toHaveLength(25);
    expect((records[24] as { i: number }).i).toBe(24);
    // About 2.5 MiB of records, a mebibyte to a frame.
    expect(frameBounds(bytes)).toHaveLength(3);
  });

  it("ends an empty backup with a frame that says it's the last", async () => {
    const bytes = await write(KEY, async () => {});
    expect(await readAll(bytes, KEY)).toEqual([]);
    expect(frameBounds(bytes)).toHaveLength(1);
  });

  it("says nothing in its header but how to make the key", async () => {
    const bytes = await several({ password: "correct horse battery" });
    const { header } = await BackupReader.header(source(bytes));
    expect(Object.keys(header).sort()).toEqual(["kdf", "prefix", "v"]);
    expect(header.v).toBe(BACKUP_VERSION);
    expect(Object.keys(header.kdf!).sort()).toEqual(["alg", "iterations", "memory", "parallelism", "salt"]);
    expect(await BackupReader.needsPassword(source(bytes))).toBe(true);
    expect(await BackupReader.needsPassword(source(await several()))).toBe(false);
  });

  it("opens with its password, at an account's cost unless told otherwise", async () => {
    const secret = { password: "correct horse battery" };
    const bytes = await write(secret, async (writer) => writer.record({ ok: true }), null);
    const { header } = await BackupReader.header(source(bytes));
    expect(header.kdf).toMatchObject({ memory: 64 << 10, iterations: 3, parallelism: 1 });
    expect(await readAll(bytes, secret)).toEqual([{ ok: true }]);
    // The password is the same however its letters were put together.
    expect(await readAll(bytes, { password: "correct horse battery".normalize("NFD") })).toEqual([{ ok: true }]);
  });

  it("takes no password shorter than an account's", async () => {
    await expect(write({ password: "short" }, async () => {})).rejects.toThrow();
  });

  it("takes its key however it's typed", async () => {
    const bytes = await several();
    const typed = KEY.key.toLowerCase().replace(/-/g, " ");
    expect(await readAll(bytes, { key: typed })).toHaveLength(5);
  });

  it("refuses a wrong key, a wrong password, and the one for the other kind", async () => {
    const keyed = await several();
    const passworded = await several({ password: "correct horse battery" });
    await expect(BackupReader.open(source(keyed), { key: newBackupKey() })).rejects.toBeInstanceOf(WrongBackupSecret);
    await expect(BackupReader.open(source(keyed), { key: "not a key" })).rejects.toBeInstanceOf(WrongBackupSecret);
    await expect(BackupReader.open(source(keyed), { password: "correct horse battery" })).rejects.toBeInstanceOf(WrongBackupSecret);
    await expect(BackupReader.open(source(passworded), { password: "correct horse batterz" })).rejects.toBeInstanceOf(WrongBackupSecret);
    await expect(BackupReader.open(source(passworded), KEY)).rejects.toBeInstanceOf(WrongBackupSecret);
  });

  it("refuses a changed header, which makes a key that opens nothing", async () => {
    const bytes = await several();
    const { header } = await BackupReader.header(source(bytes));
    // The same header, written with a space more, says the same but isn't what the key was made from.
    const changed = utf8(JSON.stringify(header, null, 1));
    const length = new Uint8Array(4);
    new DataView(length.buffer).setUint32(0, changed.length);
    const rest = bytes.slice(frameBounds(bytes)[0]!.start);
    await expect(BackupReader.open(source(concat(MAGIC, length, changed, rest)), KEY)).rejects.toBeInstanceOf(WrongBackupSecret);
  });

  it("refuses what isn't a backup, or is one from a newer app", async () => {
    await expect(BackupReader.open(source(utf8("hello, this is not a backup at all")), KEY)).rejects.toBeInstanceOf(DamagedBackup);
    await expect(BackupReader.open(source(new Uint8Array(3)), KEY)).rejects.toBeInstanceOf(DamagedBackup);
    const newer = utf8(JSON.stringify({ v: BACKUP_VERSION + 1, kdf: null, prefix: toBase64(new Uint8Array(15)) }));
    const length = new Uint8Array(4);
    new DataView(length.buffer).setUint32(0, newer.length);
    await expect(BackupReader.open(source(concat(MAGIC, length, newer)), KEY)).rejects.toThrow(/newer/);
  });

  it("refuses a header asking for a cost no app would", async () => {
    const header = utf8(JSON.stringify({ v: 1, kdf: { alg: "argon2id", salt: toBase64(new Uint8Array(16)), memory: 1 << 30, iterations: 3, parallelism: 1 }, prefix: toBase64(new Uint8Array(15)) }));
    const length = new Uint8Array(4);
    new DataView(length.buffer).setUint32(0, header.length);
    await expect(BackupReader.open(source(concat(MAGIC, length, header)), { password: "correct horse battery" })).rejects.toBeInstanceOf(DamagedBackup);
  });

  it("refuses a byte flipped in any frame, records or chunk", async () => {
    const bytes = await several();
    const bounds = frameBounds(bytes);
    for (const [i, { start, end }] of bounds.entries()) {
      for (const at of [start + 4, Math.floor((start + end) / 2), end - 1]) {
        const flipped = bytes.slice();
        flipped[at]! ^= 1;
        // The first frame is where a wrong key shows, so a damaged one reads as that.
        await expect(readAll(flipped, KEY), `frame ${i} at ${at}`).rejects.toBeInstanceOf(i === 0 ? WrongBackupSecret : DamagedBackup);
      }
    }
  });

  it("refuses frames swapped, dropped or repeated", async () => {
    const bytes = await several();
    const bounds = frameBounds(bytes);
    const head = bytes.slice(0, bounds[0]!.start);
    const frames = bounds.map(({ start, end }) => bytes.slice(start, end));
    const make = (order: number[]) => concat(head, ...order.map((i) => frames[i]!));
    await expect(readAll(make([0, 2, 1, 3, 4]), KEY)).rejects.toBeInstanceOf(DamagedBackup);
    await expect(readAll(make([0, 1, 3, 4]), KEY)).rejects.toBeInstanceOf(DamagedBackup);
    await expect(readAll(make([0, 1, 1, 2, 3, 4]), KEY)).rejects.toBeInstanceOf(DamagedBackup);
    await expect(readAll(make([0, 1, 2, 3, 4, 4]), KEY)).rejects.toBeInstanceOf(DamagedBackup);
    await expect(readAll(make([0, 1, 2, 3, 4]), KEY)).resolves.toHaveLength(5);
  });

  it("refuses a file cut off at each frame's end and in the middle of one", async () => {
    const bytes = await several();
    const bounds = frameBounds(bytes);
    for (const { start, end } of bounds.slice(0, -1)) {
      await expect(readAll(bytes.slice(0, end), KEY), `cut at ${end}`).rejects.toBeInstanceOf(DamagedBackup);
      const middle = bytes.slice(0, Math.floor((start + end) / 2));
      await expect(readAll(middle, KEY)).rejects.toThrow();
    }
    await expect(readAll(bytes.slice(0, bytes.length - 1), KEY)).rejects.toThrow();
    // Nor does anything go after the last.
    await expect(readAll(concat(bytes, new Uint8Array([0])), KEY)).rejects.toBeInstanceOf(DamagedBackup);
  });

  it("refuses a frame's length over the limit before reading it", async () => {
    const bytes = await several();
    const bounds = frameBounds(bytes);
    const changed = bytes.slice();
    new DataView(changed.buffer).setUint32(bounds[1]!.start, MAX_FRAME + 1);
    let asked = 0;
    const counting: ByteSource = { size: changed.length, read: async (start, end) => ((asked = Math.max(asked, end - start)), changed.slice(start, end)) };
    const reader = await BackupReader.open(counting, KEY);
    await expect((async () => { for await (const _ of reader.frames()); })()).rejects.toBeInstanceOf(DamagedBackup);
    expect(asked).toBeLessThan(MAX_FRAME);
  });

  it("reads records that don't parse as nothing, and the rest as they are", async () => {
    const plain = concat(new Uint8Array([0]), new Uint8Array([0, 0, 0, 2]), utf8("{x"), new Uint8Array([0, 0, 0, 2]), utf8("{}"));
    expect(recordsOf(plain)).toEqual([null, {}]);
    expect(() => recordsOf(concat(new Uint8Array([0]), new Uint8Array([0, 0, 0, 9]), utf8("{}")))).toThrow(DamagedBackup);
  });
});

// --- Fixtures: every version ever written keeps opening ---

const FIXTURES = join(__dirname, "fixtures", "backup");

async function writeFixture(): Promise<{ bytes: Uint8Array; key: string }> {
  const { records, fileKey, filePrefix, plain } = fixtureRecords();
  const key = newBackupKey();
  const bytes = await write({ key }, async (writer) => {
    for (const record of records) await writer.record(record);
    const sealed = wasm.streamSeal(Buffer.from(fileKey, "base64"), Buffer.from(filePrefix, "base64"), 0, true, new Uint8Array(plain));
    await writer.chunk(FIXTURE_FILE, 0, sealed);
  });
  return { bytes, key };
}

describe("every version of the format ever written", () => {
  it(`opens version ${BACKUP_VERSION}'s fixture`, async () => {
    const file = join(FIXTURES, `v${BACKUP_VERSION}.zunabackup`);
    const secretFile = join(FIXTURES, `v${BACKUP_VERSION}.json`);
    if (process.env.UPDATE_BACKUP_FIXTURES === "1" || !existsSync(file)) {
      const { bytes, key } = await writeFixture();
      writeFileSync(file, bytes);
      writeFileSync(secretFile, `${JSON.stringify({ key }, null, 2)}\n`);
    }
    for (let v = 1; v <= BACKUP_VERSION; v++) {
      const bytes = new Uint8Array(readFileSync(join(FIXTURES, `v${v}.zunabackup`)));
      const { key } = JSON.parse(readFileSync(join(FIXTURES, `v${v}.json`), "utf8"));
      const read = await readAll(bytes, { key });
      expect(read.slice(0, -1)).toEqual(fixtureRecords().records);
      expect((read.at(-1) as unknown[])[0]).toBe(FIXTURE_FILE);
    }
  });
});
