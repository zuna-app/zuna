import type { Permission, RoleView } from "@zuna/core";
import { Check, ChevronLeft, GripVertical, Plus, Trash2 } from "lucide-react";
import { Reorder } from "motion/react";
import { useState } from "react";
import { Confirm, Field, Spinner, Switch, useAction } from "@/components/ui";
import { t } from "@/lib/i18n";
import { ROLE_COLOURS, roleColour, roleName, roleOf } from "@/lib/roles";
import { useActiveServer, useApp, type ServerState } from "@/state/store";
import { SettingRow } from "./Settings";

/** Each permission's name and what it lets someone do, in the groups a role's editor shows them in. */
const PERMISSION_GROUPS: { title: () => string; permissions: { name: Permission; label: () => string; hint: () => string }[] }[] = [
  {
    title: () => t("serverSettings.roles.groupServer"),
    permissions: [
      { name: "server.manage", label: () => t("roles.permissions.serverManage"), hint: () => t("roles.permissions.serverManageHint") },
      { name: "channels.manage", label: () => t("roles.permissions.channelsManage"), hint: () => t("roles.permissions.channelsManageHint") },
      { name: "sounds.manage", label: () => t("roles.permissions.soundsManage"), hint: () => t("roles.permissions.soundsManageHint") },
      { name: "emotes.manage", label: () => t("roles.permissions.emotesManage"), hint: () => t("roles.permissions.emotesManageHint") },
      { name: "invites.create", label: () => t("roles.permissions.invitesCreate"), hint: () => t("roles.permissions.invitesCreateHint") },
      { name: "invites.manage", label: () => t("roles.permissions.invitesManage"), hint: () => t("roles.permissions.invitesManageHint") },
      { name: "members.ban", label: () => t("roles.permissions.membersBan"), hint: () => t("roles.permissions.membersBanHint") },
      { name: "reports.view", label: () => t("roles.permissions.reportsView"), hint: () => t("roles.permissions.reportsViewHint") },
      { name: "groups.create", label: () => t("roles.permissions.groupsCreate"), hint: () => t("roles.permissions.groupsCreateHint") },
      { name: "bots.create", label: () => t("roles.permissions.botsCreate"), hint: () => t("roles.permissions.botsCreateHint") },
    ],
  },
  {
    title: () => t("serverSettings.roles.groupText"),
    permissions: [
      { name: "channel.view", label: () => t("roles.permissions.channelView"), hint: () => t("roles.permissions.channelViewHint") },
      { name: "messages.send", label: () => t("roles.permissions.messagesSend"), hint: () => t("roles.permissions.messagesSendHint") },
      { name: "messages.files", label: () => t("roles.permissions.messagesFiles"), hint: () => t("roles.permissions.messagesFilesHint") },
      { name: "messages.react", label: () => t("roles.permissions.messagesReact"), hint: () => t("roles.permissions.messagesReactHint") },
      { name: "messages.pin", label: () => t("roles.permissions.messagesPin"), hint: () => t("roles.permissions.messagesPinHint") },
      { name: "messages.moderate", label: () => t("roles.permissions.messagesModerate"), hint: () => t("roles.permissions.messagesModerateHint") },
      { name: "slow.exempt", label: () => t("roles.permissions.slowExempt"), hint: () => t("roles.permissions.slowExemptHint") },
    ],
  },
  {
    title: () => t("serverSettings.roles.groupVoice"),
    permissions: [
      { name: "voice.join", label: () => t("roles.permissions.voiceJoin"), hint: () => t("roles.permissions.voiceJoinHint") },
      { name: "voice.speak", label: () => t("roles.permissions.voiceSpeak"), hint: () => t("roles.permissions.voiceSpeakHint") },
      { name: "voice.camera", label: () => t("roles.permissions.voiceCamera"), hint: () => t("roles.permissions.voiceCameraHint") },
      { name: "voice.screen", label: () => t("roles.permissions.voiceScreen"), hint: () => t("roles.permissions.voiceScreenHint") },
      { name: "voice.sounds", label: () => t("roles.permissions.voiceSounds"), hint: () => t("roles.permissions.voiceSoundsHint") },
      { name: "voice.watch", label: () => t("roles.permissions.voiceWatch"), hint: () => t("roles.permissions.voiceWatchHint") },
      { name: "voice.moderate", label: () => t("roles.permissions.voiceModerate"), hint: () => t("roles.permissions.voiceModerateHint") },
    ],
  },
];

