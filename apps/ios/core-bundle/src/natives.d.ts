// Functions the Swift host installs in the JavaScript context before the
// bundle runs. See apps/ios/ZunaKit/Sources/ZunaHost.

declare const __zunaHost: {
  /** True only in Debug builds of the host, which turn on the test hooks. */
  testHooks?: boolean;
  /** True where the app lists bots in a section of their own, which the native desktop app does. One that doesn't is given no chat with a bot nobody has written to yet. */
  listsBots?: boolean;
  /** True where the app has calls on a linked Telegram account, which the native desktop app does. One that doesn't hears nothing of them, and Telegram's own app takes them. */
  telegramCalls?: boolean;
  /** True where the app is held to an app store's rules, which the iPhone's is to Apple's: what TDLib restricts on a linked Telegram account is withheld, and 18+ media unless the account lets it through. The native desktop app isn't in a store, and shows it. */
  telegramRestricted?: boolean;
  /** True where Telegram pushes the app a linked account's messages while it's away, which the iPhone's has it do. What the engine hears of late, as it catches up, then notifies nowhere: the push told of it. The native desktop app, which nothing pushes, notifies of what's still unread once the engine has caught up. */
  telegramPushed?: boolean;
  /** True in the share extension, whose Telegram engine runs only to send what's shared: the account's chats aren't read (docs/IOS_TELEGRAM_SHARE_PLAN.md). */
  telegramSendsOnly?: boolean;
  log(level: string, message: string): void;
  setTimer(id: number, ms: number, repeats: boolean): void;
  clearTimer(id: number): void;
  utf8Encode(text: string): Uint8Array;
  utf8Decode(bytes: Uint8Array): string;
  base64Encode(bytes: Uint8Array): string;
  base64Decode(text: string): Uint8Array;
  /** A sign-in, password change or sign-out, as JSON, for the app's device lock. */
  accountEvent(json: string): void;
  /** Channel 0 broadcasts to every channel. */
  post(channel: number, json: string): void;
  /** `sealed` sends it on connections of their own, with a TLS session cache of their own, sharing nothing with the session's requests. */
  http(id: number, method: string, url: string, headers: string, body: Uint8Array | string | null, timeoutMs: number, sealed: boolean): void;
  httpCancel(id: number): void;
  wsOpen(id: number, url: string): void;
  wsSend(id: number, text: string): void;
  wsClose(id: number, code: number): void;
  /** Trusts a server's own certificate by its pin, and no other for that address. False if it can't have one. */
  pinServer(url: string, pin: string): boolean;
  fileSize(path: string): number;
  fileRead(path: string, start: number, end: number): Uint8Array;
  /** Writes the parts to a new file in the protected cache and returns its path. */
  fileAssemble(parts: Uint8Array[], extension: string): string;
  /**
   * A new, empty file in the protected cache, to be written a part at a time, as a backup is
   * (docs/BACKUPS_PLAN.md). Its path.
   */
  fileCreate(extension: string): string;
  /** Adds to a file `fileCreate` made, and no other. */
  fileAppend(path: string, bytes: Uint8Array): void;
  /** Ends a file's writing: `keep` leaves it for the app, and otherwise it's removed. */
  fileDone(path: string, keep: boolean): void;
  /** Fetches a page or picture for a link preview; the result comes back through __zunaWebDone. */
  webFetch(id: number, url: string, maxBytes: number): void;
  /**
   * Downloads a public file by the same rules as `webFetch`, a link's video, into a new file in the
   * protected cache, refusing it past maxBytes. Its path, or why there's none, comes back through
   * __zunaWebSaved.
   */
  webDownload(id: number, url: string, maxBytes: number): void;
  /** Shrinks a picture to fit within maxSize pixels, as a JPEG data URL. */
  imageShrink(bytes: Uint8Array, maxSize: number): { data: string; width: number; height: number } | null;
  /**
   * A linked Telegram account's engine, behind the host's broker (docs/TELEGRAM_PLAN.md), which
   * the native desktop app and the iPhone give. What it says comes back through __zunaTelegram.
   */
  telegramAvailable?: boolean;
  /**
   * Starts the engine, and says why it can't, or "". `linked` says an account was signed in here
   * before, whose database the iPhone's broker then has to find in TDLib's folder to start at all.
   */
  telegramStart?(linked: boolean): string;
  telegramSend?(json: string): void;
  telegramStop?(signOut: boolean): void;
  /**
   * A file the engine downloaded, by the path TDLib gave, for a host that checks it's a file of
   * the engine's folder before the interface reads it, as the iPhone's broker does. Its path, or
   * why it isn't one, comes back through __zunaTelegramFile with the same id.
   */
  telegramFile?(id: number, path: string): void;
};

declare const __zunaCrypto: {
  [name: string]: (...args: any[]) => any;
  mlsNew(devicePublic: Uint8Array, deviceSecret: Uint8Array, credential: Uint8Array, state: unknown[]): number;
  mlsFree(handle: number): void;
  mls(handle: number, method: string, ...args: unknown[]): any;
};

declare const __zunaDb: {
  open(name: string): number;
  /** Runs one or more statements without parameters, such as a migration. */
  run(handle: number, sql: string): void;
  /** Prepares one statement, kept until `drop` or its database closes, and gives its number. */
  prepare(handle: number, sql: string): number;
  query(statement: number, params: unknown[]): any[];
  exec(statement: number, params: unknown[]): void;
  /** Finalizes every statement prepared for a database. */
  drop(handle: number): void;
  close(handle: number): void;
  remove(name: string): void;
};

