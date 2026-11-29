// The heads a device hands on, for others to hold the server's log to: in an invite link, a bot's
// setup link and its account's manifest. Each is the newest head the device holds and counts,
// whether or not it could read the log in this session, and none is ever one of a log it hasn't
// held. A link isn't made without one, and the manifest never loses the one it had.
//
// The server is played by answering one device's requests as a malicious server could by itself:
// with a log of its own making signed with its real log key, and a list of people that fits it.

import * as wasm from "@zuna/crypto";
import { afterEach, describe, expect, it } from "vitest";
import { Api, ApiError } from "../src/api";
import { parseInviteLink } from "../src/account";
import { lastingKeyFromSeed } from "../src/crypto";
import { equalBytes, fromBase64, fromUtf8, toBase64 } from "../src/encoding";
import { parseLinkHead } from "../src/transparency";
import { TestApp, sleep, waitFor } from "./helpers";
import { appendToLog, harmless, impostorOf, logPageOf, logSeed, serverEntries, serverHead, shownAs, type LogEntry } from "./log-setup";
import { alice, apiOf, open, person, securityEvents, server, sessionOf, startServer, warned } from "./security-setup";

startServer({ perTest: true });

const request = (Api.prototype as any).request as (this: Api, method: string, path: string, ...rest: unknown[]) => Promise<any>;
afterEach(() => {
  (Api.prototype as any).request = request;
});

const LINK_WARNING = "differs from the record associated with your invite link";
const MANIFEST_WARNING = "differs from what your other devices saw";
const SERVER_KEY_WARNING = "signed its key records with a key this device doesn't recognize";
const about = (entry: { body: Uint8Array | null }): string => (JSON.parse(fromUtf8(entry.body!)) as { user: string }).user;

/** The server's log with an impostor in the victim's place. */
function forgedLog(victimId: string, impostor: ReturnType<typeof impostorOf>, upTo = Infinity): LogEntry[] {
  const entries: LogEntry[] = [];
  for (const entry of serverEntries().slice(0, upTo)) {
    if (about(entry) !== victimId) entries.push(entry);
    else if ((JSON.parse(fromUtf8(entry.body)) as { t: string }).t === "account") entries.push(impostor.account, impostor.logged);
  }
  return entries;
}

/** Signs someone up by a link without waiting for them to come online. */
async function joinBy(link: string, name: string): Promise<TestApp> {
  const app = await new TestApp(name).open();
  open.push(app);
  const username = `${name}${Date.now() % 100000}`;
  app.serverId = (await app.client.register(await app.client.previewInvite(link), username, "correct horse battery", { displayName: username })).serverId;
  return app;
}

