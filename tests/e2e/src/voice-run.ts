// The iPhone app in a voice channel with the web app, through a real server and
// a real LiveKit, checking what actually reaches each of them: the phone hears the
// web app and is heard, sees its camera and its shared screen, and sends its own
// camera and screen, all under keys from the channel's MLS group, also once someone
// new has changed them; and an admin's mute holds. Then a call in a direct message,
// from the web app, rings the phone, which answers it. The web app is "the desktop"
// here, in Chromium beside the simulator.
//
//   npm run build -w @zuna/web && npm run test:ios:voice [-- screenshot-dir]
//
// The phone's microphone is a tone, and its camera and its screen moving bars
// (VoiceTesting.swift), since the simulator has no camera, and nothing can answer
// the system's picker for a screen. The desktop's are Chromium's fake devices,
// with speech from `say` for its gate to let through, and its shared screen is
// drawn on a canvas, since macOS's own picker can't be driven.
//
// With ZUNA_VOICE_SETUP_LINK, everyone uses a server already running with a
// LiveKit of its own, such as one the installer set up on another machine, by the setup
// link it printed, rather than ones started here.
//
// With ZUNA_TEST_SOCKS=1, the phone goes through the core tests' SOCKS5 proxy, as with
// one set in Privacy, and reaches the server and LiveKit by names only the proxy knows,
// as its system would take this Mac's own addresses around it. LiveKit is on this Mac's
// address on its network, as it takes no media from loopback. Then the phone comes into
// the channel again with the proxy refusing UDP, and is heard over TCP.
//
// With ZUNA_TEST_TCP=1, LiveKit offers its TCP port alone, as a network that blocks UDP
// leaves an app with, and all of it, the channel and the call, has to go over TCP. It's on
// this Mac's address on its network then too, as a TCP connection that reaches it on
// loopback finds none of its candidates (`liveKitTcpOnly` in scripts/lib.mjs).

import { execFileSync, spawn } from "node:child_process";
import { createWriteStream, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { TestApp, TestServer, loadCrypto, sleep, testSocks, waitFor } from "../../../packages/core/test/helpers";
import { HostApp } from "./host";
import { root } from "./paths";
import { BUNDLE_ID, boot, buildApp, installFresh, simulatorId } from "./simulator";
import { startWebApp, type WebApp } from "./web-app";

const shots = process.argv.find((arg, index) => index > 1 && !arg.startsWith("-")) ?? mkdtempSync(join(tmpdir(), "zuna-ios-voice-"));
mkdirSync(shots, { recursive: true });
const failures: string[] = [];
function check(name: string, passed: boolean, detail = ""): void {
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!passed) failures.push(name);
}
const log = (message: string) => console.log(`[voice-run] ${message}`);

// --- The phone ---

log("building the core bundle and the app");
execFileSync(process.execPath, [join(root, "apps", "ios", "core-bundle", "build.mjs")], { stdio: "inherit" });
buildApp();
const udid = simulatorId();
boot(udid);
installFresh(udid);
// No system questions in the way: the tone and the bars stand in for what they'd allow.
for (const service of ["microphone", "camera"]) {
  try {
    execFileSync("xcrun", ["simctl", "privacy", udid, "grant", service, BUNDLE_ID], { stdio: "ignore" });
  } catch {
    log(`the simulator wouldn't grant ${service}`);
  }
}

// --- A server and a media server ---

const fixtures = mkdtempSync(join(tmpdir(), "zuna-ios-voice-sounds-"));
const speech = join(fixtures, "speech.wav");
execFileSync("say", ["-o", speech, "--data-format=LEI16@48000", "Testing the voice channel from the desktop. Can the phone hear me? One two three four five. The quick brown fox jumps over the lazy dog, again and again, until someone answers."]);

