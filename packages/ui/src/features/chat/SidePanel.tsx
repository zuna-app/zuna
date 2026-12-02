import type { ConversationView, GroupMay, ReportReason } from "@zuna/core";
import {
  AtSign,
  Ban,
  BadgeCheck,
  Bell,
  BellOff,
  Camera,
  ChevronLeft,
  Crown,
  Eye,
  EyeOff,
  Flag,
  Lock,
  LogOut,
  Pin,
  PinOff,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Timer,
  Trash2,
  UserMinus,
  UserPlus,
  X,
  Check,
  Pencil,
} from "lucide-react";
import { useRef, useState } from "react";
import { Avatar, BotBadge, Field, PopupMenu, Switch, Tooltip, useAction } from "@/components/ui";
import { timerEntries, timerText } from "@/lib/disappearing";
import { LastSeen } from "@/lib/last-seen";
import { prepareAvatar } from "@/lib/media";
import { muteEntries, mutedUntilText } from "@/lib/mute";
import { REPORT_REASON_LABELS } from "@/lib/report";
import { useActiveServer, useApp } from "@/state/store";
import { SharedMediaContent, SharedMediaRows, sharedTitle } from "./SharedMedia";
import { PinsContent, SearchContent } from "./SidePanelMessages";
import { t } from "@/lib/i18n";
import { mayIn, mayOn, roleColour, roleName, roleOf } from "@/lib/roles";
import { RoleDot } from "@/features/overlays/RolesSection";

export function SidePanel({ conversation }: { conversation: ConversationView }) {
  const panel = useApp((state) => state.panel);
  const setPanel = useApp((state) => state.setPanel);
  return (
    <aside className="side-panel">
      <div className="side-panel-inner">
        <header className="side-head">
          {panel?.type === "media" ? (
            <h3 className="row" style={{ gap: 4 }}>
              <button className="icon-btn is-small" onClick={() => setPanel({ type: "info" })} aria-label={t("details.back")}>
                <ChevronLeft size={17} />
              </button>
              {sharedTitle(panel.kind)}
            </h3>
          ) : (
            <h3>
              {panel?.type === "search"
                ? conversation.kind === "channel"
                  ? t("channels.header.search")
                  : t("chat.header.search")
                : panel?.type === "pins"
                  ? t("chat.pinned")
                  : conversation.kind === "group"
                    ? t("details.groupTitle")
                    : conversation.kind === "channel"
                      ? t("channels.header.details")
                      : t("chat.header.details")}
            </h3>
          )}
          <button className="icon-btn is-small" onClick={() => setPanel(null)} aria-label={t("common.close")}>
            <X size={16} />
          </button>
        </header>
        {panel?.type === "info" && <InfoContent conversation={conversation} />}
        {panel?.type === "search" && <SearchContent conversation={conversation} />}
        {panel?.type === "pins" && <PinsContent conversation={conversation} />}
        {panel?.type === "media" && <SharedMediaContent key={panel.kind} conversation={conversation} kind={panel.kind} />}
      </div>
    </aside>
  );
}

