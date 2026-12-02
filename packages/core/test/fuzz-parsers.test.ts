// Every parser of what others send, fuzzed (fuzz.ts): what other people's devices write, what
// the server answers, what Telegram's peer and LiveKit send, links and pages. Whatever comes, a
// parser answers as its comment says, never throws where it says it doesn't, takes no time out
// of proportion, and what it lets through it lets through again unchanged. No server takes part.

import { readFileSync, readdirSync } from "node:fs";
import { BlockList, isIPv4, isIPv6 } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { parseInviteLink } from "../src/account";
import { allowLocalLinks, checkPreview, previewable, privateAddress, readPage } from "../src/links";
import { createCertificate, frameSigned, newDeviceKey, newLastingKey, parseCertificate, readSigned, readSignedGroupDetails, signGroupDetails } from "../src/crypto";
import { fromBase64, fromRecoveryText, fromUtf8, toBase64, utf8 } from "../src/encoding";
import { buildLink, parseLinkPayload } from "../src/generations";
import { parseManifest } from "../src/manifest";
import { cleanBytes } from "../src/metadata";
import { parseOverride, parseRulesEntry } from "../src/permissions";
import { readCharter, readFounding, readGroupMay, readRoster } from "../src/roster";
import { readWav, writeWav } from "../src/sounds";
import { parseDescription, readCandidateLine } from "../src/telegram/calls/sdp";
import { readSignal } from "../src/telegram/calls/signal";
import { waveformFromTelegram } from "../src/telegram/map";
import { HASH_BYTES, RECORD_BYTES, fromWireHead, linkHead, parseBody, parseLinkHead, readRecord, toWireHead } from "../src/transparency";
import {
  parseAvatarRef,
  parseButtons,
  parseChannelDetails,
  parseCommands,
  parseEmoteRef,
  parseGroupDetails,
  parseMessageBody,
  parsePlay,
  parsePreferences,
  parseProfile,
  parseReaction,
  parseRoleDetails,
  parseSoundDetails,
  parseSystemEvent,
  parseWatch,
} from "../src/validate";
import { fromLiveKit, toLiveKit, type Candidate } from "../src/voice-relay";
import { parseVoiceIdentity } from "../src/voice";
import { readYouTubeLink } from "../src/watch";
import { RUNS, fuzz, fuzzAsync, mutateBytes, mutateJson, mutateText, resent } from "./fuzz";
import { loadCrypto } from "./helpers";

beforeAll(loadCrypto);
// A long run, with ZUNA_FUZZ_RUNS, takes as long as it needs.
vi.setConfig({ testTimeout: Math.max(60_000, RUNS * 30) });

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (...path: string[]) => readFileSync(join(here, "fixtures", ...path));

const ID = "0123456789abcdef0123456789abcdef";
const OTHER = "fedcba9876543210fedcba9876543210";
const b64 = (length: number, fill = 7) => toBase64(new Uint8Array(length).fill(fill));
const avatar = { fileId: "abc123", key: b64(32), prefix: b64(15), chunks: 1, mime: "image/png" };
const attachment = { ...avatar, chunks: 3, name: "photo.png", size: 123456, width: 640, height: 480, thumb: "data:image/png;base64,AAAA", duration: 1.5, voice: false, waveform: "AAEC", share: b64(32) };

/**
 * A JSON parser that lets through a part of what it reads, as each in validate.ts does: whatever
 * it lets through, it lets through again as it was. Compared as it's sent, as JSON has no -0.
 */
function settles(parse: (value: unknown) => unknown, seeds: unknown[]) {
  fuzz(seeds, mutateJson, (value) => {
    const parsed = parse(value);
    if (parsed === null || parsed === undefined) return;
    expect(resent(parse(resent(parsed)))).toEqual(resent(parsed));
  });
}

