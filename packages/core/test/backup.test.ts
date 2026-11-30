// Backups end to end, through a real server (docs/BACKUPS_PLAN.md): what a device writes of one
// server's chats, and what it leaves out, then the file opened as an archive on another device.

import * as wasm from "@zuna/crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BackupReader, chunkOf, FRAME_CHUNK, recordsOf, type BackupSecret } from "../src/backup/format";
import { BackupCancelled } from "../src/backup/export";
import type { BackupRecord, FileRecord, GroupRecord, MessageRecord, MetaRecord, UserRecord } from "../src/backup/records";
import { fromBase64 } from "../src/encoding";
import { loadCrypto, TestApp, TestServer, waitFor } from "./helpers";

let server: TestServer;
let alice: TestApp;
let bob: TestApp;
let carol: TestApp;

const APP = "0.0.0-test";
/** Alice's chat with Bob, her group with both, and the server's channel. */
let dm = "";
let group = "";
let channel = "";
/** A file of three chunks, as Alice sent it. */
const content = new Uint8Array(2.5 * (1 << 20)).map((_, i) => i % 251);
const ids: Record<string, string> = {};

const sent = (app: TestApp, key: string, text: string) => app.texts(key).includes(text);
const keyOf = (groupId: string) => alice.session.getConversations().find((item) => item.groupId === groupId)?.key ?? `group:${groupId}`;

/** What a backup holds, read whole: its records, and each file's chunks by file. */
async function read(bytes: Uint8Array, secret: BackupSecret): Promise<{ records: BackupRecord[]; chunks: Map<string, Uint8Array[]> }> {
  const reader = await BackupReader.open({ size: bytes.length, read: async (start, end) => bytes.slice(start, end) }, secret);
  const records: BackupRecord[] = [];
  const chunks = new Map<string, Uint8Array[]>();
  for await (const frame of reader.frames()) {
    if (frame.plain[0] === FRAME_CHUNK) {
      const chunk = chunkOf(frame.plain);
      const list = chunks.get(chunk.fileId) ?? [];
      list[chunk.index] = chunk.bytes.slice();
      chunks.set(chunk.fileId, list);
    } else records.push(...(recordsOf(frame.plain) as BackupRecord[]));
  }
  return { records, chunks };
}

async function exportFrom(app: TestApp, secret: BackupSecret, files = true, job = "job"): Promise<{ bytes: Uint8Array; result: Awaited<ReturnType<TestApp["client"]["exportBackup"]>> }> {
  const result = await app.client.exportBackup(app.serverId, secret, { files, job, app: APP });
  return { bytes: new Uint8Array(await result.file.arrayBuffer()), result };
}

const ofKind = <T extends BackupRecord["t"]>(records: BackupRecord[], t: T) => records.filter((record): record is Extract<BackupRecord, { t: T }> => record.t === t);

