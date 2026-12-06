// A stand-in for a linked Telegram account's engine: it speaks TDLib's JSON, as the broker hands
// it on (docs/TELEGRAM_PLAN.md), over a small world of its own, for the core's tests and the
// interfaces'. It answers what the adapter asks with what TDLib's pinned version would, and sends
// the updates TDLib would, as recorded from Telegram's test servers.

import type { TelegramAdapter } from "../src/telegram/engine";

type Td = { "@type": string; [field: string]: any };

export const SELF = 1000;
export const GRACE = 2000;
export const BOT = 3000;
export const GROUP = -300;
export const CHANNEL = -1001500;
export const SECRET = 7777;

/** A message ID as Telegram gives one: a server's number, shifted. */
export const serverId = (n: number) => n * 1048576;

const user = (id: number, first: string, last: string, username: string, type = "userTypeRegular"): Td => ({
  "@type": "user",
  id,
  first_name: first,
  last_name: last,
  usernames: username ? { "@type": "usernames", active_usernames: [username], disabled_usernames: [], editable_username: username } : null,
  phone_number: "999661234",
  status: { "@type": "userStatusOffline", was_online: 1_700_000_000 },
  type: { "@type": type },
});

const position = (order: string, pinned = false): Td => ({ "@type": "chatPosition", list: { "@type": "chatListMain" }, order, is_pinned: pinned, source: null });

const settings = (muteFor = 0, useDefault = false): Td => ({ "@type": "chatNotificationSettings", use_default_mute_for: useDefault, mute_for: muteFor, use_default_sound: true, sound_id: "0", use_default_show_preview: true, show_preview: true });

export function textMessage(chat: number, id: number, from: number, text: string, extra: Partial<Td> = {}): Td {
  return {
    "@type": "message",
    id,
    sender_id: { "@type": "messageSenderUser", user_id: from },
    chat_id: chat,
    is_outgoing: from === SELF,
    is_pinned: false,
    date: 1_700_000_000 + id / 1048576,
    edit_date: 0,
    content: { "@type": "messageText", text: { "@type": "formattedText", text, entities: [] } },
    ...extra,
  };
}

/** A still sticker of the account's set, or an animated one with nothing still to show. */
export const sticker = (file: number, emoji: string, still = true): Td => ({
  "@type": "sticker",
  id: String(file),
  set_id: "77",
  width: 512,
  height: 512,
  emoji,
  format: { "@type": still ? "stickerFormatWebp" : "stickerFormatTgs" },
  thumbnail: still ? null : { "@type": "thumbnail", format: { "@type": "thumbnailFormatTgs" }, width: 128, height: 128, file: { "@type": "file", id: file + 1000, size: 100 } },
  sticker: { "@type": "file", id: file, size: 20_000 },
});

/** The content of a message as Telegram makes it from what was sent. */
function contentOf(input: Td, newFile: () => Td): Td {
  switch (input["@type"]) {
    case "inputMessagePhoto":
      return { "@type": "messagePhoto", photo: { "@type": "photo", sizes: [{ "@type": "photoSize", type: "y", photo: newFile(), width: input.photo.width || 800, height: input.photo.height || 600 }] }, caption: input.caption };
    case "inputMessageVoiceNote":
      return { "@type": "messageVoiceNote", voice_note: { "@type": "voiceNote", duration: input.voice_note.duration, waveform: input.voice_note.waveform, mime_type: "audio/ogg", voice: newFile() }, caption: input.caption, is_listened: false };
    case "inputMessageDocument":
      return { "@type": "messageDocument", document: { "@type": "document", file_name: "notes.bin", mime_type: "application/octet-stream", document: newFile() }, caption: input.caption };
    case "inputMessageSticker":
      return { "@type": "messageSticker", sticker: { ...sticker(input.sticker.sticker.id, input.emoji), width: input.sticker.width, height: input.sticker.height } };
    default:
      return { "@type": "messageText", text: input.text };
  }
}

