// This browser's device key. Browsers have no keychain a page can use, so it sits
// in IndexedDB, and the Security screen says what that means. With a password of the
// device's own turned on, only the lock it's sealed under is there instead
// (@zuna/core/device-lock), never both, and the key itself is kept nowhere but the
// worker's memory: never in sessionStorage, which a browser writes to disk when it
// restores a session.

import { isDeviceLock, type DeviceLock } from "@zuna/ui";
import { t } from "@/lib/i18n";

const DATABASE = "zuna";
const STORE = "device";
const KEY = "key";
const LOCK = "lock";
/** Where packages/ui/src/core/sqlite.ts keeps the database, in the origin-private file system. */
const DATABASE_FOLDER = ".zuna-db";

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error(t("startup.storageUnavailable")));
  });
}

/** Runs `work` in one transaction of the device's store, and gives what it set once that's written. */
async function inStore<T>(work: (store: IDBObjectStore, done: (value: T) => void) => void): Promise<T> {
  const db = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, "readwrite");
      let result: T;
      work(transaction.objectStore(STORE), (value) => (result = value));
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error ?? new Error(t("startup.storageUnavailable")));
      transaction.onabort = () => reject(transaction.error ?? new Error(t("startup.storageUnavailable")));
    });
  } finally {
    db.close();
  }
}

export type StoredDevice = { key: Uint8Array; created: boolean } | { lock: DeviceLock };

/**
 * The 32-byte key, made the first time and kept from then on, and whether it was just
 * made; or the lock it's kept under, which only the password opens: a key is never made
 * while a lock is there.
 */
export async function readDevice(): Promise<StoredDevice> {
  // Reading and creating it in one transaction, so there's only ever one.
  const stored = await inStore<StoredDevice | { lock: unknown }>((store, done) => {
    const lock = store.get(LOCK);
    lock.onsuccess = () => {
      if (lock.result !== undefined) return done({ lock: lock.result as unknown });
      const read = store.get(KEY);
      read.onsuccess = () => {
        const stored = read.result as unknown;
        if (stored instanceof Uint8Array && stored.length === 32) {
          done({ key: stored, created: false });
        } else {
          const key = crypto.getRandomValues(new Uint8Array(32));
          store.put(key, KEY);
          done({ key, created: true });
        }
      };
    };
  });
  // A lock that asks for less than the app's, or isn't one, is never taken for no lock.
  if ("lock" in stored && !isDeviceLock(stored.lock)) throw new Error(t("onboarding.deviceLock.unreadable"));
  return stored as StoredDevice;
}

/** Keeps the key only under this lock: the lock is written and the key removed in one transaction. */
export function storeLock(lock: DeviceLock): Promise<void> {
  return inStore<void>((store) => {
    store.put(lock, LOCK);
    store.delete(KEY);
  });
}

/** Keeps the key as it was before a password was turned on, and the lock goes, in one transaction. */
export function storeKey(key: Uint8Array): Promise<void> {
  return inStore<void>((store) => {
    store.put(key, KEY);
    store.delete(LOCK);
  });
}

/** For a forgotten password: the lock, the key and the database go, and the next start is a new device's. */
export async function eraseDevice(): Promise<void> {
  await inStore<void>((store) => {
    store.delete(LOCK);
    store.delete(KEY);
  });
  await removeUnreadableDatabase();
}

/**
 * Removes a database a new key can't read, as when only some of the site's data
 * was cleared. Without this the app couldn't start at all. Signing in again
 * brings the history back from the vault.
 */
export async function removeUnreadableDatabase(): Promise<void> {
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(DATABASE_FOLDER, { recursive: true });
  } catch {
    // Usually there's nothing there.
  }
}

/** What Devices calls this browser, such as "Firefox on macOS". */
export function deviceName(): string {
  const agent = navigator.userAgent;
  const browser = /Edg\//.test(agent)
    ? "Edge"
    : /Firefox\//.test(agent)
      ? "Firefox"
      : /Chrome\//.test(agent)
        ? "Chrome"
        : /Safari\//.test(agent)
          ? "Safari"
          : "Browser";
  // An iPhone says it's "like Mac OS X", and Android says it's Linux.
  const system = /iPhone|iPad/.test(agent)
    ? "iOS"
    : /Mac OS X|Macintosh/.test(agent)
      ? "macOS"
      : /Windows/.test(agent)
        ? "Windows"
        : /Android/.test(agent)
          ? "Android"
          : /Linux|X11/.test(agent)
            ? "Linux"
            : null;
  return system ? `${browser} on ${system}` : browser;
}
