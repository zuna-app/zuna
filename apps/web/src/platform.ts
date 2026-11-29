// The web app's side of the interface. Notifications are the browser's, and the
// tab's title counts what's unread.

import { askWorker, connectWorker, DeviceLockedError, type DeviceLock, type Platform } from "@zuna/ui";
import type { HostConfig } from "./config";
import { deviceName, eraseDevice, readDevice, removeUnreadableDatabase, storeKey, storeLock } from "./device";
import { askToNotify, clearNotifications, notificationPermission, notify, onNotificationPermission, onOpenConversation } from "./notifications";
import { t } from "@/lib/i18n";

const UPDATE_CHECK_MS = 30 * 60_000;
const UPDATE_CHECK_ON_FOCUS_MS = 60_000;

let worker: Worker | null = null;

/** Stops the core, which lets go of the database for another tab. */
export function stopCore(): void {
  worker?.terminate();
  worker = null;
}

/** An invite link given as https://web.example/#join=<link>. The link is in the fragment, so no server sees its key. */
function takeJoinLink(): string | null {
  const params = new URLSearchParams(location.hash.slice(1));
  const link = params.get("join");
  if (!link) return null;
  history.replaceState(null, "", location.pathname + location.search);
  return link;
}

export function webPlatform(config: HostConfig): Platform {
  const start = () =>
    new Worker(new URL("./worker.ts", import.meta.url), {
      type: "module",
      name: config.previews ? "zuna-core" : "zuna-core-no-previews",
    });
  // The worker starts with the app, so that its script and WebAssembly load while the
  // interface first draws and the device key is read, rather than after. It opens no
  // files until it's booted, so an unreadable database can still be removed first.
  const early = start();
  worker = early;
  let used = false;
  // One that failed to load before anything listened is started again, rather than waited on for good.
  let failed = false;
  early.addEventListener("error", () => (failed = true));
  // The lock a password of the device's own keeps the key under, while there is one.
  let lock: DeviceLock | null = null;
  const booted = () => {
    if (!worker) throw new Error(t("common.coreStopped"));
    return worker;
  };
  return {
    async bootCore(onEvent, password) {
      const stored = await readDevice();
      lock = "lock" in stored ? stored.lock : null;
      if (lock && password === undefined) throw new DeviceLockedError();
      if ("key" in stored && stored.created) await removeUnreadableDatabase();
      // Booted before, stopped or failed, as by a wrong password, it starts again.
      if (worker !== early || used || failed) {
        worker?.terminate();
        worker = start();
      }
      used = true;
      const device = "key" in stored ? { key: stored.key } : { lock: stored.lock, password };
      const booted = await connectWorker(worker, { ...device, deviceName: deviceName(), localLinks: config.localLinks }, onEvent);
      // Asks the browser not to clear Zuna's data when the disk fills up. If it does
      // anyway, signing in again brings the history back from the vault.
      void navigator.storage.persist?.().catch(() => false);
      return booted;
    },
    deviceLocked: () => lock !== null,
    async setDevicePassword(current, password) {
      const reply = await askWorker(booted(), current === null ? { password } : { lock: lock ?? undefined, current, password });
      await storeLock(reply.lock!);
      lock = reply.lock!;
    },
    async removeDevicePassword(current) {
      const reply = await askWorker(booted(), { lock: lock ?? undefined, current });
      await storeKey(reply.key!);
      lock = null;
    },
    async eraseDevice() {
      stopCore();
      await eraseDevice();
      location.reload();
    },
    openExternal: (url) => void window.open(url, "_blank", "noopener,noreferrer"),
    setUnreadCount(count) {
      document.title = count > 0 ? `(${count}) Zuna` : "Zuna";
    },
    notify,
    clearNotifications,
    onOpenConversation,
    notificationPermission,
    onNotificationPermission,
    askToNotify,
    takeDeepLink: takeJoinLink,
    onDeepLink(listener) {
      const onHashChange = () => {
        const link = takeJoinLink();
        if (link) listener(link);
      };
      window.addEventListener("hashchange", onHashChange);
      return () => window.removeEventListener("hashchange", onHashChange);
    },
    // Read each time Security shows it, in the language shown then.
    get keyWarning() {
      return t("settings.security.browserKeyWarning");
    },
    get lockedKeyNote() {
      return t("settings.security.browserKeyLocked");
    },
    defaultServer: config.server ?? undefined,
    onUpdate(listener) {
      let first: string | null = null;
      let lastCheck = 0;
      const check = async () => {
        lastCheck = Date.now();
        try {
          const response = await fetch("/version.json", { cache: "no-store" });
          const { build } = (await response.json()) as { build: string };
          if (first === null) first = build;
          else if (build !== first) {
            stop();
            listener();
          }
        } catch {
          // Offline, or served without zuna-web. The next check tries again.
        }
      };
      const onFocus = () => {
        if (Date.now() - lastCheck > UPDATE_CHECK_ON_FOCUS_MS) void check();
      };
      const timer = setInterval(() => void check(), UPDATE_CHECK_MS);
      window.addEventListener("focus", onFocus);
      const stop = () => {
        clearInterval(timer);
        window.removeEventListener("focus", onFocus);
      };
      void check();
      return stop;
    },
  };
}
