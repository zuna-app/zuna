// What the web app gives the interface: everything outside the page itself goes through here.

import type { CoreEvent } from "@zuna/core";
import type { CoreConnection } from "@zuna/core/rpc";

export interface BootResult {
  core: CoreConnection;
}

/** Which chat a notification is about. */
export interface NotificationRoute {
  serverId: string;
  key: string;
}

export interface NotifyPayload {
  title: string;
  body: string;
  route: NotificationRoute;
  messageId: string;
}

export interface NotificationsToClear {
  serverId?: string;
  /** Chats that were read. */
  keys?: string[];
  messageId?: string;
}

/** A password of the device's own keeps its key, and none was given (`Platform.bootCore`). */
export class DeviceLockedError extends Error {}

/** The password given doesn't open the device's lock. */
export class WrongDevicePasswordError extends Error {}

export interface Platform {
  /**
   * Starts the core in its worker. While a password of the device's own keeps its key, it takes
   * that password, and throws `DeviceLockedError` without one or `WrongDevicePasswordError` for a wrong one.
   */
  bootCore(onEvent: (event: CoreEvent) => void, password?: string): Promise<BootResult>;
  /** Whether a password of the device's own keeps its key, as last read or set. */
  deviceLocked(): boolean;
  /** Turns that password on, or changes it, with the one it has now (`current`). */
  setDevicePassword(current: string | null, password: string): Promise<void>;
  /** Turns it off, with the one it has: the key is kept as before. */
  removeDevicePassword(current: string): Promise<void>;
  /** For a forgotten one: everything of the device's goes, and the app starts again as a new device. */
  eraseDevice(): Promise<void>;
  openExternal(url: string): void;
  /** Unread messages in chats that aren't muted, on every server. */
  setUnreadCount(count: number): void;
  /** The browser's notifications. */
  notify(payload: NotifyPayload): void;
  clearNotifications(which: NotificationsToClear): void;
  /** Whether the browser lets Zuna notify, which it asks the person first. */
  notificationPermission(): "granted" | "denied" | "unknown";
  /** Follows that as the person changes it in the browser's settings. */
  onNotificationPermission(listener: (permission: "granted" | "denied" | "unknown") => void): () => void;
  /** Asks to be let notify. A browser only asks right after a click or a key press. */
  askToNotify(): Promise<void>;
  /** An invite link the app was opened with, once. */
  takeDeepLink(): string | null;
  onDeepLink(listener: (link: string) => void): () => void;
  /** A click on a notification. */
  onOpenConversation(listener: (route: NotificationRoute) => void): () => void;
  /** Shown in Security, since a browser can't lock the device key to the person's login. */
  keyWarning: string;
  /** Shown there instead while a password of the device's own keeps the key. */
  lockedKeyNote: string;
  /** A server address to start the sign-in form with. */
  defaultServer?: string;
  /** A newer version of the app is ready, and reloading picks it up. */
  onUpdate(listener: () => void): () => void;
}

/** Set once by the host, before the interface renders. */
export let platform: Platform;

export function setPlatform(value: Platform): void {
  platform = value;
}
