// A log the server won't give, or gives in a form that isn't one: what a device does about it. One
// that's refused is asked for again only some seconds on, however much else would read it sooner.
//
// The server is played by answering one device's requests as a malicious server could by itself:
// with a log of its own making signed with its real log key, and a list of people that fits it.

import { afterEach, describe, expect, it } from "vitest";
import { Api, ApiError } from "../src/api";
import { parseInviteLink } from "../src/account";
import { fromUtf8 } from "../src/encoding";
import { parseLinkHead } from "../src/transparency";
import { TestApp, sleep, waitFor } from "./helpers";
import { appendToLog, harmless, impostorOf, logPageOf, logSeed, makeEntry, serverEntries, serverHead, shownAs, type LogEntry } from "./log-setup";
import { alice, apiOf, groupWith, open, person, securityEvents, sentAndSeen, sessionOf, startServer, warned } from "./security-setup";

startServer({ perTest: true });

const request = (Api.prototype as any).request as (this: Api, method: string, path: string, ...rest: unknown[]) => Promise<any>;
afterEach(() => {
  (Api.prototype as any).request = request;
});

const LINK_WARNING = "differs from the record associated with your invite link";
const BACK_WARNING = "was rolled back, or the server is hiding part of it from this device";
const about = (entry: { body: Uint8Array | null }): string => (JSON.parse(fromUtf8(entry.body!)) as { user: string }).user;

/** The server's log with an impostor in the victim's place, and entries about nobody after it. */
function forgedLog(victimId: string, impostor: ReturnType<typeof impostorOf>, extra: LogEntry[] = [], upTo = Infinity): LogEntry[] {
  const entries: LogEntry[] = [];
  for (const entry of serverEntries().slice(0, upTo)) {
    if (about(entry) !== victimId) entries.push(entry);
    else if ((JSON.parse(fromUtf8(entry.body)) as { t: string }).t === "account") entries.push(impostor.account, impostor.logged);
  }
  return [...entries, ...extra];
}

/** Signs someone up by a link without waiting for them to come online. */
async function joinBy(link: string, name: string): Promise<TestApp> {
  const app = await new TestApp(name).open();
  open.push(app);
  const username = `${name}${Date.now() % 100000}`;
  app.serverId = (await app.client.register(await app.client.previewInvite(link), username, "correct horse battery", { displayName: username })).serverId;
  return app;
}

describe("a log that's refused", () => {
  it("is asked for again only some seconds on, when it breaks the link's head on a page after the first", async () => {
    const dave = await person("dave");
    for (let i = 0; i < 6; i++) appendToLog(harmless());
    await sessionOf(alice).syncLog();
    const link = await alice.session.createInvite(0, 0);
    const linked = parseLinkHead(parseInviteLink(link)!.log)!;
    const real = serverHead();
    const impostor = impostorOf(dave);
    const seed = logSeed();
    const honest = new Set<Api>([apiOf(alice), apiOf(dave)]);
    const forgeUser = shownAs(dave.userId, impostor);
    // A log as long as the link's head and more, with the impostor in it, three records a page: the
    // root at the link's head is another, which only a page after the first shows.
    const extra = Array.from({ length: 4 }, () => makeEntry(harmless()));
    const entries = () => forgedLog(dave.userId, impostor, extra, linked.size);
    let logAsked = 0;
    let userAsked = 0;
    (Api.prototype as any).request = async function (this: Api, method: string, path: string, ...rest: unknown[]) {
      if (honest.has(this) || method !== "GET") return request.call(this, method, path, ...rest);
      if (path.startsWith("/api/log?")) {
        logAsked++;
        return logPageOf(entries(), real.era, seed, path, entries().length, 3);
      }
      const answer = await request.call(this, method, path, ...rest);
      if (path.startsWith("/api/users/")) userAsked++;
      if (path.startsWith("/api/users?")) return { ...answer, users: answer.users.map(forgeUser), log: { era: real.era, size: entries().length } };
      if (path === `/api/users/${dave.userId}`) return forgeUser(answer);
      return answer;
    };
    const frank = await joinBy(link, "frank");
    const session = sessionOf(frank);
    await sleep(4000);
    expect(warned(frank, LINK_WARNING)).toBe(true);
    // The first read, and nothing more until its next try, five seconds on.
    expect(logAsked).toBeLessThanOrEqual(2 * Math.ceil(entries().length / 3));
    expect(userAsked).toBeLessThan(5);
    expect(session.logState()).toMatchObject({ era: 0, frontier: { size: 0 }, unheld: true });
    expect(session.logRetry).not.toBeNull();
    // Nothing else reads it before then: a list of people that says the log is longer, a head ahead, a user looked up.
    const asked = logAsked;
    session.noteLogStatus({ era: real.era, size: entries().length + 10 });
    await session.syncLogIfBehind(Date.now());
    await session.fetchUser(dave.userId).catch(() => undefined);
    await sleep(300);
    expect(logAsked).toBe(asked);
    // And then it is.
    await session.logReading?.done;
    clearTimeout(session.logRetry);
    session.logRetry = null;
    await session.syncLog().catch(() => undefined);
    expect(logAsked).toBeGreaterThan(asked);
  });
});

