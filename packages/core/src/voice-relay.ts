// What passes between LiveKit and its SDK in an app while a SOCKS5 proxy is set, rewritten
// so that no real address reaches the SDK and no address of the device reaches LiveKit
// (docs/SOCKS5.md, "Calls"). Every host calls these on every signalling message, each
// way, and on the address the SDK joins by:
//
// - From LiveKit, the STUN and TURN servers are emptied, so the SDK asks nobody for its
//   address, and each of LiveKit's candidates becomes one of the host's relays on loopback
//   (`relayFor`), which carries it through the proxy. Any other address to try goes.
// - From the SDK, every candidate goes, from its offers and answers, the state it resyncs
//   with and the address it joins by, and every candidate it trickles is dropped. LiveKit
//   learns where the app is from the first packet that reaches it, which leaves the proxy.
// - A kind of message this doesn't know is dropped, either way, as it might carry an address.
//
// It reads the protobuf's wire format directly and replaces only those fields, so everything
// else a message holds passes untouched, whatever LiveKit adds to it.
//
// What it reads to do that, a description's SDP and a trickled candidate's JSON, never goes on
// as the bytes LiveKit sent, whatever was found in it: it's written again from what was read
// here, so that an SDK that would read those bytes another way is handed only what this read.

import { fromBase64Url, fromUtf8, toBase64Url, utf8 } from "./encoding";
import { gunzip } from "./gzip";

/** One of LiveKit's candidates, as its SDP or trickle names it. */
export interface Candidate {
  protocol: "udp" | "tcp";
  /** An IP address, or a name. */
  address: string;
  port: number;
}

/** Where the SDK is to reach a candidate instead: a relay of the host's, on this device. */
export type RelayFor = (candidate: Candidate) => { address: string; port: number } | null;

/** A message as it goes on, or why it doesn't. */
export type Rewritten = { message: Uint8Array } | { dropped: string };

// The kinds of `SignalResponse` (from LiveKit) and `SignalRequest` (from the SDK), by field
// number, in livekit_rtc.proto. Its test holds these to the protocol the apps are built with.
export const FROM_LIVEKIT: Record<number, string> = {
  1: "join",
  2: "answer",
  3: "offer",
  4: "trickle",
  5: "update",
  6: "track_published",
  8: "leave",
  9: "mute",
  10: "speakers_changed",
  11: "room_update",
  12: "connection_quality",
  13: "stream_state_update",
  14: "subscribed_quality_update",
  15: "subscription_permission_update",
  16: "refresh_token",
  17: "track_unpublished",
  18: "pong",
  19: "reconnect",
  20: "pong_resp",
  21: "subscription_response",
  22: "request_response",
  23: "track_subscribed",
  24: "room_moved",
  25: "media_sections_requirement",
  26: "subscribed_audio_codec_update",
  27: "publish_data_track_response",
  28: "unpublish_data_track_response",
  29: "data_track_subscriber_handles",
  30: "store_data_blob_response",
  31: "get_data_blob_response",
};

export const TO_LIVEKIT: Record<number, string> = {
  1: "offer",
  2: "answer",
  3: "trickle",
  4: "add_track",
  5: "mute",
  6: "subscription",
  7: "track_setting",
  8: "leave",
  10: "update_layers",
  11: "subscription_permission",
  12: "sync_state",
  13: "simulate",
  14: "ping",
  15: "update_metadata",
  16: "ping_req",
  17: "update_audio_track",
  18: "update_video_track",
  19: "publish_data_track_request",
  20: "unpublish_data_track_request",
  21: "update_data_subscription",
  22: "store_data_blob_request",
  23: "get_data_blob_request",
};

// --- The wire format ---

const VARINT = 0;
const FIXED64 = 1;
const LENGTH = 2;
const FIXED32 = 5;

interface Field {
  number: number;
  wire: number;
  /** The field as it was written, tag and all. */
  raw: Uint8Array;
  /** What a length-delimited field holds. */
  body?: Uint8Array;
}

class Malformed extends Error {}

function readVarint(bytes: Uint8Array, at: number): [value: number, next: number] {
  let value = 0;
  let scale = 1;
  for (let index = 0; index < 10; index++) {
    if (at + index >= bytes.length) throw new Malformed("a varint runs off the end");
    const byte = bytes[at + index]!;
    value += (byte & 0x7f) * scale;
    scale *= 128;
    if (!(byte & 0x80)) return [value, at + index + 1];
  }
  throw new Malformed("a varint longer than ten bytes");
}

