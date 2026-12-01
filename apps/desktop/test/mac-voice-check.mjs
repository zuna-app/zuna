// Voice on macOS: two copies of the native app, each with a tone in place of a microphone
// (ZUNA_FAKE_MIC), in a voice channel on a test server with a LiveKit of its own, each hearing
// the other, as the log of how loud each voice decodes says. Nothing is asked of the system:
// the tone needs no microphone, and playing needs no permission.
//
//   node apps/desktop/test/mac-voice-check.mjs [screenshot-dir]
//
// It also shares a screen, with moving bars in place of one past macOS's picker, which the
// guest decodes with VideoToolbox and draws from the GPU, and sends voice and video messages
// from the desktop's fixtures, which the owner reads and plays through the media library. Last,
// a client in Node signs in as the owner's second device (second-device.ts) and says it's in
// the voice channel, where the app asks before it comes in and takes that device out. Before
// the share, both watch a video together in a fake of YouTube's player (packages/watch/fake).
//
// With ZUNA_TEST_TCP=1, LiveKit offers its TCP port alone, as a network that blocks UDP leaves
// an app with, and all of it goes over TCP (`liveKitTcpOnly` in scripts/lib.mjs).

import { spawn } from "node:child_process";
import { copyFileSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { build, here, root, session, sleep, until } from "./mac-session.mjs";
import { LIVEKIT_CONFIG, TCP_ONLY_CONFIG, ensureLiveKit, lanAddress, liveKitTcpOnly, liveKitWays, liveKitWebhook, viteNodeArgs } from "../../../scripts/lib.mjs";

const { server: serverBinary } = build();
const { work, check, start, startServer, startApp, finish } = session({ shots: process.argv[2] });

/**
 * A LiveKit of its own on ports nothing else here takes, as the test server's media server: on
 * loopback, or for TCP alone on this Mac's address on its network, as a TCP connection to
 * loopback finds none of its candidates. The apps reach it at its own address, so it tells the
 * server who comes into a room, which takes back out anyone it isn't for.
 */
function startLiveKit(port, serverUrl) {
  const address = liveKitTcpOnly ? lanAddress() : "127.0.0.1";
  // The ports go under the `rtc` LIVEKIT_CONFIG ends with.
  const config = `${liveKitWebhook(serverUrl)}${LIVEKIT_CONFIG}  tcp_port: ${port + 1}\n  udp_port: ${port + 2}\n${liveKitTcpOnly ? TCP_ONLY_CONFIG : ""}port: ${port}\n`;
  const binds = liveKitTcpOnly ? ["--bind", address, "--bind", "127.0.0.1"] : ["--bind", "127.0.0.1"];
  return start(ensureLiveKit(), ["--dev", ...binds, "--node-ip", address, "--config-body", config], process.env, "livekit");
}

/**
 * LiveKit's webhooks, handed on to the server as they come, and each one's event and the server's
 * answer kept, so the check can say LiveKit told the server who came in and nobody was taken out.
 * Everything goes to the server's webhook alone, whatever path it came to, which is the one
 * `liveKitWebhook` gives LiveKit.
 */
async function startWebhookRelay(serverUrl) {
  const heard = [];
  const webhook = new URL("/api/livekit/webhook", serverUrl);
  const server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", async () => {
      const body = Buffer.concat(chunks);
      const headers = { authorization: request.headers.authorization ?? "", "content-type": request.headers["content-type"] ?? "" };
      const answer = await fetch(webhook, { method: "POST", headers, body }).catch(() => null);
      let event = "unreadable";
      try {
        event = JSON.parse(body).event;
      } catch {}
      heard.push({ event, status: answer?.status ?? 0 });
      response.writeHead(answer?.status ?? 502).end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, heard, url: `http://127.0.0.1:${server.address().port}` };
}

