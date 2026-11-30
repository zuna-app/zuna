// Archives from backups nobody here made (src/archive): the fixture of each version of the format,
// and hostile ones, written by the test with a key of its own, whose every record that doesn't pass
// the checks is dropped and counted, and none of which reaches a view unchecked. And that opening
// and reading an archive makes no connection at all. No server takes part.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as wasm from "@zuna/crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { BACKUP_VERSION, BackupWriter, newBackupKey, type BackupSecret } from "../src/backup/format";
import type { BackupRecord } from "../src/backup/records";
import { concat, toBase64, utf8 } from "../src/encoding";
import { FIXTURE_FILE, fixtureRecords } from "./backup-fixture";
import { loadCrypto, TestApp } from "./helpers";

let app: TestApp;
const CHEAP = { memory: 8, iterations: 1, parallelism: 1 };
const A = "a".repeat(32);
const B = "b".repeat(32);
const G = "1".repeat(32);

async function write(secret: BackupSecret, fill: (writer: BackupWriter) => Promise<void>): Promise<Blob> {
  const parts: Uint8Array[] = [];
  const writer = await BackupWriter.start({ append: async (bytes) => void parts.push(bytes.slice()) }, secret, { kdf: CHEAP });
  await fill(writer);
  await writer.finish();
  return new Blob([concat(...parts) as BlobPart]);
}

const meta = (id = "fe".repeat(16)): BackupRecord => ({
  t: "meta", id, createdAt: Date.UTC(2026, 10, 30), app: "test", server: { name: "Hostile", url: "https://hostile.example", icon: null, iconMime: null },
  account: { userId: A, username: "alice" }, files: true, offline: false, coverage: [],
});
const user = (id: string, username: string): BackupRecord => ({ t: "user", id, username, role: "member", profile: { displayName: username }, bot: null, deleted: false });
const groupOf = (id: string): BackupRecord => ({ t: "group", id, kind: "group", peerId: null, name: "Group", description: "", avatar: null, createdAt: 1, members: [{ userId: A, role: "admin", joinedAt: 1 }], channel: null });
const message = (id: string, seq: number, body: unknown, extra: Record<string, unknown> = {}) =>
  ({ t: "message", group: G, id, seq, sender: A, createdAt: 1000 + seq, editedAt: null, pinnedAt: null, pinnedBy: null, body, ...extra }) as unknown as BackupRecord;
const hex = (n: number) => n.toString(16).padStart(32, "0");

beforeAll(async () => {
  loadCrypto();
  app = await new TestApp("reader").open();
});

afterEach(async () => {
  for (const entry of app.client.listServers()) await app.client.closeArchive(entry.id);
});

afterAll(() => app?.client.stop());

describe("every version of the format ever written", () => {
  it(`opens version ${BACKUP_VERSION}'s fixture as an archive, its file and all`, async () => {
    for (let v = 1; v <= BACKUP_VERSION; v++) {
      const bytes = readFileSync(join(__dirname, "fixtures", "backup", `v${v}.zunabackup`));
      const { key } = JSON.parse(readFileSync(join(__dirname, "fixtures", "backup", `v${v}.json`), "utf8"));
      const { id, dropped } = await app.client.openBackup(new Blob([bytes]), { key }, `fixture-${v}`);
      expect(dropped).toBe(0);
      const archive = app.client.archive(id);
      expect(app.client.listServers()[0]).toMatchObject({ kind: "archive", name: "Fixture server", address: "https://zuna.example", username: "alice" });
      const { messages } = await archive.loadMessages(G);
      expect(messages.map((item) => item.text)).toEqual(["Hello, Bob", "Hi Alice, here's a picture"]);
      expect(messages[1]!.reply).toMatchObject({ text: "Hello, Bob" });
      expect(messages[1]!.reactions).toEqual([{ key: "👍", userIds: [A] }]);
      const file = await archive.downloadFile(messages[1]!.attachments[0]!);
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array(fixtureRecords().plain));
      expect(messages[1]!.attachments[0]!.fileId).toBe(FIXTURE_FILE);
    }
  });
});