beforeAll(async () => {
  loadCrypto();
  server = new TestServer();
  await server.start();
  alice = await new TestApp("alice").open();
  await alice.register(server.setupLink, "alice");
  const invite = await alice.session.createInvite(0, 0);
  bob = await new TestApp("bob").open();
  await bob.register(invite, "bob");
  carol = await new TestApp("carol").open();
  await carol.register(invite, "carol");
  await waitFor(() => alice.session.getUsers().length === 3 && bob.session.getUsers().length === 3, "everyone to see everyone");

  // A direct message with all there is to keep: an edit, a reaction, a pin, a reply and a file.
  const toBob = `user:${bob.userId}`;
  const first = alice.session.sendMessage(toBob, { text: "typo heer" });
  await waitFor(() => sent(bob, `user:${alice.userId}`, "typo heer"), "the first message");
  dm = alice.session.getConversations().find((item) => item.key === toBob)!.groupId!;
  ids.edited = first.id;
  alice.session.editMessage(dm, first.id, "typo here", {}, []);
  await waitFor(() => sent(bob, `user:${alice.userId}`, "typo here"), "the edit");
  await bob.session.toggleReaction(dm, first.id, "🔥");
  await waitFor(async () => (await alice.session.messageById(dm, first.id))?.reactions.length === 1, "the reaction");
  await alice.session.setPinned(dm, first.id, true);
  const reply = bob.session.sendMessage(`user:${alice.userId}`, { text: "answering", replyTo: first.id });
  ids.reply = reply.id;
  await waitFor(() => sent(alice, toBob, "answering"), "the reply");
  ids.file = await alice.session.sendWithAttachments(toBob, [{ blob: new Blob([content], { type: "application/zip" }), name: "holiday.zip", mime: "application/zip" }], { text: "the files" });
  await waitFor(() => sent(bob, `user:${alice.userId}`, "the files"), "the file");
  // One deleted, and one that disappears, neither of which a backup keeps.
  const deleted = alice.session.sendMessage(toBob, { text: "deleted later" });
  await waitFor(() => sent(bob, `user:${alice.userId}`, "deleted later"), "the one to delete");
  await alice.session.deleteMessage(dm, deleted.id);
  await waitFor(() => !sent(bob, `user:${alice.userId}`, "deleted later"), "the delete");
  await alice.session.setDisappearing(dm, 3600);
  alice.session.sendMessage(toBob, { text: "this disappears" });
  await waitFor(() => sent(bob, `user:${alice.userId}`, "this disappears"), "the disappearing one");
  await alice.session.setDisappearing(dm, 0);

  group = await alice.session.createGroup("Friends", [bob.userId, carol.userId], false);
  alice.session.sendMessage(`group:${group}`, { text: "hello friends" });
  await waitFor(() => sent(carol, `group:${group}`, "hello friends"), "the group's message");

  channel = await alice.session.createChannel({ type: "text", name: "general", topic: "Anything goes" });
  await waitFor(() => !!alice.session.getChannels().find((item) => item.id === channel)?.conversation?.ready, "alice to be in the channel");
  alice.session.sendMessage(`group:${channel}`, { text: "in the channel" });
  await waitFor(async () => (await alice.session.loadMessages(channel)).messages.some((message) => message.text === "in the channel" && message.status === "sent"), "the channel's message");
});

afterAll(async () => {
  for (const app of [alice, bob, carol]) app?.client.stop();
  await server?.stop();
});