/** Every file an input content asks TDLib to have made for it. */
function generatedIn(value: unknown, found: Td[] = []): Td[] {
  if (value && typeof value === "object") {
    if ((value as Td)["@type"] === "inputFileGenerated") found.push(value as Td);
    else for (const each of Object.values(value)) generatedIn(each, found);
  }
  return found;
}

/** A relay as Telegram names one for a call: TURN at one of its addresses. */
export const RELAY = { "@type": "callServer", id: "1", ip_address: "149.154.167.51", ipv6_address: "2001:67c:4e8:f002::a", port: 1400, type: { "@type": "callServerTypeWebrtc", username: "user", password: "pass", supports_turn: true, supports_stun: true } };

/** A call as the fake engine keeps it, from its own account's side. */
interface FakeCall {
  id: number;
  user: number;
  outgoing: boolean;
  video: boolean;
  state: "pending" | "ready" | "over";
}

export class FakeTdlib implements TelegramAdapter {
  /** Every request the adapter made, in order. */
  readonly asked: Td[] = [];
  started = 0;
  /** Whether each start was for an account signed in here before, as the core said. */
  startedLinked: boolean[] = [];
  stops: boolean[] = [];
  authorized = false;
  /** What time Telegram has, in ms, which needn't be what this device's clock says. */
  clock: () => number = () => Date.now();
  /** The account has two-step verification, with this password. */
  password: string | null = null;
  users = new Map<number, Td>();
  /** Supergroups, which TDLib tells of before the chats they're in. */
  supergroups = new Map<number, Td>();
  chats = new Map<number, Td>();
  history = new Map<number, Td[]>();
  /** What the adapter wrote of each file the engine asked it for, by the name the adapter gave it. */
  generated = new Map<string, { data: string; finished: boolean; error: string | null }>();
  private generations = new Map<string, string>();
  /** TDLib stops asking for a file once this much of it is written. */
  stopAfterBytes: number | null = null;
  /** Telegram refuses what's sent, with this error. */
  refuseSends: string | null = null;
  /** Telegram says nothing of what's sent until `letSendsThrough`. */
  holdSends = false;
  private heldSends: { message: Td; temporary: number }[] = [];
  /** What's written of a file isn't answered, as by an engine that's going. */
  holdWrites = false;
  /** The list isn't told of until `tellList`, as while TDLib is still reading it after a start. */
  holdList = false;
  private heldList: (() => void) | null = null;
  private nextFile = 500;
  /** The engine of whoever this account calls, and is called by: Telegram between the two. */
  peer: FakeTdlib | null = null;
  /** Who this account is to its peer, and the peer to it. */
  callsAs = GRACE;
  calls = new Map<number, FakeCall>();
  /** What Telegram says of a call when it's ready: its versions, parameters and servers. */
  ready = { versions: ["13.0.0"], parameters: "{}", servers: [RELAY] as Td[], key: "" };
  takesCalls = true;
  /** Signalling going to the peer is held here, and let through by the test, rather than delivered at once. */
  holdSignalling = false;
  held: { call: number; data: string }[] = [];
  private static nextCall = 70;
  private listener: ((json: string) => void) | null = null;
  private nextTemporary = 1;
  private loaded = false;