describe("a hostile backup", () => {
  it("must start with what it's of", async () => {
    const key = { key: newBackupKey() };
    const file = await write(key, async (writer) => {
      await writer.record(user(A, "alice"));
      await writer.record(meta());
    });
    await expect(app.client.openBackup(file, key, "no-meta")).rejects.toThrow(/damaged/);
    expect(app.client.listServers()).toEqual([]);
  });

  it("drops each record that fails the checks, and counts it", async () => {
    const key = { key: newBackupKey() };
    const file = await write(key, async (writer) => {
      await writer.record(meta());
      await writer.record(user(A, "alice"));
      await writer.record(user(B, "bob"));
      // Not people: an ID shaped like a path, no profile, a role nobody has, and Alice again.
      await writer.record(user("../../../etc/passwd", "path"));
      await writer.record({ ...user(hex(5), "noprofile"), profile: null } as unknown as BackupRecord);
      await writer.record({ ...user(hex(6), "king"), role: "king" } as unknown as BackupRecord);
      await writer.record(user(A, "alice again"));
      await writer.record(groupOf(G));
      // Not conversations: a DM with nobody in it, and a kind there isn't.
      await writer.record({ ...groupOf(hex(7)), kind: "dm", peerId: null } as unknown as BackupRecord);
      await writer.record({ ...groupOf(hex(8)), kind: "secret" } as unknown as BackupRecord);
      await writer.record(message(hex(1), 1, { text: "fine" }));
      // Not messages: in a conversation the file doesn't name, from someone it doesn't, with an ID
      // shaped like a path, with text far past what anyone may send, carrying a signal, one that
      // disappears, a file with a key that isn't one, and the first again.
      await writer.record({ ...message(hex(2), 2, { text: "elsewhere" }), group: hex(9) } as unknown as BackupRecord);
      await writer.record({ ...message(hex(3), 3, { text: "stranger" }), sender: hex(10) } as unknown as BackupRecord);
      await writer.record(message("../../x", 4, { text: "path" }));
      await writer.record(message(hex(11), 5, { text: "x".repeat(200_000) }));
      await writer.record(message(hex(12), 6, { text: "act", signal: { kind: "button", message: hex(1), data: "x" } }));
      await writer.record(message(hex(13), 7, { text: "gone", expiresIn: 60 }));
      await writer.record(message(hex(14), 8, { text: "file", attachments: [{ fileId: "zz/../", key: "nope", prefix: "", chunks: 1, name: "a", mime: "text/plain", size: 1 }] }));
      await writer.record(message(hex(1), 9, { text: "fine again" }));
      // A notice only a device writes itself, under another's ID, isn't one.
      await writer.record(message(hex(15), 10, { system: { type: "member_added", actorId: A } }));
      // Things that aren't records at all.
      await writer.record(null);
      await writer.record([1, 2, 3]);
      await writer.record({ t: "nonsense" });
    });
    const { id, dropped } = await app.client.openBackup(file, key, "hostile");
    expect(dropped).toBe(17);
    const archive = app.client.archive(id);
    expect(archive.getUsers().map((item) => item.username).sort()).toEqual(["alice", "bob"]);
    expect(archive.getConversations().map((item) => item.groupId)).toEqual([G]);
    // The notice's text is nothing, and its claim to be one is dropped: it's an empty message.
    const texts = (await archive.loadMessages(G)).messages.map((item) => [item.text, item.system]);
    expect(texts).toEqual([["fine", null], ["", null]]);
  });

  it("keeps no file whose chunks don't add up, nor a chunk of a file it didn't name", async () => {
    const key = { key: newBackupKey() };
    const fileKey = new Uint8Array(32).fill(1);
    const prefix = new Uint8Array(15).fill(2);
    const sealed = (index: number, last: boolean) => wasm.streamSeal(fileKey, prefix, index, last, utf8(`chunk ${index}`));
    const attachment = (fileId: string, chunks: number) => ({ fileId, key: toBase64(fileKey), prefix: toBase64(prefix), chunks, name: "f.txt", mime: "text/plain", size: 7 * chunks });
    const file = await write(key, async (writer) => {
      await writer.record(meta());
      await writer.record(user(A, "alice"));
      await writer.record(groupOf(G));
      await writer.record(message(hex(1), 1, { text: "short", attachments: [attachment("aa", 3)] }));
      await writer.record(message(hex(2), 2, { text: "whole", attachments: [attachment("bb", 2)] }));
      await writer.record(message(hex(3), 3, { text: "unnamed", attachments: [attachment("cc", 1)] }));
      // Says three chunks, has one.
      await writer.record({ t: "file", id: "aa", chunks: 3 });
      await writer.chunk("aa", 0, sealed(0, false));
      await writer.record({ t: "file", id: "bb", chunks: 2 });
      await writer.chunk("bb", 0, sealed(0, false));
      // One past what it said, and one again.
      await writer.chunk("bb", 5, sealed(5, false));
      await writer.chunk("bb", 0, sealed(0, false));
      await writer.chunk("bb", 1, sealed(1, true));
      // A chunk of a file nobody named, and of one named before the last.
      await writer.chunk("cc", 0, sealed(0, true));
      await writer.chunk("aa", 1, sealed(1, false));
    });
    const { id } = await app.client.openBackup(file, key, "files");
    const archive = app.client.archive(id);
    expect(app.client.listServers()[0]!.archive!.filesMissing).toBe(1);
    const [short, whole, unnamed] = (await archive.loadMessages(G)).messages;
    await expect(archive.downloadFile(short!.attachments[0]!)).rejects.toThrow(/isn't in the backup/);
    await expect(archive.downloadFile(unnamed!.attachments[0]!)).rejects.toThrow(/isn't in the backup/);
    expect(new TextDecoder().decode(await (await archive.downloadFile(whole!.attachments[0]!)).arrayBuffer())).toBe("chunk 0chunk 1");
    // A message that says a file has another number of chunks than the backup does isn't given it.
    await expect(archive.downloadFile({ ...whole!.attachments[0]!, chunks: 1 })).rejects.toThrow(/isn't in the backup/);
  });

  it("takes a million empty records in its stride", async () => {
    const key = { key: newBackupKey() };
    const file = await write(key, async (writer) => {
      await writer.record(meta());
      for (let i = 0; i < 1_000_000; i++) await writer.record({});
    });
    const { id, dropped } = await app.client.openBackup(file, key, "million");
    expect(dropped).toBe(1_000_000);
    expect(app.client.archive(id).getConversations()).toEqual([]);
  }, 120_000);

  it("leaves nothing behind when it's damaged partway", async () => {
    const key = { key: newBackupKey() };
    const whole = await write(key, async (writer) => {
      await writer.record(meta());
      await writer.record(user(A, "alice"));
      await writer.chunk("aa", 0, new Uint8Array(1000));
      await writer.record(groupOf(G));
    });
    const bytes = new Uint8Array(await whole.arrayBuffer());
    const cut = new Blob([bytes.slice(0, bytes.length - 10) as BlobPart]);
    const databases = () => [...((app.db as unknown as { dbs: Map<string, unknown> }).dbs.keys())].filter((name) => name.startsWith("zuna-archive-"));
    const before = databases();
    await expect(app.client.openBackup(cut, key, "cut")).rejects.toThrow(/damaged/);
    expect(app.client.listServers()).toEqual([]);
    expect(databases()).toEqual(before);
  });
});

describe("an archive and the network", () => {
  const realFetch = globalThis.fetch;
  const RealSocket = globalThis.WebSocket;
  const asked: string[] = [];

  beforeAll(() => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      asked.push(String(input));
      throw new Error("no connection may be made");
    }) as typeof fetch;
    globalThis.WebSocket = class {
      constructor(url: string) {
        asked.push(url);
        throw new Error("no connection may be made");
      }
    } as unknown as typeof WebSocket;
  });

  afterAll(() => {
    globalThis.fetch = realFetch;
    globalThis.WebSocket = RealSocket;
  });

  it("is opened and read without a single connection", async () => {
    const bytes = readFileSync(join(__dirname, "fixtures", "backup", "v1.zunabackup"));
    const { key } = JSON.parse(readFileSync(join(__dirname, "fixtures", "backup", "v1.json"), "utf8"));
    const { id } = await app.client.openBackup(new Blob([bytes]), { key }, "offline");
    const archive = app.client.archive(id);
    archive.getConversations();
    archive.getChannels();
    archive.getUsers();
    const { messages } = await archive.loadMessages(G);
    await archive.loadAround(G, 1);
    await archive.loadNewer(G, 0);
    await archive.loadPins(G);
    await archive.messageById(G, messages[0]!.id);
    archive.search("picture");
    archive.loadMedia(G, "photo");
    await archive.downloadFile(messages[1]!.attachments[0]!);
    await app.client.stop();
    await app.open();
    app.client.listServers();
    expect(asked).toEqual([]);
  });
});
