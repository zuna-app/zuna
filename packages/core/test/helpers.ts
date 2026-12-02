// Test harness: a real Go server plus real clients, in-memory local databases.

import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";
import type { AddressInfo } from "node:net";
import type { TLSSocket } from "node:tls";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildServer } from "./server-binary";
import { startJunkProxy } from "./junk-proxy";
import { Recorder, SocksProxy, socksConnector } from "./socks-proxy";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { Agent, buildConnector, setGlobalDispatcher } from "undici";
import { initCryptoSync, randomBytes, signingPublic } from "@zuna/crypto";
import { ZunaClient } from "../src/client";
import type { DbProvider, LocalDb, SqlValue } from "../src/db";
import { toBase64, u64Bytes, utf8 } from "../src/encoding";
import { SEND_LABEL } from "../src/crypto";
import { allowLocalLinks, type WebAdapter } from "../src/links";
import { rotationTiming, tokenTiming } from "../src/session";
import type { CoreEvent } from "../src/types";
import { blobFiles, type FileAdapter } from "../src/files";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export function loadCrypto(): void {
  initCryptoSync({ module: readFileSync(join(root, "packages", "crypto", "pkg", "zuna_crypto_bg.wasm")) });
  // Tests serve their pages from this machine, which a released app won't fetch.
  allowLocalLinks(true);
  // Nobody here has half a minute to wait for a device to take over a rotation.
  rotationTiming.gatherMs = 20;
  rotationTiming.takeoverMs = 200;
  rotationTiming.retryMs = 200;
  // Nor a few minutes for a device that ran low on tokens to fetch more.
  tokenTiming.topUpMs = [20, 60];
}

class MemoryDb implements LocalDb {
  private depth = 0;
  constructor(private readonly db: InstanceType<typeof DatabaseSync>) {}

  private convert<T>(row: T): T {
    if (!row || typeof row !== "object") return row;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(row as object)) {
      out[key] = value instanceof Uint8Array ? new Uint8Array(value) : value;
    }
    return out as T;
  }

  run(sql: string, params: SqlValue[] = []): void {
    if (params.length === 0) {
      this.db.exec(sql);
      return;
    }
    const statement = this.db.prepare(sql);
    // run() reports the last row added, and FTS5 numbers its own rows past 2^53, which only a BigInt holds.
    statement.setReadBigInts(true);
    statement.run(...(params as never[]));
  }

  all<T>(sql: string, params: SqlValue[] = []): T[] {
    return (this.db.prepare(sql).all(...(params as never[])) as T[]).map((row) => this.convert(row));
  }

  get<T>(sql: string, params: SqlValue[] = []): T | undefined {
    const row = this.db.prepare(sql).get(...(params as never[])) as T | undefined;
    return row ? this.convert(row) : undefined;
  }

  transaction<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.depth++;
    this.db.exec("BEGIN");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    } finally {
      this.depth--;
    }
  }

  close(): void {
    this.db.close();
  }
}

/**
 * Databases stay in memory but survive a simulated app restart. Given a folder,
 * they're kept there instead and survive a real one.
 */
export class MemoryDbProvider implements DbProvider {
  private dbs = new Map<string, MemoryDb>();

  constructor(private readonly dir?: string) {}

  private path(name: string): string {
    return join(this.dir!, `${name}.db`);
  }

  async open(name: string): Promise<LocalDb> {
    let db = this.dbs.get(name);
    if (!db) {
      const raw = new DatabaseSync(this.dir ? this.path(name) : ":memory:");
      if (this.dir) raw.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF;");
      db = new MemoryDb(raw);
      this.dbs.set(name, db);
    }
    return db;
  }

  async remove(name: string): Promise<void> {
    this.dbs.get(name)?.close();
    this.dbs.delete(name);
    if (this.dir) rmSync(this.path(name), { force: true });
  }
}

function deviceKeyIn(dir: string): Uint8Array {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "device-key");
  if (existsSync(path)) return new Uint8Array(readFileSync(path));
  const key = randomBytes(32);
  writeFileSync(path, key);
  return key;
}

/**
 * With ZUNA_TEST_SOCKS, every connection an app makes goes through a SOCKS5 proxy of the
 * test's own, signed in to with a password (socks-proxy.ts), and every server stands behind a
 * door that writes down where each connection came from: a server stopping having seen one
 * the proxy didn't open fails the test. Tests' own requests, which stand for a server's
 * visitors and attackers, go through it too, but for the check that a server is up.
 */