const elsewhere = process.env.ZUNA_VOICE_SETUP_LINK;
const testTcp = process.env.ZUNA_TEST_TCP === "1";
if (testTcp && (testSocks || elsewhere)) throw new Error("ZUNA_TEST_TCP takes LiveKit's UDP away from a LiveKit of the run's own, without a proxy");
const liveKitPort = 17900 + Math.floor(Math.random() * 50);
let liveKit: ReturnType<typeof spawn> | null = null;
/** What LiveKit has logged, for how each participant's media reached it. */
let liveKitOutput = "";
// Through the proxy, LiveKit is on this Mac's address on its network, and named for the proxy alone.
const lan = Object.values(networkInterfaces()).flat().find((item) => item?.family === "IPv4" && !item.internal)?.address;
const liveKitName = "zuna-livekit.localhost";
// The fake of YouTube's player, for watching together through the proxy, at a name without a dot,
// which App Transport Security lets a page reach over plain HTTP, and which only the proxy knows.
const playerName = "zuna-watch";
const playerSeen: number[] = [];
const player = createServer((request, response) => {
  playerSeen.push(request.socket.remotePort ?? 0);
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(readFileSync(join(root, "packages", "watch", "fake", "player.html"), "utf8"));
});
if (testSocks) {
  if (!lan) throw new Error("This Mac has no address on a network, which a call through the proxy goes to.");
  testSocks.names.set(liveKitName, "127.0.0.1");
  testSocks.names.set(playerName, "127.0.0.1");
  await new Promise<void>((resolve) => player.listen(0, "127.0.0.1", resolve));
}
if (!elsewhere) {
  const liveKitBinary = execFileSync(process.execPath, ["-e", "import('./scripts/lib.mjs').then((lib) => console.log(lib.ensureLiveKit()))"], { cwd: root, encoding: "utf8" }).trim();
  const liveKitConfig = execFileSync(process.execPath, ["-e", "import('./scripts/lib.mjs').then((lib) => process.stdout.write(lib.LIVEKIT_CONFIG))"], { cwd: root, encoding: "utf8" });
  if (testTcp && !lan) throw new Error("This Mac has no address on a network, which LiveKit has to be on to carry calls over TCP.");
  const where = testSocks || testTcp ? ["--bind", lan!, "--bind", "127.0.0.1", "--node-ip", lan!] : ["--bind", "127.0.0.1", "--node-ip", "127.0.0.1"];
  // TCP alone, as `TCP_ONLY_CONFIG` in scripts/lib.mjs has it.
  const ports = testSocks || testTcp ? `  tcp_port: ${liveKitPort + 1}\n  udp_port: ${liveKitPort + 2}\n${testTcp ? "  force_tcp: true\n" : ""}` : "";
  liveKit = spawn(liveKitBinary, ["--dev", ...where, "--port", String(liveKitPort), "--keys", "key: a-long-enough-secret-for-signing-tokens", "--config-body", liveKitConfig + ports], { stdio: ["ignore", "pipe", "pipe"] });
  const liveKitLog = createWriteStream(join(shots, "livekit-server.log"));
  liveKit.stdout!.pipe(liveKitLog);
  liveKit.stderr!.pipe(liveKitLog);
  liveKit.stdout!.on("data", (chunk: Buffer) => (liveKitOutput += chunk));
  liveKit.stderr!.on("data", (chunk: Buffer) => (liveKitOutput += chunk));
}
// The app's own log and LiveKit's in it, with everything LiveKit says (-ZunaVoiceLog).
const phoneLog = spawn("xcrun", ["simctl", "spawn", udid, "log", "stream", "--style", "compact", "--level", "debug", "--predicate", 'subsystem == "chat.zuna" OR subsystem == "io.livekit.sdk"'], { stdio: ["ignore", "pipe", "ignore"] });
phoneLog.stdout.pipe(createWriteStream(join(shots, "phone.log")));

loadCrypto();
let server: { setupLink: string; stop(): Promise<void> };
if (elsewhere) {
  server = { setupLink: elsewhere, stop: async () => undefined };
} else {
  // Through the proxy, behind a door this run reads itself, as the web app reaches it directly.
  const started = new TestServer(testSocks ? { liveKit: `ws://${liveKitName}:${liveKitPort}`, recorded: true } : { liveKit: `ws://127.0.0.1:${liveKitPort}` });
  await started.start();
  server = started;
}

let desktop: WebApp | null = null;
let phone: HostApp | null = null;
const others: TestApp[] = [];

/** What arrived at the phone from each participant, once decrypted and decoded. */
interface Reading {
  key: string;
  frames?: number;
  width?: number;
  height?: number;
  level?: number;
  samples?: number;
  packets?: number;
  /** What the frame cryptor last said about the track, "ok" once a frame opened with its sender's key. */
  cryption?: string;
  failures?: number;
}