describe("what other people's devices write", () => {
  it("message bodies", () => {
    settles(parseMessageBody, [
      { text: "hello https://example.com", sentAt: 1_700_000_000_000, revision: 2, replyTo: ID, mentions: [ID], emotes: { pog: { id: "01ABC", animated: true, zeroWidth: false, owner: "someone" } } },
      { attachments: [attachment, { ...attachment, mime: "video/mp4", round: true }, { ...attachment, mime: "image/svg+xml" }], expiresIn: 3600, after: { id: OTHER, epoch: 3, at: 1, expiresIn: 60 } },
      { location: { lat: 52.2, lon: 21.0, accuracy: 15 }, forwarded: { userId: ID } },
      { text: "pick", buttons: [[{ text: "Yes", data: "y" }, { text: "Site", url: "https://example.com/a?b=c" }]], tokenKeys: [{ p: 3, h: "0123456789abcdef" }] },
      { text: "", preview: { url: "https://example.com", title: "Example", description: "A page", siteName: "Example", image: { fileId: "ab", key: b64(32), prefix: b64(15), chunks: 1, mime: "image/jpeg", width: 10, height: 10 } } },
      { signal: { type: "bot_settings", listed: true, add: "admins", profile: { displayName: "Bot", bio: "hi", avatar } } },
      { signal: { type: "button", message: ID, data: "pressed" }, log: { e: 1, n: 5, r: b64(32), s: b64(3374) } },
    ]);
  });

  it("profiles, details, reactions and the rest", () => {
    settles(parseProfile, [{ displayName: "Ann ‮", bio: "about", avatar, commands: [{ command: "start", description: "Starts" }] }, { displayName: "", avatar: null }]);
    settles(parseGroupDetails, [{ name: "Friends", description: "a group", avatar, historyVisible: true, disappearAfter: 86400 }, { avatar: null }]);
    settles(parseChannelDetails, [{ name: " general ", topic: "Talk", category: "Text", bitrate: 64 }]);
    settles(parseRoleDetails, [{ name: "Moderator", colour: 0xff0000 }, { name: "x", colour: null }]);
    settles(parseSoundDetails, [{ name: "Airhorn", emoji: "📯", durationMs: 1200, file: { fileId: "abc", key: b64(32), prefix: b64(15), chunks: 1 } }]);
    settles(parsePlay, [{ sound: ID, user: OTHER, at: 5, nonce: "n" }]);
    settles(parseReaction, [{ key: "👍" }, { key: ":pog:", emote: { id: "01ABC" } }]);
    settles(parseEmoteRef, [{ id: "01ABC", animated: true, zeroWidth: true, owner: "o" }]);
    settles(parseAvatarRef, [avatar]);
    settles(parseButtons, [[[{ text: " Go ", url: "HTTPS://Example.COM/./a/../b" }, { text: "x", data: "" }]]]);
    settles(parseCommands, [[{ command: "help", description: "Help ‮" }]]);
    settles(parseSystemEvent, [{ type: "member_added", actorId: ID, targetIds: [OTHER], seconds: 60 }]);
    settles(parsePreferences, [{ pinned: [ID], hidden: [], muted: [OTHER], mutedUntil: { [ID]: 5 }, markedUnread: [], mentionsOnly: [], blocked: [], sendReadReceipts: false, reported: [] }]);
    const video = { id: "dQw4w9WgXcQ", by: ID, title: "A video", author: "Someone", image: { url: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg", width: 480, height: 360 } };
    settles(parseWatch, [
      { kind: "ask", sent: 1, nonce: "n", have: { session: ID, rev: 2 } },
      { kind: "state", sent: 1, nonce: "n", state: { session: ID, rev: 1, video, playing: true, position: 10, at: 5, rate: 1.5, user: ID, device: OTHER } },
    ]);
    settles((value) => checkPreview(value, "see https://example.com/page"), [{ url: "https://example.com/page", title: "T", description: "D", siteName: "S" }]);
  });

  it("rosters and charters in a group's context, which take a JSON text inside a JSON object", () => {
    const by = { userId: ID, deviceId: OTHER };
    const roster = { v: 1, group: "g", version: 2, admins: [ID], members: [ID, OTHER], may: ["send", "pin"], prev: b64(32), by };
    const charter = { v: 1, kind: "dm", group: "g", people: [ID, OTHER], by };
    const wrap = (inner: unknown, sig = b64(10)) => utf8(JSON.stringify({ r: JSON.stringify(inner), s: sig }));
    fuzz([roster, charter, { ...charter, kind: "channel", people: [] }], mutateJson, (inner) => {
      for (const bytes of [wrap(inner), wrap(inner, "not base64!")]) {
        const read = readRoster("g", bytes);
        if (read) expect(readRoster("g", read.bytes)?.roster).toEqual(read.roster);
        readCharter("g", bytes);
        readFounding("g", bytes);
      }
    });
    fuzz([wrap(roster), wrap(charter)], mutateBytes, (bytes) => {
      readRoster("g", bytes);
      readCharter("g", bytes);
      readFounding("g", bytes);
    });
    fuzz([["send", "pin", "add", "details"], [], undefined as unknown], mutateJson, (value) => {
      const may = readGroupMay(value);
      if (may) expect(readGroupMay(resent(may))).toEqual(may);
    });
  });

  it("certificates, signed frames and signed details", () => {
    const identity = newLastingKey();
    const device = newDeviceKey();
    const certificate = createCertificate(identity.secretKey, { userId: ID, deviceId: OTHER, signatureKey: device.publicKey, generation: 3 });
    fuzz([certificate], mutateBytes, (bytes) => {
      const read = parseCertificate(bytes);
      if (read) expect(read.payload.length).toBeLessThanOrEqual(bytes.length);
    });
    fuzz([frameSigned(7, utf8("an envelope")), frameSigned(0, new Uint8Array(0))], mutateBytes, (bytes) => {
      const read = readSigned(bytes);
      if (read) expect(frameSigned(read.epoch, read.envelope)).toEqual(bytes);
    });
    const signed = signGroupDetails("g", { name: "Friends" }, 4, { userId: ID, deviceId: OTHER }, device.secretKey);
    fuzz([signed], mutateJson, (value) => {
      readSignedGroupDetails("g", value);
      readSignedGroupDetails("g", value, "channel");
    });
  });

  it("an account's links, which are taken in one form alone", () => {
    const key = newLastingKey();
    const device = newDeviceKey();
    const fields = { user: ID, gen: 2, prev: new Uint8Array(32).fill(1), identity: key.publicKey, hpke: new Uint8Array(8).fill(2), keyCommit: new Uint8Array(32), slotsHash: new Uint8Array(32).fill(3), devices: [{ id: "b", key: device.publicKey }, { id: "a", key: new Uint8Array(4) }], removed: ["c"], signer: "a" };
    const payload = buildLink(fields, key.secretKey, key.secretKey, device.secretKey).payload;
    fuzz([fromUtf8(payload)], mutateText, (text) => {
      const bytes = utf8(text);
      const read = parseLinkPayload(bytes);
      if (read) expect(parseLinkPayload(buildLink(read, key.secretKey, key.secretKey, device.secretKey).payload)).toEqual(read);
    }, 300);
    fuzz([JSON.parse(fromUtf8(payload))], mutateJson, (value) => {
      parseLinkPayload(utf8(JSON.stringify(value)));
    });
  });

  it("a vault's trust manifest", () => {
    settles(parseManifest, [
      {
        v: 3,
        pins: { [ID]: b64(32) },
        verified: { [OTHER]: b64(32) },
        chains: { [ID]: { gen: 2, hash: b64(32) } },
        trust: { [ID]: 1 },
        prefs: { anything: true },
        log: { key: b64(32), era: 1, size: 10, root: b64(32) },
        rosters: { g: { v: 2, h: b64(32), a: [ID], m: [ID, OTHER], y: ["send"] } },
        bot: { owner: ID, key: b64(32), listed: true, add: "anyone" },
      },
    ]);
  });
});

describe("what the server answers", () => {
  it("the log of keys: records, bodies and heads", () => {
    const record = new Uint8Array(RECORD_BYTES).map((_, i) => i);
    fuzz([record], mutateBytes, (bytes) => {
      const read = readRecord(bytes);
      if (read) expect(bytes.length).toBe(RECORD_BYTES);
    });
    const device = { v: 1, user: ID, t: "device", device: OTHER, key: toBase64(newDeviceKey().publicKey), cert: b64(HASH_BYTES), enroll: b64(HASH_BYTES), seal: b64(HASH_BYTES) };
    const account = { v: 1, user: ID, t: "account", username: "ann", root: toBase64(newLastingKey().publicKey), hpke: b64(1216), hpke_sig: b64(3374) };
    fuzz([device, account, { v: 1, user: ID, t: "seal", device: OTHER, gen: 0, seal: b64(HASH_BYTES) }, { v: 1, user: ID, t: "link", gen: 1, link: b64(HASH_BYTES) }, { v: 1, user: ID, t: "deleted" }], mutateJson, (value) => {
      parseBody(utf8(JSON.stringify(value)));
    });
    const head = { era: 2, size: 9, root: new Uint8Array(HASH_BYTES).fill(4), sig: new Uint8Array(3374).fill(5) };
    fuzz([toWireHead(head)], mutateJson, (value) => {
      const read = fromWireHead(value);
      if (read) expect(fromWireHead(toWireHead(read))).toEqual(read);
    });
    fuzz([linkHead({ keyHash: new Uint8Array(32).fill(1), era: 3, size: 10, root: new Uint8Array(HASH_BYTES).fill(2) })], mutateText, (text) => {
      const read = parseLinkHead(text);
      if (read) expect(parseLinkHead(linkHead(read))).toEqual(read);
    });
  });

  it("the rules log and channels' permissions", () => {
    settles(parseRulesEntry, [
      { seq: 1, at: 5, kind: "role", role: "mods", permissions: ["messages.moderate", "channels.manage"] },
      { seq: 2, at: 5, kind: "channel", channel: "c1", role: "member", allowed: ["messages.send"], refused: ["messages.files"] },
      { seq: 3, at: 5, kind: "user", user: ID, role: "mods" },
      { seq: 4, at: 5, kind: "bot", channel: "c1", bot: OTHER, given: true },
      { seq: 5, at: 5, kind: "slow", channel: "c1", seconds: 30 },
      { seq: 6, at: 5, kind: "role_gone", role: "mods" },
    ]);
    settles(parseOverride, [{ allowed: ["channel.view"], refused: ["messages.send"] }, {}]);
  });

  it("soundboard sounds, which every app in a voice channel reads", () => {
    const wav = writeWav(Int16Array.from({ length: 480 }, (_, i) => Math.round(Math.sin(i / 10) * 10_000)));
    fuzz([wav, writeWav(new Int16Array(0))], mutateBytes, (bytes) => {
      let read: Int16Array | null = null;
      try {
        read = readWav(bytes);
      } catch (error) {
        expect(error).not.toBeInstanceOf(TypeError);
        expect(error).not.toBeInstanceOf(RangeError);
      }
      if (read) expect(read.length * 2).toBeLessThanOrEqual(bytes.length);
    });
  });
});

describe("what LiveKit and Telegram's peer send", () => {
  interface Capture {
    calls: { sockets: { messages: { from: "livekit" | "app"; data: string }[] }[] }[];
  }
  const capture = JSON.parse(fixture("livekit", "signalling.json").toString("utf8")) as Capture;
  const messages = (from: "livekit" | "app") =>
    capture.calls.flatMap((call) => call.sockets.flatMap((socket) => socket.messages.filter((message) => message.from === from).map((message) => new Uint8Array(Buffer.from(message.data, "base64")))));
  /** LiveKit's address in the capture (capture.mjs), which no message the relay lets through may still carry. */
  const LIVEKIT = "192.0.2.10";
  const relayFor = (candidate: Candidate) => (candidate.address === "unrelayable.example" ? null : { address: "127.0.0.1", port: 40000 + (candidate.port % 1000) });

  it("LiveKit's messages: what the relay lets through sends nobody to LiveKit's own address", () => {
    fuzz(messages("livekit"), mutateBytes, (bytes) => {
      const result = fromLiveKit(bytes, relayFor);
      if ("message" in result) {
        const text = Buffer.from(result.message).toString("latin1");
        const before = Buffer.from(bytes).toString("latin1").split(LIVEKIT).length;
        // Only what was LiveKit's address in a candidate goes; any other place it's written is kept as it came.
        expect(text.split(LIVEKIT).length).toBeLessThanOrEqual(before);
      }
    });
    fuzz(messages("app"), mutateBytes, (bytes) => {
      toLiveKit(bytes);
    });
  });

  it("Telegram's peer: descriptions, candidates and signalling", () => {
    const descriptions = ["offer-caller.sdp", "offer-callee.sdp", "offer-caller-camera.sdp", "offer-caller-screen.sdp", "ios-offer-caller.sdp", "answer-callee.sdp"].map((name) => fixture("telegram-calls", name).toString("utf8"));
    fuzz(descriptions, mutateText, (sdp) => {
      parseDescription(sdp);
    }, 500);
    const candidates = descriptions.flatMap((sdp) => sdp.split(/\r?\n/).filter((line) => line.startsWith("a=candidate:")));
    fuzz(candidates.length > 0 ? candidates : ["a=candidate:1 1 udp 2122260223 192.0.2.1 54321 typ host generation 0"], mutateText, (line) => {
      readCandidateLine(line);
    });
    const signals = [
      { "@type": "InitialSetup", fingerprints: [{ hash: "sha-256", setup: "actpass", fingerprint: "AB:CD" }], ufrag: "u", pwd: "p" },
      { "@type": "Candidates", candidates: [{ sdpString: "candidate:1 1 udp 2122260223 192.0.2.1 54321 typ host" }] },
      { "@type": "MediaState", muted: false, lowBattery: false, videoState: "active", screencastState: "inactive", videoRotation: 0 },
    ];
    fuzz(signals.map((signal) => JSON.stringify(signal)), mutateText, (json) => {
      readSignal(json);
    });
    fuzz(signals, mutateJson, (value) => {
      readSignal(JSON.stringify(value));
    });
    fuzz(["AAECAwQFBgcICQ==", ""], mutateText, (packed) => {
      waveformFromTelegram(packed);
    });
  });
});

describe("links, addresses and pages", () => {
  /** The ranges a preview may never reach, as the web host lists them (server/internal/webhost/address.go), judged by Node's own parser. */
  const blocked = new BlockList();
  for (const [network, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) {
    blocked.addSubnet(network, bits, "ipv4");
  }
  for (const [network, bits] of [["::", 96], ["::ffff:0:0:0", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001::", 32], ["2001:db8::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8]] as const) {
    blocked.addSubnet(network, bits, "ipv6");
  }
  const isBlocked = (address: string) => (isIPv4(address) ? blocked.check(address, "ipv4") : isIPv6(address) && blocked.check(address, "ipv6"));

  it("no address a preview may not reach passes, however it's written", () => {
    // The tests' helpers let previews reach this machine, which an app never does.
    allowLocalLinks(false);
    onTestFinished(() => allowLocalLinks(true));
    const addresses = ["127.0.0.1", "8.8.8.8", "::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "0:0:0:0:0:ffff:7f00:1", "64:ff9b::7f00:1", "2001:4860::8888", "fe80::1", "fd00::1", "100.64.1.1", "172.32.0.1"];
    fuzz(addresses, mutateText, (address) => {
      if (isBlocked(address)) expect(privateAddress(address)).toBe(true);
    }, 3000);
    const links = ["https://example.com/a", "https://127.0.0.1/", "https://[::ffff:127.0.0.1]/", "https://2130706433/", "https://0x7f.1/", "https://[fe80::1]/", "https://10.1.1.1:443/", "https://user@example.com/"];
    fuzz(links, mutateText, (link) => {
      if (!previewable(link)) return;
      const url = new URL(link);
      expect(url.protocol).toBe("https:");
      const host = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
      expect(isBlocked(host)).toBe(false);
    }, 3000);
  });

  it("a page fetched for a preview, read in time whatever it holds", () => {
    const pages = [
      `<!doctype html><html><head><title>A page &amp; more</title><meta property="og:title" content="OG title"><meta name="description" content="About it"><meta property="og:site_name" content="Site"><meta property="og:image" content="/img.png"></head><body>text</body></html>`,
      `<head><meta content='x' property='og:description'><META NAME=twitter:image CONTENT=https://cdn.example.com/a.jpg><title>T</title></head>`,
    ];
    fuzz(pages, mutateText, (html) => {
      const read = readPage(html, "https://example.com/page");
      if (read.image) expect(() => new URL(read.image!)).not.toThrow();
    }, 2000);
  });

  it("invite links, YouTube links, voice identities and recovery text", () => {
    fuzz(["https://chat.example.com/invite/abcdef#key=" + b64(32), "zuna://join?server=https%3A%2F%2Fchat.example.com&code=abc#" + b64(32)], mutateText, (text) => {
      parseInviteLink(text);
    });
    fuzz(["https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s", "https://youtu.be/dQw4w9WgXcQ?t=42", "https://youtube.com/shorts/dQw4w9WgXcQ"], mutateText, (text) => {
      const read = readYouTubeLink(text);
      if (read) expect(read.id).toMatch(/^[A-Za-z0-9_-]{11}$/);
    });
    fuzz([`${ID}.${OTHER}`], mutateText, (identity) => {
      parseVoiceIdentity(identity);
    });
    fuzz(["ABCD EFGH IJKL MNOP", ""], mutateText, (text) => {
      const read = fromRecoveryText(text);
      if (read) expect(fromBase64(toBase64(read))).toEqual(read);
    });
  });
});

describe("files a person sends, which come from anywhere", () => {
  const MIMES: Record<string, string> = {
    jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", heic: "image/heic", avif: "image/avif",
    mp4: "video/mp4", mov: "video/quicktime", "3gp": "video/3gpp", mkv: "video/x-matroska", webm: "video/webm", svg: "image/svg+xml",
  };

  it("taking the metadata out never fails inside, and what it leaves has none to take", async () => {
    const seeds: (readonly [Uint8Array, string])[] = readdirSync(join(here, "fixtures", "metadata")).map((name) => [new Uint8Array(fixture("metadata", name)), MIMES[name.split(".").pop()!]!]);
    const bytesOf = seeds.map(([bytes]) => bytes);
    await fuzzAsync(seeds, (r, [bytes, mime]) => [mutateBytes(r, bytes, bytesOf), mime] as const, async ([bytes, mime]) => {
      // A file that doesn't read as its kind goes as it is; anything else thrown is the cleaner's fault.
      const cleaned = await cleanBytes(bytes, mime);
      expect(await cleanBytes(cleaned, mime)).toEqual(cleaned);
    }, Math.max(1, Math.floor(RUNS / 2)));
  });
});