export const testSocks = process.env.ZUNA_TEST_SOCKS ? await new SocksProxy({ username: "zuna", password: "a proxy's password" }).start() : null;
const socksAddress = testSocks ? { host: testSocks.host, port: testSocks.port, username: "zuna", password: "a proxy's password" } : null;

/** The server, built once by global-setup.ts for a run, or here, once per process, without it. */
let built: string | undefined;
const serverBinary = (): string => (built ??= process.env.ZUNA_TEST_SERVER_BINARY ?? buildServer());

/** The port asked for was taken, so another is tried. */
class PortTaken extends Error {}

/** Answers at all, whatever its certificate, which is for the apps to check. */
function healthy(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const get = url.startsWith("https:") ? httpsGet : httpGet;
    get(`${url}/healthz`, { rejectUnauthorized: false }, (response) => {
      response.resume();
      resolve(response.statusCode === 200);
    }).on("error", () => resolve(false));
  });
}

export class TestServer {
  url = "";
  setupLink = "";
  private process: ChildProcess | null = null;
  private dir = "";
  private stopProxy: (() => Promise<void>) | null = null;
  private door: Recorder | null = null;
  /** Where the server itself listens, past whatever stands in front of it. */
  private backend = "";

  /**
   * `pushRelays` are the relays the server may send notifications through. `liveKit` is the media server voice channels would use.
   * `sqlite` keeps its database in SQLite even with ZUNA_TEST_POSTGRES, for tests that open it as a stolen backup or a malicious server would.
   * `ownCertificate` has it reached by its IP address, with a certificate it makes itself, which its links pin.
   * `presenceLinger` is how long, in ms, someone shows as online after they stop using an app, instead of 5 s.
   * `tokenScale` is how many times over someone is issued a period's tokens, for a run that signs one person in on a new device again and again.
   * `recorded` puts it behind a door that writes down where each connection came from (`recorder`), as ZUNA_TEST_SOCKS puts every server.
   * `byName` has it reached as localhost rather than by its address.
   * `disk` is a file saying how much of its disk is free and how big it is, in bytes, which it measures every 100 ms in place of its own.
   */
  constructor(
    private readonly options: {
      pushRelays?: string[];
      liveKit?: string;
      sqlite?: boolean;
      ownCertificate?: boolean;
      presenceLinger?: number;
      tokenScale?: number;
      recorded?: boolean;
      byName?: boolean;
      disk?: string;
    } = {},
  ) {}

  /** The door in front of it, with `recorded` or ZUNA_TEST_SOCKS. */
  get recorder(): Recorder | null {
    return this.door;
  }

