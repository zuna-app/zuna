import type { GroupMemberView, RoleView, UserView } from "@zuna/core";
import { Crown, MessageCircle, UserRound } from "lucide-react";
import { memo, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { Avatar, BotBadge, PopupMenu, Tooltip, useContextMenu } from "@/components/ui";
import { nameColor } from "@/lib/format";
import { roleColour, roleName, roleOf } from "@/lib/roles";
import { activeServerOf, useApp } from "@/state/store";
import { t } from "@/lib/i18n";

const byName = (a: UserView, b: UserView) => a.displayName.localeCompare(b.displayName);

const NO_ROLES: RoleView[] = [];

const MemberRow = memo(function MemberRow({ user, online, colour }: { user: UserView; online: boolean; colour?: number }) {
  const menu = useContextMenu();
  const openProfile = () => useApp.getState().setOverlay({ type: "verify", userId: user.id });
  return (
    <>
      <button className={`member-item${online ? "" : " is-offline"}${menu.menu ? " is-menu-open" : ""}`} onClick={openProfile} onContextMenu={menu.open}>
        <Avatar name={user.displayName} seed={user.id} avatar={user.avatar} size={32} online={online && !user.bot} />
        <span className="member-name truncate" style={{ color: roleColour(colour) ?? nameColor(user.id) }}>
          {user.displayName}
        </span>
        {user.bot && <BotBadge />}
        {user.role === "owner" && (
          <Tooltip text={t("channels.members.owner")}>
            <Crown size={14} className="member-crown" aria-label={t("channels.members.owner")} />
          </Tooltip>
        )}
      </button>
      {menu.menu && (
        <PopupMenu
          x={menu.menu.x}
          y={menu.menu.y}
          onClose={menu.close}
          entries={[
            { label: t("channels.members.profile"), icon: <UserRound size={15} />, onSelect: openProfile },
            ...(user.isSelf ? [] : [{ label: t("channels.members.message"), icon: <MessageCircle size={15} />, onSelect: () => useApp.getState().selectConversation(`user:${user.id}`) }]),
          ]}
        />
      )}
    </>
  );
});

/**
 * Who can read a channel, which is everyone on the server, or, when Member doesn't see it, those
 * whose role does, who are its roster, as Discord lists them on the right: those online first,
 * then the rest, faded. A bot only reads the channels it was given, so the bots listed are the
 * ones in this channel, by themselves.
 */
export function MemberList({ members, groupId }: { members: GroupMemberView[]; groupId: string | null }) {
  const everyone = useApp(
    useShallow((state) => {
      const server = activeServerOf(state);
      const forSome = !!server?.channels.find((channel) => channel.id === groupId)?.restricted;
      const inRoster = new Set(members.map((member) => member.userId));
      return Object.values(server?.users ?? {}).filter((user) => !user.banned && !user.deleted && (!forSome || inRoster.has(user.id)));
    }),
  );
  const [online, offline, bots] = useMemo(() => {
    const users = everyone.filter((user) => !user.bot);
    const here = users.filter((user) => user.online || user.isSelf).sort(byName);
    const inChannel = new Set(members.map((member) => member.userId));
    return [here, users.filter((user) => !here.includes(user)).sort(byName), everyone.filter((user) => user.bot && inChannel.has(user.id)).sort(byName)];
  }, [everyone, members]);
  // Those online stand under their role, in the roles' order, as Discord's do, and Member's under Online.
  const roles = useApp((state) => activeServerOf(state)?.roles ?? NO_ROLES);
  const sections = useMemo(() => {
    const server = { roles };
    const byRole = new Map<string, UserView[]>();
    for (const user of online) {
      const role = roleOf(server, user);
      const id = !role || role.builtin === "member" ? "member" : role.id;
      byRole.set(id, [...(byRole.get(id) ?? []), user]);
    }
    const ranked = roles.filter((role) => role.builtin !== "member" && byRole.has(role.id));
    const rest = byRole.get("member") ?? [];
    return [
      ...ranked.map((role) => ({ key: role.id, title: t("channels.members.role", { name: roleName(role), count: byRole.get(role.id)!.length }), users: byRole.get(role.id)! })),
      ...(rest.length ? [{ key: "member", title: t("channels.members.online", { count: rest.length }), users: rest }] : []),
    ];
  }, [online, roles]);
  const colourOf = (user: UserView) => roleOf({ roles }, user)?.colour;
  return (
    <aside className="member-list" aria-label={t("channels.members.title")}>
      {bots.length > 0 && <h3 className="member-group">{t("channels.members.bots", { count: bots.length })}</h3>}
      {bots.map((user) => (
        <MemberRow key={user.id} user={user} online />
      ))}
      {sections.map(({ key, title, users }) => (
        <div key={key}>
          <h3 className="member-group">{title}</h3>
          {users.map((user) => (
            <MemberRow key={user.id} user={user} online colour={colourOf(user)} />
          ))}
        </div>
      ))}
      {offline.length > 0 && <h3 className="member-group">{t("channels.members.offline", { count: offline.length })}</h3>}
      {offline.map((user) => (
        <MemberRow key={user.id} user={user} online={false} colour={colourOf(user)} />
      ))}
    </aside>
  );
}
