import { t } from "./i18n";
// Calls from an interface into the client core, which runs apart from it, in a
// Worker on the web and on a thread of its own in the desktop and iOS apps, so
// that cryptography and the database can never block scrolling or animation.

import type { ZunaClient } from "./client";
import type { ServerSession } from "./session";
import type { TelegramSession } from "./telegram/session";
import type { ArchiveSession } from "./archive/session";
import { ARCHIVE_PREFIX, TELEGRAM_ID, type CoreEvent } from "./types";

type Remote<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never;
};

export type RemoteClient = Remote<ZunaClient>;
export type RemoteSession = Remote<ServerSession>;

export interface CoreConnection {
  client: RemoteClient;
  session(serverId: string): RemoteSession;
}

interface CallMessage {
  kind: "call";
  id: number;
  serverId: string | null;
  method: string;
  args: unknown[];
}

interface ReplyMessage {
  kind: "reply";
  id: number;
  ok: boolean;
  value?: unknown;
  error?: { name: string; message: string; code?: string; status?: number };
}

interface EventMessage {
  kind: "event";
  event: CoreEvent;
}

export interface RpcPort {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
}

/** Each public method of `T` by name: what TypeScript lets the interface call. */
type MethodName<T> = { [K in keyof T]: T[K] extends (...args: never[]) => unknown ? K : never }[keyof T] & string;

// What the interface may call. A list, rather than whatever name arrives, keeps the
// core's private methods, such as those that save keys, out of reach of a page
// someone has taken over. TypeScript checks that each is exactly the public methods.
const CLIENT_METHODS: Record<MethodName<ZunaClient>, true> = {
  deleteAccount: true, findLink: true, forwardMessages: true, leaveServer: true, linkPreview: true, listServers: true, login: true, nudge: true, open: true,
  previewInvite: true, recover: true, register: true, registerBot: true, reload: true, reorderServers: true, resume: true, serverInfo: true, session: true, setActive: true,
  setLanguage: true, stop: true, suspend: true, telegramAvailable: true, linkTelegram: true, unlinkTelegram: true,
  backupsAvailable: true, backupEstimate: true, cancelBackup: true, exportBackup: true, newBackupKey: true,
  archive: true, backupNeedsPassword: true, openBackup: true, closeArchive: true,
};
// What an opened backup answers, under its entry's ID, which begins with `ARCHIVE_PREFIX`: only
// what reads (docs/BACKUPS_PLAN.md, "Reading one").
const ARCHIVE_METHODS: Record<MethodName<ArchiveSession>, true> = {
  downloadChunk: true, downloadFile: true, emotesIn: true, getCalls: true, getChannels: true, getConnectionState: true, getConversations: true,
  getEmotes: true, getInfo: true, getNewDevices: true, getPreferences: true, getRoles: true, getSelf: true, getSounds: true, getStorage: true, getUsers: true, getVoiceMembers: true,
  loadAround: true, loadMedia: true, loadMessages: true, loadNewer: true, loadPins: true, mediaCounts: true, messageById: true, search: true,
  searchCoverage: true, serverUrl: true, unreadMentions: true,
};
// What a linked Telegram account answers, under the server ID `telegram` (docs/TELEGRAM_PLAN.md).
const TELEGRAM_METHODS: Record<MethodName<TelegramSession>, true> = {
  addMembers: true, answerCall: true, callCandidate: true, callConnection: true, callHeard: true, callOffer: true, callSaid: true, declineCall: true, endCall: true,
  getTelegramCall: true, rateCall: true, setTakesCalls: true, startCall: true, takesCalls: true,
  createGroup: true, createInvite: true, deleteChoices: true, deleteMessage: true, deleteMessages: true, downloadFile: true, editMessage: true,
  emotesIn: true, enterCode: true, enterPassword: true, flushOutbox: true, forwardMessages: true, getCalls: true, getChannels: true, getConnectionState: true,
  getConversations: true, getDraft: true, getEmotes: true, getInfo: true, getLink: true, getNewDevices: true, getPreferences: true, getSelf: true, getSounds: true,
  getRoles: true, getStickerSets: true, getStorage: true, getStickers: true, getUsers: true, getVoiceMembers: true, isActiveElsewhere: true, joinByLink: true, leaveGroup: true, linkWithPhone: true,
  linkWithQr: true, loadAround: true, loadMedia: true, loadMessages: true, loadNewer: true, loadPins: true, markChatRead: true, markListened: true,
  markMentionSeen: true, markRead: true, mediaCounts: true, messageById: true, mute: true, nudge: true, pressButton: true, reactionsFor: true, removeMember: true, resendCode: true,
  resume: true, saveDraft: true, search: true, searchStickers: true, sendMessage: true, sendNow: true, sendSticker: true, sendTyping: true, sendWithAttachments: true, serverUrl: true, setActive: true,
  setMarkedUnread: true, setPinned: true, setPinnedChats: true, start: true, stop: true, suspend: true, toggleReaction: true, unlink: true, unmute: true,
  unreadMentions: true, updateGroupMeta: true, updatePreferences: true,
};
const SESSION_METHODS: Record<MethodName<ServerSession>, true> = {
  addMembers: true, addSound: true, answerNewDevice: true, banUser: true, catchUpFirst: true, changePassword: true, clearVerification: true, createChannel: true, createGroup: true, createInvite: true, deleteAccount: true, deleteChannel: true, deleteGroup: true, dismissReports: true,
  createBot: true, deleteBot: true, getBots: true, newBotLink: true, setBotChannels: true, updateBot: true, updateBotProfile: true,
  declineCall: true, deleteMessage: true, deleteMessages: true, deleteSound: true, discardMessage: true, downloadChunk: true, downloadFile: true, editMessage: true, emoteUrl: true, emotesIn: true,
  flushOutbox: true, forgetConversation: true, forwardMessage: true, forwardable: true, getCalls: true, getChannels: true, getConnectionState: true, getConversations: true,
  exportServerData: true, getDevices: true, getEmotes: true, getInfo: true, getNewDevices: true, getPreferences: true, getBans: true, getReports: true, getRoles: true, createRole: true, updateRole: true, orderRoles: true, deleteRole: true, setChannelPermissions: true, getSelf: true, getSounds: true, getStorage: true, getUsers: true, getVoiceMembers: true, hearsChat: true, holdsKeys: true, invites: true,
  isActiveElsewhere: true, leaveGroup: true, linkForInvite: true, loadAround: true, loadMedia: true, loadMessages: true, loadNewer: true, loadPins: true, markChatRead: true, markRead: true,
  markMentionSeen: true, markVerified: true, mediaCounts: true, messageById: true, mute: true, nudge: true, playSound: true, prepareCall: true, prepareNewDevice: true, pressButton: true, previewText: true, refreshEmotes: true,
  regenerateRecoveryKey: true, removeMember: true, reorderChannels: true, reportUser: true, resume: true, retryMessage: true, ringCall: true, revokeDevice: true, revokeInvite: true, rotate: true,
  safetyCheck: true, search: true, searchCoverage: true, sendMessage: true, sendNow: true, sendTyping: true, sendWithAttachments: true, serverUrl: true,
  setActive: true, setBlocked: true, setDisappearing: true, setEmoteSet: true, setGroupMay: true, setGroupRole: true, setHideLastSeen: true, setMarkedUnread: true, setMentionsOnly: true, setPinned: true, setPush: true, setServerRole: true, setVoiceState: true,
  signOut: true, soundFile: true, start: true, stop: true, suspend: true, syncGroup: true, toggleReaction: true, unbanUser: true, unmute: true, unreadMentions: true,
  updateChannel: true, updateGroupMeta: true, updatePreferences: true, updateProfile: true, updateServerIcon: true, updateServerSettings: true, updateSound: true,
  voiceAccess: true, voiceDisconnect: true, voiceKey: true, voiceMute: true, voiceScreenAccess: true, voiceScreenStop: true, voiceScreenStopOf: true,
  getWatch: true, watchControl: true, watchStart: true, watchStop: true,
};