  async start(): Promise<void> {
    const binary = serverBinary();
    this.dir = mkdtempSync(join(tmpdir(), "zuna-test-"));
    // A random port, and another if that one turns out to be taken.
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.startOn(binary, 20000 + randomInt(20000));
      } catch (error) {
        if (!(error instanceof PortTaken) || attempt === 5) throw error;
      }
    }
  }

  private async startOn(binary: string, port: number): Promise<void> {
    // With ZUNA_TEST_JUNK_SENDERS, apps reach it through a proxy that says nothing true about who sent what (junk-proxy.ts).
    const junk = !!process.env.ZUNA_TEST_JUNK_SENDERS && !this.options.ownCertificate;
    const scheme = this.options.ownCertificate ? "https" : "http";
    let reached = junk ? port + 1 : port;
    this.backend = `${scheme}://127.0.0.1:${port}`;
    if (junk) {
      try {
        this.stopProxy = await startJunkProxy(`http://127.0.0.1:${port}`, reached);
      } catch (error) {
        throw new PortTaken(String(error));
      }
    }
    // With ZUNA_TEST_SOCKS, behind a door that writes down where each connection came from.
    if (testSocks || this.options.recorded) {
      this.door = await new Recorder().start({ host: "127.0.0.1", port: reached });
      reached = this.door.port;
    }
    // With ZUNA_TEST_SOCKS, by a name only the proxy knows, so that nothing reaches it but through the proxy:
    // the iPhone's system would take 127.0.0.1 and localhost straight there (docs/SOCKS5.md).
    let host = this.options.byName ? "localhost" : "127.0.0.1";
    if (testSocks && !this.options.ownCertificate && !this.options.byName) {
      host = `zuna-${reached}.localhost`;
      testSocks.names.set(host, "127.0.0.1");
    }
    this.url = `${scheme}://${host}:${reached}`;
    const args = ["--listen", `127.0.0.1:${port}`, "--data", this.dir, "--public-url", this.url, "--auth-burst", "1000"];
    if (this.options.ownCertificate) args.push("--domain", "127.0.0.1");
    // Never the project's real relay, which is the default.
    args.push("--push-relays", this.options.pushRelays?.join(",") || "off");
    // With ZUNA_TEST_POSTGRES, in a schema of its own in that PostgreSQL database, which the server makes.
    if (process.env.ZUNA_TEST_POSTGRES && !this.options.sqlite) {
      const database = new URL(process.env.ZUNA_TEST_POSTGRES);
      database.searchParams.set("search_path", `zuna_test_${crypto.randomUUID().replaceAll("-", "")}`);
      args.push("--database-url", database.toString());
    }
    if (this.options.liveKit) {
      // With its own certificate, apps reach LiveKit through the server's address, which its pin covers.
      const reached = this.options.ownCertificate ? ["--livekit-internal-url", this.options.liveKit.replace(/^ws/, "http")] : ["--livekit-url", this.options.liveKit];
      args.push(...reached, "--livekit-key", "key", "--livekit-secret", "a-long-enough-secret-for-signing-tokens");
    }
    const env = { ...process.env };
    if (this.options.presenceLinger) env.ZUNA_TEST_PRESENCE_LINGER = `${this.options.presenceLinger}ms`;
    if (this.options.tokenScale) env.ZUNA_TEST_TOKEN_SCALE = String(this.options.tokenScale);
    if (this.options.disk) {
      env.ZUNA_TEST_DISK = this.options.disk;
      env.ZUNA_TEST_STORAGE_INTERVAL = "100ms";
    }
    this.process = spawn(binary, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env,
    });
    let output = "";
    this.process.stdout!.on("data", (chunk) => (output += chunk));
    this.process.stderr!.on("data", (chunk) => (output += chunk));
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const match = output.match(/https?:\/\/\S+\/invite\/\S+/);
      if (match) {
        this.setupLink = match[0];
        if (await healthy(this.backend)) return;
      }
      if (this.process.exitCode !== null) {
        if (/bind:/.test(output)) {
          await this.stopProxy?.();
          this.stopProxy = null;
          await this.door?.stop();
          this.door = null;
          throw new PortTaken(output);
        }
        break;
      }
      await sleep(50);
    }
    throw new Error(`the server didn't start:\n${output}`);
  }

  async stop(): Promise<void> {
    this.process?.kill();
    await this.stopProxy?.();
    // A test that put it behind a door itself checks what the door saw against its own proxy.
    const strangers = testSocks && this.door && !this.options.recorded ? this.door.strangers(testSocks) : [];
    await this.door?.stop();
    await sleep(200);
    try {
      rmSync(this.dir, { recursive: true, force: true });
    } catch {
      // Windows can hold the database file open for a moment longer.
    }
    if (strangers.length) throw new Error(`The server was reached from ports the proxy never opened: ${strangers.join(", ")}`);
  }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The pin of each server that makes its own certificate, by host and port. The last one given counts. */
const pins = new Map<string, string>();

/**
 * What the apps' hosts do with a server's pin, for Node's fetch and WebSocket: a
 * server with one is trusted by its key matching the pin, and by nothing else.
 */
function pinInNode(url: string, pin: string): void {
  const { hostname, port } = new URL(url);
  if (pins.size === 0 && !testSocks) setGlobalDispatcher(pinnedAgent());
  pins.set(`${hostname}:${port || 443}`, pin);
}

/**
 * Connections that trust a server with a pin by its key, as the apps' hosts do, and with
 * ZUNA_TEST_SOCKS go through the test's proxy, with TLS over the proxy's connection.
 */
function pinnedAgent(): Agent {
  const tls = (options: Parameters<typeof buildConnector>[0]) => (socksAddress ? socksConnector(socksAddress, buildConnector(options)) : buildConnector(options));
  const usual = tls({});
  // A resumed session shows no certificate to check, so each connection starts afresh.
  const own = tls({ rejectUnauthorized: false, maxCachedSessions: 0 });
  return new Agent({
    connect(options, callback) {
      const wanted = pins.get(`${options.hostname}:${options.port || 443}`);
      if (!wanted || options.protocol !== "https:") return usual(options, callback);
      own(options, (error, socket) => {
        if (error || !socket) return callback(error ?? new Error("No connection."), null);
        const key = (socket as TLSSocket).getPeerX509Certificate()?.publicKey.export({ type: "spki", format: "der" });
        if (key && createHash("sha256").update(key).digest("base64url") === wanted) return callback(null, socket);
        socket.destroy();
        callback(new Error("The server's certificate doesn't match its pin."), null);
      });
    },
  });
}