/** Reads the log again as the device would some seconds on, which the tests don't wait out. */
async function readAgain(app: TestApp): Promise<void> {
  const session = sessionOf(app);
  clearTimeout(session.logRetry);
  session.logRetry = null;
  await session.syncLog().catch(() => undefined);
}

/** What a server answers in place of a page of the log: a body that isn't JSON, which `response.json()` throws at, or JSON of another shape. */
const NOT_A_PAGE: Record<string, () => unknown> = {
  "a body that isn't JSON": () => {
    throw new SyntaxError("Unexpected token '<', \"<html>\" is not valid JSON");
  },
  "an empty object": () => ({}),
  "a page with no head": () => ({ era: 1, size: 9999, head: null, records: [] }),
  "records that aren't records": () => ({ era: 1, size: 9999, head: { era: 1, size: 0, root: "", sig: "" }, records: [{ idx: "0" }] }),
};

describe("an answer that isn't a page of the log", () => {
  for (const [kind, answer] of Object.entries(NOT_A_PAGE)) {
    it(`is a refusal, for a newcomer short of the link's head: ${kind} (N-3)`, async () => {
      const dave = await person("dave");
      for (let i = 0; i < 6; i++) appendToLog(harmless());
      await sessionOf(alice).syncLog();
      const link = await alice.session.createInvite(0, 0);
      const linked = parseLinkHead(parseInviteLink(link)!.log)!;
      const real = serverHead();
      const impostor = impostorOf(dave);
      const seed = logSeed();
      const honest = new Set<Api>([apiOf(alice), apiOf(dave)]);
      // A first page of the server's own making, short of the link's head, and then that.
      const short = () => forgedLog(dave.userId, impostor, [], linked.size - 3);
      (Api.prototype as any).request = async function (this: Api, method: string, path: string, ...rest: unknown[]) {
        if (honest.has(this) || method !== "GET" || !path.startsWith("/api/log?")) return request.call(this, method, path, ...rest);
        if (Number(new URLSearchParams(path.slice(path.indexOf("?"))).get("after")) >= short().length) return answer();
        return logPageOf(short(), real.era, seed, path, real.size + 20);
      };
      const frank = await joinBy(link, "frank");
      const session = sessionOf(frank);
      await waitFor(() => session.logState().frontier.size > 0 && !session.logReading, "frank to read the first page");
      for (let i = 0; i < 3; i++) await readAgain(frank);
      expect(warned(frank, LINK_WARNING)).toBe(true);
      // Asked again later, and nothing counted meanwhile.
      expect(session.logRetry).not.toBeNull();
      expect(session.logState().unheld).toBe(true);
      expect(session.pinnedIdentity(dave.userId)).toBeNull();
      expect(session.logStanding(dave.userId, impostor.deviceId, impostor.device.publicKey, impostor.certificate)).toBe("unknown");
    });
  }

  it("is a refusal, for a device behind a head someone signed, which isn't current meanwhile (N-3)", async () => {
    const dave = await person("dave");
    const erin = await person("erin");
    const groupId = await groupWith(dave, [erin]);
    const session = sessionOf(dave);
    await session.syncLog();
    const held = session.logState().frontier.size;
    const before = securityEvents(dave).length;
    appendToLog(harmless());
    await sessionOf(erin).syncLog();
    const log = session.api.log;
    session.api.log = async () => ({});
    try {
      await sentAndSeen(erin, [dave], groupId, "I'm ahead");
      await waitFor(() => session.headAhead !== null && !session.logReading, "dave to try to read on");
      // A head someone signed says the log goes further than dave holds, so what it doesn't name isn't known to be absent.
      expect(session.logCurrent()).toBe(false);
      expect(securityEvents(dave).slice(before)).toEqual([]);
      for (let i = 0; i < 3; i++) await readAgain(dave);
      expect(warned(dave, BACK_WARNING)).toBe(true);
      expect(session.logState().frontier.size).toBe(held);
      expect(session.logCurrent()).toBe(false);
    } finally {
      session.api.log = log;
    }
    await readAgain(dave);
    await waitFor(() => session.logState().frontier.size === held + 1 && session.headAhead === null, "dave to read on");
    expect(session.logCurrent()).toBe(true);
  });
});