/** Runs in the worker: answers calls by invoking methods on the client or a session. */
export function serveCore(port: RpcPort, getClient: () => ZunaClient | Promise<ZunaClient>): (event: CoreEvent) => void {
  port.onmessage = async ({ data }: MessageEvent) => {
    const call = data as CallMessage;
    if (call.kind !== "call") return;
    try {
      const telegram = call.serverId === TELEGRAM_ID;
      const archive = typeof call.serverId === "string" && call.serverId.startsWith(ARCHIVE_PREFIX);
      const methods = telegram ? TELEGRAM_METHODS : archive ? ARCHIVE_METHODS : call.serverId ? SESSION_METHODS : CLIENT_METHODS;
      if (typeof call.method !== "string" || !Object.hasOwn(methods, call.method)) {
        throw new Error(t("errors.theCoreHasNoSuch"));
      }
      const client = await getClient();
      const target: any = telegram ? client.telegramSession : archive ? client.archive(call.serverId!) : call.serverId ? client.session(call.serverId) : client;
      const value = await target[call.method](...call.args);
      port.postMessage({ kind: "reply", id: call.id, ok: true, value } satisfies ReplyMessage);
    } catch (error) {
      const failure = error as Error & { code?: string; status?: number };
      port.postMessage({
        kind: "reply",
        id: call.id,
        ok: false,
        error: { name: failure.name, message: failure.message ?? String(error), code: failure.code, status: failure.status },
      } satisfies ReplyMessage);
    }
  };
  return (event) => port.postMessage({ kind: "event", event } satisfies EventMessage);
}

export class CoreError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "CoreError";
  }
}

/** Runs on the UI thread: gives typed, promise-returning proxies of the core. */
export function connectCore(port: RpcPort, onEvent: (event: CoreEvent) => void): CoreConnection {
  let nextId = 1;
  const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();

  port.onmessage = ({ data }: MessageEvent) => {
    const message = data as ReplyMessage | EventMessage;
    if (message.kind === "event") {
      onEvent(message.event);
    } else if (message.kind === "reply") {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      if (message.ok) {
        entry.resolve(message.value);
      } else {
        entry.reject(new CoreError(message.error?.message ?? "Something went wrong.", message.error?.code, message.error?.status));
      }
    }
  };

  const proxyFor = <T>(serverId: string | null): T =>
    new Proxy(
      {},
      {
        get: (_target, method: string) =>
          (...args: unknown[]) =>
            new Promise((resolve, reject) => {
              const id = nextId++;
              pending.set(id, { resolve, reject });
              port.postMessage({ kind: "call", id, serverId, method, args } satisfies CallMessage);
            }),
      },
    ) as T;

  const sessions = new Map<string, RemoteSession>();
  return {
    client: proxyFor<RemoteClient>(null),
    session(serverId) {
      let session = sessions.get(serverId);
      if (!session) {
        session = proxyFor<RemoteSession>(serverId);
        sessions.set(serverId, session);
      }
      return session;
    },
  };
}