describe("making a backup", () => {
  let records: BackupRecord[] = [];
  let chunks = new Map<string, Uint8Array[]>();
  const secret = () => ({ key: alice.client.newBackupKey() });
  let key = { key: "" };

  it("says how much it would hold before it's made", () => {
    const estimate = alice.client.backupEstimate(alice.serverId);
    expect(estimate.messages).toBeGreaterThanOrEqual(5);
    expect(estimate.files).toBe(1);
    expect(estimate.bytes).toBe(content.length);
  });

  it("writes one file, opened with its own key, saying how far along it is", async () => {
    key = secret();
    alice.events.length = 0;
    const { bytes, result } = await exportFrom(alice, key);
    expect(result).toMatchObject({ files: 1, filesMissing: 0, caughtUp: true });
    ({ records, chunks } = await read(bytes, key));
    const stages = new Set(alice.events.flatMap((event) => (event.type === "backup_progress" && event.job === "job" ? [event.stage] : [])));
    expect([...stages]).toEqual(["catching_up", "messages", "files"]);
    expect(alice.sinks.at(-1)).toMatchObject({ finished: true, aborted: false });
  });

  it("starts with what it's of, and nothing else", () => {
    const meta = records[0] as MetaRecord;
    expect(meta.t).toBe("meta");
    expect(meta.id).toMatch(/^[0-9a-f]{32}$/);
    expect(meta).toMatchObject({ app: APP, files: true, offline: false, account: { userId: alice.userId, username: "alice" } });
    expect(meta.server.url).toBe(server.url);
    expect(meta.coverage.every((item) => item.held === item.total)).toBe(true);
    // No key, token, device or password anywhere in it.
    const text = JSON.stringify(records);
    for (const word of ["token", "identityKey", "hpkeKey", "devices", "item_key", "signatureKey", "\"mine\"", "\"seen\"", "\"share\""]) expect(text).not.toContain(word);
  });

  it("has everyone, and every conversation with what it's called", () => {
    const users = ofKind(records, "user") as UserRecord[];
    expect(users.map((user) => user.username).sort()).toEqual(["alice", "bob", "carol"]);
    const groups = ofKind(records, "group") as GroupRecord[];
    expect(groups.find((item) => item.id === dm)).toMatchObject({ kind: "dm" });
    expect(groups.find((item) => item.id === group)).toMatchObject({ kind: "group", name: "Friends" });
    expect(groups.find((item) => item.id === channel)).toMatchObject({ kind: "channel", name: "general", description: "Anything goes", channel: { type: "text" } });
  });

  it("has each message as it ended up, and none deleted or disappearing", () => {
    const messages = ofKind(records, "message") as MessageRecord[];
    const texts = messages.map((message) => message.body.text);
    expect(texts).toEqual(expect.arrayContaining(["typo here", "answering", "the files", "hello friends", "in the channel"]));
    expect(texts).not.toContain("typo heer");
    expect(texts).not.toContain("deleted later");
    expect(texts).not.toContain("this disappears");
    const edited = messages.find((message) => message.id === ids.edited)!;
    expect(edited.editedAt).toBeTruthy();
    expect(edited.pinnedAt).toBeTruthy();
    expect(edited.body.reactions).toEqual([expect.objectContaining({ key: "🔥", userIds: [bob.userId] })]);
    expect(messages.find((message) => message.id === ids.reply)!.body.replyTo).toBe(ids.edited);
    // In each conversation, by its order.
    const inDm = messages.filter((message) => message.group === dm).map((message) => message.seq);
    expect(inDm).toEqual([...inDm].sort((a, b) => a - b));
  });

  it("carries each file's chunks as the server holds them, which its own key opens", () => {
    const message = (ofKind(records, "message") as MessageRecord[]).find((item) => item.id === ids.file)!;
    const attachment = message.body.attachments![0]!;
    const file = (ofKind(records, "file") as FileRecord[]).find((item) => item.id === attachment.fileId)!;
    expect(file.chunks).toBe(3);
    const sealed = chunks.get(attachment.fileId)!;
    expect(sealed).toHaveLength(3);
    const opened = sealed.map((chunk, index) => wasm.streamOpen(fromBase64(attachment.key), fromBase64(attachment.prefix), index, index === 2, chunk));
    expect(Buffer.concat(opened).equals(Buffer.from(content))).toBe(true);
    // Every file's record comes before its chunks, after every message.
    const lastMessage = records.findLastIndex((record) => record.t === "message");
    expect(records.findIndex((record) => record.t === "file")).toBeGreaterThan(lastMessage);
  });

  it("opens with a password instead, and only with it", async () => {
    const password = { password: "a backup's own password" };
    const { bytes } = await exportFrom(alice, password, false);
    const read1 = await read(bytes, password);
    expect(ofKind(read1.records, "message").length).toBe(ofKind(records, "message").length);
    await expect(read(bytes, { password: "a backup's other password" })).rejects.toThrow();
    await expect(read(bytes, key)).rejects.toThrow();
    await expect(alice.client.exportBackup(alice.serverId, { password: "short" }, { files: false, job: "short", app: APP })).rejects.toThrow();
  });

  it("leaves files out when asked, keeping their names and sizes", async () => {
    const { bytes } = await exportFrom(alice, key, false);
    const without = await read(bytes, key);
    expect(ofKind(without.records, "file")).toHaveLength(0);
    expect(without.chunks.size).toBe(0);
    expect((without.records[0] as MetaRecord).files).toBe(false);
    const message = (ofKind(without.records, "message") as MessageRecord[]).find((item) => item.id === ids.file)!;
    expect(message.body.attachments![0]).toMatchObject({ name: "holiday.zip", size: content.length });
  });

  it("keeps nothing once cancelled", async () => {
    const making = alice.client.exportBackup(alice.serverId, key, { files: true, job: "cancelled", app: APP });
    alice.client.cancelBackup("cancelled");
    await expect(making).rejects.toBeInstanceOf(BackupCancelled);
    expect(alice.sinks.at(-1)).toMatchObject({ aborted: true, finished: false, parts: [] });
  });

  it("is made by whoever's device it is, with what that device holds", async () => {
    const key2 = { key: carol.client.newBackupKey() };
    const { bytes } = await exportFrom(carol, key2);
    const carols = await read(bytes, key2);
    const groups = (ofKind(carols.records, "group") as GroupRecord[]).map((item) => item.id);
    // Carol was never in Alice and Bob's chat.
    expect(groups).not.toContain(dm);
    expect(groups).toContain(group);
    expect((ofKind(carols.records, "message") as MessageRecord[]).map((message) => message.body.text)).toContain("hello friends");
  });
});

