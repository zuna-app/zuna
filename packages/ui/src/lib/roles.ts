import type { ConversationPermission, ConversationView, Role, RoleView, SelfPermission, UserView } from "@zuna/core";
import { t } from "@/lib/i18n";

/**
 * Whether this person may do something on a server, as its core says: what each role may do is
 * the server's word, and no interface works it out for itself.
 */
export const mayOn = (server: { self: { may: SelfPermission[] } | null } | null | undefined, permission: SelfPermission): boolean =>
  !!server?.self?.may.includes(permission);

/** Whether this person may do something in a conversation, as its core says. */
export const mayIn = (conversation: Pick<ConversationView, "may"> | null | undefined, permission: ConversationPermission): boolean =>
  !!conversation?.may.includes(permission);

/** Whether a role is the owner's or Admin, which aren't held to a server's limits on sharing a screen. */
export const manages = (role: Role | null | undefined): boolean => role === "owner" || role === "admin";

/** The palette's colours in their order, numbered from 1, as the core keeps them (`ROLE_COLOURS`). */
export const ROLE_COLOURS = ["red", "orange", "amber", "green", "teal", "cyan", "blue", "indigo", "violet", "pink", "brown", "grey"] as const;

/** A role's colour as CSS, or undefined for none. */
export const roleColour = (colour: number | null | undefined): string | undefined => (colour && colour >= 1 && colour <= ROLE_COLOURS.length ? `var(--role-${colour})` : undefined);

/** What a role is called, or that it's unnamed when what the server gave couldn't be read or checked. */
export const roleName = (role: RoleView): string => role.name || t("serverSettings.roles.unreadable");

/** Someone's role, as the server lists it: Member's for a bot, which holds none, and for a role that isn't there any more. */
export function roleOf(server: { roles: RoleView[] }, user: Pick<UserView, "role" | "bot"> | undefined): RoleView | undefined {
  if (!user) return undefined;
  const id = user.bot ? "member" : user.role;
  return server.roles.find((role) => role.id === id) ?? server.roles.find((role) => role.id === "member");
}