try {
  const alice = await new TestApp("alice-laptop").open();
  others.push(alice);
  await alice.register(server.setupLink, "alice");
  const lounge = await alice.session.createChannel({ type: "voice", name: "Lounge" });
  const invite = await alice.session.createInvite(0, 0);

  // --- The web app ---
  log("starting the web app");
  // Under the proxy's names, which Chromium takes to this machine, as it does every *.localhost.
  const servers = testSocks && !elsewhere ? { servers: [new URL(server.setupLink).origin], mediaServers: [`http://${liveKitName}:${liveKitPort}`] } : {};
  desktop = await startWebApp({ name: "voice-desktop", speech, ...servers });
  const { page } = desktop;
  page.on("console", (message) => {
    if (message.text().includes("[zuna]") || message.type() === "error" || process.env.VOICE_DEBUG) console.log(`  [desktop] ${message.type()}: ${message.text()}`);
  });
  await page.addInitScript(() => {
    const w = window as unknown as { __connections: RTCPeerConnection[] };
    const Original = window.RTCPeerConnection;
    w.__connections = [];
    window.RTCPeerConnection = class extends Original {
      constructor(...args: ConstructorParameters<typeof RTCPeerConnection>) {
        super(...args);
        w.__connections.push(this);
      }
    } as typeof RTCPeerConnection;
    // A screen to share without macOS's picker: a canvas with something moving on it.
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 1280;
      canvas.height = 720;
      const context = canvas.getContext("2d")!;
      let frame = 0;
      setInterval(() => {
        frame++;
        context.fillStyle = "#123";
        context.fillRect(0, 0, 1280, 720);
        context.fillStyle = "#0f0";
        context.fillRect((frame * 8) % 1200, 300, 80, 80);
        context.fillStyle = "#fff";
        context.font = "48px sans-serif";
        context.fillText(`Shared screen ${frame}`, 40, 80);
      }, 33);
      return canvas.captureStream(30);
    };
  });
  await page.goto(desktop.url);
  await page.getByRole("button", { name: "Join with an invite" }).click({ timeout: 30_000 });
  await page.getByLabel("Invite link").fill(invite);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByPlaceholder("How people will see you").fill("Dana", { timeout: 15_000 });
  await page.getByPlaceholder(/username/i).fill("dana").catch(() => undefined);
  await page.locator('input[type="password"]').first().fill("voice-check-Pass-Dana-9182");
  await page.getByLabel("Confirm password").fill("voice-check-Pass-Dana-9182");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByText("Save your recovery key").waitFor({ timeout: 30_000 });
  await page.getByText("I've stored it somewhere safe").click();
  await page.getByRole("button", { name: "Continue" }).click();
  // The first server's wizard asks about a password of the device's own, which this run doesn't want.
  await page.getByRole("button", { name: "Not now" }).click({ timeout: 45_000 });
  await page.locator(".server-title").waitFor({ timeout: 20_000 });
  const loungeRow = page.locator(".channel-row", { hasText: "Lounge" });
  await loungeRow.waitFor({ timeout: 30_000 });

  // --- The phone ---
  log("starting the app in the simulator");
  const watchPlayer = testSocks ? ["-ZunaWatchPlayer", `http://${playerName}:${(player.address() as AddressInfo).port}`] : [];
  phone = await new HostApp("bob-iphone", { target: "simulator", args: ["-ZunaFakeMicrophone", "YES", "-ZunaFakeCamera", "YES", "-ZunaFakeScreen", "YES", "-ZunaVoiceLog", "YES", "-ZunaAskForNotifications", "NO", "-ZunaPushRelay", "", ...watchPlayer] }).open();
  await phone.register(invite, "bob");
  const bobId = await phone.userId();
  await waitFor(async () => (await phone!.session.getChannels()).some((channel) => channel.id === lounge && channel.conversation?.ready), "the phone to come into the Lounge's group", 30_000);
  const danaId = alice.session.getUsers().find((user) => user.displayName === "Dana")?.id ?? "";

  /** A command for the app, which fails rather than waits for ever if the app has gone or stopped answering. */
  const command = (name: string, fields: Record<string, unknown> = {}): Promise<string> =>
    Promise.race([
      phone!.hostCommand(name, fields),
      phone!.waitUntilGone().then(() => Promise.reject(new Error(`the app went away during ${name}`))),
      sleep(60_000).then(() => Promise.reject(new Error(`the app didn't answer ${name} within a minute`))),
    ]);
  const voiceState = async () => JSON.parse(await command("voiceState")) as { status: string; call: boolean; serverMuted: boolean; camera: boolean; screen: boolean; epoch: number | null; focus: string | null; videos: { id: string; source: string; userId: string; local: boolean }[]; watch?: boolean; watching?: boolean; playerPhase?: string | null };
  const report = async () => JSON.parse(await command("voiceReport")) as Reading[];
  const fromDana = async (source: string) => (await report()).find((reading) => reading.key.startsWith(`${danaId}.`) && reading.key.endsWith(`/${source}`));
  /**
   * Whether the desktop's sound reaches the phone and opens there, with what both ends say about it: so a quiet
   * phone can be told from a quiet desktop, and sound that doesn't arrive from sound that doesn't decrypt.
   */
  const phoneHears = async (since = 0) => {
    const reading = await fromDana("microphone");
    const packets = reading?.packets ?? 0;
    const sent = await desktopSends();
    const sending = `the desktop's microphone at ${sent.level.toFixed(4)}, ${sent.bytes} bytes sent`;
    if (!reading) return { ok: false, packets, detail: `nothing from the desktop; ${sending}` };
    const level = reading.level ?? 0;
    return {
      ok: level > 0.005,
      packets,
      detail: `level ${level.toFixed(4)} over ${reading.samples ?? 0} samples, ${packets - since} packets, decryption ${reading.cryption ?? "not reported"}, ${reading.failures ?? 0} frames that didn't open; ${sending}`,
    };
  };
  /** How loud the desktop's own microphone is as it goes out, and how much sound it has sent. */
  const desktopSends = () =>
    page.evaluate(async () => {
      let level = 0;
      let bytes = 0;
      for (const connection of (window as unknown as { __connections: RTCPeerConnection[] }).__connections) {
        if (connection.connectionState === "closed") continue;
        (await connection.getStats()).forEach((entry) => {
          if (entry.type === "media-source" && entry.kind === "audio") level = Math.max(level, entry.audioLevel ?? 0);
          if (entry.type === "outbound-rtp" && entry.kind === "audio") bytes += entry.bytesSent ?? 0;
        });
      }
      return { level, bytes };
    });
  const phoneShot = (name: string) => execFileSync("xcrun", ["simctl", "io", udid, "screenshot", join(shots, `${name}.png`)], { stdio: "ignore" });
  const desktopShot = (name: string) => page.screenshot({ path: join(shots, `${name}.png`) });

  /** How loud what's arriving at the desktop is, listening to the tracks themselves. */
  const desktopHears = (seconds = 3) =>
    page.evaluate(async (seconds) => {
      const context = new AudioContext();
      await context.resume();
      const analysers: AnalyserNode[] = [];
      for (const connection of (window as unknown as { __connections: RTCPeerConnection[] }).__connections) {
        if (connection.connectionState === "closed") continue;
        for (const receiver of connection.getReceivers()) {
          if (receiver.track.kind !== "audio" || receiver.track.readyState !== "live") continue;
          const analyser = context.createAnalyser();
          analyser.fftSize = 2048;
          context.createMediaStreamSource(new MediaStream([receiver.track])).connect(analyser);
          analysers.push(analyser);
        }
      }
      let peak = 0;
      const samples = new Float32Array(2048);
      const until = performance.now() + seconds * 1000;
      while (performance.now() < until) {
        for (const analyser of analysers) {
          analyser.getFloatTimeDomainData(samples);
          for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
        }
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      await context.close();
      return peak;
    }, seconds);

  /**
   * Video frames the desktop decodes each second, from everything it receives, or only what's taller than it's
   * wide: the phone's screen, as its camera is landscape.
   */
  const desktopFrames = async (seconds = 2, upright = false) => {
    const read = () =>
      page.evaluate(async (upright) => {
        let frames = 0;
        for (const connection of (window as unknown as { __connections: RTCPeerConnection[] }).__connections) {
          if (connection.connectionState === "closed") continue;
          (await connection.getStats()).forEach((entry) => {
            if (entry.type !== "inbound-rtp" || entry.kind !== "video") return;
            if (upright && !((entry.frameHeight ?? 0) > (entry.frameWidth ?? 0))) return;
            frames += entry.framesDecoded ?? 0;
          });
        }
        return frames;
      }, upright);
    const before = await read();
    await sleep(seconds * 1000);
    return ((await read()) - before) / seconds;
  };

  // --- Coming in ---
  await loungeRow.click();
  await page.locator(".voice-panel-status.is-connected").waitFor({ timeout: 30_000 });
  const joined = await command("voiceJoin", { channel: lounge });
  check("the phone comes into the voice channel", joined === "connected", joined);
  await waitFor(() => alice.session.getVoiceMembers().filter((member) => member.channelId === lounge).length === 2, "everyone to see both in the channel", 15_000)
    .then(() => check("everyone on the server sees the phone in the channel", true))
    .catch(() => check("everyone on the server sees the phone in the channel", false));
  await page.locator(".voice-tile", { hasText: "bob" }).first().waitFor({ timeout: 10_000 }).catch(() => undefined);
  await sleep(4000);

  // --- Sound, both ways ---
  let heard = await phoneHears();
  for (let i = 0; i < 10 && !heard.ok; i++) {
    await sleep(500);
    heard = await phoneHears();
  }
  check("the phone hears the desktop, decrypted", heard.ok, heard.detail);
  const desktopPeak = await desktopHears();
  check("the desktop hears the phone, decrypted", desktopPeak > 0.02, `peak ${desktopPeak.toFixed(3)}`);

  // --- The desktop's camera on the phone ---
  await page.getByRole("button", { name: "Turn on camera" }).first().click();
  await sleep(4000);
  const camera1 = await fromDana("camera");
  await sleep(2000);
  const camera2 = await fromDana("camera");
  const cameraFrames = (camera2?.frames ?? 0) - (camera1?.frames ?? 0);
  check("the desktop's camera reaches the phone and decodes", cameraFrames > 10 && (camera2?.width ?? 0) > 0, camera2 ? `${cameraFrames} frames in 2 s at ${camera2.width}x${camera2.height}` : "none");

  // --- The phone's camera on the desktop ---
  const turnedOn = await command("voiceCamera", { on: true });
  check("the phone turns its camera on", turnedOn === "on", turnedOn);
  await sleep(4000);
  const phoneVideo = await page.locator(".voice-tile", { hasText: "bob" }).locator("video").count();
  check("the desktop shows the phone's camera on its tile", phoneVideo > 0);
  const decoded = await desktopFrames();
  check("the phone's camera reaches the desktop and decodes", decoded > 10, `${decoded.toFixed(0)} frames/s decoded, both cameras together`);
  phoneShot("01-phone-cameras");
  await desktopShot("02-desktop-cameras");

  // --- The desktop's screen on the phone ---
  await page.getByRole("button", { name: "Share your screen" }).first().click();
  await sleep(5000);
  const screen = await fromDana("screenShareVideo");
  check("the desktop's shared screen reaches the phone and decodes", (screen?.frames ?? 0) > 10, screen ? `${screen.frames} frames at ${screen.width}x${screen.height}` : "none");
  const state = await voiceState();
  check("a screen someone starts sharing fills the phone's stage", state.videos.some((video) => video.source === "screen" && video.id === state.focus));
  phoneShot("03-phone-screen");

  // --- The phone's stream stats: the first reading starts them, and the third says what's moved since the second ---
  await command("voiceStats");
  await sleep(2000);
  await command("voiceStats");
  await sleep(2000);
  const stats = await command("voiceStats");
  writeFileSync(join(shots, "phone-stream-stats.txt"), stats);
  const section = (title: RegExp) => stats.split("\n\n").find((part) => title.test(part.split("\n")[0])) ?? "";
  const rate = (part: string, label: string) => Number(new RegExp(`^${label}: ([\\d.]+) fps`, "m").exec(part)?.[1] ?? 0);
  const ownCamera = section(/^# Your camera$/);
  check("the phone's stream stats count its camera's frames going out", rate(ownCamera, "sent") > 0, /^sent: .*$/m.exec(ownCamera)?.[0] ?? "no section");
  for (const [kind, what] of [["camera", "camera"], ["screen", "shared screen"]]) {
    const theirs = section(new RegExp(`^# (?!Your ).+'s ${kind}$`));
    check(`the phone's stream stats count the desktop's ${what} decoding`, rate(theirs, "decoded") > 0 && /^Decoder: /m.test(theirs) && /^Bitrate: \d/m.test(theirs), [/^decoded: .*$/m.exec(theirs)?.[0] ?? "no section", /^Bitrate: .*$/m.exec(theirs)?.[0]].filter(Boolean).join(", "));
  }
  check("the phone's stream stats read the desktop's microphone", /^Codec: opus/m.test(section(/^# (?!Your ).+'s microphone$/)));
  check("the phone's stream stats read its own microphone", /^Codec: opus/m.test(section(/^# Your microphone$/)));
  check("the phone's stream stats say which key the call is under", /^Encryption: End to end, key \d+ from epoch \d+$/m.test(section(/^# Connection$/)));

  // --- The phone's screen on the desktop ---
  const sharing = await command("voiceScreen", { on: true });
  check("the phone shares its screen", sharing === "on", sharing);
  await waitFor(() => alice.session.getVoiceMembers().some((member) => member.userId === bobId && member.screen), "everyone to see the phone sharing", 10_000)
    .then(() => check("everyone on the server sees the phone sharing its screen", true))
    .catch(() => check("everyone on the server sees the phone sharing its screen", false));
  await sleep(4000);
  const phoneScreenTile = page.locator(".voice-tile.is-screen", { hasText: "bob's screen" });
  check("the desktop shows the phone's screen", (await phoneScreenTile.count()) > 0 && (await phoneScreenTile.locator("video").count()) > 0);
  const screenDecoded = await desktopFrames(2, true);
  check("the phone's screen reaches the desktop and decodes", screenDecoded > 10, `${screenDecoded.toFixed(0)} frames/s decoded`);
  check("the phone shows its own screen on its stage", (await voiceState()).videos.some((video) => video.source === "screen" && video.local));
  phoneShot("04-phone-sharing");
  await desktopShot("05-desktop-phone-screen");
  const stopped = await command("voiceScreen", { on: false });
  check("the phone stops sharing", stopped === "off", stopped);
  await waitFor(() => !alice.session.getVoiceMembers().some((member) => member.userId === bobId && member.screen), "everyone to see the phone stop sharing", 10_000)
    .then(() => check("everyone on the server sees the phone stop sharing", true))
    .catch(() => check("everyone on the server sees the phone stop sharing", false));
  await phoneScreenTile.first().waitFor({ state: "detached", timeout: 10_000 }).catch(() => undefined);
  check("the desktop no longer shows the phone's screen", (await phoneScreenTile.count()) === 0);

  // --- A new key when someone new comes in ---
  const epochBefore = state.epoch;
  const carol = await new TestApp("carol-laptop").open();
  others.push(carol);
  await carol.register(invite, "carol");
  await waitFor(async () => (await voiceState()).epoch !== epochBefore, "the phone to move to the channel's new key", 30_000)
    .then(() => check("the phone moves to a new key when someone new comes into the channel", true))
    .catch(() => check("the phone moves to a new key when someone new comes into the channel", false));
  await sleep(4000);
  const afterKey = await phoneHears(heard.packets);
  check("the phone still hears the desktop after the key changed", afterKey.ok, afterKey.detail);
  const desktopAfterKey = await desktopHears();
  check("the desktop still hears the phone after the key changed", desktopAfterKey > 0.02, `peak ${desktopAfterKey.toFixed(3)}`);
  // 30 s after the new key came, each gives the old one's slot a random key (VOICE_OLD_KEY_MS), which
  // nobody sending under the new one notices.
  await sleep(30_000);
  const afterRetired = await phoneHears(afterKey.packets);
  check("the phone still hears the desktop once the old key's slot is retired", afterRetired.ok, afterRetired.detail);
  const desktopAfterRetired = await desktopHears();
  check("the desktop still hears the phone once the old key's slot is retired", desktopAfterRetired > 0.02, `peak ${desktopAfterRetired.toFixed(3)}`);

  // --- An admin's mute ---
  await alice.session.voiceMute(lounge, bobId, true);
  await waitFor(async () => (await voiceState()).serverMuted, "the phone to hear it was muted", 10_000).catch(() => undefined);
  check("the phone knows an admin muted it", (await voiceState()).serverMuted);
  await sleep(2000);
  const whileMuted = await desktopHears(2);
  check("an admin's mute stops the phone's sound", whileMuted < 0.001, `peak ${whileMuted.toFixed(4)}`);
  await alice.session.voiceMute(lounge, bobId, false);
  await waitFor(async () => !(await voiceState()).serverMuted, "the phone to be let talk", 10_000).catch(() => undefined);
  await sleep(3000);
  const unmuted = await desktopHears();
  check("the phone is heard again once an admin lets it talk", unmuted > 0.02, `peak ${unmuted.toFixed(3)}`);

  // --- Leaving ---
  await command("voiceLeave");
  await waitFor(() => !alice.session.getVoiceMembers().some((member) => member.userId === bobId), "everyone to see the phone leave", 10_000)
    .then(() => check("leaving is seen by everyone", true))
    .catch(() => check("leaving is seen by everyone", false));

  // --- Through the proxy: what went where, and the channel again over TCP alone ---
  if (testSocks && !elsewhere) {
    const serverName = new URL(server.setupLink).hostname;
    check("the phone reached the server through the proxy, by its name", testSocks.requests.some((request) => request.host === serverName && request.kind === "name"));
    check("the phone reached LiveKit's signalling through the proxy, by its name", testSocks.requests.some((request) => request.host === liveKitName && request.port === liveKitPort));
    const datagrams = testSocks.datagrams.filter((datagram) => datagram.port === liveKitPort + 2);
    check("the phone's media went through the proxy to LiveKit's UDP port", datagrams.length > 0 && datagrams.every((datagram) => datagram.host === lan), JSON.stringify([...new Set(testSocks.datagrams.map((datagram) => `${datagram.host}:${datagram.port}`))]));
    check("the phone's stream stats said it went through the proxy over UDP", /^Proxy: Through the proxy, over UDP$/m.test(stats), /^Proxy: .*$/m.exec(stats)?.[0] ?? "no line");

    testSocks.refuseUdp = true;
    const tcpFrom = testSocks.requests.length;
    const rejoined = await command("voiceJoin", { channel: lounge });
    check("with UDP refused, the phone comes into the channel again", rejoined === "connected", rejoined);
    await sleep(5000);
    let overTcp = await phoneHears();
    for (let i = 0; i < 16 && !overTcp.ok; i++) {
      await sleep(500);
      overTcp = await phoneHears();
    }
    check("over TCP through the proxy, the phone hears the desktop", overTcp.ok, overTcp.detail);
    const tcpPeak = await desktopHears();
    check("over TCP through the proxy, the desktop hears the phone", tcpPeak > 0.02, `peak ${tcpPeak.toFixed(3)}`);
    check("with UDP refused, the media went over the proxy to LiveKit's TCP port", testSocks.requests.slice(tcpFrom).some((request) => request.command === "connect" && request.host === lan && request.port === liveKitPort + 1));
    await command("voiceStats");
    await sleep(2000);
    const tcpStats = await command("voiceStats");
    check("the phone's stream stats said it went through the proxy over TCP", /^Proxy: Through the proxy, over TCP$/m.test(tcpStats), /^Proxy: .*$/m.exec(tcpStats)?.[0] ?? "no line");

    // Watching together, the player's page through the proxy too.
    const playerFrom = testSocks.requests.length;
    await phone.session.watchStart(lounge, "https://youtu.be/aqz-KE-bpKQ?t=30");
    await waitFor(async () => (await voiceState()).watch === true, "the room's video to reach the phone's stage", 15_000).catch(() => undefined);
    const watchingHere = await command("watchHere", { on: true });
    check("the phone plays the video watched together here", watchingHere === "watching", watchingHere);
    let phase: string | null | undefined = null;
    await waitFor(async () => ["playing", "in-step"].includes((phase = (await voiceState()).playerPhase) ?? ""), "the phone's player to play", 30_000).catch(() => undefined);
    check("the phone's player plays, its page through the proxy", phase === "playing" || phase === "in-step", String(phase));
    check("the player came through the proxy, by its name", testSocks.requests.slice(playerFrom).some((request) => request.host === playerName && request.kind === "name"));
    check("nothing reached the player but through the proxy", playerSeen.length > 0 && playerSeen.every((port) => testSocks!.opened.has(port)), `${playerSeen.length} requests`);
    phoneShot("05b-phone-watching-through-the-proxy");
    await phone.session.watchStop(lounge).catch(() => undefined);
    await command("voiceLeave");
    testSocks.refuseUdp = false;
    await waitFor(() => !alice.session.getVoiceMembers().some((member) => member.userId === bobId), "everyone to see the phone leave again", 10_000).catch(() => undefined);
  }

  // --- A call in a direct message, from the desktop, answered on the phone ---
  await page.locator(".conv-row", { hasText: "bob" }).first().click();
  await page.getByRole("button", { name: "Start a voice call" }).click();
  await waitFor(async () => (JSON.parse(await command("voiceIncoming")) as unknown[]).length > 0, "the phone to ring", 20_000)
    .then(() => check("a call from the desktop rings the phone", true))
    .catch(() => check("a call from the desktop rings the phone", false));
  phoneShot("06-phone-ringing");
  const answered = await command("voiceAnswer");
  check("the phone answers the call", answered === "connected", answered);
  check("the phone knows it's in a call, not a voice channel", (await voiceState()).call === true);
  await page.locator(".voice-tile.is-ringing").waitFor({ state: "detached", timeout: 15_000 }).catch(() => undefined);
  await sleep(4000);
  let callHeard = await phoneHears();
  for (let i = 0; i < 10 && !callHeard.ok; i++) {
    await sleep(500);
    callHeard = await phoneHears();
  }
  check("the phone hears the desktop in the call, decrypted", callHeard.ok, callHeard.detail);
  const callPeak = await desktopHears();
  check("the desktop hears the phone in the call, decrypted", callPeak > 0.02, `peak ${callPeak.toFixed(3)}`);
  const callCamera = await command("voiceCamera", { on: true });
  await sleep(4000);
  const callFrames = await desktopFrames();
  check("the phone's camera reaches the desktop in the call", callCamera === "on" && callFrames > 10, `${callFrames.toFixed(0)} frames/s decoded`);
  phoneShot("07-phone-call");
  await desktopShot("08-desktop-call");
  // The phone hanging up ends a direct message's call on the desktop too.
  await command("voiceLeave");
  await page.locator(".voice-panel").waitFor({ state: "detached", timeout: 10_000 })
    .then(() => check("the phone hanging up ends the call on the desktop", true))
    .catch(() => check("the phone hanging up ends the call on the desktop", false));

  // --- With TCP alone: the channel and the call went over it, as LiveKit says (`liveKitWays` in scripts/lib.mjs) ---
  if (testTcp) {
    const ways = [...liveKitOutput.matchAll(/participant active\t\{[^\n]*?"connectionType": "(\w+)"/g)].map((match) => match[1]);
    check("with only TCP offered, every participant's media went over TCP", ways.length >= 4 && ways.every((way) => way === "tcp"), ways.join(", "));
  }
} catch (error) {
  console.error(error);
  failures.push(`the run stopped: ${(error as Error).message}`);
  // Where each app was when it stopped.
  await desktop?.page.screenshot({ path: join(shots, "stopped-desktop.png") }).catch(() => undefined);
  try {
    execFileSync("xcrun", ["simctl", "io", udid, "screenshot", join(shots, "stopped-phone.png")], { stdio: "ignore" });
  } catch {
    // The simulator may be gone too.
  }
} finally {
  await phone?.close();
  await desktop?.close();
  for (const app of others) app.client.stop();
  await server.stop();
  liveKit?.kill();
  player.close();
  phoneLog.kill();
  rmSync(fixtures, { recursive: true, force: true });
}

console.log(`\nScreenshots and logs: ${shots}`);
if (failures.length) {
  console.log(`${failures.length} failed:\n${failures.map((name) => `  - ${name}`).join("\n")}`);
  process.exit(1);
}
console.log("All passed.");
process.exit(0);