if (testSocks) setGlobalDispatcher(pinnedAgent());

/** One app install, with its own device key and local databases. */
export class TestApp {
  readonly db: MemoryDbProvider;
  readonly deviceKey: Uint8Array;
  readonly events: CoreEvent[] = [];
  client!: ZunaClient;
  serverId = "";
  /** How link previews fetch pages, if this app makes them. */
  web?: WebAdapter;
  /** Whether this app shows channels, as every app does. One that doesn't takes no part in them. */
  channels = true;
  /** Whether this app has calls in direct messages and groups. */
  calls = true;
  /** Whether this app lists bots in a section of their own, as every app with an interface does. */
  bots = true;
  /** Whether this app can trust a server's own certificate by its pin, as a browser can't. */
  pinning = true;
  /** Each server it was asked to trust, and by which pin. */
  readonly pinned: [url: string, pin: string][] = [];
  /** The connections its requests that name nobody go down, apart from its session's, as the apps' hosts keep them. */
  sealedAgent: Agent = pinnedAgent();
  /** Every file this app wrote a part at a time, as a backup is, and whether it was finished or taken back. */
  readonly sinks: { parts: Uint8Array[]; finished: boolean; aborted: boolean }[] = [];
  /** Files as blobs, with a sink in memory, as the apps' hosts write a backup to the disk. */
  files: FileAdapter = {
    ...blobFiles,
    sink: async (_extension, mime) => {
      const sink = { parts: [] as Uint8Array[], finished: false, aborted: false };
      this.sinks.push(sink);
      return {
        append: async (bytes) => void sink.parts.push(bytes.slice()),
        finish: async () => ((sink.finished = true), new Blob(sink.parts as BlobPart[], { type: mime })),
        abort: async () => {
          sink.aborted = true;
          sink.parts = [];
        },
      };
    },
  };

  /** Given a folder, the app keeps its data there and can be reopened by a later process. */
  constructor(
    readonly name: string,
    dir?: string,
  ) {
    this.db = new MemoryDbProvider(dir);
    this.deviceKey = dir ? deviceKeyIn(dir) : randomBytes(32);
  }

  async open(): Promise<this> {
    this.client = new ZunaClient({
      db: this.db,
      deviceKey: this.deviceKey,
      deviceName: this.name,
      onEvent: (event) => this.events.push(event),
      files: this.files,
      web: this.web,
      channels: this.channels,
      calls: this.calls,
      bots: this.bots,
      sealedFetch: (url, init) => fetch(url, { ...init, dispatcher: this.sealedAgent } as RequestInit),
      pinServer: this.pinning
        ? async (url, pin) => {
            this.pinned.push([url, pin]);
            pinInNode(url, pin);
          }
        : undefined,
    });
    await this.client.open();
    const first = this.client.listServers()[0];
    if (first) this.serverId = first.id;
    return this;
  }

  get session() {
    return this.client.session(this.serverId);
  }

  get userId() {
    return this.session.getSelf().userId;
  }

  async register(link: string, username: string, password = "correct horse battery"): Promise<string> {
    const preview = await this.client.previewInvite(link);
    const result = await this.client.register(preview, username, password, { displayName: username });
    this.serverId = result.serverId;
    await this.online();
    return result.recoveryKey;
  }

  /** Signs up as a bot through its setup link, as zuna-bot does on the machine that runs it. */
  async registerBot(link: string): Promise<string> {
    const result = await this.client.registerBot(link);
    this.serverId = result.serverId;
    await this.online();
    return result.recoveryKey;
  }

  async login(url: string, username: string, password = "correct horse battery"): Promise<void> {
    this.serverId = await this.client.login(url, username, password);
    await this.online();
  }

  async online(): Promise<void> {
    await waitFor(() => this.session.connectionState === "online", `${this.name} to come online`);
  }

  /** Restarts the app as if it had been closed and reopened. */
  async restart(): Promise<void> {
    this.client.stop();
    await sleep(50);
    await this.open();
    await this.online();
  }