function writeVarint(value: number): number[] {
  const out: number[] = [];
  let rest = value;
  while (rest >= 0x80) {
    out.push((rest % 128) | 0x80);
    rest = Math.floor(rest / 128);
  }
  out.push(rest);
  return out;
}

/** A message's fields, in order. Throws on anything that isn't a well-formed protobuf. */
function fields(bytes: Uint8Array): Field[] {
  const out: Field[] = [];
  let at = 0;
  while (at < bytes.length) {
    const start = at;
    const [tag, afterTag] = readVarint(bytes, at);
    // prost refuses a tag past 32 bits, and nanopb refuses it or reads its low 32 bits as another
    // field's, so the message is dropped before this and an SDK could disagree on what a field is.
    if (tag > 0xffffffff) throw new Malformed("a tag past 32 bits");
    const number = Math.floor(tag / 8);
    const wire = tag % 8;
    if (number < 1) throw new Malformed("field number 0");
    at = afterTag;
    let body: Uint8Array | undefined;
    if (wire === VARINT) at = readVarint(bytes, at)[1];
    else if (wire === FIXED64) at += 8;
    else if (wire === FIXED32) at += 4;
    else if (wire === LENGTH) {
      const [length, afterLength] = readVarint(bytes, at);
      at = afterLength + length;
      body = bytes.subarray(afterLength, at);
    } else throw new Malformed(`wire type ${wire}`);
    if (at > bytes.length) throw new Malformed("a field runs off the end");
    out.push({ number, wire, raw: bytes.subarray(start, at), body });
  }
  return out;
}

function lengthField(number: number, body: Uint8Array): Uint8Array {
  const head = [...writeVarint(number * 8 + LENGTH), ...writeVarint(body.length)];
  const out = new Uint8Array(head.length + body.length);
  out.set(head);
  out.set(body, head.length);
  return out;
}

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/**
 * A message with some of its fields changed: `change` gives a length-delimited field's new
 * body, null to take the field out, or undefined to leave it as it was.
 */
function rewriteFields(bytes: Uint8Array, change: (number: number, body: Uint8Array) => Uint8Array | null | undefined): Uint8Array {
  return join(
    fields(bytes).flatMap((field) => {
      if (field.wire !== LENGTH) return [field.raw];
      const changed = change(field.number, field.body!);
      if (changed === undefined) return [field.raw];
      return changed === null ? [] : [lengthField(field.number, changed)];
    }),
  );
}

// --- SDP ---

/** An `a=candidate` line's value, without `a=`, split as RFC 8839 writes it. */
function parseCandidate(text: string): { parts: string[]; candidate: Candidate; type: string; tcpType: string | null } | null {
  const parts = text.trim().split(/\s+/);
  if (!parts[0]?.startsWith("candidate:") || parts.length < 8 || parts[6] !== "typ") return null;
  const protocol = parts[2]!.toLowerCase();
  const port = Number(parts[5]);
  if ((protocol !== "udp" && protocol !== "tcp") || !Number.isInteger(port) || port < 0 || port > 65535) return null;
  const tcpAt = parts.indexOf("tcptype", 8);
  return { parts, candidate: { protocol, address: parts[4]!, port }, type: parts[7]!, tcpType: tcpAt > 0 ? (parts[tcpAt + 1] ?? null) : null };
}

/**
 * One of LiveKit's candidates as the SDK is to see it: at a relay, as a host candidate, with
 * no related address. Null when there's no relay for it, or it's one a relay can't carry,
 * as a TCP candidate that would connect to the device.
 */
function relayedCandidate(text: string, relayFor: RelayFor): string | null {
  const parsed = parseCandidate(text);
  if (!parsed) return null;
  if (parsed.candidate.protocol === "tcp" && parsed.tcpType !== "passive") return null;
  if (parsed.candidate.port === 0) return null;
  const relay = relayFor(parsed.candidate);
  if (!relay) return null;
  const parts = [...parsed.parts];
  parts[4] = relay.address;
  parts[5] = String(relay.port);
  parts[7] = "host";
  const out = parts.slice(0, 8);
  for (let index = 8; index < parts.length; index += 2) {
    if (parts[index] === "raddr" || parts[index] === "rport") continue;
    out.push(parts[index]!, ...(parts[index + 1] !== undefined ? [parts[index + 1]!] : []));
  }
  return out.join(" ");
}