/** Each of the palette's colours' name, by number, for those who can't see it. */
const COLOUR_NAMES: Record<(typeof ROLE_COLOURS)[number], () => string> = {
  red: () => t("roles.colours.red"),
  orange: () => t("roles.colours.orange"),
  amber: () => t("roles.colours.amber"),
  green: () => t("roles.colours.green"),
  teal: () => t("roles.colours.teal"),
  cyan: () => t("roles.colours.cyan"),
  blue: () => t("roles.colours.blue"),
  indigo: () => t("roles.colours.indigo"),
  violet: () => t("roles.colours.violet"),
  pink: () => t("roles.colours.pink"),
  brown: () => t("roles.colours.brown"),
  grey: () => t("roles.colours.grey"),
};

/** How many people hold a role, bots aside, as they hold none. */
function holders(server: ServerState, role: RoleView): number {
  return Object.values(server.users).filter((user) => !user.bot && !user.deleted && !user.banned && roleOf(server, user)?.id === role.id).length;
}

/** A role's colour, as a dot, or a ring for none. */
export function RoleDot({ colour, size = 12 }: { colour: number; size?: number }) {
  const css = roleColour(colour);
  return <span className={`role-dot${css ? "" : " is-none"}`} style={{ width: size, height: size, background: css }} aria-hidden />;
}

function RoleRow({ server, role, onOpen, handle }: { server: ServerState; role: RoleView; onOpen?: () => void; handle?: boolean }) {
  const hint = role.builtin === "owner" ? t("serverSettings.roles.ownerHint") : role.builtin === "admin" ? t("serverSettings.roles.adminHint") : role.builtin === "member" ? t("serverSettings.roles.memberHint") : null;
  const content = (
    <>
      {handle && <GripVertical size={15} className="faint role-grip" />}
      <RoleDot colour={role.colour} />
      <span className="grow">
        <span style={{ display: "block", fontWeight: 500, color: roleColour(role.colour) }}>{roleName(role)}</span>
        <span className="faint" style={{ fontSize: 12 }}>
          {t("serverSettings.roles.people", { count: holders(server, role) })}
          {hint && ` · ${hint}`}
        </span>
      </span>
    </>
  );
  return onOpen ? (
    <button className="device-row is-button role-row" onClick={onOpen}>
      {content}
    </button>
  ) : (
    <div className="device-row role-row">{content}</div>
  );
}

/**
 * A server's roles, for its owner and admins, who alone manage them: in their order, the server's own
 * dragged into another, each opened to edit its name, colour and permissions.
 */
export function RolesSection() {
  const server = useActiveServer();
  const session = useApp((state) => state.session);
  const { busy, run } = useAction();
  const [editing, setEditing] = useState<string | null>(null);
  // While the server's own roles are dragged, the order shown; otherwise, the server's.
  const [order, setOrder] = useState<string[] | null>(null);
  if (!server) return null;
  const open = editing ? server.roles.find((role) => role.id === editing) : undefined;
  if (open) return <RoleEditor role={open} onBack={() => setEditing(null)} />;

  const own = server.roles.filter((role) => !role.builtin);
  const ids = order ?? own.map((role) => role.id);
  const byId = new Map(server.roles.map((role) => [role.id, role]));
  const builtin = (id: string) => byId.get(id);
  const create = () =>
    run(async () => {
      const member = builtin("member");
      const id = await session().createRole({ name: t("serverSettings.roles.newName"), colour: 0, permissions: member?.permissions ?? [] });
      setEditing(id);
    });
  const saveOrder = () => {
    if (!order) return;
    const wanted = order;
    void run(async () => {
      await session().orderRoles(wanted);
      setOrder(null);
    });
  };

  return (
    <>
      <h1>{t("serverSettings.sections.roles")}</h1>
      <p className="settings-lead">{t("serverSettings.roles.lead")}</p>
      <div>
        <button className="btn btn-primary" disabled={busy} onClick={create}>
          {busy ? <Spinner /> : <><Plus size={15} /> {t("serverSettings.roles.create")}</>}
        </button>
      </div>
      <div className="device-list role-list">
        {(["owner", "admin"] as const).map((id) => {
          const role = builtin(id);
          return role && <RoleRow key={id} server={server} role={role} />;
        })}
        <Reorder.Group as="div" axis="y" values={ids} onReorder={setOrder} className="role-order">
          {ids.map((id) => {
            const role = byId.get(id);
            return (
              role && (
                <Reorder.Item key={id} as="div" value={id} onDragEnd={saveOrder}>
                  <RoleRow server={server} role={role} handle={own.length > 1} onOpen={() => setEditing(id)} />
                </Reorder.Item>
              )
            );
          })}
        </Reorder.Group>
        {builtin("member") && <RoleRow server={server} role={builtin("member")!} onOpen={() => setEditing("member")} />}
      </div>
      {own.length > 1 && <p className="setting-hint">{t("serverSettings.roles.orderHint")}</p>}
    </>
  );
}

