import type { ConversationView, MessageView, SearchResult, UserView } from "@zuna/core";
import { plainText } from "@zuna/core/plain-text";
import {
  AtSign,
  Ban,
  BadgeCheck,
  Bookmark,
  BellOff,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Link as LinkIcon,
  LogOut,
  MessageSquareDot,
  Phone,
  Pin,
  PinOff,
  Search,
  Settings as SettingsIcon,
  ShieldAlert,
  SquarePen,
  UsersRound,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { AnimatePresence } from "motion/react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Avatar, BotBadge, ConnectionStatus, PopupMenu, Tooltip, TypingDots, useContextMenu, type MenuEntry } from "@/components/ui";
import { refocusComposer } from "@/lib/focus";
import { timerText } from "@/lib/disappearing";
import { countBadge, formatListTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { motionReduced } from "@/lib/motion";
import { muteEntries } from "@/lib/mute";
import { ReadTicks, readUpToOf } from "@/features/chat/MessageDetails";
import { ChannelSections } from "@/features/voice/ChannelList";
import { findConversation, useActiveServer, useApp } from "@/state/store";
import { mayOn } from "@/lib/roles";
import { StorageBanner } from "./StorageBanner";

type Filter = "all" | "channels" | "people" | "bots" | "groups" | "unread";

function previewFor(message: MessageView | null, users: Record<string, UserView>, selfId: string, kind: string): string {
  if (!message) return "";
  if (message.system?.type === "timer_changed") return message.system.seconds ? t("conversations.preview.timer", { time: timerText(message.system.seconds) }) : t("conversations.preview.timerOff");
  if (message.system) return t("conversations.preview.membership");
  if (message.status === "undecryptable") return t("conversations.preview.waitingForKeys");
  if (message.status === "invalid" || message.status === "unverified") return t("conversations.preview.unreadable");
  const author = kind === "group" && message.senderId !== selfId ? users[message.senderId]?.displayName.split(" ")[0] : null;
  const body = message.text
    ? plainText(message.text).slice(0, 80)
    : message.location
      ? t("conversations.preview.location")
      : message.attachments[0]
      ? message.attachments[0].voice
        ? t("conversations.preview.voiceMessage")
        : message.attachments[0].round
        ? t("conversations.preview.videoMessage")
        : message.attachments[0].mime.startsWith("image/")
        ? t("conversations.preview.photo")
        : message.attachments[0].mime.startsWith("video/")
          ? t("conversations.preview.video")
          : message.attachments[0].name
      : "";
  if (message.senderId === selfId) return t("conversations.preview.fromYou", { text: body });
  return author ? t("conversations.preview.from", { name: author, text: body }) : body;
}

/**
 * Who's typing in a chat, for its row: "typing" in a direct message, and in a group who, as iOS
 * says it, by first name. Null while nobody is.
 */
function typingLine(item: ConversationView, typing: Record<string, unknown> | undefined, users: Record<string, UserView>, selfId: string): string | null {
  const ids = Object.keys(typing ?? {}).filter((id) => id !== selfId);
  if (ids.length === 0) return null;
  if (item.kind === "dm") return t("conversations.row.typing");
  const names = ids.map((id) => users[id]?.displayName.split(" ")[0] || t("conversations.typing.someone")).sort();
  if (names.length === 1) return t("conversations.typing.one", { name: names[0]! });
  if (names.length === 2) return t("conversations.typing.two", { first: names[0]!, second: names[1]! });
  return t("conversations.typing.many", { count: names.length });
}

/** The last message is one you sent, to someone who can read it, so it shows its ticks as in Telegram. Notes to yourself never get read. */
function ownLast(item: ConversationView, selfId: string): boolean {
  const message = item.lastMessage;
  return !!message && message.senderId === selfId && !message.system && message.deletedAt === null && item.peerId !== selfId;
}

const ConversationRow = memo(function ConversationRow({
  item,
  active,
  peer,
  typing,
  call,
  preview,
  readUpTo,
  isSaved,
  onSelect,
  onMenu,
}: {
  item: ConversationView;
  active: boolean;
  peer: UserView | null;
  /** Who's typing in it, said as its row says it, or null. */
  typing: string | null;
  /** A call is going on in it. */
  call: boolean;
  preview: string;
  /** How far the others have read, when the last message is your own, for its ticks; null shows none. */
  readUpTo: number | null;
  isSaved: boolean;
  onSelect: (key: string) => void;
  onMenu: (event: React.MouseEvent, item: ConversationView) => void;
}) {
  const fallback = item.kind === "dm" && !isSaved && peer ? `@${peer.username}` : isSaved ? t("conversations.row.saved") : "";
  return (
    <button
      data-row-key={item.key}
      className={`conv-row${active ? " is-active" : ""}`}
      onClick={() => onSelect(item.key)}
      onContextMenu={(event) => onMenu(event, item)}
      aria-current={active}
    >
      {isSaved ? (
        <span className="avatar saved-avatar" style={{ width: 46, height: 46 }}>
          <Bookmark size={19} />
        </span>
      ) : (
        <Avatar name={item.title} seed={item.peerId ?? item.groupId ?? item.key} avatar={item.avatar} size={46} online={peer?.online} />
      )}
      <span className="conv-body">
        <span className="conv-line">
          <span className="conv-title truncate">
            {item.kind === "group" && <UsersRound size={13} className="conv-kind" />}
            <span className="truncate">{item.title}</span>
            {item.bot && <BotBadge />}
            {peer?.trust === "verified" && <BadgeCheck size={14} className="conv-verified" />}
            {peer?.trust === "changed" && <ShieldAlert size={14} className="conv-warning" />}
            {item.muted && <BellOff size={12} className="conv-muted" />}
            {item.blocked && <Ban size={12} className="conv-muted" aria-label={t("conversations.blocked")} />}
          </span>
          {readUpTo !== null && item.lastMessage && (
            <span className="conv-ticks">
              <ReadTicks message={item.lastMessage} readUpTo={readUpTo} />
            </span>
          )}
          <span className="conv-time">{formatListTime(item.lastMessage?.createdAt ?? 0)}</span>
        </span>
        <span className="conv-line">
          <span className={`conv-preview truncate${typing ? " is-typing" : call ? " is-call" : ""}`}>
            {typing ? (
              <>
                {typing} <TypingDots />
              </>
            ) : call ? (
              <>
                <Phone size={12} className="conv-call" /> {t("conversations.row.inCall")}
              </>
            ) : (
              preview || <span className="faint">{fallback}</span>
            )}
          </span>
          {item.pinned && !item.unread && !item.markedUnread && <Pin size={13} className="conv-pin" />}
          {item.unreadMentions > 0 && (
            <span className="conv-badge conv-mention" aria-label={t("conversations.mentionsYou")}>
              <AtSign size={12} strokeWidth={2.4} />
            </span>
          )}
          {item.unread > 0 && <span className={`conv-badge${item.muted ? " is-muted" : ""}`}>{countBadge(item.unread)}</span>}
          {item.unread === 0 && item.markedUnread && <span className={`conv-badge${item.muted ? " is-muted" : ""}`} aria-label={t("conversations.markedUnread")} />}
        </span>
      </span>
    </button>
  );
});

/** Slides rows to their new places when the order changes, by measuring before and after. */
function useRowReorderAnimation(container: React.RefObject<HTMLDivElement | null>, order: string) {
  const positions = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const root = container.current;
    if (!root) return;
    const next = new Map<string, number>();
    const animate = !motionReduced();
    const top = root.scrollTop;
    const bottom = top + root.clientHeight;
    for (const row of root.querySelectorAll<HTMLElement>("[data-row-key]")) {
      const position = row.offsetTop;
      next.set(row.dataset.rowKey!, position);
      const previous = positions.current.get(row.dataset.rowKey!);
      if (!animate || previous === undefined || previous === position) continue;
      if (position + row.offsetHeight < top || position > bottom) continue;
      const distance = Math.max(-120, Math.min(120, previous - position));
      row.animate([{ transform: `translateY(${distance}px)` }, { transform: "none" }], { duration: 140, easing: "cubic-bezier(0.2, 0, 0, 1)" });
    }
    positions.current = next;
  }, [order]);
}

