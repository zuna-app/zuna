// A password of a device's own, which the web app keeps its device key under while it's on
// (apps/web/src/device.ts), as the native app does (apps/desktop/src/host/device_lock.rs): the
// same lock, held to the same vector (crypto/src/testdata/device-password.json). It's no
// account's password, and ZunaClient is given nothing of it: only the key it opens.

import * as wasm from "@zuna/crypto";
import { utf8 } from "./encoding";
import { t } from "./i18n";

export interface DeviceLock {
  version: 1;
  salt: Uint8Array;
  /** Argon2id's memory, in KiB. */
  memory: number;
  iterations: number;
  /** The device key under XChaCha20-Poly1305: its nonce, then the ciphertext and tag. */
  sealed: Uint8Array;
}

/** HKDF's info for the key the device key is sealed with, and the seal's authenticated data. */
const CONTEXT = utf8("zuna/local/device-password/v1");
/** An account's password's cost (`DEFAULT_KDF`): 64 MiB and 3 passes, in one lane. */
const MEMORY = 64 << 10;
const ITERATIONS = 3;
/** What a lock may ask for: a changed one can't weaken the next password, nor run the tab out of memory. */
const MIN_MEMORY = 32 << 10;
const MAX_MEMORY = 1 << 20;
const MIN_ITERATIONS = 2;
const MAX_ITERATIONS = 16;
const SALT_BYTES = 16;

/** The password doesn't open the lock. */
export class WrongDevicePassword extends Error {}

/** The key a password seals the device key with: `HKDF-SHA-256(Argon2id(NFKC(password), salt), "", CONTEXT)`. */
export function deviceLockKey(password: string, salt: Uint8Array, memory: number, iterations: number): Uint8Array {
  const master = wasm.argon2id(utf8(password.normalize("NFKC")), salt, memory, iterations, 1, 32);
  return wasm.hkdfSha256(master, new Uint8Array(0), CONTEXT, 32);
}

/** A new lock for the device key, with a salt of its own: changing the password is a new lock for the same key. */
export function makeDeviceLock(password: string, deviceKey: Uint8Array): DeviceLock {
  const salt = wasm.randomBytes(SALT_BYTES);
  const sealed = wasm.aeadSeal(deviceLockKey(password, salt, MEMORY, ITERATIONS), deviceKey, CONTEXT);
  return { version: 1, salt, memory: MEMORY, iterations: ITERATIONS, sealed };
}

/** Whether something read back from storage is a lock this code would open. */
export function isDeviceLock(value: unknown): value is DeviceLock {
  const lock = value as Partial<DeviceLock> | null;
  return (
    !!lock &&
    lock.version === 1 &&
    lock.salt instanceof Uint8Array &&
    lock.salt.length === SALT_BYTES &&
    lock.sealed instanceof Uint8Array &&
    Number.isInteger(lock.memory) &&
    lock.memory! >= MIN_MEMORY &&
    lock.memory! <= MAX_MEMORY &&
    Number.isInteger(lock.iterations) &&
    lock.iterations! >= MIN_ITERATIONS &&
    lock.iterations! <= MAX_ITERATIONS
  );
}

/** The device key, if the password opens the lock: a `WrongDevicePassword` if it doesn't. */
export function openDeviceLock(lock: DeviceLock, password: string): Uint8Array {
  if (!isDeviceLock(lock)) throw new Error(t("onboarding.deviceLock.unreadable"));
  try {
    return wasm.aeadOpen(deviceLockKey(password, lock.salt, lock.memory, lock.iterations), lock.sealed, CONTEXT);
  } catch {
    throw new WrongDevicePassword();
  }
}