describe("the head an invite link carries", () => {
  it("is the one the inviter held before, when its app starts and the server fails the log (Z-05)", async () => {
    const dave = await person("dave");
    for (let i = 0; i < 4; i++) appendToLog(harmless());
    await sessionOf(alice).syncLog();
    const real = serverHead();
    // The server fails alice's log requests from the moment her app starts again, and nothing says she's behind.
    let aliceAsked = 0;
    (Api.prototype as any).request = async function (this: Api, method: string, path: string, ...rest: unknown[]) {
      if (this === apiOf(alice) && method === "GET" && path.startsWith("/api/log?")) {
        aliceAsked++;
        throw new ApiError(503, "unavailable", "Try again later.");
      }
      return request.call(this, method, path, ...rest);
    };
    await alice.restart();
    expect(aliceAsked).toBeGreaterThan(0);
    expect(sessionOf(alice).logRead).toBe(false);
    const link = await alice.session.createInvite(0, 0);
    const linked = parseLinkHead(parseInviteLink(link)!.log);
    expect(linked).toBeTruthy();
    expect(linked!.size).toBe(real.size);
    expect(equalBytes(linked!.root, real.root)).toBe(true);
    // So someone who joins by it and is shown a log of the server's own is held to it: nothing counted.
    const impostor = impostorOf(dave);
    const seed = logSeed();
    const forgeUser = shownAs(dave.userId, impostor);
    const honest = new Set<Api>([apiOf(alice), apiOf(dave)]);
    (Api.prototype as any).request = async function (this: Api, method: string, path: string, ...rest: unknown[]) {
      if (honest.has(this) || method !== "GET") return request.call(this, method, path, ...rest);
      if (path.startsWith("/api/log?")) return logPageOf(forgedLog(dave.userId, impostor), real.era, seed, path);
      const answer = await request.call(this, method, path, ...rest);
      if (path.startsWith("/api/users?")) return { ...answer, users: answer.users.map(forgeUser), log: { era: real.era, size: forgedLog(dave.userId, impostor).length } };
      if (path === `/api/users/${dave.userId}`) return forgeUser(answer);
      return answer;
    };
    const frank = await joinBy(link, "frank");
    const session = sessionOf(frank);
    await waitFor(() => warned(frank, LINK_WARNING), "frank to be told");
    await session.syncUsers().catch(() => undefined);
    await sleep(300);
    const pinned = session.pinnedIdentity(dave.userId) as Uint8Array | null;
    expect(!!pinned && equalBytes(pinned, impostor.identity.publicKey)).toBe(false);
    expect(session.users.get(dave.userId)?.devices.get(impostor.deviceId)?.revoked === false).toBe(false);
    expect(session.logStanding(dave.userId, impostor.deviceId, impostor.device.publicKey, impostor.certificate)).toBe("unknown");
  });

  it("is waited for, and none is made without one, on a device that holds no head it counts (Z-05)", async () => {
    const dave = await person("dave");
    for (let i = 0; i < 4; i++) appendToLog(harmless());
    await sessionOf(alice).syncLog();
    const link = await alice.session.createInvite(0, 0);
    const linked = parseLinkHead(parseInviteLink(link)!.log)!;
    const real = serverHead();
    const impostor = impostorOf(dave);
    const seed = logSeed();
    const honest = new Set<Api>([apiOf(alice), apiOf(dave)]);
    // Frank is given a first page short of the link's head, and then nothing but errors.
    const short = () => forgedLog(dave.userId, impostor, linked.size - 3);
    (Api.prototype as any).request = async function (this: Api, method: string, path: string, ...rest: unknown[]) {
      if (honest.has(this) || method !== "GET" || !path.startsWith("/api/log?")) return request.call(this, method, path, ...rest);
      if (Number(new URLSearchParams(path.slice(path.indexOf("?"))).get("after")) >= short().length) throw new ApiError(503, "unavailable", "Try again later.");
      return logPageOf(short(), real.era, seed, path, real.size + 20);
    };
    const frank = await joinBy(link, "frank");
    const session = sessionOf(frank);
    await waitFor(() => session.logState().frontier.size > 0, "frank to read the first page");
    expect(session.logState().unheld).toBe(true);
    expect(session.headForLink()).toBeUndefined();
    const before = (await apiOf(alice).invites()).length;
    await expect(frank.session.linkForInvite("anything")).rejects.toThrow("Waiting for the server before the link can be made.");
    await expect(frank.session.createInvite(0, 0)).rejects.toThrow("Waiting for the server before the link can be made.");
    // Nothing was asked of the server for it.
    expect((await apiOf(alice).invites()).length).toBe(before);
  });

  it("is the one read as the app starts, for a link made before that read is done, on an honest server", async () => {
    await person("dave");
    for (let i = 0; i < 4; i++) appendToLog(harmless());
    await sessionOf(alice).syncLog();
    const link = await alice.session.createInvite(0, 0);
    // Frank's first read of the log is slow to be answered.
    let letGo!: () => void;
    const gate = new Promise<void>((resolve) => (letGo = resolve));
    let waiting = false;
    const honest = new Set<Api>([apiOf(alice)]);
    (Api.prototype as any).request = async function (this: Api, method: string, path: string, ...rest: unknown[]) {
      if (!honest.has(this) && method === "GET" && path.startsWith("/api/log?")) {
        waiting = true;
        await gate;
      }
      return request.call(this, method, path, ...rest);
    };
    const frank = await joinBy(link, "frank");
    await waitFor(() => waiting, "frank's app to ask for the log");
    expect(sessionOf(frank).headForLink()).toBeUndefined();
    const making = frank.session.linkForInvite("abc");
    await sleep(200);
    letGo();
    const linked = parseLinkHead(parseInviteLink(await making)!.log);
    const real = serverHead();
    expect(linked?.size).toBe(real.size);
    expect(equalBytes(linked!.root, real.root)).toBe(true);
    expect(securityEvents(frank)).toEqual([]);
  });
});