  constructor() {
    for (const each of [user(SELF, "Ada", "Lovelace", "ada"), user(GRACE, "Grace", "Hopper", "grace"), user(BOT, "Weather", "", "weather_bot", "userTypeBot")]) this.users.set(each.id, each);
    this.chats.set(GRACE, { "@type": "chat", id: GRACE, type: { "@type": "chatTypePrivate", user_id: GRACE }, title: "Grace Hopper", positions: [position("9000")], unread_count: 1, unread_mention_count: 0, last_read_inbox_message_id: serverId(1), last_read_outbox_message_id: serverId(2), notification_settings: settings(), is_marked_as_unread: false, message_auto_delete_time: 0 });
    this.chats.set(GROUP, { "@type": "chat", id: GROUP, type: { "@type": "chatTypeBasicGroup", basic_group_id: 300 }, title: "Weekend trip", positions: [position("8000", true)], unread_count: 0, unread_mention_count: 0, last_read_inbox_message_id: 0, last_read_outbox_message_id: 0, notification_settings: settings(0x7fffffff), is_marked_as_unread: false, message_auto_delete_time: 0 });
    this.chats.set(BOT, { "@type": "chat", id: BOT, type: { "@type": "chatTypePrivate", user_id: BOT }, title: "Weather", positions: [position("7000")], unread_count: 0, unread_mention_count: 0, last_read_inbox_message_id: 0, last_read_outbox_message_id: 0, notification_settings: settings(0, true), is_marked_as_unread: true, message_auto_delete_time: 0 });
    this.chats.set(CHANNEL, { "@type": "chat", id: CHANNEL, type: { "@type": "chatTypeSupergroup", supergroup_id: 1500, is_channel: true }, title: "News", positions: [position("9500")], unread_count: 40, notification_settings: settings() });
    this.chats.set(SECRET, { "@type": "chat", id: SECRET, type: { "@type": "chatTypeSecret", secret_chat_id: 5, user_id: GRACE }, title: "Grace Hopper", positions: [position("9600")], unread_count: 0, notification_settings: settings() });
    this.history.set(GRACE, [
      textMessage(GRACE, serverId(1), GRACE, "Hello Ada"),
      textMessage(GRACE, serverId(2), SELF, "Hi! How are you?"),
      {
        ...textMessage(GRACE, serverId(3), GRACE, "See you at 8? bold"),
        content: { "@type": "messageText", text: { "@type": "formattedText", text: "See you at 8? bold", entities: [{ "@type": "textEntity", offset: 14, length: 4, type: { "@type": "textEntityTypeBold" } }] } },
      },
    ]);
    for (const [chatId, messages] of this.history) this.chats.get(chatId)!.last_message = messages.at(-1);
  }

  start(onMessage: (json: string) => void, linked: boolean): string | null {
    this.listener = onMessage;
    this.started++;
    this.startedLinked.push(linked);
    // TDLib tells each run of the chats in its database again, as it's asked for the list.
    this.loaded = false;
    setTimeout(() => {
      this.emit({ "@type": "updateAuthorizationState", authorization_state: { "@type": "authorizationStateWaitTdlibParameters" } });
      this.emit({ "@type": "updateConnectionState", state: { "@type": "connectionStateReady" } });
      if (this.authorized) this.signedIn();
      else this.auth("authorizationStateWaitPhoneNumber");
    }, 0);
    return null;
  }

  stop(signOut: boolean): void {
    this.stops.push(signOut);
    const signedOut = signOut && this.authorized;
    if (signOut) this.authorized = false;
    setTimeout(() => this.emit({ "@type": "zunaStopped", erased: signOut, signedOut }), 0);
  }

