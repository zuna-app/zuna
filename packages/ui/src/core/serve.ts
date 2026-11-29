// The client core's home: a dedicated worker that owns all keys and the database.
// The web app's worker calls this, saying how it fetches pages for link previews.

import { ZunaClient, type CoreEvent, type WebAdapter } from "@zuna/core";
import { allowLocalLinks } from "@zuna/core/links";
import { serveCore } from "@zuna/core/rpc";
import { makeDeviceLock, openDeviceLock, WrongDevicePassword, type DeviceLock } from "@zuna/core/device-lock";
import { initCrypto } from "@zuna/crypto";
import wasmUrl from "@zuna/crypto/wasm?url";
import { loadSqlite, openSqliteProvider } from "./sqlite";

interface BootMessage {
  kind: "boot";
  /** The device key, or the lock a password of the device's own keeps it under, and that password. */
  deviceKey?: Uint8Array;
  lock?: DeviceLock;
  password?: string;
  deviceName: string;
  /** A development build's previews may reach this machine, for its test pages. */
  localLinks: boolean;
}

interface DeviceRequest {
  kind: "device";
  id: number;
  lock?: DeviceLock;
  current?: string;
  password?: string;
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

// Pictures for link previews are shrunk here, whoever fetched them.
async function shrinkImage(body: Uint8Array, maxSize: number): ReturnType<WebAdapter["shrinkImage"]> {
  try {
    const bitmap = await createImageBitmap(new Blob([body as BlobPart]));
    const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d")!;
    // JPEG has no transparency; logos are usually drawn for a light page.
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const jpeg = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.8 });
    return { data: `data:image/jpeg;base64,${base64(new Uint8Array(await jpeg.arrayBuffer()))}`, width, height };
  } catch {
    return null;
  }
}

/** Serves the core over this worker's messages. Without `fetchPage` there are no link previews. */
export function serveCoreWorker(fetchPage?: WebAdapter["fetch"]): void {
  let resolveClient: (client: ZunaClient) => void;
  const clientReady = new Promise<ZunaClient>((resolve) => {
    resolveClient = resolve;
  });
  const web: WebAdapter | undefined = fetchPage && { fetch: fetchPage, shrinkImage };
  // Both WebAssembly modules load as the worker starts, side by side, while the page
  // is still reading its device key, rather than one after the other once it has.
  // Neither touches the database's files, which another tab may still be letting go of.
  const crypto = initCrypto({ module_or_path: wasmUrl });
  const sqlite = loadSqlite();
  // Whatever goes wrong is said when booting, which waits on them.
  crypto.catch(() => undefined);
  sqlite.catch(() => undefined);

  const port = self as unknown as { postMessage(message: unknown): void; onmessage: ((event: MessageEvent) => void) | null };
  // The device key, once booted: kept here alone, never handed back but to turn its password off.
  let deviceKey: Uint8Array | null = null;
  /** Locks the key under a new password, `current` being the one the lock has now, or hands it back to keep as before. */
  const device = async (request: DeviceRequest) => {
    try {
      await crypto;
      if (!deviceKey) throw new Error();
      if (request.current !== undefined) {
        const opened = openDeviceLock(request.lock!, request.current);
        if (!equal(opened, deviceKey)) throw new Error();
      }
      if (request.password !== undefined) port.postMessage({ kind: "device_reply", id: request.id, lock: makeDeviceLock(request.password, deviceKey) });
      else port.postMessage({ kind: "device_reply", id: request.id, key: deviceKey });
    } catch (error) {
      if (error instanceof WrongDevicePassword) port.postMessage({ kind: "device_reply", id: request.id, code: "wrong_password" });
      // Words are the page's, which has the language chosen.
      else port.postMessage({ kind: "device_reply", id: request.id, code: "unreadable" });
    }
  };
  const emit: (event: CoreEvent) => void = serveCore(port, () => clientReady);
  const serve = port.onmessage!;
  port.onmessage = async (event: MessageEvent) => {
    const data = event.data as BootMessage | { kind: string };
    if (data.kind === "device") {
      void device(data as DeviceRequest);
      return;
    }
    if (data.kind !== "boot") {
      void serve.call(port as never, event);
      return;
    }
    const boot = data as BootMessage;
    allowLocalLinks(boot.localLinks);
    try {
      await crypto;
      let key = boot.deviceKey;
      if (boot.lock) {
        try {
          // Argon2id at an account's password's cost, here, off the page's thread.
          key = openDeviceLock(boot.lock, boot.password ?? "");
        } catch (error) {
          if (!(error instanceof WrongDevicePassword)) throw error;
          port.postMessage({ kind: "boot_failed", code: "wrong_password" });
          return;
        }
      }
      if (!key) throw new Error("There's no device key.");
      deviceKey = key;
      const db = await openSqliteProvider(sqlite);
      const client = new ZunaClient({
        channels: true,
        calls: true,
        bots: true,
        db,
        deviceKey: key,
        deviceName: boot.deviceName,
        onEvent: (coreEvent) => emit(coreEvent),
        web,
      });
      await client.open();
      resolveClient!(client);
      port.postMessage({ kind: "booted" });
    } catch (error) {
      console.error("[zuna] the client core failed to start", error);
      port.postMessage({ kind: "boot_failed", message: (error as Error).message });
    }
  };
}
