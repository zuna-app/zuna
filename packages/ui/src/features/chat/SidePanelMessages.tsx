// The side panel's search and pinned messages, which list messages alike (ResultRow).

import type { Attachment, ConversationView, MessageView, SearchResult } from "@zuna/core";
import { attachmentKind } from "@zuna/core/media";
import { plainText } from "@zuna/core/plain-text";
import { Pin, PinOff, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Avatar, Tooltip, useAction } from "@/components/ui";
import { formatFull, formatListTime, nameColor } from "@/lib/format";
import { t } from "@/lib/i18n";
import { loadsByItself, useDecryptedUrl } from "@/lib/media";
import { useActiveServer, useApp } from "@/state/store";

/** A message found or pinned. A pinned one shows its first photo under the name, above its text. */
function ResultRow({ message, onOpen, action, photo = false }: { message: MessageView; onOpen: () => void; action?: React.ReactNode; photo?: boolean }) {
  const server = useActiveServer();
  const sender = server?.users[message.senderId];
  const picture = photo ? message.attachments.find((attachment) => attachmentKind(attachment) === "photo") : undefined;
  return (
    <div className="result-row" role="button" tabIndex={0} onClick={onOpen} onKeyDown={(event) => event.key === "Enter" && onOpen()}>
      <Avatar name={sender?.displayName ?? "?"} seed={message.senderId} avatar={sender?.avatar} size={32} />
      <span className="grow">
        <span className="row" style={{ gap: 6 }}>
          <span className="truncate" style={{ fontWeight: 600, fontSize: 13, color: nameColor(message.senderId) }}>{sender?.displayName ?? t("chat.unknown")}</span>
          <span className="faint" style={{ fontSize: 11 }} title={formatFull(message.createdAt)}>{formatListTime(message.createdAt)}</span>
        </span>
        {picture && <PinnedPhoto attachment={picture} />}
        {(!picture || plainText(message.text)) && <span className="result-text">{plainText(message.text) || message.attachments[0]?.name || t("message.reply.attachment")}</span>}
      </span>
      {action}
    </div>
  );
}

/**
 * A photo in its own shape, as large as fits in 220 by 180 px: its tiny preview, then the photo
 * itself once it's here, loaded by itself only if it's small enough to be.
 */
function PinnedPhoto({ attachment }: { attachment: Attachment }) {
  const serverId = useApp((state) => state.activeServerId);
  const { url } = useDecryptedUrl(serverId, attachment, loadsByItself(attachment));
  const shape = attachment.width && attachment.height ? attachment.width / attachment.height : 1;
  return (
    <span className="result-photo" style={{ width: Math.min(220, 180 * shape), aspectRatio: shape }}>
      {attachment.thumb && <img className="shared-tile-thumb" src={attachment.thumb} alt="" draggable={false} />}
      {url && <img className="shared-tile-full" src={url} alt="" draggable={false} />}
    </span>
  );
}

export function SearchContent({ conversation }: { conversation: ConversationView }) {
  const session = useApp((state) => state.session);
  const jump = useApp((state) => state.jumpToMessage);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [coverage, setCoverage] = useState<{ done: number; total: number } | null>(null);
  // From a key press until its results are in, so "No messages found" waits for them.
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (!conversation.groupId || query.trim().length < 2) {
      setResults([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const [found, indexed] = await Promise.all([session().search(query, conversation.groupId!), session().searchCoverage()]);
        if (!cancelled) {
          setResults(found);
          setCoverage(indexed);
        }
      } catch {
        if (!cancelled) setResults([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 140);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, conversation.groupId, session]);

  const partial = coverage && coverage.total > 0 && coverage.done < coverage.total;

  return (
    <div className="side-body">
      <div className="input-wrap search-wrap">
        <Search size={15} className="faint" />
        <input className="input" placeholder={t("details.search.placeholder")} value={query} autoFocus onChange={(event) => setQuery(event.target.value)} aria-label={t("details.search.placeholder")} />
      </div>
      {partial && <p className="faint" style={{ fontSize: 12 }}>{t("details.search.partial")}</p>}
      {query.trim().length >= 2 && results.length === 0 && !searching && <p className="muted" style={{ textAlign: "center", padding: 18 }}>{t("details.search.none")}</p>}
      {query.trim().length < 2 && (
        <p className="faint" style={{ fontSize: 12.5, textAlign: "center", padding: "18px 10px" }}>
          {t("details.search.private")}
        </p>
      )}
      {results.map((result) => (
        <ResultRow key={result.message.id} message={result.message} onOpen={() => void jump(result.message.groupId, result.message.id, result.message.seq)} />
      ))}
    </div>
  );
}

export function PinsContent({ conversation }: { conversation: ConversationView }) {
  const session = useApp((state) => state.session);
  const jump = useApp((state) => state.jumpToMessage);
  const { run } = useAction();
  const [pins, setPins] = useState<MessageView[] | null>(null);
  const list = useApp((state) => (conversation.groupId ? state.lists[conversation.groupId] : undefined));
  const signature = list?.items.filter((item) => item.pinnedAt).map((item) => item.id).join(",") ?? "";

  useEffect(() => {
    if (!conversation.groupId) return;
    void session().loadPins(conversation.groupId).then(setPins).catch(() => setPins([]));
  }, [conversation.groupId, signature, session]);

  return (
    <div className="side-body">
      {pins?.length === 0 && (
        <div className="empty-state">
          <Pin size={22} className="empty-icon" />
          <p>{t("details.pins.empty")}</p>
        </div>
      )}
      {pins?.map((message) => (
        <ResultRow
          key={message.id}
          message={message}
          photo
          onOpen={() => void jump(message.groupId, message.id, message.seq)}
          action={
            <Tooltip text={t("message.action.unpin")}>
              <button
                className="icon-btn is-small"
                aria-label={t("message.action.unpin")}
                onClick={(event) => {
                  event.stopPropagation();
                  void run(async () => {
                    await session().setPinned(message.groupId, message.id, false);
                    setPins((current) => current?.filter((item) => item.id !== message.id) ?? null);
                  });
                }}
              >
                <PinOff size={14} />
              </button>
            </Tooltip>
          }
        />
      ))}
    </div>
  );
}
