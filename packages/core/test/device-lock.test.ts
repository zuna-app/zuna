// The web app's lock for a password of the device's own (src/device-lock.ts), held to the vector
// the native app's is held to (crypto/src/testdata/device-password.json). No server takes part.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { deviceLockKey, isDeviceLock, makeDeviceLock, openDeviceLock, WrongDevicePassword, type DeviceLock } from "../src/device-lock";
import { fromBase64, fromHex } from "../src/encoding";
import { loadCrypto } from "./helpers";

beforeAll(loadCrypto);

const vector = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "..", "crypto", "src", "testdata", "device-password.json"), "utf8"));

describe("a device's own password", () => {
  it("opens the vector the native app wrote", () => {
    const salt = fromHex(vector.salt);
    expect(deviceLockKey(vector.password, salt, vector.memory, vector.iterations)).toEqual(fromHex(vector.sealingKey));
    const lock: DeviceLock = { version: 1, salt: fromBase64(vector.lock.salt), memory: vector.lock.memory, iterations: vector.lock.iterations, sealed: fromBase64(vector.lock.sealed) };
    expect(lock.salt).toEqual(salt);
    expect(lock.sealed).toEqual(fromHex(vector.sealed));
    expect(openDeviceLock(lock, vector.password)).toEqual(fromHex(vector.deviceKey));
    expect(openDeviceLock(lock, vector.normalized), "the same password in another form").toEqual(fromHex(vector.deviceKey));
    expect(() => openDeviceLock(lock, "Cafe file 1")).toThrow(WrongDevicePassword);
  });

  it("makes a lock of its own each time, at an account's password's cost", () => {
    const key = new Uint8Array(32).fill(7);
    const first = makeDeviceLock("a password", key);
    const second = makeDeviceLock("a password", key);
    expect([first.memory, first.iterations]).toEqual([64 << 10, 3]);
    expect(first.salt).not.toEqual(second.salt);
    expect(openDeviceLock(second, "a password")).toEqual(key);
  });

  it("refuses a lock that asks for less, or more than the core takes", () => {
    const lock = makeDeviceLock("a password", new Uint8Array(32));
    for (const changed of [{ memory: 16 << 10 }, { iterations: 1 }, { memory: 2 << 20 }, { iterations: 17 }, { version: 2 }, { salt: new Uint8Array(8) }]) {
      const weakened = { ...lock, ...changed } as DeviceLock;
      expect(isDeviceLock(weakened), JSON.stringify(Object.keys(changed))).toBe(false);
      expect(() => openDeviceLock(weakened, "a password")).toThrow(/couldn't be read/);
    }
  });
});
