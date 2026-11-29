// A link is taken only in the one form an app writes it (docs/ACCOUNT_KEY_ROTATION.md, "The
// link's one form"), by every app and by the server: one that two readers could read as two
// links, such as one with slots_hash and Slots_Hash, would have the server check one and the
// account's devices follow the other.

import * as wasm from "@zuna/crypto";
import { describe, expect, it } from "vitest";
import { decode } from "../src/api";
import { newDeviceKey, newLastingKey, sealVaultCore, type VaultCore } from "../src/crypto";
import { concat, fromUtf8, toBase64, utf8 } from "../src/encoding";
import { buildLink, createSlot, hash, keyCommitment, parseLinkPayload, rootHash, sealBundle, sealToSlot, slotsHash, verifyLink, type LinkFields } from "../src/generations";
import { loadCrypto } from "./helpers";
import { apiOf, atGeneration, person, secondDevice, sessionOf, startServer } from "./rotation-setup";

startServer();
// The cases below are made as the file is read, before the server starts.
loadCrypto();

// Written without a backslash in this file: "v" for "v", and so on.
const backslash = String.fromCharCode(92);
const escaped = (char: string) => backslash + "u" + char.charCodeAt(0).toString(16).padStart(4, "0");

/** Signs a payload as a link, whatever form it's in. */
function signedAs(payload: Uint8Array, prev: Uint8Array, next: Uint8Array, device: Uint8Array) {
  const input = concat(utf8("zuna/identity-link/v1"), payload);
  return { payload, byPrev: wasm.sign(prev, input), byNew: wasm.sign(next, input), byDevice: wasm.sign(device, input) };
}

describe("reading a link", () => {
  const previous = newLastingKey();
  const next = newLastingKey();
  const phone = newDeviceKey();
  const laptop = newDeviceKey();
  const [low, high] = ["1".repeat(32), "f".repeat(32)];
  const fields: LinkFields = {
    user: "a".repeat(32),
    gen: 1,
    prev: rootHash("a".repeat(32), previous.publicKey),
    identity: next.publicKey,
    hpke: wasm.hpkeKeygen().publicKey as Uint8Array,
    keyCommit: new Uint8Array(32).fill(6),
    slotsHash: slotsHash({}),
    devices: [
      { id: high, key: laptop.publicKey },
      { id: low, key: phone.publicKey },
    ],
    removed: [],
    signer: low,
  };
  const honest = fromUtf8(buildLink(fields, previous.secretKey, next.secretKey, phone.secretKey).payload);
  const expected = { user: fields.user, gen: 1, prev: fields.prev, prevIdentity: previous.publicKey };
  const changed = (old: string, made: string) => {
    expect(honest).toContain(old);
    return honest.replace(old, made);
  };
  const added = (extra: string) => `${honest.slice(0, -1)},${extra}}`;
  const valueOf = (key: string) => {
    const raw = JSON.parse(honest)[key];
    return JSON.stringify(raw);
  };
  const device = (id: string, key: Uint8Array) => `{"id":"${id}","key":"${toBase64(key)}"}`;
  const first = device(low, phone.publicKey);
  const previousText = toBase64(fields.prev);

  const keys = ["v", "user", "gen", "prev", "identity", "hpke", "key_commit", "slots_hash", "devices", "removed", "signer"];
  const cases: [string, string][] = [];
  for (const key of keys) {
    const value = valueOf(key);
    cases.push(
      [`${key} twice`, added(`"${key}":${value}`)],
      [`${key} again in other letters`, added(`"${key[0]!.toUpperCase()}${key.slice(1)}":${value}`)],
      [`${key} in other letters alone`, changed(`"${key}":`, `"${key.toUpperCase()}":`)],
      [`${key} as null`, changed(`"${key}":${value}`, `"${key}":null`)],
    );
  }
  cases.push(
    ["slots_hash again in other letters, naming other slots", added(`"Slots_Hash":"${toBase64(new Uint8Array(32).fill(9))}"`)],
    ["a key nobody knows, last", added(`"note":"hello"`)],
    ["a key nobody knows, first", changed(`{"v":1`, `{"note":"hello","v":1`)],
    ["a key written with an escape", changed(`"v":1`, `"${escaped("v")}":1`)],
    ["slots_hash written with an escape", changed(`"slots_hash":`, `"slots${escaped("_")}hash":`)],
    ["a value written with an escape", changed(`"signer":"${low}`, `"signer":"${escaped(low[0]!)}${low.slice(1)}`)],
    ["base64 written with an escape", changed(`"prev":"${previousText.slice(0, 4)}`, `"prev":"${previousText.slice(0, 3)}${escaped(previousText[3]!)}`)],
    ["base64 without its padding", changed(`"prev":"${previousText}`, `"prev":"${previousText.replace(/=+$/, "")}`)],
    ["base64 with a space in it", changed(`"prev":"${previousText.slice(0, 4)}`, `"prev":"${previousText.slice(0, 4)} `)],
    ["keys in another order", changed(`"user":"${fields.user}","gen":1`, `"gen":1,"user":"${fields.user}"`)],
    ["devices out of order", changed(`${first},${device(high, laptop.publicKey)}`, `${device(high, laptop.publicKey)},${first}`)],
    ["a device named twice", changed(`${first},`, `${first},${first},`)],
    ["a device's keys in another order", changed(first, `{"key":"${toBase64(phone.publicKey)}","id":"${low}"}`)],
    ["a device with a key nobody knows", changed(first, `${first.slice(0, -1)},"name":"phone"}`)],
    ["a device's id again in other letters", changed(first, `${first.slice(0, -1)},"ID":"${high}"}`)],
    ["a device's key again in other letters", changed(first, `${first.slice(0, -1)},"Key":"${toBase64(laptop.publicKey)}"}`)],
    ["a space after the brace", changed(`{"v"`, `{ "v"`)],
    ["a space after a colon", changed(`"v":1`, `"v": 1`)],
    ["a space before it", ` ${honest}`],
    ["a line break after it", `${honest}${String.fromCharCode(10)}`],
    ["a byte-order mark before it", `${String.fromCharCode(0xfeff)}${honest}`],
    ["v written as 1.0", changed(`"v":1`, `"v":1.0`)],
    ["gen written as 1e0", changed(`"gen":1`, `"gen":1e0`)],
    ["gen written as 10e-1", changed(`"gen":1`, `"gen":10e-1`)],
    ["a removed device written with an escape", changed(`"removed":[]`, `"removed":["${escaped("é")}"]`)],
  );

  it("takes the form an app writes", () => {
    const link = buildLink(fields, previous.secretKey, next.secretKey, phone.secretKey);
    expect(parseLinkPayload(link.payload)).not.toBeNull();
    expect(verifyLink(link, expected)).not.toBeNull();
  });

  it.each(cases)("refuses %s", (_, payload) => {
    expect(payload).not.toBe(honest);
    const bytes = utf8(payload);
    expect(parseLinkPayload(bytes)).toBeNull();
    expect(verifyLink(signedAs(bytes, previous.secretKey, next.secretKey, phone.secretKey), expected)).toBeNull();
  });
});