/** One role's name, colour and permissions, each saved as it's changed, and deleting it. Member's has no name or colour of its own. */
function RoleEditor({ role, onBack }: { role: RoleView; onBack: () => void }) {
  const session = useApp((state) => state.session);
  const { busy, run } = useAction();
  const [name, setName] = useState(role.name);
  const [deleting, setDeleting] = useState(false);
  const own = !role.builtin;
  const has = new Set(role.permissions);
  const toggle = (permission: Permission, on: boolean) => {
    const next = role.permissions.filter((item) => item !== permission);
    if (on) next.push(permission);
    void run(() => session().updateRole(role.id, { permissions: next }));
  };

  return (
    <>
      <button className="btn btn-ghost role-back" onClick={onBack}>
        <ChevronLeft size={16} /> {t("serverSettings.sections.roles")}
      </button>
      <h1 className="row" style={{ gap: 10 }}>
        <RoleDot colour={role.colour} size={14} />
        <span style={{ color: roleColour(role.colour) }}>{roleName(role)}</span>
      </h1>
      {role.builtin === "member" && <p className="settings-lead">{t("serverSettings.roles.memberHint")}</p>}
      {own && (
        <>
          <div className="row" style={{ alignItems: "flex-end" }}>
            <div className="grow">
              <Field label={t("serverSettings.roles.name")} value={name} maxLength={32} onChange={(event) => setName(event.target.value)} />
            </div>
            <button className="btn btn-primary" disabled={!name.trim() || name.trim() === role.name || busy} onClick={() => run(() => session().updateRole(role.id, { name: name.trim() }))}>
              {t("common.saveChanges")}
            </button>
          </div>
          <div className="field">
            <span className="field-label">{t("serverSettings.roles.colour")}</span>
            <div className="role-swatches" role="radiogroup" aria-label={t("serverSettings.roles.colour")}>
              {[0, ...ROLE_COLOURS.map((_, index) => index + 1)].map((colour) => {
                const label = colour === 0 ? t("serverSettings.roles.noColour") : COLOUR_NAMES[ROLE_COLOURS[colour - 1]!]();
                return (
                  <button
                    key={colour}
                    className={`role-swatch${colour === 0 ? " is-none" : ""}`}
                    style={{ background: roleColour(colour) }}
                    role="radio"
                    aria-checked={role.colour === colour}
                    aria-label={label}
                    title={label}
                    onClick={() => void run(() => session().updateRole(role.id, { colour }))}
                  >
                    {role.colour === colour && <Check size={13} />}
                  </button>
                );
              })}
            </div>
            <span className="setting-hint">{t("serverSettings.roles.colourHint")}</span>
          </div>
        </>
      )}
      <div className="settings-divider" />
      <h2 className="settings-subhead">{t("serverSettings.roles.permissions")}</h2>
      {PERMISSION_GROUPS.map((group) => (
        <div key={group.title()}>
          <h3 className="settings-subhead">{group.title()}</h3>
          {group.permissions.map((permission) => (
            <SettingRow key={permission.name} title={permission.label()} hint={permission.hint()}>
              <Switch on={has.has(permission.name)} onChange={(on) => toggle(permission.name, on)} label={permission.label()} />
            </SettingRow>
          ))}
        </div>
      ))}
      {own && (
        <>
          <div className="settings-divider" />
          <div>
            <button className="btn btn-danger" disabled={busy} onClick={() => setDeleting(true)}>
              <Trash2 size={15} /> {t("serverSettings.roles.delete")}
            </button>
          </div>
        </>
      )}
      {deleting && (
        <Confirm
          title={t("serverSettings.roles.delete")}
          action={t("serverSettings.roles.delete")}
          onCancel={() => setDeleting(false)}
          onConfirm={() => {
            setDeleting(false);
            void run(async () => {
              await session().deleteRole(role.id);
              onBack();
            });
          }}
        >
          {t("serverSettings.roles.deleteConfirm", { name: roleName(role) })}
        </Confirm>
      )}
    </>
  );
}