/** Where the question about a new device has its answers, and after No, Change password, in the window's points. */
const NEW_DEVICE_YES = [780, 482];
const NEW_DEVICE_NO = [660, 482];
const NEW_DEVICE_SECURE = [775, 482];

/** "Not now" on the wizard's last step, which offers the device a password of its own, in the window's points. */
const DEVICE_PASSWORD_NOT_NOW = [640, 631];

/** Onboarding as the server's owner, from the welcome screen. */
async function owner(app, setupLink) {
  await app.click(640, 502);
  await sleep(600);
  await app.type(setupLink);
  await app.key("enter");
  await sleep(2500);
  await app.shot("owner-form");
  await app.click(640, 278);
  await app.type("Mac Owner");
  await app.click(640, 355);
  await app.key("cmd-a");
  await app.type("owner");
  await app.click(614, 454);
  await app.type("mac-voice-check-owner");
  await app.click(614, 552);
  await app.type("mac-voice-check-owner");
  await createAccount(app);
}

/** Presses "Agree and create account" until the account exists: it comes on once the password's strength is worked out. */
async function createAccount(app) {
  return until(async () => {
    const servers = (await app.core("listServers")).ok ?? [];
    if (servers.length) return servers;
    await app.click(640, 698);
    await sleep(1500);
    return null;
  }, "the account to be made", 90_000);
}