describe("the head the manifest carries", () => {
  it("is never one older than the manifest had, nor taken away by a device that holds none", async () => {
    const dave = await person("dave");
    const session = sessionOf(dave);
    await session.syncLog();
    const mine = session.headForManifest();
    expect(mine).toMatchObject({ era: serverHead().era, size: serverHead().size });
    // Another of dave's devices read further, and wrote that into the manifest.
    const further = { ...mine, size: mine.size + 5, root: toBase64(new Uint8Array(32).fill(7)) };
    session.manifest = { ...session.manifest, log: further };
    expect(session.nextManifest().log).toEqual(further);
    expect(session.manifestHeadBehind(further)).toBe(false);
    // Or is in a later era than this device, which hasn't read it yet.
    const later = { ...mine, era: mine.era + 1, size: 1 };
    session.manifest = { ...session.manifest, log: later };
    expect(session.nextManifest().log).toEqual(later);
    expect(session.manifestHeadBehind(later)).toBe(false);
    // A device that's read nothing it counts keeps the manifest's.
    session.logState().unheld = true;
    expect(session.nextManifest().log).toEqual(later);
    delete session.logState().unheld;
    // And one that's ahead puts its own in.
    const behind = { ...mine, size: mine.size - 1 };
    session.manifest = { ...session.manifest, log: behind };
    expect(session.nextManifest().log).toEqual(mine);
  });
});

/** Dave, whose manifest carries his device's head of the log as it is now, with erin on the server. */
async function daveWithAManifest() {
  const dave = await person("dave");
  const erin = await person("erin");
  const session = sessionOf(dave);
  await waitFor(() => session.logCurrent() && session.users.has(erin.userId), "dave to read the log");
  for (let i = 0; i < 4; i++) appendToLog(harmless());
  await session.syncLog();
  await waitFor(async () => {
    if (session.manifest?.log?.size === serverHead().size) return true;
    if (session.manifest) session.manifest = { ...session.manifest, log: undefined };
    await session.writeManifest();
    return false;
  }, "dave's manifest to carry a head");
  // His first device is off from here on, so the manifest stays as it is.
  dave.client.stop();
  return { dave, erin, manifest: session.manifest.log as { key: string; era: number; size: number; root: string } };
}

/**
 * A server that shows dave's new device a log of its own, with an impostor in erin's place, signed
 * with `key`'s seed, or its own log key. A session with no device yet is given its own account's
 * bodies alone, as the real server gives them. `vault` may hold the vault's answer back.
 */
function lieToDavesPhone(ctx: { dave: TestApp; erin: TestApp }, impostor: ReturnType<typeof impostorOf>, options: { key?: { publicKey: Uint8Array; secretKey: Uint8Array }; vault?: () => Promise<void> } = {}) {
  const honest = new Set<Api>([apiOf(alice), apiOf(ctx.erin)]);
  const forgeUser = shownAs(ctx.erin.userId, impostor);
  const real = serverHead();
  const seed = options.key?.secretKey ?? logSeed();
  const forged = () => forgedLog(ctx.erin.userId, impostor);
  let registered = false;
  const asked = { log: 0, vault: 0 };
  (Api.prototype as any).request = async function (this: Api, method: string, path: string, ...rest: unknown[]) {
    if (honest.has(this)) return request.call(this, method, path, ...rest);
    if (method !== "GET") {
      const answer = await request.call(this, method, path, ...rest);
      registered ||= method === "POST" && path === "/api/devices";
      return answer;
    }
    if (path.startsWith("/api/log?")) {
      if (registered) asked.log++;
      const page = logPageOf(forged(), real.era, seed, path);
      if (!registered) for (const record of page.records) if (record.body && about({ body: fromBase64(record.body) }) !== ctx.dave.userId) record.body = null;
      return page;
    }
    if (path.startsWith("/api/vault?")) {
      asked.vault++;
      await options.vault?.();
    }
    const answer = await request.call(this, method, path, ...rest);
    if (path === "/api/info" && options.key) return { ...answer, log_key: toBase64(options.key.publicKey) };
    if (path.startsWith("/api/users?")) return { ...answer, users: answer.users.map(forgeUser), log: { era: real.era, size: forged().length } };
    if (path === `/api/users/${ctx.erin.userId}`) return forgeUser(answer);
    return answer;
  };
  return asked;
}

/** Dave's new device, signed in without waiting for it to come online. */
async function davesPhone(dave: TestApp): Promise<TestApp> {
  const phone = await new TestApp("dave-phone").open();
  open.push(phone);
  phone.serverId = await phone.client.login(server.url, dave.session.getSelf().username, "correct horse battery");
  return phone;
}