export function ConversationList() {
  const server = useActiveServer();
  const selectConversation = useApp((state) => state.selectConversation);
  const setOverlay = useApp((state) => state.setOverlay);
  const session = useApp((state) => state.session);
  const jumpToMessage = useApp((state) => state.jumpToMessage);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [showHidden, setShowHidden] = useState(false);
  const [headerMenu, setHeaderMenu] = useState<{ x: number; y: number } | null>(null);
  const rowMenu = useContextMenu();
  const [menuItem, setMenuItem] = useState<ConversationView | null>(null);
  const openRowMenu = rowMenu.open;
  const onRowMenu = useCallback(
    (event: React.MouseEvent, target: ConversationView) => {
      setMenuItem(target);
      openRowMenu(event);
    },
    [openRowMenu],
  );
  const listRef = useRef<HTMLDivElement>(null);

  const conversations = server?.conversations ?? [];
  const users = server?.users ?? {};
  const selfId = server?.self?.userId ?? "";
  // The server's settings show for whoever may change any of it, and making channels for whoever may.
  const managesAny = (["server.manage", "invites.create", "invites.manage", "members.ban", "reports.view", "emotes.manage", "sounds.manage", "bots.create", "roles.manage"] as const).some((name) => mayOn(server, name));
  const makesChannels = mayOn(server, "channels.manage");
  const makesGroups = mayOn(server, "groups.create");

  // Message search runs against the encrypted index on this device.
  const [messageHits, setMessageHits] = useState<SearchResult[]>([]);
  // From a key press until the message hits are in, so "Nothing matches" waits for them.
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    const needle = query.trim();
    if (needle.length < 2 || !server) {
      setMessageHits([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(() => {
      void session()
        .search(needle, undefined, 30)
        .then((hits) => {
          if (!cancelled) setMessageHits(hits);
        })
        .catch(() => undefined)
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, server?.entry.id, session]);

  const { visible, hidden } = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matches = (item: ConversationView) => {
      if (needle) {
        const username = item.peerId ? users[item.peerId]?.username.toLowerCase() : "";
        if (!item.title.toLowerCase().includes(needle) && !username?.includes(needle)) return false;
      }
      if (filter === "channels") return false;
      // The list of people stays the list of people: bots have a tab of their own, and one
      // somebody has written to is among the chats like any other.
      if (filter === "people") return item.kind === "dm" && !item.bot;
      if (filter === "bots") return item.bot;
      if (item.bot && !item.groupId && !needle) return false;
      if (filter === "groups") return item.kind === "group";
      if (filter === "unread") return item.unread > 0 || item.markedUnread;
      return true;
    };
    const filtered = conversations.filter(matches);
    // Searching looks through hidden conversations too, so nothing gets lost.
    // People you blocked only turn up in a search.
    return {
      visible: needle ? filtered : filtered.filter((item) => !item.hidden && !item.blocked),
      hidden: needle ? [] : filtered.filter((item) => item.hidden && !item.blocked),
    };
  }, [conversations, query, filter, users]);

  useRowReorderAnimation(listRef, visible.map((item) => item.key).join("|"));

  if (!server) return null;

  const toggle = (list: "pinned" | "hidden", key: string) => {
    const current = server.prefs[list];
    void session().updatePreferences({
      [list]: current.includes(key) ? current.filter((item) => item !== key) : [...current, key],
    });
  };

  const rowEntries = (item: ConversationView): MenuEntry[] => [
    {
      label: item.pinned ? t("conversations.menu.unpin") : t("conversations.menu.pin"),
      icon: item.pinned ? <PinOff size={15} /> : <Pin size={15} />,
      onSelect: () => toggle("pinned", item.key),
    },
    ...(item.unread > 0 || item.markedUnread
      ? [{ label: t("conversations.menu.markRead"), icon: <CheckCheck size={15} />, onSelect: () => void session().markChatRead(item.key) }]
      : item.groupId
        ? [{ label: t("conversations.menu.markUnread"), icon: <MessageSquareDot size={15} />, onSelect: () => void session().setMarkedUnread(item.key, true) }]
        : []),
    item.muted
      ? { label: t("conversations.menu.unmute"), icon: <Volume2 size={15} />, onSelect: () => void session().unmute(item.key) }
      : { label: t("conversations.menu.mute"), icon: <VolumeX size={15} />, submenu: muteEntries((until) => void session().mute(item.key, until)) },
    {
      label: item.hidden ? t("conversations.menu.show") : t("conversations.menu.hide"),
      icon: item.hidden ? <Eye size={15} /> : <EyeOff size={15} />,
      onSelect: () => toggle("hidden", item.key),
    },
  ];

  const headerEntries: MenuEntry[] = [
    { label: t("conversations.menu.invite"), icon: <LinkIcon size={15} />, onSelect: () => setOverlay({ type: "invite" }) },
    ...(makesGroups ? [{ label: t("conversations.newGroup"), icon: <UsersRound size={15} />, onSelect: () => setOverlay({ type: "new-group" }) }] : []),
    ...(managesAny ? [{ label: t("conversations.menu.serverSettings"), icon: <SettingsIcon size={15} />, onSelect: () => setOverlay({ type: "server-settings" }) }] : []),
    { separator: true },
    {
      label: t("conversations.menu.leave"),
      icon: <LogOut size={15} />,
      danger: true,
      onSelect: () => setOverlay({ type: "server-settings", section: "leave" }),
    },
  ];

  const showsChannels = server.channels.length > 0 || makesChannels;
  const filters: { id: Filter; label: string }[] = [
    { id: "all", label: t("conversations.filters.all") },
    ...(showsChannels ? [{ id: "channels" as const, label: t("conversations.filters.channels") }] : []),
    { id: "people", label: t("conversations.filters.people") },
    ...(conversations.some((item) => item.bot) ? [{ id: "bots" as const, label: t("conversations.filters.bots") }] : []),
    { id: "groups", label: t("conversations.filters.groups") },
    { id: "unread", label: t("conversations.filters.unread") },
  ];

  const renderRow = (item: ConversationView) => (
    <ErrorBoundary
      key={item.key}
      fallback={
        <button className="conv-row" onClick={() => selectConversation(item.key)}>
          <span className="conv-body">
            <span className="conv-title truncate">{t("conversations.row.broken")}</span>
          </span>
        </button>
      }
    >
      <ConversationRow
        item={item}
        active={server.activeKey === item.key}
        peer={item.peerId ? (users[item.peerId] ?? null) : null}
        typing={item.groupId ? typingLine(item, server.typing[item.groupId], users, selfId) : null}
        call={!!item.groupId && !!server.calls[item.groupId]}
        preview={previewFor(item.lastMessage, users, selfId, item.kind)}
        readUpTo={ownLast(item, selfId) ? readUpToOf(item, selfId) : null}
        isSaved={item.peerId === selfId}
        onSelect={selectConversation}
        onMenu={onRowMenu}
      />
    </ErrorBoundary>
  );

  return (
    <>
      <header className="sidebar-head">
        <button
          className="server-title"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setHeaderMenu({ x: rect.left, y: rect.bottom + 4 });
          }}
        >
          <span className="truncate">{server.entry.name}</span>
          <ChevronDown size={15} />
        </button>
        {/* The connection shows here, as in Telegram's web app. */}
        <ConnectionStatus />
        {makesGroups && (
          <Tooltip text={t("conversations.newGroup")}>
            <button className="icon-btn" onClick={() => setOverlay({ type: "new-group" })} aria-label={t("conversations.newGroup")}>
              <SquarePen size={17} />
            </button>
          </Tooltip>
        )}
      </header>

      {/* For admins alone, whichever chat is open, until the disk has room again. */}
      <StorageBanner />

      <div className="sidebar-search">
        <div className="input-wrap search-wrap">
          <Search size={14} className="faint" />
          <input
            id="conversation-search"
            className="input"
            placeholder={t("common.search")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setQuery("");
                event.currentTarget.blur();
                refocusComposer();
              }
            }}
            aria-label={t("conversations.search.label")}
          />
          {query && (
            <button className="icon-btn is-small" onClick={() => setQuery("")} aria-label={t("conversations.search.clear")}>
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      <div className={`filter-tabs${filters.length > 5 ? " is-tight" : ""}`} role="tablist">
        {filters.map((item) => (
          <button key={item.id} role="tab" aria-selected={filter === item.id} className={`filter-tab${filter === item.id ? " is-active" : ""}`} onClick={() => setFilter(item.id)}>
            {item.label}
          </button>
        ))}
      </div>

      <div className="conv-list" ref={listRef}>
        {(filter === "all" || filter === "channels") && <ChannelSections query={query} />}
        {visible.map(renderRow)}
        {messageHits.length > 0 && (
          <div className="message-hits">
            <h4>{t("conversations.search.messages")}</h4>
            {messageHits.map((hit) => {
              const conversation = findConversation(server, hit.conversationKey);
              const sender = users[hit.message.senderId];
              return (
                <button
                  key={hit.message.id}
                  className="hit-row"
                  onClick={() => {
                    selectConversation(hit.conversationKey);
                    setTimeout(() => void jumpToMessage(hit.message.groupId, hit.message.id, hit.message.seq), 60);
                  }}
                >
                  <Avatar name={sender?.displayName ?? "?"} seed={hit.message.senderId} avatar={sender?.avatar} size={36} />
                  <span className="conv-body">
                    <span className="conv-line">
                      <span className="conv-title truncate">{conversation?.title ?? t("conversations.search.untitled")}</span>
                      <span className="conv-time">{formatListTime(hit.message.createdAt)}</span>
                    </span>
                    <span className="conv-preview truncate">{plainText(hit.message.text)}</span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
        {visible.length === 0 && hidden.length === 0 && messageHits.length === 0 && filter !== "channels" && !(query && searching) && (
          <div className="empty-state" style={{ padding: "32px 20px" }}>
            <p>{query ? t("conversations.empty.noMatch") : filter === "unread" ? t("conversations.empty.caughtUp") : filter === "groups" ? t("conversations.empty.noGroups") : t("conversations.empty.quiet")}</p>
            {!query && filter !== "unread" && (filter !== "groups" || makesGroups) && (
              <button className="btn btn-small" onClick={() => setOverlay({ type: filter === "groups" ? "new-group" : "invite" })}>
                {filter === "groups" ? t("conversations.empty.createGroup") : t("conversations.menu.invite")}
              </button>
            )}
          </div>
        )}
        {hidden.length > 0 && (
          <div className="hidden-section">
            <button className={`hidden-toggle${showHidden ? " is-open" : ""}`} onClick={() => setShowHidden(!showHidden)}>
              <ChevronRight size={14} />
              {t("conversations.hidden", { count: hidden.length })}
            </button>
            {showHidden && hidden.map(renderRow)}
          </div>
        )}
      </div>

      <AnimatePresence>
        {headerMenu && <PopupMenu key="server-menu" x={headerMenu.x} y={headerMenu.y} entries={headerEntries} onClose={() => setHeaderMenu(null)} />}
        {rowMenu.menu && menuItem && <PopupMenu key="row-menu" x={rowMenu.menu.x} y={rowMenu.menu.y} entries={rowEntries(menuItem)} onClose={rowMenu.close} />}
      </AnimatePresence>
    </>
  );
}
