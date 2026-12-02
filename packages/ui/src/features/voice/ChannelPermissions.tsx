import type { ChannelOverride, ChannelPermission, RoleView } from "@zuna/core";
import { Check, Slash, X } from "lucide-react";
import { useState } from "react";
import { t } from "@/lib/i18n";
import { roleColour, roleName } from "@/lib/roles";

/** Each permission a channel can change for a role, by its name and what it lets someone do there. */
const CHANNEL_PERMISSIONS: { name: ChannelPermission; label: () => string; hint: () => string }[] = [
  { name: "channel.view", label: () => t("roles.permissions.channelView"), hint: () => t("roles.permissions.channelViewHint") },
  { name: "messages.send", label: () => t("roles.permissions.messagesSend"), hint: () => t("roles.permissions.messagesSendHint") },
  { name: "messages.files", label: () => t("roles.permissions.messagesFiles"), hint: () => t("roles.permissions.messagesFilesHint") },
  { name: "messages.react", label: () => t("roles.permissions.messagesReact"), hint: () => t("roles.permissions.messagesReactHint") },
  { name: "messages.pin", label: () => t("roles.permissions.messagesPin"), hint: () => t("roles.permissions.messagesPinHint") },
  { name: "messages.moderate", label: () => t("roles.permissions.messagesModerate"), hint: () => t("roles.permissions.messagesModerateHint") },
  { name: "slow.exempt", label: () => t("roles.permissions.slowExempt"), hint: () => t("roles.permissions.slowExemptHint") },
  { name: "voice.join", label: () => t("roles.permissions.voiceJoin"), hint: () => t("roles.permissions.voiceJoinHint") },
  { name: "voice.speak", label: () => t("roles.permissions.voiceSpeak"), hint: () => t("roles.permissions.voiceSpeakHint") },
  { name: "voice.camera", label: () => t("roles.permissions.voiceCamera"), hint: () => t("roles.permissions.voiceCameraHint") },
  { name: "voice.screen", label: () => t("roles.permissions.voiceScreen"), hint: () => t("roles.permissions.voiceScreenHint") },
  { name: "voice.sounds", label: () => t("roles.permissions.voiceSounds"), hint: () => t("roles.permissions.voiceSoundsHint") },
  { name: "voice.watch", label: () => t("roles.permissions.voiceWatch"), hint: () => t("roles.permissions.voiceWatchHint") },
  { name: "voice.moderate", label: () => t("roles.permissions.voiceModerate"), hint: () => t("roles.permissions.voiceModerateHint") },
];

type Choice = "allow" | "inherit" | "refuse";

/** What a channel says of each role, keeping only those it says something of. */
export function cleanOverrides(overrides: Record<string, ChannelOverride>): Record<string, ChannelOverride> {
  return Object.fromEntries(Object.entries(overrides).filter(([, override]) => override.allowed.length > 0 || override.refused.length > 0));
}

/** Whether two channels' say of roles is the same, in whatever order it was put. */
export function sameOverrides(a: Record<string, ChannelOverride>, b: Record<string, ChannelOverride>): boolean {
  const key = (overrides: Record<string, ChannelOverride>) =>
    JSON.stringify(
      Object.entries(cleanOverrides(overrides))
        .map(([role, override]) => [role, [...override.allowed].sort(), [...override.refused].sort()])
        .sort(([one], [other]) => String(one).localeCompare(String(other))),
    );
  return key(a) === key(b);
}

/**
 * A channel's own permissions, for the owner and admins, who alone set them: pick a role, then each of
 * what a channel can change as allowed, refused, or as the role has it everywhere. The owner and Admin
 * may everything anywhere, so they aren't offered.
 */
export function ChannelPermissionsField({ roles, type, value, onChange }: { roles: RoleView[]; type: "text" | "voice"; value: Record<string, ChannelOverride>; onChange: (next: Record<string, ChannelOverride>) => void }) {
  const editable = roles.filter((role) => role.builtin !== "owner" && role.builtin !== "admin");
  const [roleId, setRoleId] = useState(editable.find((role) => role.builtin === "member")?.id ?? editable[0]?.id ?? "member");
  const role = editable.find((item) => item.id === roleId);
  const override = value[roleId] ?? { allowed: [], refused: [] };
  const choiceOf = (name: ChannelPermission): Choice => (override.allowed.includes(name) ? "allow" : override.refused.includes(name) ? "refuse" : "inherit");
  const choose = (name: ChannelPermission, choice: Choice) => {
    const allowed = override.allowed.filter((item) => item !== name);
    const refused = override.refused.filter((item) => item !== name);
    if (choice === "allow") allowed.push(name);
    if (choice === "refuse") refused.push(name);
    onChange({ ...value, [roleId]: { allowed, refused } });
  };
  const choices: { id: Choice; icon: React.ReactNode; label: () => string }[] = [
    { id: "refuse", icon: <X size={14} />, label: () => t("channels.permissions.refuse") },
    { id: "inherit", icon: <Slash size={13} />, label: () => t("channels.permissions.inherit") },
    { id: "allow", icon: <Check size={14} />, label: () => t("channels.permissions.allow") },
  ];

  return (
    <div className="field channel-permissions">
      <span className="field-label">{t("channels.permissions.title")}</span>
      <span className="setting-hint">{t("channels.permissions.hint")}</span>
      <select className="select" value={roleId} onChange={(event) => setRoleId(event.target.value)} aria-label={t("channels.permissions.role")} style={{ color: roleColour(role?.colour) }}>
        {editable.map((item) => (
          <option key={item.id} value={item.id}>
            {roleName(item)}
            {cleanOverrides(value)[item.id] ? " •" : ""}
          </option>
        ))}
      </select>
      <div className="channel-permission-list">
        {/* A text channel has no voice, so what it would say of voice says nothing. */}
        {CHANNEL_PERMISSIONS.filter((permission) => type === "voice" || !permission.name.startsWith("voice.")).map((permission) => (
          <div key={permission.name} className="channel-permission-row">
            <span className="grow">
              <b>{permission.label()}</b>
              <span className="setting-hint">{permission.hint()}</span>
            </span>
            <span className="tri-state" role="radiogroup" aria-label={permission.label()}>
              {choices.map((choice) => (
                <button
                  key={choice.id}
                  className={`tri-state-${choice.id}`}
                  role="radio"
                  aria-checked={choiceOf(permission.name) === choice.id}
                  aria-label={choice.label()}
                  title={choice.label()}
                  onClick={() => choose(permission.name, choice.id)}
                >
                  {choice.icon}
                </button>
              ))}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