  send(json: string): void {
    const request = JSON.parse(json) as Td;
    this.asked.push(request);
    const extra = request["@extra"];
    const answer = (value: Td): void => {
      setTimeout(() => this.emit({ ...value, "@extra": extra }), 0);
    };
    const fail = (code: number, message: string) => answer({ "@type": "error", code, message });
    const ok = () => answer({ "@type": "ok" });
    switch (request["@type"]) {
      case "requestQrCodeAuthentication":
        ok();
        return this.auth("authorizationStateWaitOtherDeviceConfirmation", { link: "tg://login?token=AQEGV_ZqeAeV" });
      case "setAuthenticationPhoneNumber":
        if (!/^\+?99966\d{5}$/.test(request.phone_number)) return fail(400, "PHONE_NUMBER_INVALID");
        ok();
        return this.auth("authorizationStateWaitCode", { code_info: { "@type": "authenticationCodeInfo", phone_number: request.phone_number, type: { "@type": "authenticationCodeTypeTelegramMessage", length: 5 }, next_type: { "@type": "authenticationCodeTypeSms", length: 5 }, timeout: 60 } });
      case "checkAuthenticationCode":
        if (request.code !== "22222") return fail(400, "PHONE_CODE_INVALID");
        ok();
        return this.password ? this.auth("authorizationStateWaitPassword", { password_hint: "a dog's name", has_recovery_email_address: false }) : this.confirm();
      case "checkAuthenticationPassword":
        if (request.password !== this.password) return fail(400, "PASSWORD_HASH_INVALID");
        ok();
        return this.confirm();
      case "getOption":
        // A 64-bit number, which TDLib writes as text.
        return request.name === "unix_time" ? answer({ "@type": "optionValueInteger", value: String(Math.floor(this.clock() / 1000)) }) : answer({ "@type": "optionValueEmpty" });
      case "getMe":
        return answer(this.users.get(SELF)!);
      case "loadChats":
        if (this.loaded) return fail(404, "Not Found");
        if (this.holdList) {
          this.heldList = () => this.send(json);
          return;
        }
        this.loaded = true;
        for (const supergroup of this.supergroups.values()) this.emit({ "@type": "updateSupergroup", supergroup });
        for (const chat of this.chats.values()) this.emit({ "@type": "updateNewChat", chat: { ...chat, positions: [] } });
        for (const chat of this.chats.values()) for (const each of chat.positions ?? []) this.emit({ "@type": "updateChatPosition", chat_id: chat.id, position: each });
        return ok();
      case "getChatHistory": {
        const messages = [...(this.history.get(request.chat_id) ?? [])].sort((a, b) => b.id - a.id);
        const from = request.from_message_id || Infinity;
        const start = messages.findIndex((message) => message.id <= from);
        const at = Math.max(0, (start === -1 ? messages.length : start) + request.offset);
        return answer({ "@type": "messages", total_count: messages.length, messages: messages.slice(at, at + request.limit) });
      }
      case "getMessage": {
        const found = this.history.get(request.chat_id)?.find((message) => message.id === request.message_id);
        return found ? answer(found) : fail(404, "Not Found");
      }
      case "getChat": {
        // TDLib tells of a chat this client hasn't heard of before it answers with it.
        const chat = this.chats.get(request.chat_id);
        if (!chat) return fail(400, "Chat not found");
        this.emit({ "@type": "updateNewChat", chat: { ...chat, positions: [] } });
        return answer(chat);
      }
      case "sendMessageAlbum": {
        const messages = request.input_message_contents.map((content: Td) => this.sending(request.chat_id, content));
        return answer({ "@type": "messages", total_count: messages.length, messages });
      }
      case "sendMessage": {
        const temporary = this.nextTemporary++;
        const content = request.input_message_content;
        this.generate(content);
        const message: Td = {
          ...textMessage(request.chat_id, temporary, SELF, ""),
          content: contentOf(content, () => this.newFile()),
          sending_state: { "@type": "messageSendingStatePending" },
          reply_to: request.reply_to ? { "@type": "messageReplyToMessage", chat_id: request.chat_id, message_id: request.reply_to.message_id } : null,
        };
        answer(message);
        setTimeout(() => this.outcome(message, temporary), 5);
        return;
      }
      case "viewMessages": {
        ok();
        const chat = this.chats.get(request.chat_id);
        if (chat) this.emit({ "@type": "updateChatReadInbox", chat_id: request.chat_id, last_read_inbox_message_id: Math.max(...request.message_ids), unread_count: 0 });
        return;
      }
      case "createPrivateChat":
        return answer(this.chats.get(request.user_id) ?? { "@type": "chat", id: request.user_id, type: { "@type": "chatTypePrivate", user_id: request.user_id }, title: "", positions: [] });
      case "searchChatMessages":
      case "searchMessages": {
        const all = request.chat_id ? (this.history.get(request.chat_id) ?? []) : [...this.history.values()].flat();
        const query = String(request.query ?? "").toLowerCase();
        const pinned = request.filter?.["@type"] === "searchMessagesFilterPinned";
        const found = all.filter((message) => (pinned ? message.is_pinned : message.content.text?.text.toLowerCase().includes(query)));
        return answer({ "@type": request["@type"] === "searchMessages" ? "foundMessages" : "foundChatMessages", total_count: found.length, messages: found });
      }
      case "writeGeneratedFilePart": {
        if (this.holdWrites) return;
        const path = this.generations.get(request.generation_id);
        const file = path ? this.generated.get(path) : undefined;
        if (!file || request.offset !== atob(file.data).length) return fail(400, "Wrong offset");
        file.data = btoa(atob(file.data) + atob(request.data));
        // The message is deleted while it goes: TDLib stops asking for its file.
        if (this.stopAfterBytes !== null && atob(file.data).length >= this.stopAfterBytes) this.emit({ "@type": "updateFileGenerationStop", generation_id: request.generation_id });
        return ok();
      }
      case "finishFileGeneration": {
        const path = this.generations.get(request.generation_id);
        const file = path ? this.generated.get(path) : undefined;
        if (file) {
          file.finished = true;
          file.error = request.error?.message ?? null;
        }
        return ok();
      }
      case "downloadFile":
        if (request.file_id === 404) return fail(400, "FILE_ID_INVALID");
        return answer({ "@type": "file", id: request.file_id, size: 10, local: { "@type": "localFile", path: `C:/zuna/telegram/photos/${request.file_id}.jpg`, is_downloading_completed: true } });
      case "getInstalledStickerSets":
        return answer({ "@type": "stickerSets", total_count: 1, sets: [{ "@type": "stickerSetInfo", id: "77", title: "Cats", covers: [sticker(801, "🐱")] }] });
      case "getStickerSet":
        if (request.set_id !== "77") return fail(400, "STICKERSET_INVALID");
        return answer({ "@type": "stickerSet", id: "77", title: "Cats", stickers: [sticker(801, "🐱"), sticker(802, "😺"), sticker(803, "🙀", false)] });
      // The account's own stickers for an emoji or a word, and public ones, as Telegram finds them.
      case "getStickers":
        return answer({ "@type": "stickers", stickers: request.query.split(" ").includes("🐱") ? [sticker(801, "🐱")] : [] });
      case "searchEmojis":
        return answer({ "@type": "emojiKeywords", emoji_keywords: request.text === "kot" ? [{ "@type": "emojiKeyword", emoji: "🐱", keyword: "kot" }, { "@type": "emojiKeyword", emoji: "😺", keyword: "kotek" }, { "@type": "emojiKeyword", emoji: "🐱", keyword: "kotka" }] : [] });
      case "searchStickers": {
        const found = request.emojis === "🐱" || request.query === "kot" ? [sticker(801, "🐱"), { ...sticker(901, "🐈"), set_id: "90" }, sticker(803, "🙀", false)] : [];
        return answer({ "@type": "stickers", stickers: found });
      }
      case "createNewBasicGroupChat": {
        const chat: Td = { "@type": "chat", id: -400, type: { "@type": "chatTypeBasicGroup", basic_group_id: 400 }, title: request.title, positions: [position("9900")], unread_count: 0, notification_settings: settings() };
        this.chats.set(chat.id, chat);
        this.emit({ "@type": "updateNewChat", chat });
        return answer({ "@type": "createdBasicGroupChat", chat_id: chat.id, failed_to_add_members: null });
      }
      case "getBasicGroupFullInfo":
        return answer({
          "@type": "basicGroupFullInfo",
          members: [
            { "@type": "chatMember", member_id: { "@type": "messageSenderUser", user_id: SELF }, status: { "@type": "chatMemberStatusCreator" }, joined_chat_date: 1_700_000_000 },
            { "@type": "chatMember", member_id: { "@type": "messageSenderUser", user_id: GRACE }, status: { "@type": "chatMemberStatusMember" }, joined_chat_date: 1_700_000_100 },
            { "@type": "chatMember", member_id: { "@type": "messageSenderUser", user_id: BOT }, status: { "@type": "chatMemberStatusLeft" }, joined_chat_date: 1_700_000_200 },
          ],
        });
      case "deleteChatHistory": {
        const chat = this.chats.get(request.chat_id);
        if (chat && request.remove_from_chat_list) {
          chat.positions = [];
          this.emit({ "@type": "updateChatPosition", chat_id: chat.id, position: { ...position("0"), order: "0" } });
        }
        return ok();
      }
      case "createChatInviteLink":
        return answer({ "@type": "chatInviteLink", invite_link: "https://t.me/+AbCdEf123" });
      case "checkChatInviteLink": {
        const channel = request.invite_link.endsWith("news");
        const pending = request.invite_link.endsWith("ask");
        // A group this account is in is known by its ID; one it isn't in, by nothing.
        const member = request.invite_link.endsWith("123");
        return answer({ "@type": "chatInviteLinkInfo", chat_id: member ? GROUP : 0, type: { "@type": channel ? "inviteLinkChatTypeChannel" : "inviteLinkChatTypeBasicGroup" }, title: pending ? "Club" : "Weekend trip", creates_join_request: pending, subscription_info: null });
      }
      case "joinChatByInviteLink":
        return answer(request.invite_link.endsWith("ask") ? { "@type": "chatJoinResultRequestSent" } : { "@type": "chatJoinResultSuccess", chat_id: GROUP });
      case "getMessageProperties": {
        const message = this.history.get(request.chat_id)?.find((each) => each.id === request.message_id);
        if (!message) return fail(404, "Not Found");
        return answer({ "@type": "messageProperties", can_be_deleted_for_all_users: message.is_outgoing, can_be_deleted_only_for_self: true });
      }
      case "getMessageAvailableReactions": {
        if (!this.history.get(request.chat_id)?.some((each) => each.id === request.message_id)) return fail(404, "Not Found");
        const emoji = (value: string, needs_premium = false) => ({ "@type": "availableReaction", type: { "@type": "reactionTypeEmoji", emoji: value }, needs_premium });
        // As Telegram spells them: ❤ with no variation selector, one only Premium has, and a custom emoji.
        return answer({
          "@type": "availableReactions",
          top_reactions: [emoji("👍"), emoji("❤"), emoji("🔥")],
          recent_reactions: [emoji("❤")],
          popular_reactions: [emoji("🤣"), emoji("🎉", true), { "@type": "availableReaction", type: { "@type": "reactionTypeCustomEmoji", custom_emoji_id: "1" }, needs_premium: false }, emoji("❤‍🔥")],
          allow_custom_emoji: false,
          are_tags: false,
          unavailability_reason: null,
        });
      }
      case "getCallbackQueryAnswer":
        return answer({ "@type": "callbackQueryAnswer", text: "It's sunny", show_alert: false, url: "" });
      case "addChatToList": {
        ok();
        const target = request.chat_list["@type"];
        const other = target === "chatListArchive" ? "chatListMain" : "chatListArchive";
        this.emit({ "@type": "updateChatPosition", chat_id: request.chat_id, position: { "@type": "chatPosition", list: { "@type": other }, order: "0", is_pinned: false } });
        this.emit({ "@type": "updateChatPosition", chat_id: request.chat_id, position: { "@type": "chatPosition", list: { "@type": target }, order: "5000", is_pinned: false } });
        return;
      }
      case "setChatDraftMessage":
        ok();
        return this.emit({ "@type": "updateChatDraftMessage", chat_id: request.chat_id, draft_message: request.draft_message, positions: [] });
      case "forwardMessages":
        return answer({ "@type": "messages", total_count: 0, messages: [] });
      case "getUserFullInfo":
        return answer({ "@type": "userFullInfo", can_be_called: request.user_id !== BOT, supports_video_calls: true, has_private_calls: false });
      case "getActiveSessions":
        return answer({ "@type": "sessions", sessions: [{ "@type": "session", id: "0", is_current: true, can_accept_calls: this.takesCalls }, { "@type": "session", id: "77", is_current: false, can_accept_calls: true }], inactive_session_ttl_days: 180 });
      case "toggleSessionCanAcceptCalls":
        if (request.session_id !== 0) return fail(400, "Wrong session");
        this.takesCalls = request.can_accept_calls;
        return ok();
      case "createCall": {
        const id = FakeTdlib.nextCall++;
        answer({ "@type": "callId", id });
        const call: FakeCall = { id, user: request.user_id, outgoing: true, video: request.is_video, state: "pending" };
        this.calls.set(id, call);
        setTimeout(() => {
          this.callUpdate(call, { "@type": "callStatePending", is_created: true, is_received: false });
          const peer = this.peer;
          if (!peer?.takesCalls) return;
          const theirs: FakeCall = { id, user: this.callsAs, outgoing: false, video: request.is_video, state: "pending" };
          peer.calls.set(id, theirs);
          peer.callUpdate(theirs, { "@type": "callStatePending", is_created: true, is_received: true });
          this.callUpdate(call, { "@type": "callStatePending", is_created: true, is_received: true });
        }, 1);
        return;
      }
      case "acceptCall": {
        const call = this.calls.get(request.call_id);
        const theirs = this.peer?.calls.get(request.call_id);
        if (!call || call.outgoing || call.state !== "pending" || !theirs) return fail(400, "CALL_ALREADY_DECLINED");
        ok();
        const key = this.ready.key || btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(256))));
        setTimeout(() => {
          for (const [engine, each] of [[this, call], [this.peer!, theirs]] as const) {
            engine.callUpdate(each, { "@type": "callStateExchangingKeys" });
            each.state = "ready";
            engine.callUpdate(each, {
              "@type": "callStateReady",
              protocol: { "@type": "callProtocol", udp_p2p: true, udp_reflector: true, min_layer: 65, max_layer: 92, library_versions: this.ready.versions },
              servers: this.ready.servers,
              config: "{}",
              encryption_key: key,
              emojis: ["🐶", "🚗", "🌵", "🎻"],
              allow_p2p: true,
              is_group_call_supported: false,
              custom_parameters: this.ready.parameters,
            });
          }
        }, 1);
        return;
      }
      case "discardCall": {
        const call = this.calls.get(request.call_id);
        if (!call || call.state === "over") return ok();
        ok();
        const reason = call.state === "pending" ? (call.outgoing ? "callDiscardReasonMissed" : "callDiscardReasonDeclined") : request.is_disconnected ? "callDiscardReasonDisconnected" : "callDiscardReasonHungUp";
        const theirs = this.peer?.calls.get(request.call_id);
        setTimeout(() => {
          for (const [engine, each] of [[this, call], [this.peer, theirs]] as const) {
            if (!engine || !each || each.state === "over") continue;
            const rated = each.state === "ready";
            each.state = "over";
            engine.callUpdate(each, { "@type": "callStateDiscarded", reason: { "@type": reason }, need_rating: rated, need_debug_information: false, need_log: false });
          }
        }, 1);
        return;
      }
      case "sendCallSignalingData": {
        ok();
        if (this.holdSignalling) this.held.push({ call: request.call_id, data: request.data });
        else this.deliver(request.call_id, request.data);
        return;
      }
      default:
        return ok();
    }
  }

  /** A message being sent, which Telegram has sent a moment later. */
  private sending(chatId: number, input: Td): Td {
    const temporary = this.nextTemporary++;
    this.generate(input);
    const message = { ...textMessage(chatId, temporary, SELF, ""), content: contentOf(input, () => this.newFile()), sending_state: { "@type": "messageSendingStatePending" } };
    setTimeout(() => this.outcome(message, temporary), 5);
    return message;
  }

  /** What Telegram says of a message that went: that it has it, or why it refused it, or nothing yet. */
  private outcome(message: Td, temporary: number): void {
    if (this.holdSends) {
      this.heldSends.push({ message, temporary });
      return;
    }
    if (this.refuseSends) {
      const error = { "@type": "error", code: 403, message: this.refuseSends };
      this.emit({ "@type": "updateMessageSendFailed", message: { ...message, sending_state: { "@type": "messageSendingStateFailed", error } }, old_message_id: temporary, error });
      return;
    }
    const sent = { ...message, id: serverId(100 + temporary), sending_state: null };
    this.history.get(message.chat_id)?.push(sent);
    this.emit({ "@type": "updateMessageSendSucceeded", message: sent, old_message_id: temporary });
  }

  /** Telegram says what became of every message it held. */
  letSendsThrough(): void {
    this.holdSends = false;
    const held = this.heldSends;
    this.heldSends = [];
    for (const each of held) this.outcome(each.message, each.temporary);
  }

  /** TDLib tells of the list it was asked for. */
  tellList(): void {
    this.holdList = false;
    const held = this.heldList;
    this.heldList = null;
    held?.();
  }

  private newFile(): Td {
    return { "@type": "file", id: this.nextFile++, size: 1000 };
  }

  /** TDLib asks for each file it's to make, as the adapter named it. */
  private generate(input: Td): void {
    for (const file of generatedIn(input)) {
      const generation = String(this.generations.size + 1);
      this.generations.set(generation, file.original_path);
      this.generated.set(file.original_path, { data: "", finished: false, error: null });
      setTimeout(() => this.emit({ "@type": "updateFileGenerationStart", generation_id: generation, original_path: file.original_path, destination_path: `C:/tmp/${generation}`, conversion: file.conversion }), 0);
    }
  }

  /** What a call looks like to this account now. */
  callUpdate(call: FakeCall, state: Td): void {
    this.emit({ "@type": "updateCall", call: { "@type": "call", id: call.id, unique_id: "5", user_id: call.user, is_outgoing: call.outgoing, is_video: call.video, state } });
  }

  /** One signalling datum, at the peer a moment later, as Telegram hands it on. */
  deliver(call: number, data: string): void {
    const peer = this.peer;
    setTimeout(() => peer?.emit({ "@type": "updateNewCallSignalingData", call_id: call, data }), 1);
  }

  /** The other person is calling this account. */
  ringFrom(user: number, video = false): number {
    const id = FakeTdlib.nextCall++;
    const call: FakeCall = { id, user, outgoing: false, video, state: "pending" };
    this.calls.set(id, call);
    this.callUpdate(call, { "@type": "callStatePending", is_created: true, is_received: true });
    return id;
  }

  /** TDLib asks for a file nobody sent. */
  askForFile(path: string): void {
    const generation = String(this.generations.size + 1);
    this.generations.set(generation, path);
    this.generated.set(path, { data: "", finished: false, error: null });
    this.emit({ "@type": "updateFileGenerationStart", generation_id: generation, original_path: path, destination_path: "C:/tmp/x", conversion: "zuna" });
  }

  /** A file the engine wrote, as the host wraps it: here, its path and type. */
  file(path: string, mime: string): Blob {
    return new Blob([path], { type: mime });
  }

  /** Telegram on another device lets this one in, after a QR code was scanned. */
  confirm(): void {
    this.authorized = true;
    this.signedIn();
  }

  private signedIn(): void {
    this.emit({ "@type": "updateUser", user: this.users.get(SELF) });
    for (const each of this.users.values()) this.emit({ "@type": "updateUser", user: each });
    this.auth("authorizationStateReady");
  }

  auth(kind: string, fields: Record<string, unknown> = {}): void {
    setTimeout(() => this.emit({ "@type": "updateAuthorizationState", authorization_state: { "@type": kind, ...fields } }), 0);
  }

  /** Something arrives from Telegram. */
  emit(update: Td): void {
    this.listener?.(JSON.stringify(update));
  }

  /** The requests of one kind the adapter made. */
  requests(kind: string): Td[] {
    return this.asked.filter((request) => request["@type"] === kind);
  }
}