function PreferenceRows({ conversation }: { conversation: ConversationView }) {
  const server = useActiveServer();
  const session = useApp((state) => state.session);
  const [muteMenu, setMuteMenu] = useState<{ x: number; y: number } | null>(null);
  const toggle = (list: "pinned" | "hidden") => {
    const current = server!.prefs[list];
    void session().updatePreferences({
      [list]: current.includes(conversation.key) ? current.filter((item) => item !== conversation.key) : [...current, conversation.key],
    });
  };
  return (
    <div className="side-section">
      <div className="side-row">
        {conversation.muted ? <BellOff size={17} /> : <Bell size={17} />}
        <span className="grow">
          {t("details.notifications")}
          {conversation.mutedUntil && <span className="side-row-hint">{mutedUntilText(conversation.mutedUntil)}</span>}
        </span>
        <span
          onClickCapture={(event) => {
            // Turning them off asks for how long.
            if (conversation.muted) return;
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            setMuteMenu({ x: rect.right, y: rect.bottom + 4 });
          }}
        >
          <Switch on={!conversation.muted} onChange={() => void session().unmute(conversation.key)} label={t("details.notifications")} />
        </span>
        {muteMenu && (
          <PopupMenu
            x={muteMenu.x}
            y={muteMenu.y}
            alignRight
            entries={muteEntries((until) => void session().mute(conversation.key, until))}
            onClose={() => setMuteMenu(null)}
          />
        )}
      </div>
      {conversation.kind === "group" && (
        <div className="side-row">
          <AtSign size={17} />
          <span className="grow">
            {t("details.mentionsOnly")}
            <span className="side-row-hint">{t("details.mentionsOnlyHint")}</span>
          </span>
          <Switch on={conversation.mentionsOnly} onChange={(on) => void session().setMentionsOnly(conversation.key, on)} label={t("details.mentionsOnly")} />
        </div>
      )}
      <button className="side-row is-button" onClick={() => toggle("pinned")}>
        {conversation.pinned ? <PinOff size={17} /> : <Pin size={17} />}
        <span className="grow">{conversation.pinned ? t("details.unpinFromTop") : t("details.pinToTop")}</span>
      </button>
      <button className="side-row is-button" onClick={() => toggle("hidden")}>
        {conversation.hidden ? <Eye size={17} /> : <EyeOff size={17} />}
        <span className="grow">{conversation.hidden ? t("details.showInList") : t("details.hideFromList")}</span>
      </button>
    </div>
  );
}

/**
 * How long messages sent here last. In a direct message either person can change
 * it, and in a group its admins. Shown once the chat has started.
 */
