import type { Role } from "@zuna/core";

/** Whether someone with this role is one of the server's admins: its owner, or an admin. */
export const isServerAdmin = (role: Role | null | undefined): boolean => role === "owner" || role === "admin";