describe("opening a backup", () => {
  let dave: TestApp;
  let key = { key: "" };
  let bytes: Uint8Array = new Uint8Array();
  let id = "";
  const archive = () => dave.client.archive(id);
  /** What a conversation shows on Alice's device, but those a backup leaves out. */
  const kept = async (groupId: string) =>
    (await alice.session.loadMessages(groupId)).messages.filter((message) => message.status === "sent" && message.deletedAt === null && message.expiresAt === null && !message.system);
  const shown = (message: Awaited<ReturnType<typeof kept>>[number]) => ({
    id: message.id, seq: message.seq, senderId: message.senderId, text: message.text, editedAt: message.editedAt, pinnedAt: message.pinnedAt, pinnedBy: message.pinnedBy,
    attachments: message.attachments.map(({ share: _, ...attachment }) => attachment), reactions: message.reactions, reply: message.reply, mentions: message.mentions,
  });

  beforeAll(async () => {
    key = { key: alice.client.newBackupKey() };
    ({ bytes } = await exportFrom(alice, key));
    // Someone else's device, with a key of its own, on no server at all.
    dave = await new TestApp("dave").open();
  });

  afterAll(() => dave?.client.stop());

  it("asks for the key or the password it was made with", async () => {
    expect(await dave.client.backupNeedsPassword(new Blob([bytes as BlobPart]))).toBe(false);
    await expect(dave.client.openBackup(new Blob([bytes as BlobPart]), { key: dave.client.newBackupKey() }, "wrong")).rejects.toThrow(/doesn't open/);
    expect(dave.client.listServers()).toEqual([]);
  });

  it("becomes an entry of its own, which says what it is", async () => {
    dave.events.length = 0;
    const opened = await dave.client.openBackup(new Blob([bytes as BlobPart]), key, "open");
    expect(opened).toMatchObject({ already: false, dropped: 0 });
    id = opened.id;
    expect(id).toMatch(/^archive-[0-9a-f]{32}$/);
    const [entry] = dave.client.listServers();
    expect(entry).toMatchObject({ kind: "archive", id, url: "", address: server.url, username: "alice", userId: alice.userId, signedOut: null });
    expect(entry!.archive).toMatchObject({ files: true, incomplete: false, filesMissing: 0 });
    expect(dave.events.some((event) => event.type === "backup_progress" && event.job === "open" && event.stage === "reading")).toBe(true);
  });

  it("is one entry however often it's opened", async () => {
    expect(await dave.client.openBackup(new Blob([bytes as BlobPart]), key, "again")).toMatchObject({ id, already: true });
    expect(dave.client.listServers()).toHaveLength(1);
  });

  it("lists the conversations and people Alice's device held, and changes nothing", () => {
    const mine = alice.session.getConversations().filter((item) => item.groupId).map((item) => item.key).sort();
    expect(archive().getConversations().map((item) => item.key).sort()).toEqual(mine);
    expect(archive().getChannels().map((item) => [item.name, item.topic])).toEqual([["general", "Anything goes"]]);
    expect(archive().getUsers().map((user) => user.username).sort()).toEqual(["alice", "bob", "carol"]);
    expect(archive().getUsers().find((user) => user.isSelf)?.id).toBe(alice.userId);
    expect(archive().getSelf().userId).toBe(alice.userId);
    expect(archive().getConnectionState()).toBe("offline");
    // There's nothing to send, change, join or connect with.
    for (const method of ["sendMessage", "editMessage", "deleteMessage", "toggleReaction", "setPinned", "markRead", "start", "createGroup"]) {
      expect((archive() as unknown as Record<string, unknown>)[method]).toBeUndefined();
    }
  });

  it("shows each message as Alice's device did, but what a backup leaves out", async () => {
    for (const groupId of [dm, group, channel]) {
      const theirs = (await archive().loadMessages(groupId)).messages.filter((message) => !message.system);
      expect(theirs.map(shown)).toEqual((await kept(groupId)).map(shown));
    }
    const pins = await archive().loadPins(dm);
    expect(pins.map((message) => message.id)).toEqual([ids.edited]);
    const reply = await archive().messageById(dm, ids.reply);
    expect(reply?.reply).toMatchObject({ id: ids.edited, text: "typo here", deleted: false });
    const around = await archive().loadAround(dm, reply!.seq!);
    expect(around.some((message) => message.id === ids.reply)).toBe(true);
    expect((await archive().loadNewer(dm, 0)).messages.length).toBeGreaterThan(0);
  });

  it("searches, and lists a chat's files, as a server's chats do", async () => {
    expect(archive().search("answering").map((result) => [result.message.id, result.conversationKey])).toEqual([[ids.reply, `user:${bob.userId}`]]);
    expect(archive().search("holiday", dm).map((result) => result.message.id)).toEqual([ids.file]);
    expect(archive().search("deleted")).toEqual([]);
    expect(archive().mediaCounts(dm)).toEqual(alice.session.mediaCounts(dm));
    expect(archive().loadMedia(dm, "file").messages.map((message) => message.id)).toEqual([ids.file]);
    expect(archive().searchCoverage()).toEqual({ done: 1, total: 1 });
  });

  it("gives each file back byte for byte, from the backup alone", async () => {
    const message = await archive().messageById(dm, ids.file);
    const attachment = message!.attachments[0]!;
    const file = new Uint8Array(await (await archive().downloadFile(attachment)).arrayBuffer());
    expect(Buffer.from(file).equals(Buffer.from(content))).toBe(true);
    const second = new Uint8Array(await (await archive().downloadChunk(attachment, 1)).arrayBuffer());
    expect(Buffer.from(second).equals(Buffer.from(content.subarray(1 << 20, 2 << 20)))).toBe(true);
    // A file named in a message but not in the backup says so.
    await expect(archive().downloadFile({ ...attachment, fileId: "ab".repeat(16) })).rejects.toThrow(/isn't in the backup/);
  });

  it("is still there when the app starts again, and gone once removed", async () => {
    await dave.client.stop();
    await dave.open();
    expect(dave.client.listServers().map((entry) => entry.id)).toEqual([id]);
    expect((await archive().loadMessages(group)).messages.map((message) => message.text)).toContain("hello friends");
    await dave.client.closeArchive(id);
    expect(dave.client.listServers()).toEqual([]);
    expect(() => dave.client.archive(id)).toThrow();
    // Its data went with it: opening it again reads it in anew.
    expect(await dave.client.openBackup(new Blob([bytes as BlobPart]), key, "reopen")).toMatchObject({ id, already: false });
  });

  it("is reached over RPC under its own ID, with only what reads", async () => {
    const { connectCore, serveCore } = await import("../src/rpc");
    const channel1 = new MessageChannel();
    serveCore(channel1.port1 as never, () => dave.client);
    const core = connectCore(channel1.port2 as never, () => {});
    const remote = core.session(id) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    expect(((await remote.getConversations!()) as unknown[]).length).toBeGreaterThan(0);
    await expect(remote.sendMessage!(`group:${group}`, { text: "no" })).rejects.toThrow();
    await expect(remote.markRead!(group, 1)).rejects.toThrow();
    channel1.port1.close();
    channel1.port2.close();
  });
});

// Last, as it stops the server.
describe("a backup made with the server gone", () => {
  it("is what the device holds, and says it couldn't catch up", async () => {
    await server.stop();
    // What was being sent when the server went isn't sent, so it doesn't go in.
    alice.session.sendMessage(keyOf(group), { text: "never sent" });
    const key = { key: alice.client.newBackupKey() };
    const { bytes, result } = await exportFrom(alice, key, false);
    expect(result.caughtUp).toBe(false);
    const { records } = await read(bytes, key);
    expect((records[0] as MetaRecord).offline).toBe(true);
    const texts = (ofKind(records, "message") as MessageRecord[]).map((message) => message.body.text);
    expect(texts).toContain("hello friends");
    expect(texts).not.toContain("never sent");
  });
});
