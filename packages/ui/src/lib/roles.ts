import type { ConversationPermission, ConversationView, Role, SelfPermission } from "@zuna/core";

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