describe("a link in another form than an app writes", () => {
  it("is refused when a device of the account sends one, and the account goes on rotating and removes it", async () => {
    const dave = await person("dave");
    const phone = await secondDevice(dave, "dave-phone");
    const account = sessionOf(phone).account as {
      userId: string;
      username: string;
      deviceId: string;
      deviceSecret: Uint8Array;
      accountKey: Uint8Array;
      core: VaultCore;
    };
    const { userId: user, username, deviceId: phoneId, deviceSecret, accountKey, core } = account;
    const before = toBase64(slotsHash(sessionOf(dave).account.core.slots));

    // What every app would read of it: slots of the phone's own, which it would go on
    // getting every new account key through once it's removed.
    const password = createSlot("password", wasm.randomBytes(32), core.rootPublic).slot;
    const recovery = createSlot("recovery", wasm.randomBytes(32), core.rootPublic).slot;
    const mine = { password: { seal: password.seal, sign: password.sign }, recovery: { seal: recovery.seal, sign: recovery.sign } };
    const identity = newLastingKey();
    const hpke = wasm.hpkeKeygen() as { publicKey: Uint8Array; secretKey: Uint8Array };
    const nextKey = wasm.randomBytes(32);
    const me = await apiOf(dave).user(user);
    const devices = me.devices.filter((item) => item.revoked_at == null).map((item) => ({ id: item.id, key: decode(item.signature_key) }));
    const fields: LinkFields = {
      user,
      gen: 1,
      prev: rootHash(user, core.rootPublic),
      identity: identity.publicKey,
      hpke: hpke.publicKey,
      keyCommit: keyCommitment(nextKey, user, 1),
      slotsHash: slotsHash(mine),
      devices,
      removed: [],
      signer: phoneId,
    };
    // And, in other letters, what the server keeps: the account's own slots.
    const text = fromUtf8(buildLink(fields, core.identitySecret, identity.secretKey, deviceSecret).payload);
    const payload = utf8(`${text.slice(0, -1)},"Slots_Hash":"${before}"}`);
    const link = signedAs(payload, core.identitySecret, identity.secretKey, deviceSecret);
    expect(verifyLink(link, { user, gen: 1, prev: fields.prev, prevIdentity: core.identityPublic })).toBeNull();

    const linkHash = hash(payload);
    const next: VaultCore = {
      ...core,
      identityPublic: identity.publicKey,
      identitySecret: identity.secretKey,
      hpkePublic: hpke.publicKey,
      hpkeSecret: hpke.secretKey,
      generation: 1,
      olderKeys: { ...core.olderKeys, 0: accountKey },
      olderHpkeSecrets: [...core.olderHpkeSecrets, core.hpkeSecret],
      slots: mine,
    };
    const request = {
      expected_generation: 0,
      link: { generation: 1, payload, by_prev: link.byPrev, by_new: link.byNew, by_device: link.byDevice },
      vault_core: sealVaultCore(nextKey, next, user),
      // Both slots kept, as a rotation that needs no secret sends them.
      slots: (["password", "recovery"] as const).map((kind) => ({ kind, sealed_key: sealToSlot(mine[kind].seal, kind, username, 1, linkHash, nextKey) })),
      bundles: me.devices
        .filter((item) => item.revoked_at == null && item.seal_key)
        .map((item) => ({ device_id: item.id, data: sealBundle(decode(item.seal_key!), user, item.id, 1, linkHash, nextKey) })),
    };
    await expect(apiOf(phone).rotate(request)).rejects.toMatchObject({ status: 400, code: "bad_request" });
    expect((await apiOf(dave).account()).generation).toBe(0);

    // The account's own devices go on as before: new keys, a new password, a new recovery key,
    // and the phone removed, each naming the account's own slots.
    await dave.session.rotate();
    await dave.session.changePassword("correct horse battery", "a much better password");
    await dave.session.regenerateRecoveryKey("a much better password");
    await dave.session.revokeDevice(phoneId);
    await atGeneration(dave, 4);
    const head = sessionOf(dave).headOf(user);
    expect(head.devices.map((item: { id: string }) => item.id)).toEqual([dave.session.getSelf().deviceId]);
  });
});