function DisappearingRow({ conversation, canChange }: { conversation: ConversationView; canChange: boolean }) {
  const session = useApp((state) => state.session);
  const { run } = useAction();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  if (!conversation.groupId || !conversation.ready) return null;
  const label = (
    <>
      <Timer size={17} />
      <span className="grow">
        {t("details.disappearing.title")}
        <span className="side-hint">
          {conversation.disappearAfter > 0
            ? t("details.disappearing.on", { time: timerText(conversation.disappearAfter) })
            : t("details.disappearing.off")}
        </span>
      </span>
      <span className="faint">{timerText(conversation.disappearAfter)}</span>
    </>
  );
  return (
    <div className="side-section">
      {canChange ? (
        <button
          className="side-row is-button"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setMenu({ x: rect.right, y: rect.bottom + 4 });
          }}
        >
          {label}
        </button>
      ) : (
        <div className="side-row">{label}</div>
      )}
      {menu && (
        <PopupMenu
          x={menu.x}
          y={menu.y}
          alignRight
          entries={timerEntries(conversation.disappearAfter, (seconds) => void run(() => session().setDisappearing(conversation.groupId!, seconds)))}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

function InfoContent({ conversation }: { conversation: ConversationView }) {
  const server = useActiveServer();
  const setOverlay = useApp((state) => state.setOverlay);
  const peer = conversation.peerId ? server?.users[conversation.peerId] : null;
  const isSelf = conversation.peerId === server?.self?.userId;

  if (conversation.kind === "channel") return <ChannelInfo conversation={conversation} />;
  if (conversation.kind === "group") return <GroupInfo conversation={conversation} />;

  return (
    <div className="side-body">
      <div className="profile-card">
        <Avatar name={conversation.title} seed={conversation.peerId ?? ""} avatar={conversation.avatar} size={80} online={peer?.online} />
        <h2>{isSelf ? peer?.displayName : conversation.title}</h2>
        {peer && !peer.deleted && <p className="muted">@{peer.username}</p>}
        {peer && !peer.deleted && server && (() => {
          // Their role, but Member's, which everyone without another holds.
          const role = roleOf(server, peer);
          return role && role.builtin !== "member" && (
            <span className="role-chip" style={{ color: roleColour(role.colour) }}>
              <RoleDot colour={role.colour} size={8} /> {roleName(role)}
            </span>
          );
        })()}
        {peer && !isSelf && (
          <p className={peer.online ? "profile-online" : "faint"} style={{ fontSize: 12.5 }}>
            {peer.deleted ? t("chat.header.deleted") : peer.bot ? <BotBadge /> : peer.online ? t("chat.header.online") : <LastSeen at={peer.lastSeenAt} hidden={peer.hidesLastSeen} full />}
          </p>
        )}
        {peer?.bot && !peer.deleted && (
          <p className="faint" style={{ fontSize: 12.5, textAlign: "center" }}>
            {peer.bot.ownerId === server?.self?.userId ? t("details.bot.yours") : t("details.bot.theirs", { name: server?.users[peer.bot.ownerId]?.displayName ?? t("common.someone") })}
          </p>
        )}
        {peer?.bio && <p className="profile-bio selectable">{peer.bio}</p>}
      </div>
      {peer && !isSelf && !peer.deleted && (
        <div className="side-section">
          <h4>{t("details.encryption.title")}</h4>
          <button className={`trust-card trust-${peer.trust}`} onClick={() => setOverlay({ type: "verify", userId: peer.id })}>
            {peer.trust === "verified" ? <ShieldCheck size={20} /> : peer.trust === "changed" ? <ShieldAlert size={20} /> : <Shield size={20} />}
            <span className="grow">
              <b>{peer.trust === "verified" ? t("details.encryption.verified") : peer.trust === "changed" ? t("details.encryption.changed") : t("details.encryption.notVerified")}</b>
              <span>{peer.trust === "verified" ? t("details.encryption.verifiedHint") : t("details.encryption.compareHint")}</span>
            </span>
          </button>
        </div>
      )}
      <SharedMediaRows conversation={conversation} />
      <DisappearingRow conversation={conversation} canChange />
      <PreferenceRows conversation={conversation} />
      {peer && !isSelf && !peer.deleted && (
        <div className="side-section">
          <BlockRow userId={peer.id} name={peer.displayName} />
          {!peer.banned && <ReportRow userId={peer.id} name={peer.displayName} />}
        </div>
      )}
    </div>
  );
}

/**
 * Reporting someone to the server's admins, last in their profile. The admins learn
 * whom and why, never what was said nor who reported them.
 */
function ReportRow({ userId, name }: { userId: string; name: string }) {
  const session = useApp((state) => state.session);
  const toast = useApp((state) => state.toast);
  const reported = useActiveServer()?.prefs.reported?.includes(userId) ?? false;
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const { run } = useAction();
  if (reported) {
    return (
      <div className="side-row">
        <Flag size={17} />
        <span className="grow faint">{t("details.report.done")}</span>
      </div>
    );
  }
  return (
    <>
      <button
        className="side-row is-button is-danger"
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          setMenu({ x: rect.left, y: rect.bottom + 4 });
        }}
      >
        <Flag size={17} />
        <span className="grow">
          {t("details.report.title", { name })}
          <span className="side-row-hint">{t("details.report.hint")}</span>
        </span>
      </button>
      {menu && (
        <PopupMenu
          x={menu.x}
          y={menu.y}
          entries={Object.entries(REPORT_REASON_LABELS).map(([reason, label]) => ({
            label,
            onSelect: () =>
              void run(async () => {
                await session().reportUser(userId, reason as ReportReason);
                toast(t("details.report.done"));
              }),
          }))}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
}

/** Blocking someone, or unblocking them. Nobody is told, so it needs no warning. */
function BlockRow({ userId, name }: { userId: string; name: string }) {
  const session = useApp((state) => state.session);
  const blocked = useActiveServer()?.prefs.blocked?.includes(userId) ?? false;
  const { run } = useAction();
  return (
    <button className={`side-row is-button${blocked ? "" : " is-danger"}`} onClick={() => void run(() => session().setBlocked(userId, !blocked))}>
      <Ban size={17} />
      <span className="grow">
        {blocked ? t("details.block.unblock", { name }) : t("details.block.block", { name })}
        {!blocked && <span className="side-row-hint">{t("details.block.hint")}</span>}
      </span>
    </button>
  );
}

/** What a group's roster can let its members who aren't admins do, in order, with what each is called and does. */
const MEMBERS_MAY: { name: GroupMay; label: () => string; hint: () => string }[] = [
  { name: "send", label: () => t("details.group.maySend"), hint: () => t("details.group.maySendHint") },
  { name: "pin", label: () => t("details.group.mayPin"), hint: () => t("details.group.mayPinHint") },
  { name: "add", label: () => t("details.group.mayAdd"), hint: () => t("details.group.mayAddHint") },
  { name: "details", label: () => t("details.group.mayDetails"), hint: () => t("details.group.mayDetailsHint") },
];

/** What a group's members who aren't admins may do, for its admins, who alone change it, in its roster. */
function MembersMayRows({ conversation }: { conversation: ConversationView }) {
  const session = useApp((state) => state.session);
  const { busy, run } = useAction();
  const may = conversation.memberMay ?? [];
  const set = (name: GroupMay, on: boolean) => {
    const next = on ? [...may, name] : may.filter((item) => item !== name);
    void run(() => session().setGroupMay(conversation.groupId!, next));
  };
  return (
    <div className="side-section">
      <h4>{t("details.group.membersMay")}</h4>
      <p className="side-hint" style={{ padding: "0 8px 6px" }}>{t("details.group.membersMayHint")}</p>
      {MEMBERS_MAY.map((item) => (
        <div key={item.name} className="side-row">
          <span className="grow">
            {item.label()}
            <span className="side-hint">{item.hint()}</span>
          </span>
          <Switch on={may.includes(item.name)} onChange={(on) => !busy && set(item.name, on)} label={item.label()} />
        </div>
      ))}
    </div>
  );
}

/** A channel's details: what it's for, and what's been shared there. Who's in it is everyone. */
function ChannelInfo({ conversation }: { conversation: ConversationView }) {
  const server = useActiveServer();
  const session = useApp((state) => state.session);
  const setOverlay = useApp((state) => state.setOverlay);
  const [muteMenu, setMuteMenu] = useState<{ x: number; y: number } | null>(null);
  const mayEdit = mayOn(server, "channels.manage");
  const restricted = !!server?.channels.find((channel) => channel.id === conversation.groupId)?.restricted;
  return (
    <div className="side-body">
      <div className="side-section">
        <h3 style={{ padding: "4px 8px" }}>#{conversation.title}</h3>
        {conversation.description && <p className="side-hint selectable" style={{ padding: "0 8px 6px" }}>{conversation.description}</p>}
        {mayEdit && (
          <button className="side-row is-button" onClick={() => setOverlay({ type: "channel", channelId: conversation.groupId! })}>
            <Pencil size={17} />
            <span className="grow">{t("channels.edit")}</span>
          </button>
        )}
        <button
          className="side-row is-button"
          onClick={(event) => {
            if (conversation.muted) {
              void session().unmute(conversation.key);
              return;
            }
            const rect = event.currentTarget.getBoundingClientRect();
            setMuteMenu({ x: rect.right, y: rect.bottom + 4 });
          }}
        >
          {conversation.muted ? <BellOff size={17} /> : <Bell size={17} />}
          <span className="grow">
            {conversation.muted ? t("details.channel.unmute") : t("details.channel.mute")}
            <span className="side-row-hint">{conversation.muted ? t("details.channel.mutedHint") : t("details.channel.unmutedHint")}</span>
          </span>
        </button>
        {muteMenu && <PopupMenu x={muteMenu.x} y={muteMenu.y} alignRight entries={muteEntries((until) => void session().mute(conversation.key, until))} onClose={() => setMuteMenu(null)} />}
      </div>
      <SharedMediaRows conversation={conversation} />
      <div className="side-section">
        <div className="side-row">
          <Lock size={17} />
          <span className="grow">
            {t("details.channel.encrypted")}
            <span className="side-row-hint">{restricted ? t("details.channel.rolesRead") : t("details.channel.everyoneReads")}</span>
          </span>
        </div>
      </div>
    </div>
  );
}

function GroupInfo({ conversation }: { conversation: ConversationView }) {
  const server = useActiveServer();
  const session = useApp((state) => state.session);
  const setOverlay = useApp((state) => state.setOverlay);
  const selectConversation = useApp((state) => state.selectConversation);
  const { run } = useAction();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(conversation.title);
  const [description, setDescription] = useState(conversation.description);
  const [memberMenu, setMemberMenu] = useState<{ x: number; y: number; userId: string } | null>(null);
  const avatarInput = useRef<HTMLInputElement>(null);
  const selfId = server?.self?.userId ?? "";
  // What this person may do here is the core's to say: a group's admins may do everything.
  const mayDetails = mayIn(conversation, "group.details");
  const mayAdd = mayIn(conversation, "group.add");
  const mayManage = mayIn(conversation, "group.manage");
  const groupId = conversation.groupId!;

  const members = [...conversation.members].sort((a, b) => {
    if (a.role !== b.role) return a.role === "admin" ? -1 : 1;
    return (server?.users[a.userId]?.displayName ?? "").localeCompare(server?.users[b.userId]?.displayName ?? "");
  });

  const saveDetails = async () => {
    await run(() => session().updateGroupMeta(groupId, { name: name.trim() || conversation.title, description }));
    setEditing(false);
  };

  return (
    <div className="side-body">
      <div className="profile-card">
        <div className="avatar-edit">
          <Avatar name={conversation.title} seed={groupId} avatar={conversation.avatar} size={80} />
          {mayDetails && (
            <>
              <button className="avatar-edit-button" onClick={() => avatarInput.current?.click()} aria-label={t("details.group.changePicture")}>
                <Camera size={18} />
              </button>
              <input
                ref={avatarInput}
                type="file"
                accept="image/*"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void run(async () => session().updateGroupMeta(groupId, {}, await prepareAvatar(file)));
                  event.target.value = "";
                }}
              />
            </>
          )}
        </div>
        {editing ? (
          <div className="col" style={{ width: "100%" }}>
            <Field label={t("details.group.name")} value={name} maxLength={80} onChange={(event) => setName(event.target.value)} autoFocus />
            <Field label={t("details.group.description")} value={description} maxLength={300} onChange={(event) => setDescription(event.target.value)} />
            <div className="row">
              <button className="btn btn-small grow" onClick={() => setEditing(false)}>{t("common.cancel")}</button>
              <button className="btn btn-small btn-primary grow" onClick={saveDetails}>{t("common.save")}</button>
            </div>
          </div>
        ) : (
          <>
            <h2 className="row" style={{ gap: 6 }}>
              {conversation.title}
              {mayDetails && (
                <button className="icon-btn is-small" onClick={() => setEditing(true)} aria-label={t("details.group.edit")}>
                  <Pencil size={14} />
                </button>
              )}
            </h2>
            {conversation.description && <p className="profile-bio selectable">{conversation.description}</p>}
          </>
        )}
      </div>

      <div className="notice">
        <Lock size={15} />
        <span>{t("details.group.serverSees")}</span>
      </div>

      <SharedMediaRows conversation={conversation} />

      <div className="side-section">
        <h4 className="row" style={{ justifyContent: "space-between" }}>
          {t("details.group.members", { count: conversation.members.length })}
          {mayAdd && (
            <Tooltip text={t("details.group.addPeople")}>
              <button className="icon-btn is-small" onClick={() => setOverlay({ type: "add-members", groupId })} aria-label={t("details.group.addPeople")}>
                <UserPlus size={15} />
              </button>
            </Tooltip>
          )}
        </h4>
        {members.map((member) => {
          const user = server?.users[member.userId];
          const name = user?.displayName ?? t("chat.unknown");
          return (
            <button
              key={member.userId}
              className="member-row"
              onClick={(event) => {
                if (member.userId === selfId) return;
                setMemberMenu({ x: event.clientX, y: event.clientY, userId: member.userId });
              }}
            >
              <Avatar name={name} seed={member.userId} avatar={user?.avatar} size={36} online={user?.online} />
              <span className="grow">
                <span className="truncate" style={{ display: "block", fontWeight: 550 }}>
                  {name}
                  {user?.bot && <> <BotBadge /></>}
                  {member.userId === selfId && <span className="faint"> {t("details.group.you")}</span>}
                </span>
                <span className="faint truncate" style={{ display: "block", fontSize: 12 }}>
                  {member.notOnRoster ? t("details.group.notOnRoster") : member.noKeys ? t("details.group.noKeys") : `@${user?.username}`}
                </span>
              </span>
              {member.notOnRoster && <ShieldAlert size={14} className="conv-warning" aria-label={t("details.group.notListed")} />}
              {member.role === "admin" && <Crown size={13} className="faint" aria-label={t("details.group.admin")} />}
              {user?.trust === "verified" && <BadgeCheck size={14} className="conv-verified" aria-label={t("details.encryption.verified")} />}
            </button>
          );
        })}
      </div>

      <DisappearingRow conversation={conversation} canChange={mayManage} />

      {mayManage && (
        <div className="side-section">
          <div className="side-row">
            <Eye size={17} />
            <span className="grow">
              {t("details.group.history")}
              <span className="side-hint">{t("details.group.historyHint")}</span>
            </span>
            <Switch
              on={conversation.historyVisible}
              onChange={(value) => void run(() => session().updateGroupMeta(groupId, {}, undefined, value))}
              label={t("details.group.history")}
            />
          </div>
        </div>
      )}

      {mayManage && <MembersMayRows conversation={conversation} />}

      <PreferenceRows conversation={conversation} />

      <div className="side-section">
        <button
          className="side-row is-button is-danger"
          onClick={() =>
            void run(async () => {
              await session().leaveGroup(groupId);
              selectConversation(null);
            })
          }
        >
          <LogOut size={17} />
          <span className="grow">{t("details.group.leave")}</span>
        </button>
        {mayManage && (
          <button
            className="side-row is-button is-danger"
            onClick={() =>
              void run(async () => {
                await session().deleteGroup(groupId);
                selectConversation(null);
              })
            }
          >
            <Trash2 size={17} />
            <span className="grow">{t("details.group.delete")}</span>
          </button>
        )}
      </div>

      {memberMenu && (
        <PopupMenu
          x={memberMenu.x}
          y={memberMenu.y}
          onClose={() => setMemberMenu(null)}
          entries={[
            { label: t("channels.members.message"), icon: <Check size={15} />, onSelect: () => selectConversation(`user:${memberMenu.userId}`) },
            { label: t("details.member.verify"), icon: <Shield size={15} />, onSelect: () => setOverlay({ type: "verify", userId: memberMenu.userId }) },
            ...(memberMenu.userId !== selfId
              ? [
                  server?.prefs.blocked?.includes(memberMenu.userId)
                    ? { label: t("composer.disabled.unblock"), icon: <Ban size={15} />, onSelect: () => void run(() => session().setBlocked(memberMenu.userId, false)) }
                    : { label: t("details.member.block"), icon: <Ban size={15} />, onSelect: () => void run(() => session().setBlocked(memberMenu.userId, true)) },
                ]
              : []),
            ...(mayManage
              ? [
                  {
                    label: conversation.members.find((item) => item.userId === memberMenu.userId)?.role === "admin" ? t("details.member.removeAdmin") : t("details.member.makeAdmin"),
                    icon: <Crown size={15} />,
                    onSelect: () => {
                      const role = conversation.members.find((item) => item.userId === memberMenu.userId)?.role === "admin" ? "member" : "admin";
                      void run(() => session().setGroupRole(groupId, memberMenu.userId, role));
                    },
                  },
                  { separator: true },
                  {
                    label: t("details.member.remove"),
                    icon: <UserMinus size={15} />,
                    danger: true,
                    onSelect: () => void run(() => session().removeMember(groupId, memberMenu.userId)),
                  },
                ]
              : []),
          ]}
        />
      )}
    </div>
  );
}
