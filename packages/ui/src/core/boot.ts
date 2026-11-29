// Connects the UI to the core worker a host has started.

import { allowLocalLinks } from "@zuna/core/links";
import { connectCore } from "@zuna/core/rpc";
import type { CoreEvent } from "@zuna/core";
import type { DeviceLock } from "@zuna/core/device-lock";
import { WrongDevicePasswordError, type BootResult } from "@/platform";
import { t } from "@/lib/i18n";

export interface DeviceInfo {
  /** The device key, or the lock a password of the device's own keeps it under, with that password. */
  key?: Uint8Array;
  lock?: DeviceLock;
  password?: string;
  deviceName: string;
  /** A development build's previews may reach this machine, for its test pages. */
  localLinks: boolean;
}

export function connectWorker(worker: Worker, device: DeviceInfo, onEvent: (event: CoreEvent) => void): Promise<BootResult> {
  return new Promise((resolve, reject) => {
    // The message box finds links here, and the core fetches them in the worker.
    allowLocalLinks(device.localLinks);
    worker.onerror = (event) => reject(new Error(event.message || t("startup.engineFailed")));
    const core = connectCore(
      {
        postMessage: (message) => worker.postMessage(message),
        set onmessage(handler: ((event: MessageEvent) => void) | null) {
          worker.onmessage = (event) => {
            const data = event.data as { kind: string; message?: string; code?: string };
            if (data.kind === "booted") {
              resolve({ core });
            } else if (data.kind === "boot_failed") {
              reject(data.code === "wrong_password" ? new WrongDevicePasswordError(t("onboarding.unlock.wrongPassword")) : new Error(data.message ?? t("startup.engineFailed")));
            } else if (data.kind === "device_reply") {
              // For `askWorker`, which listens for itself.
            } else {
              handler?.(event);
            }
          };
        },
        get onmessage() {
          return null;
        },
      },
      onEvent,
    );
    worker.postMessage({ kind: "boot", deviceKey: device.key, lock: device.lock, password: device.password, deviceName: device.deviceName, localLinks: device.localLinks });
  });
}

/** What the worker answers about the device's password: a new lock, or the key it holds. */
export interface DeviceReply {
  lock?: DeviceLock;
  key?: Uint8Array;
}

let nextAsk = 1;

/**
 * Asks the booted worker, which holds the device key, to lock it under a password, `current`
 * being the one the lock in `lock` has now, or, with no new password, for the key itself, which
 * turning the password off keeps as before. The worker makes the keys, as it has the WebAssembly.
 */
export function askWorker(worker: Worker, request: { lock?: DeviceLock; current?: string; password?: string }): Promise<DeviceReply> {
  const id = nextAsk++;
  return new Promise((resolve, reject) => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { kind: string; id?: number; lock?: DeviceLock; key?: Uint8Array; code?: string; message?: string };
      if (data.kind !== "device_reply" || data.id !== id) return;
      worker.removeEventListener("message", onMessage);
      if (data.code === "wrong_password") reject(new WrongDevicePasswordError(t("onboarding.unlock.wrongPassword")));
      else if (data.code) reject(new Error(t("onboarding.deviceLock.unreadable")));
      else resolve({ lock: data.lock, key: data.key });
    };
    worker.addEventListener("message", onMessage);
    worker.postMessage({ kind: "device", id, ...request });
  });
}