/** A fake of YouTube's player, which a video watched together plays in here, so nothing contacts YouTube. */
async function startFakePlayer() {
  const page = readFileSync(join(root, "packages", "watch", "fake", "player.html"), "utf8");
  const server = createServer((_, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(page);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

/** Where an app's player last said it was, and when by this machine's clock, from its log. */
function playerAt(app) {
  const found = [...app.log().matchAll(/watch: player (\S+) at (\d+) ms, (\d+)/g)].at(-1);
  return found ? { phase: found[1], position: Number(found[2]), at: Number(found[3]) } : null;
}

let apps = [];
let fakePlayer;
let webhooks;
try {
  fakePlayer = await startFakePlayer();
  const liveKitPort = 30000 + Math.floor(Math.random() * 20000);
  const { setupLink, url: serverUrl, server } = await startServer(serverBinary, ["--livekit-url", `ws://127.0.0.1:${liveKitPort}`, "--livekit-key", "devkey", "--livekit-secret", "secret"]);
  webhooks = await startWebhookRelay(serverUrl);
  const media = startLiveKit(liveKitPort, webhooks.url);
  await sleep(1500);
  check("LiveKit starts", media.exitCode === null, media.output.slice(-300));

  // Moving bars in place of a screen, past macOS's picker, which nobody's here to click.
  const first = await startApp("first", { ZUNA_FAKE_MIC: "1", ZUNA_FAKE_SCREEN: "1", ZUNA_WATCH_PLAYER: fakePlayer.url, RUST_LOG: "info,zuna=debug" });
  apps.push(first);
  await sleep(2000);
  await first.shot("welcome");
  await owner(first, setupLink);
  const servers = await until(async () => {
    const listed = (await first.core("listServers")).ok ?? [];
    return listed.length > 0 ? listed : null;
  }, "the owner's account", 60_000);
  const serverId = servers[0].id;
  await first.shot("recovery");
  await first.click(480, 548);
  await first.click(640, 594);
  await sleep(1000);
  await first.click(640, 456);
  await first.type("Mac Voice");
  await first.click(640, 510);
  await sleep(2500);
  await first.click(...DEVICE_PASSWORD_NOT_NOW);
  await sleep(1500);
  const channel = await first.core("createChannel", [{ type: "voice", name: "Lounge" }], serverId);
  check("the owner makes a voice channel", !!channel.ok, JSON.stringify(channel));
  const invite = (await first.core("createInvite", [10, 3600], serverId)).ok;
  check("the owner makes an invite", typeof invite === "string", String(invite));

  // --- The other person, joining through the invite ---
  const second = await startApp("second", { ZUNA_FAKE_MIC: "1", ZUNA_WATCH_PLAYER: fakePlayer.url, RUST_LOG: "info,zuna=debug" });
  apps.push(second);
  await sleep(2000);
  await second.click(640, 502);
  await sleep(600);
  await second.type(invite);
  await second.key("enter");
  await sleep(2500);
  await second.click(640, 278);
  await second.type("Mac Guest");
  await second.click(640, 355);
  await second.key("cmd-a");
  await second.type("guest");
  await second.click(614, 454);
  await second.type("mac-voice-check-guest");
  await second.click(614, 552);
  await second.type("mac-voice-check-guest");
  await createAccount(second);
  await sleep(1000);
  await second.click(480, 548);
  await second.click(640, 594);
  await sleep(1000);
  await second.click(...DEVICE_PASSWORD_NOT_NOW);
  await sleep(2500);
  await first.shot("ready");
  await second.shot("ready");

  // --- Both in the voice channel, each hearing the other's tone ---
  await first.click(134, 221);
  await second.click(134, 221);
  /** The loudest a voice decoded at, from the app's log, once it's heard. */
  const loudest = (app) => Math.max(0, ...[...app.log().matchAll(/voice: \S+ peaks at ([0-9.]+)/g)].map((match) => Number(match[1])));
  const heard = await until(() => loudest(first) > 0.1 && loudest(second) > 0.1, "each to hear the other", 45_000).catch(() => false);
  check("in a voice channel, each hears the other's tone", heard, `owner ${loudest(first)}, guest ${loudest(second)}`);
  await first.shot("voice");
  await second.shot("voice");

  // --- Someone new on the server comes into the channel's group, which moves the room to a new key, and
  //     30 s later each app gives the old one's slot a random key, still hearing the other under the new one ---
  /** Where in an app's log it first retired a key's slot, or -1. */
  const retiredIn = (app) => app.log().search(/voice: retired the key in slot \d+, of epoch \d+/);
  /** The loudest a voice decoded at, from a place in the app's log on. */
  const loudestFrom = (app, from) => Math.max(0, ...[...app.log().slice(from).matchAll(/voice: \S+ peaks at ([0-9.]+)/g)].map((match) => Number(match[1])));
  const newcomer = start(...viteNodeArgs(join(here, "peer.ts"), invite, "zed", "Zed Newcomer"), process.env, "newcomer", join(root, "packages", "core"));
  const retired = await until(() => retiredIn(first) >= 0 && retiredIn(second) >= 0, "each app to retire the old key's slot", 180_000).then(() => true, () => false);
  /** When the app's log says it moved to a new key and retired the old one's slot. */
  const keyLines = (app) => app.log().split("\n").filter((line) => /voice: (listening under|retired the key)/.test(line)).join(" | ");
  check("the room moves to a new key as someone comes into the channel, and each app retires the old one's slot", retired, `owner: ${keyLines(first)}; guest: ${keyLines(second)}`);
  console.log(`     owner: ${keyLines(first)}\n     guest: ${keyLines(second)}`);
  const stillHeard = await until(() => loudestFrom(first, retiredIn(first)) > 0.1 && loudestFrom(second, retiredIn(second)) > 0.1, "each to hear the other after the old key's slot is retired", 15_000).then(() => true, () => false);
  check("after the old key's slot is retired, each still hears the other", retired && stillHeard, `owner ${loudestFrom(first, Math.max(0, retiredIn(first)))}, guest ${loudestFrom(second, Math.max(0, retiredIn(second)))}`);
  newcomer.kill();

  // --- Watching a video together, in a WKWebView over the stage, with the fake player in YouTube's place ---
  const channelId = channel.ok;
  const guestServer = ((await second.core("listServers")).ok ?? [])[0]?.id;
  const started = await first.core("watchStart", [channelId, "https://youtu.be/aqz-KE-bpKQ?t=30"], serverId);
  check("the owner puts a video on", !started.error, JSON.stringify(started));
  await until(async () => !!(await second.core("getWatch", [channelId], guestServer)).ok, "the guest to see the video", 15_000).catch(() => false);
  await second.shot("watch-cover");
  await first.send({ watchHere: true });
  await second.send({ watchHere: true });
  const inStep = await until(() => playerAt(first)?.phase === "in-step" && playerAt(second)?.phase === "in-step", "both players to come into step", 30_000).catch(() => false);
  await sleep(2500);
  // Each player against where the room is, by the one clock both apps run on.
  const room = (await first.core("getWatch", [channelId], serverId)).ok;
  const off = (app) => {
    const at = playerAt(app);
    return at && room ? Math.round(Math.abs(at.position - (room.position + (room.playing ? (at.at - room.at) * room.rate : 0)))) : Infinity;
  };
  check("both play it where the room is", inStep && off(first) < 500 && off(second) < 500, `owner ${off(first)} ms off, guest ${off(second)} ms off`);
  // What WebKit plays, the fake's tone, reaches each app's echo canceller, so that speakers don't send it back.
  const echoHeard = await until(() => [first, second].every((app) => /watch: the player's sound reaches the echo canceller/.test(app.log())), "the video's sound to reach the echo cancellers", 15_000).catch(() => false);
  check("the video's sound reaches each app's echo canceller", echoHeard, [first, second].map((app) => app.log().split("\n").filter((line) => /watch: the player's sound/.test(line)).slice(-1)[0] ?? "nothing").join(" | "));
  await first.shot("watching");
  // The guest pauses it, and the owner's player stops where the guest's did.
  await second.core("watchControl", [channelId, { playing: false }], guestServer);
  await sleep(2500);
  const pausedAt = playerAt(first);
  await sleep(2000);
  const stillAt = playerAt(first);
  check("a pause from the guest pauses the owner's player", !!pausedAt && !!stillAt && pausedAt.position === stillAt.position && stillAt.at > pausedAt.at, `${pausedAt?.position} then ${stillAt?.position}`);
  await first.core("watchStop", [channelId], serverId);
  const stopped = await until(async () => (await second.core("getWatch", [channelId], guestServer)).ok === null, "the guest to see it stopped", 15_000).catch(() => false);
  check("Stop ends it for everyone", !!stopped);

  // --- Sharing a screen: bars from the owner, captured and encoded on the GPU, drawn as the guest decodes them ---
  await first.click(830, 795);
  await sleep(1200);
  await first.shot("screen-picker");
  await first.click(906, 625);
  const shared = await until(() => /screen share publishing from this connection/.test(first.log()), "the owner's share to go out", 30_000).catch(() => false);
  check("a screen is shared from the app's own connection", shared, first.log().split("\n").filter((line) => /screen/i.test(line)).slice(-3).join(" | "));
  const onGpu = await until(() => /video: decoded on the GPU at (\d+)×(\d+)/.exec(second.log()), "the guest to decode the share", 30_000).catch(() => null);
  check("the guest decodes the share with VideoToolbox and draws it from the GPU", !!onGpu, second.log().split("\n").filter((line) => /video|screen/i.test(line)).slice(-3).join(" | "));
  await sleep(1500);
  await second.shot("watching-share");
  await first.shot("sharing");
  // Stopping, from the same button.
  await first.click(830, 795);
  await sleep(1500);

  // --- Leaving, and the devices Core Audio lists ---
  await first.click(1043, 795);
  await second.click(1043, 795);
  await sleep(1500);
  await first.key("cmd-,");
  await sleep(600);
  await first.click(99, 206);
  await sleep(800);
  await first.shot("voice-settings");
  await first.click(1247, 63);
  await sleep(600);
  await first.shot("left");

  // --- A call in a direct message ---
  const heardBefore = { first: first.log().length, second: second.log().length };
  await first.click(168, 279);
  await sleep(1500);
  await first.click(1117, 57);
  await sleep(3000);
  await first.shot("calling");
  await second.shot("ringing");
  await second.click(796, 81);
  const since = (app, from) => Math.max(0, ...[...app.log().slice(from).matchAll(/voice: \S+ peaks at ([0-9.]+)/g)].map((match) => Number(match[1])));
  const talking = await until(() => since(first, heardBefore.first) > 0.1 && since(second, heardBefore.second) > 0.1, "each to hear the other in the call", 45_000).catch(() => false);
  check("a call is answered, and each hears the other", talking, `owner ${since(first, heardBefore.first)}, guest ${since(second, heardBefore.second)}`);
  await first.shot("in-call");
  await first.click(991, 418);
  await sleep(2000);
  await second.shot("call-ended");

  // --- Voice and video messages, read and played through FFmpeg from the media library ---
  const ownerId = servers[0].userId;
  // Each client has its own ID for the same server.
  const guestServerId = ((await second.core("listServers")).ok ?? [])[0]?.id;
  // Copied out of the checkout first: macOS asks the person before an app reads anything in
  // Desktop or Documents, where a checkout often is, and the read waits for the answer.
  const fixtures = join(root, "apps", "ios", "ZunaKit", "Tests", "ZunaHostTests", "Fixtures");
  const file = (name, mime) => {
    copyFileSync(join(fixtures, name), join(work, name));
    return { $file: { path: join(work, name), type: mime } };
  };
  const voice = await second.core("sendWithAttachments", [`user:${ownerId}`, [{ blob: file("chromium-opus.m4a", "audio/mp4"), name: "Voice message.m4a", mime: "audio/mp4", duration: 3, voice: true }], {}], guestServerId);
  check("the guest sends a voice message", !!voice.ok, JSON.stringify(voice).slice(0, 200));
  const round = await second.core("sendWithAttachments", [`user:${ownerId}`, [{ blob: file("chromium-round.mp4", "video/mp4"), name: "Video message.mp4", mime: "video/mp4", width: 480, height: 480, duration: 3, round: true }], {}], guestServerId);
  check("the guest sends a video message", !!round.ok, JSON.stringify(round).slice(0, 200));
  await sleep(4000);
  await first.shot("messages");
  // Playing the voice message: decoded by FFmpeg in the media library, played through Core Audio.
  await first.click(430, 460);
  await sleep(1800);
  await first.shot("voice-playing");

  // --- Coming into voice while another of the owner's devices is in it asks first ---
  const ownDevice = (await first.core("getSelf", [], serverId)).ok?.deviceId;
  const laptop = start(...viteNodeArgs(join(here, "second-device.ts"), serverUrl, "owner", "mac-voice-check-owner"), process.env, "second device", join(root, "packages", "core"));
  /** The owner's devices in voice, as the app has heard. */
  const ownerIn = async () => ((await first.core("getVoiceMembers", [], serverId)).ok ?? []).filter((member) => member.userId === ownerId).map((member) => member.deviceId);
  await until(() => /"ready"/.test(laptop.output), "the owner's second device to sign in", 90_000);
  // The app asks whether that was the owner, over everything, until they answer.
  const laptopId = JSON.parse(laptop.output.split("\n").find((line) => line.includes('"ready"'))).deviceId;
  const asked = async () => ((await first.core("getNewDevices", [], serverId)).ok ?? []).map((device) => device.id);
  await until(async () => (await asked()).includes(laptopId), "the app to ask about the second device", 30_000);
  await sleep(1200);
  await first.shot("new-device");
  await first.key("escape");
  await first.click(60, 60);
  await sleep(800);
  await first.shot("new-device-kept");
  check("a device signing in to the account is asked about, and Escape or a click outside doesn't send it away", (await asked()).includes(laptopId));
  await first.click(NEW_DEVICE_YES[0], NEW_DEVICE_YES[1]);
  const answered = await until(async () => (await asked()).length === 0, "Yes, that was me to answer it", 10_000).then(() => true, () => false);
  check("Yes, that was me answers it, and keeps the device", answered && ((await first.core("getDevices", [], serverId)).ok ?? []).some((device) => device.id === laptopId));
  if (!answered) await first.core("answerNewDevice", [laptopId, true], serverId);
  await sleep(800);
  laptop.stdin.write(`${JSON.stringify({ voice: channel.ok })}\n`);
  await until(async () => (await ownerIn()).length === 1, "the app to hear the second device is in the channel", 20_000);
  await sleep(500);
  await first.click(134, 221);
  await sleep(1200);
  await first.shot("voice-elsewhere");
  // Escape says no, and so does Cancel.
  await first.key("escape");
  await sleep(800);
  await first.shot("voice-elsewhere-escaped");
  await first.click(134, 221);
  await sleep(1000);
  await first.click(696, 465);
  await sleep(1500);
  const stayed = await ownerIn();
  check("coming into voice while another device is in it asks first, and Escape or Cancel changes nothing", stayed.length === 1 && stayed[0] !== ownDevice && !/"ended"/.test(laptop.output), `in voice: ${stayed.join(" ")}, this device: ${ownDevice}`);
  // Join here.
  await first.click(134, 221);
  await sleep(1000);
  await first.click(785, 465);
  const moved = await until(async () => {
    const now = await ownerIn();
    return now.length === 1 && now[0] === ownDevice && /"ended":"elsewhere"/.test(laptop.output);
  }, "the app to take the second device's place", 30_000).catch(() => false);
  check("Join here comes in, and takes the other device out", moved, laptop.output.trim().split("\n").slice(-2).join(" | "));
  await first.shot("voice-moved");
  await first.click(1043, 795);
  await sleep(1000);

  // --- Someone else signing in as the owner: No removes their device, and asks for a new password ---
  const thief = start(...viteNodeArgs(join(here, "second-device.ts"), serverUrl, "owner", "mac-voice-check-owner"), process.env, "someone else", join(root, "packages", "core"));
  await until(() => /"ready"/.test(thief.output), "someone else to sign in as the owner", 90_000);
  const thiefId = JSON.parse(thief.output.split("\n").find((line) => line.includes('"ready"'))).deviceId;
  await until(async () => (await asked()).includes(thiefId), "the app to ask about it", 30_000);
  await sleep(1200);
  await first.click(NEW_DEVICE_NO[0], NEW_DEVICE_NO[1]);
  const removed = await until(async () => !((await first.core("getDevices", [], serverId)).ok ?? []).some((device) => device.id === thiefId), "No, remove it to remove it", 20_000).then(() => true, () => false);
  await sleep(1000);
  await first.shot("new-device-removed");
  check("No, remove it removes the device", removed && (await asked()).length === 0);
  await first.click(NEW_DEVICE_SECURE[0], NEW_DEVICE_SECURE[1]);
  await sleep(1500);
  await first.shot("new-device-security");
  thief.kill();

  // --- LiveKit told the server of everyone who came into a room, and the server, finding each was let in, kept them there ---
  const joins = webhooks.heard.filter((heard) => heard.event === "participant_joined");
  check(
    "LiveKit told the server who came into each room, and nobody let in was taken out",
    joins.length >= 4 && webhooks.heard.every((heard) => heard.status === 200) && !server.output.includes("taking someone out of a room"),
    JSON.stringify(webhooks.heard),
  );

  // --- With TCP alone, everything above went over it, as LiveKit says ---
  if (liveKitTcpOnly) {
    const ways = liveKitWays(media.output);
    check("with only TCP offered, every participant's media went over TCP", ways.length >= 4 && ways.every((way) => way === "tcp"), ways.join(", "));
  }
} catch (error) {
  check("the check ran to its end", false, error.message);
} finally {
  for (const app of apps) await app.quit();
  fakePlayer?.server.close();
  webhooks?.server.close();
  finish();
}