/** What says where media goes outside the candidates, written as saying nowhere. */
function nowhere(line: string): string {
  if (line.startsWith("c=IN IP6 ")) return "c=IN IP6 ::";
  if (line.startsWith("c=")) return "c=IN IP4 0.0.0.0";
  if (line.startsWith("a=rtcp:")) return line.includes(" IN IP6 ") ? "a=rtcp:9 IN IP6 ::" : "a=rtcp:9 IN IP4 0.0.0.0";
  // A port of 0 is a section that was stopped or turned down, which says nothing of where anyone is,
  // and has to stay so: made 9, it would stand again, and the next offer or answer wouldn't match.
  const media = /^(m=\S+ )(\d+)(\/\d+)?( .*)$/.exec(line);
  if (media && media[2] !== "0") return `${media[1]}9${media[3] ?? ""}${media[4]}`;
  return line;
}

/** A session description of LiveKit's, with its candidates at relays. */
export function relayedSdp(sdp: string, relayFor: RelayFor): string {
  const ending = sdp.includes("\r\n") ? "\r\n" : "\n";
  const lines = sdp.split(/\r?\n/);
  const out: string[] = [];
  for (const line of lines) {
    if (line.startsWith("a=candidate:")) {
      const relayed = relayedCandidate(line.slice(2), relayFor);
      if (relayed) out.push(`a=${relayed}`);
      continue;
    }
    if (line.startsWith("a=remote-candidates:")) continue;
    out.push(nowhere(line));
  }
  return out.join(ending);
}

/** A session description of the SDK's, with no candidate and no address of the device in it. */
export function bareSdp(sdp: string): string {
  const ending = sdp.includes("\r\n") ? "\r\n" : "\n";
  return sdp
    .split(/\r?\n/)
    .filter((line) => !line.startsWith("a=candidate:") && !line.startsWith("a=remote-candidates:"))
    .map(nowhere)
    .join(ending);
}

/** A `SessionDescription` (type 1, sdp 2) with its SDP changed. */
function rewriteDescription(bytes: Uint8Array, change: (sdp: string) => string): Uint8Array {
  return rewriteFields(bytes, (number, body) => (number === 2 ? utf8(change(fromUtf8(body))) : undefined));
}

/**
 * A candidate LiveKit trickles, the JSON of an `RTCIceCandidateInit`, written again from the
 * fields one has, each held to its type, with its candidate as `change` gives it, or null where
 * that gives none. An empty candidate, the end of them, stays empty.
 *
 * Nothing of the JSON goes on as LiveKit wrote it, whatever it holds: a key said twice is one
 * candidate to `JSON.parse`, which takes the last, and another to Swift's `JSONDecoder`, which
 * takes the first, so the SDK is only ever handed JSON written here, which reads one way.
 */
function rewriteCandidateInit(json: string, change: (candidate: string) => string | null): string | null {
  let init: unknown;
  try {
    init = JSON.parse(json);
  } catch {
    // Not the parser's own words, which may quote what it was given.
    throw new Malformed("a trickled candidate that isn't JSON");
  }
  if (typeof init !== "object" || init === null || Array.isArray(init)) throw new Malformed("a trickled candidate that isn't an object");
  const { candidate, sdpMid, sdpMLineIndex, usernameFragment } = init as Record<string, unknown>;
  const unsaid = (value: unknown): value is null | undefined => value === undefined || value === null;
  if (typeof candidate !== "string") throw new Malformed("a trickled candidate that isn't text");
  if (!unsaid(sdpMid) && typeof sdpMid !== "string") throw new Malformed("a trickled candidate whose section isn't text");
  if (!unsaid(sdpMLineIndex) && !(Number.isInteger(sdpMLineIndex) && (sdpMLineIndex as number) >= 0 && (sdpMLineIndex as number) <= 0xffff)) throw new Malformed("a trickled candidate whose section isn't a number one has");
  if (!unsaid(usernameFragment) && typeof usernameFragment !== "string") throw new Malformed("a trickled candidate whose fragment isn't text");
  const changed = candidate === "" ? "" : change(candidate);
  if (changed === null) return null;
  // A key that wasn't there is left out, as `JSON.stringify` does, and one that was null stays so.
  return JSON.stringify({ candidate: changed, sdpMid, sdpMLineIndex, usernameFragment });
}

/** A `SyncState`'s answer (1) and offer (5), with no candidate in either. */
function bareSyncState(bytes: Uint8Array): Uint8Array {
  return rewriteFields(bytes, (number, body) => (number === 1 || number === 5 ? rewriteDescription(body, bareSdp) : undefined));
}

// --- Each way ---

