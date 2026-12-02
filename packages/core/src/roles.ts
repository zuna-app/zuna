// A role's name and colour, which everyone on a server sees and the server doesn't: sealed with
// the community key, as a channel's name is, and signed by the device of the owner or an admin
// that wrote them, with a version so that an older copy can't be served again.

import { readSignedGroupDetails, sealSignal, openSignal, signGroupDetails, subkey, type SignedGroupDetails, type Signer } from "./crypto";
import type { RoleDetails } from "./validate";

export function sealRoleDetails(communityKey: Uint8Array, roleId: string, details: RoleDetails, version: number, signer: Signer, deviceSecret: Uint8Array): Uint8Array {
  return sealSignal(subkey(communityKey, "role"), "role", roleId, version, signGroupDetails(roleId, details, version, signer, deviceSecret, "role"));
}

/** What a role's details say and who signed them, or null if they don't open or aren't signed. */
export function openRoleDetails(communityKey: Uint8Array, roleId: string, sealed: Uint8Array): SignedGroupDetails | null {
  const opened = openSignal<unknown>(subkey(communityKey, "role"), "role", roleId, sealed);
  return opened === null ? null : readSignedGroupDetails(roleId, opened, "role");
}