describe("a server that's down, and one that's keeping the log back", () => {
  it("says nothing of a server that answers everything with 502 for a while, as one being restarted behind a proxy does, while a head is owed", async () => {
    const dave = await person("dave");
    const erin = await person("erin");
    const groupId = await groupWith(dave, [erin]);
    const session = sessionOf(dave);
    await session.syncLog();
    const held = session.logState().frontier.size;
    const before = securityEvents(dave).length;
    appendToLog(harmless());
    await sessionOf(erin).syncLog();
    // Erin's message comes, with her head, just as the server goes down: the socket drops, and the proxy answers everything else with 502.
    let down = false;
    const daves = apiOf(dave);
    (Api.prototype as any).request = async function (this: Api, method: string, path: string, ...rest: unknown[]) {
      if (down && this === daves) throw new ApiError(502, "error", "Bad Gateway");
      return request.call(this, method, path, ...rest);
    };
    const log = session.api.log.bind(session.api);
    session.api.log = async (...args: Parameters<typeof log>) => {
      // Only once the message is in: the server's down from the first try to read the log on.
      down = true;
      session.socket.stop();
      return log(...args);
    };
    await sentAndSeen(erin, [dave], groupId, "I'm ahead");
    session.api.log = log;
    // Asked again and again, a little longer apart each time, for minutes.
    const waits: number[] = [];
    for (let i = 0; i < 8; i++) {
      waits.push(session.logRetry?._idleTimeout ?? 0);
      await readAgain(dave);
    }
    expect(securityEvents(dave).slice(before)).toEqual([]);
    expect(waits.at(-1)).toBeGreaterThan(waits[0]!);
    // It comes back, and the head that was owed is held.
    down = false;
    session.socket.start();
    await readAgain(dave);
    await waitFor(() => session.logState().frontier.size === held + 1 && session.headAhead === null, "dave to read on");
    await sleep(300);
    expect(securityEvents(dave).slice(before)).toEqual([]);
  });

  it("says nothing to a newcomer short of its link's head while the server is down, and counts everyone once it's back", async () => {
    const dave = await person("dave");
    for (let i = 0; i < 6; i++) appendToLog(harmless());
    await sessionOf(alice).syncLog();
    const link = await alice.session.createInvite(0, 0);
    const honest = new Set<Api>([apiOf(alice), apiOf(dave)]);
    // Frank's log comes four records a page, and the server goes down after the first.
    let down = false;
    let wentDown = false;
    let frankApi: Api | null = null;
    (Api.prototype as any).request = async function (this: Api, method: string, path: string, ...rest: unknown[]) {
      if (honest.has(this)) return request.call(this, method, path, ...rest);
      if (down && this === frankApi) throw new ApiError(503, "unavailable", "Service Unavailable");
      if (method !== "GET" || !path.startsWith("/api/log?")) return request.call(this, method, path, ...rest);
      const query = new URLSearchParams(path.slice(path.indexOf("?") + 1));
      if (Number(query.get("after")) > 0 && !wentDown) {
        down = wentDown = true;
        frankApi = this;
        sessionOf(frank).socket.stop();
        throw new ApiError(503, "unavailable", "Service Unavailable");
      }
      query.set("limit", "4");
      return request.call(this, method, `/api/log?${query}`, ...rest);
    };
    const frank = await joinBy(link, "frank");
    const session = sessionOf(frank);
    await waitFor(() => down && !session.logReading, "the server to go down after frank's first page");
    expect(session.logState().unheld).toBe(true);
    for (let i = 0; i < 8; i++) await readAgain(frank);
    expect(securityEvents(frank)).toEqual([]);
    expect(session.pinnedIdentity(dave.userId)).toBeNull();
    down = false;
    session.socket.start();
    await readAgain(frank);
    await waitFor(() => session.logCurrent() && !!session.pinnedIdentity(dave.userId), "frank to read the log, and pin dave");
    await sleep(300);
    expect(securityEvents(frank)).toEqual([]);
  });

  it("is said to keep the log back when it answers everything but that", async () => {
    const dave = await person("dave");
    const erin = await person("erin");
    const groupId = await groupWith(dave, [erin]);
    const session = sessionOf(dave);
    await session.syncLog();
    appendToLog(harmless());
    await sessionOf(erin).syncLog();
    const log = session.api.log;
    session.api.log = async () => {
      throw new ApiError(502, "error", "Bad Gateway");
    };
    try {
      await sentAndSeen(erin, [dave], groupId, "I'm ahead");
      await waitFor(() => session.headAhead !== null && !session.logReading, "dave to try to read on");
      // The first refusal, and two more.
      await readAgain(dave);
      expect(warned(dave, BACK_WARNING)).toBe(false);
      await readAgain(dave);
      expect(warned(dave, BACK_WARNING)).toBe(true);
    } finally {
      session.api.log = log;
    }
  });
});