/** A message from LiveKit, as its SDK is to see it. */
export function fromLiveKit(message: Uint8Array, relayFor: RelayFor): Rewritten {
  try {
    const top = fields(message);
    const outcome = { dropped: "" };
    for (const field of top) {
      if (!(field.number in FROM_LIVEKIT)) return { dropped: `a message from LiveKit of a kind the relay doesn't know (${field.number})` };
    }
    const rewritten = rewriteFields(message, (number, body) => {
      switch (number) {
        // JoinResponse: no ICE servers (5), and no other address to try (7).
        case 1:
          return rewriteFields(body, (inner) => (inner === 5 || inner === 7 ? null : undefined));
        // ReconnectResponse: no ICE servers (1).
        case 19:
          return rewriteFields(body, (inner) => (inner === 1 ? null : undefined));
        // LeaveRequest: no regions to try (4).
        case 8:
          return rewriteFields(body, (inner) => (inner === 4 ? null : undefined));
        case 2:
        case 3:
          return rewriteDescription(body, (sdp) => relayedSdp(sdp, relayFor));
        // TrickleRequest: its candidate (1), as JSON, at a relay, or nothing at all.
        case 4:
          return rewriteFields(body, (inner, value) => {
            if (inner !== 1) return undefined;
            const init = rewriteCandidateInit(fromUtf8(value), (candidate) => relayedCandidate(candidate.replace(/^a=/, ""), relayFor));
            if (init === null) {
              outcome.dropped = "a candidate of LiveKit's with no relay";
              return null;
            }
            return utf8(init);
          });
        default:
          return undefined;
      }
    });
    return outcome.dropped ? { dropped: outcome.dropped } : { message: rewritten };
  } catch (error) {
    return { dropped: `a message from LiveKit the relay couldn't read: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** A message from the SDK, as LiveKit is to see it. */
export function toLiveKit(message: Uint8Array): Rewritten {
  try {
    const top = fields(message);
    for (const field of top) {
      if (!(field.number in TO_LIVEKIT)) return { dropped: `a message to LiveKit of a kind the relay doesn't know (${field.number})` };
      // The device's own candidates go nowhere.
      if (field.number === 3) return { dropped: "a candidate of this device's" };
    }
    return {
      message: rewriteFields(message, (number, body) => {
        if (number === 1 || number === 2) return rewriteDescription(body, bareSdp);
        if (number === 12) return bareSyncState(body);
        return undefined;
      }),
    };
  } catch (error) {
    // Only what can't be read throws here, as nothing of the host's is called.
    return { dropped: `a message to LiveKit the relay couldn't read: ${(error as Malformed).message}` };
  }
}

/** The most a join request is let grow to once inflated. */
const MOST_INFLATED = 1 << 20;

/**
 * The address the SDK joins by, with no candidate in the `JoinRequest` its `join_request`
 * carries: in its publisher's offer (6) or the state it resyncs with (10). It goes on
 * uncompressed. Throws on one it can't read, which isn't to be joined by.
 */
export function joinAddress(url: string): string {
  const query = url.indexOf("?");
  if (query < 0) return url;
  const hash = url.indexOf("#", query);
  const end = hash < 0 ? url.length : hash;
  const pairs = url.slice(query + 1, end).split("&");
  const changed = pairs.map((pair) => {
    const equals = pair.indexOf("=");
    const name = equals < 0 ? pair : pair.slice(0, equals);
    if (decodeURIComponent(name.replace(/\+/g, " ")) !== "join_request") return pair;
    const value = decodeURIComponent(pair.slice(equals + 1).replace(/\+/g, " "));
    const padded = value.endsWith("=");
    let compression = 0;
    let request: Uint8Array = new Uint8Array(0);
    for (const field of fields(fromBase64Url(value.replace(/=+$/, "")))) {
      if (field.number === 1 && field.wire === VARINT) compression = readVarint(field.raw, 1)[0];
      else if (field.number === 2 && field.body) request = field.body;
    }
    if (compression === 1) {
      const inflated = gunzip(request, MOST_INFLATED);
      if (!inflated) throw new Malformed("a join request that isn't one whole gzip member of at most a mebibyte");
      request = inflated;
    } else if (compression !== 0) throw new Malformed(`a join request compressed in a way the relay doesn't know (${compression})`);
    const bare = rewriteFields(request, (number, body) => {
      if (number === 6) return rewriteDescription(body, bareSdp);
      if (number === 10) return bareSyncState(body);
      return undefined;
    });
    // WrappedJoinRequest, with the compression left at none.
    let encoded = toBase64Url(lengthField(2, bare));
    if (padded) encoded += "=".repeat((4 - (encoded.length % 4)) % 4);
    return `${name}=${encodeURIComponent(encoded)}`;
  });
  return `${url.slice(0, query + 1)}${changed.join("&")}${url.slice(end)}`;
}