describe("a device signing in, and its account's manifest", () => {
  it("reads no log before its first read of the vault, however it's told the log grew (Z-04)", async () => {
    const ctx = await daveWithAManifest();
    const impostor = impostorOf(ctx.erin);
    let letGo!: () => void;
    const gate = new Promise<void>((resolve) => (letGo = resolve));
    const asked = lieToDavesPhone(ctx, impostor, { vault: () => gate });
    const phone = await davesPhone(ctx.dave);
    const session = sessionOf(phone);
    await waitFor(() => asked.vault > 0, "the phone to ask for its vault");
    // The server says its log grew, as its `log` frame does, and as the list of people does.
    session.noteLogStatus({ era: serverHead().era, size: serverHead().size + 10 });
    await session.syncLogIfBehind(Date.now());
    await sleep(300);
    expect(asked.log).toBe(0);
    expect(session.logState().frontier.size).toBe(0);
    // Its app starting again doesn't change that.
    phone.client.stop();
    await sleep(50);
    await phone.open();
    const vaultAsked = asked.vault;
    await waitFor(() => asked.vault > vaultAsked, "the phone to ask for its vault again");
    sessionOf(phone).noteLogStatus({ era: serverHead().era, size: serverHead().size + 20 });
    await sleep(300);
    expect(asked.log).toBe(0);
    expect(sessionOf(phone).logState().vaultFirst).toBe(true);
    letGo();
    await phone.online();
    await waitFor(() => warned(phone, MANIFEST_WARNING), "the phone to be told");
    await session.syncUsers().catch(() => undefined);
    await sleep(300);
    // The log that doesn't hold the head dave's other device saw isn't taken: nobody it names counts.
    const now = sessionOf(phone);
    const pinned = now.pinnedIdentity(ctx.erin.userId) as Uint8Array | null;
    expect(!!pinned && equalBytes(pinned, impostor.identity.publicKey)).toBe(false);
    expect(now.users.get(ctx.erin.userId)?.devices.get(impostor.deviceId)?.revoked === false).toBe(false);
    expect(now.logStanding(ctx.erin.userId, impostor.deviceId, impostor.device.publicKey, impostor.certificate)).not.toBe("named");
    // And what it writes to the manifest is neither the impostor's key nor the forged log's head.
    await now.saveTrust();
    expect(now.manifest.pins[ctx.erin.userId]).not.toBe(toBase64(impostor.identity.publicKey));
    expect(now.manifest.log).toEqual(ctx.manifest);
  });

  it("refuses the log, and counts nobody, when the manifest names another log key than the one it signed in with (Z-04)", async () => {
    const ctx = await daveWithAManifest();
    const impostor = impostorOf(ctx.erin);
    const other = lastingKeyFromSeed(wasm.randomBytes(32));
    lieToDavesPhone(ctx, impostor, { key: other });
    const phone = await davesPhone(ctx.dave);
    const session = sessionOf(phone);
    expect(session.account.log.key).toBe(toBase64(other.publicKey));
    await phone.online();
    await waitFor(() => warned(phone, SERVER_KEY_WARNING), "the phone to be told");
    await session.syncUsers().catch(() => undefined);
    await sleep(300);
    expect(session.logState().key).toBe(ctx.manifest.key);
    expect(session.logState().frontier.size).toBe(0);
    expect(session.logCurrent()).toBe(false);
    const pinned = session.pinnedIdentity(ctx.erin.userId) as Uint8Array | null;
    expect(!!pinned && equalBytes(pinned, impostor.identity.publicKey)).toBe(false);
    expect(session.users.get(ctx.erin.userId)?.devices.get(impostor.deviceId)?.revoked === false).toBe(false);
    expect(warned(phone, MANIFEST_WARNING)).toBe(false);
  });

  it("reads the log once the vault is read, after the vault failed a few times, on an honest server", async () => {
    const ctx = await daveWithAManifest();
    let failures = 3;
    (Api.prototype as any).request = async function (this: Api, method: string, path: string, ...rest: unknown[]) {
      if (this !== apiOf(alice) && this !== apiOf(ctx.erin) && method === "GET" && path.startsWith("/api/vault?") && failures > 0) {
        failures--;
        throw new ApiError(503, "unavailable", "Try again later.");
      }
      return request.call(this, method, path, ...rest);
    };
    const phone = await davesPhone(ctx.dave);
    const session = sessionOf(phone);
    // Caught up again, as the next reconnect or frame does, until the vault is given.
    await waitFor(async () => {
      if (failures > 0) expect(session.logState().frontier.size).toBe(0);
      if (session.logCurrent()) return true;
      await session.syncAll().catch(() => undefined);
      return session.logCurrent();
    }, "the phone to read its vault, and then the log");
    await waitFor(() => session.users.get(ctx.erin.userId)?.devices.get(ctx.erin.session.getSelf().deviceId)?.revoked === false, "the phone to count erin");
    expect(session.logState().vaultFirst).toBeUndefined();
    expect(securityEvents(phone)).toEqual([]);
  });
});