  texts(groupKey: string): string[] {
    const group = this.session.getConversations().find((item) => item.key === groupKey);
    if (!group?.groupId) return [];
    return (this.session as any).db
      .all("SELECT id FROM messages WHERE group_id = ? AND seq IS NOT NULL ORDER BY seq", [group.groupId])
      .map((row: { id: string }) => (this.session as any).toMessageView((this.session as any).messageRow(group.groupId, row.id)))
      .filter((view: { system: unknown; deletedAt: unknown }) => !view.system && !view.deletedAt)
      .map((view: { text: string; status: string }) => (view.status === "sent" ? view.text : `<${view.status}>`));
  }
}

/** A PNG, solid as a page's picture would be, or with each pixel's color given. */
export function png(width: number, height: number, color?: (x: number, y: number) => [number, number, number]): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "latin1");
    out.set(data, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height, 0x7a);
  for (let row = 0; row < height; row++) {
    rows[row * (width * 3 + 1)] = 0;
    if (color) for (let x = 0; x < width; x++) rows.set(color(x, row), row * (width * 3 + 1) + 1 + x * 3);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", new Uint8Array(0)),
  ]);
}

/**
 * Link previews in Node: pages come from fetch, and pictures, which Node can't
 * shrink, are passed through when they're PNGs, with their size from the header.
 */
export const nodeWeb: WebAdapter = {
  async fetch(url, maxBytes) {
    const response = await fetch(url, { redirect: "follow" });
    const body = new Uint8Array(await response.arrayBuffer()).subarray(0, maxBytes);
    return { url: response.url, type: response.headers.get("content-type") ?? "", body };
  },
  async shrinkImage(body) {
    const png = [0x89, 0x50, 0x4e, 0x47].every((byte, index) => body[index] === byte);
    if (!png) return null;
    const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
    return { data: `data:image/png;base64,${toBase64(body)}`, width: view.getUint32(16), height: view.getUint32(20) };
  },
};

/**
 * Whether every app holds a group's MLS state at the same epoch, with no join of theirs still waiting on the server
 * and no Welcome whose roster isn't taken on yet. A conversation shows as ready before its join is taken, and two joins
 * at once can cross, the one that loses joining again; and a device holds no key from a Welcome until its roster is
 * checked (`welcomesUnchecked`): until this holds, what one of them seals now, another may hold no key for.
 */
export function atOneEpoch(groupId: string, ...apps: TestApp[]): boolean {
  const epochs = apps.map((app) => {
    const session = app.session as unknown as {
      hasMlsGroup(id: string): boolean;
      mlsEpoch(id: string): number;
      externalJoins: Set<string>;
      welcomesUnchecked: Map<string, unknown>;
    };
    const waiting = session.externalJoins.has(groupId) || session.welcomesUnchecked.has(groupId);
    return session.hasMlsGroup(groupId) && !waiting ? session.mlsEpoch(groupId) : -1;
  });
  return epochs[0]! >= 0 && epochs.every((epoch) => epoch === epochs[0]);
}

export async function waitFor(condition: () => boolean | Promise<boolean>, what: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let ok = false;
    try {
      ok = await condition();
    } catch {
      ok = false;
    }
    if (ok) return;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

/** A push relay that records what servers send it, for tests. */
export class FakeRelay {
  url = "";
  readonly pushes: { handle: string; type: string; data: { r: string; p: string }; collapse_id: string }[] = [];
  private server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      if (request.url === "/v1/push") this.pushes.push(JSON.parse(body));
      response.statusCode = 204;
      response.end();
    });
  });

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop(): void {
    this.server.close();
  }
}

/**
 * The public half of a group's send key, as an MLS client holding it makes it: of its
 * current epoch, or with `pending`, of the epoch its pending commit makes. A raw commit
 * a test posts gives it, as an app's does.
 */
export function sendKeyOf(mls: { epoch(group: Uint8Array): number; exportSecret(group: Uint8Array, label: string, context: Uint8Array, length: number): Uint8Array; exportPendingSecret(group: Uint8Array, label: string, context: Uint8Array, length: number): Uint8Array }, groupId: string, pending = false): Uint8Array {
  const group = utf8(groupId);
  const epoch = mls.epoch(group) + (pending ? 1 : 0);
  return signingPublic(pending ? mls.exportPendingSecret(group, SEND_LABEL, u64Bytes(epoch), 32) : mls.exportSecret(group, SEND_LABEL, u64Bytes(epoch), 32));
}
