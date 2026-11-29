# Rotating the account key

**Status:** built, at the owner's direction, ahead of cryptographic review, apart from dropping the root secret from the core (section 12). Nothing is kept for older clients, since there's been no release. **Nobody independent has reviewed it.** Section 13 is what a reviewer should look at first. Swift couldn't be compiled where this was built, so the iOS side has only been read, and needs `npm run build:ios` and the iOS tests on a Mac. The web app runs the same core, so it does all of this too, and its check passed in Edge, but not yet in Firefox or WebKit.

**Scope:** finding Z-04 of the security audit of 2026-10-31. Sessions already ended when they should (commit `c8aedbb`), but the keys behind them never changed, so someone who once had an account couldn't really be put out of it.

Section 3 describes how things worked before this, checked against the code at commit `048130c`, and its file and line references are to that commit. The rest of this document describes what's built. The code is in `packages/core/src/generations.ts`, the "Account generations" part of `ServerSession` (`packages/core/src/session/`), and `server/internal/api/generations.go` and `store/generations.go`.

**The owner's constraint:** no part of this may add a step, prompt or setting for people using the app.

## 1. Summary

Every device of an account, and anyone who has ever signed in to it, holds the same account key and identity key, for the life of the account. Removing a device or changing a password only works for as long as the server keeps refusing that person. If they also get the server's data, through a malicious operator, a stolen backup or a later breach, they can open every new vault item it holds, including the key of every new epoch. With the operator's help, they can also add a device of their own to any group, with a certificate every contact accepts.

This design gives each account numbered **generations**:

1. Each generation has its own account key, identity key and HPKE key.
2. A new generation is made in the background whenever a device is removed, the password or recovery key changes, or someone signs in with the recovery key.
3. The new account key reaches the remaining devices sealed to a public key each device holds. It reaches the password and recovery paths sealed to public keys whose private halves only that secret can open. So a device can do all this with neither secret.
4. Each generation publishes one signed **link**, which names the new identity key and lists the devices that stay. Contacts follow the chain of links. A certificate signed by an old identity key is then worthless unless its device is on the list.
5. All of it reaches the server as one transaction, guarded by the generation number. A crash at any point resumes from a stored intent, with the same keys.

Three limits, stated plainly because they decide whether this is worth building:

- **Someone who still knows the password or recovery key isn't evicted until that secret changes.** To the system, whoever holds the secret is the owner. Removing a device without changing the password evicts a stolen device, not a password thief.
- **A contact can't prove a rotation is genuine if the old identity key is stolen and the server helps.** The design narrows this a lot (section 9), and the emoji check stays the final word.
- **Past history stays exposed.** Whatever someone could already open, they keep. That's the documented cost of history on new devices ("Message content" in `SECURITY_DETAILS.md`, and "Limits" in `SECURITY_DETAILS.md`).

There's no separate MLS change for eviction. A removed device's leaves already go through reconciliation. Rotation closes what MLS doesn't cover: the vault, and who may issue a certificate.

## 2. Terms

| Term | Meaning |
|---|---|
| Generation | A number for one set of account-level keys. Every account starts at 0. |
| Root | The identity key an account was created with, `IK_0`. |
| Head | The identity key of the current generation, `IK_g`. |
| Link | The signed statement that moves an account from one generation to the next. |
| Carried device | A device listed in a link, so its older certificate stays valid. |
| Sibling | Another device of the same account. |
| Seal key | An X-Wing key pair, ML-KEM-768 and X25519, belonging to one device, used only to receive account keys. |
| Slot | A public-key wrapper for the password or recovery key: a key pair whose private half is encrypted under a key only that secret derives. |
| Enrollment proof | A signature by a slot's key over a new device, proving that device's owner opened the slot. |
| Bundle | A generation's account key, sealed to one device's seal key. |
| Intent | The new keys and request of a rotation in progress, stored locally so a crash can resume it. |

## 3. How it worked before this

Short paths in this document are relative to where that code lives: `session.ts`, `account.ts`, `crypto.ts`, `client.ts`, `api.ts` and `db.ts` are in `packages/core/src/`, `mls.rs` and `primitives.rs` in `crypto/src/`, and `api/` and `store/` in `server/internal/`.

### 3.1 What exists

| Secret | Held by | Protects | Where |
|---|---|---|---|
| Account key | Every device, and anyone who opens a wrapper | Vault core, vault items, own read position when receipts are off | `account.ts:36`, `crypto.ts:119`, `crypto.ts:141`, `session.ts:3166` |
| Identity secret | Every device, inside the vault core | Device certificates, the HPKE key's signature, profile signatures | `crypto.ts:111`, `crypto.ts:151`, `crypto.ts:169`, `crypto.ts:206` |
| HPKE secret | Every device, inside the vault core | History grants | `crypto.ts:330`, `session.ts:849` |
| Community key | Every member of the server | Profiles | `crypto.ts:206` |
| Device signing key | One device | MLS leaf, messages, grants, group details | `account.ts:105`, `mls.rs:70` |
| Password and recovery wrap keys | Derived when needed, never stored | One symmetric wrapper of the account key each | `crypto.ts:104`, `account.ts:172` |

### 3.2 Behaviour the design has to work with

1. **Signing in hands over the keys before any device exists.** `handleLogin` returns the wrapper and the vault core in its response (`api/accounts.go:272`). Later limits on sessions with no device (`store/users.go:395`, `api/server.go:409`) restrict what such a session can fetch afterwards, not what it already took. A device that signs in and never registers appears nowhere.
2. **Removing a device needs no secret.** `revokeDevice` is a plain request (`session.ts:3332`, `api/accounts.go:666`). The server ends the device's sessions and deletes its key packages and push registration (`store/users.go:472`). The device keeps everything it holds, by design (`session.ts:401`, "What the server can't make your app do" in `SECURITY_DETAILS.md`).
3. **Signing out revokes the device too** (`api/accounts.go:532`), so a device can leave the list on its own say-so.
4. **Wrappers are symmetric** (`crypto.ts:104`). A device can't make a new one without the secret, and neither can anyone else.
5. **Ciphertext doesn't say which key made it.** `aead_seal` outputs nonce and ciphertext only (`primitives.rs:79`). A vault item's label is its ID alone (`crypto.ts:141`).
6. **Whatever opens under the account key is believed.** A `verified:` item overwrites both the verified record and the pin (`session.ts:752`), and the server takes any item from any device session (`api/accounts.go:746`, `store/users.go:592`). So today, the account key and write access to the server's data are enough to change who an account trusts.
7. **A vault item that won't open is skipped for good.** The cursor has already moved past it (`session.ts:727`).
8. **Identity keys are for life, and clients enforce it hard.** A different key sets trust to `changed` with a warning (`session.ts:609`, `session.ts:659`). Certificates are checked against the pinned key and dropped if they fail (`session.ts:614`), and every leaf that fails is removed from the group (`session.ts:1325`, `session.ts:2073`). So simply replacing the identity key on the server would make every contact remove all of that person's devices from every group.
9. **The server has no way to change `identity_key` or `hpke_key`.** They're written once, at sign-up (`store/users.go:111`).
10. **`PUT /api/vault/core` exists, and no client calls it** (`api/server.go:292`, `api/accounts.go:781`). Any device session could overwrite the core.
11. **New epoch keys go straight to the vault under the account key** (`session.ts:818`).
12. **A device's stored account state is written once.** `addAccount` seals it into the index database (`client.ts:165`). Later changes only touch memory (`session.ts:657`).
13. **Grants belong to a user, not a device, and the first device to handle one deletes it, even if it couldn't open it** (`session.ts:866`, `store/groups.go:618`).
14. **Parsing a certificate ignores fields it doesn't know,** inside the payload and outside it (`crypto.ts:177`). An older client checks only `s` over `p`. This is what makes the compatibility in section 11.3 possible.
15. **Contacts can't use the server's device timestamps.** They're zeroed for everyone but the owner (`api/accounts.go:555`).
16. **The emoji digest covers exactly two identity keys** (`crypto.ts:422`, `primitives.rs:194`).
17. **An MLS client's credential is fixed when it's built** (`mls.rs:70`), and every commit includes a self-update (`mls.rs:224`). OpenMLS 0.9.2 has `leaf_node_parameters` and `with_credential_with_key` for changing a leaf's credential in such a commit. Zuna doesn't use them today, and they haven't been tried here.
18. **Sealing to a public key needs no new primitive.** `hpkeKeygen`, `hpkeSeal` and `hpkeOpen` exist on the desktop and iOS (`primitives.rs:166`, `apps/ios/core-bundle/src/crypto.ts:34`).

Limits worth knowing for sizing: 500,000 vault items per account (`api/accounts.go:50`), 4 MiB per vault request (`api/server.go:37`), 1,000 items per read (`api/accounts.go:738`), 200 per client batch (`session.ts:112`), 50 writes a second per account with a burst of 300 (`api/server.go:127`).

## 4. Attackers and goals

| Attacker | Has | How |
|---|---|---|
| **Old-key holder** | Account key, identity, HPKE and community keys as of some generation. No session, no current password | A device that was stolen and removed, or a password that has since changed |
| **Reader** | A copy of the server's data | A stolen backup, a breach |
| **Server** | Reads and writes all server data and everything on the wire. No client secrets | A malicious operator |
| **Password holder** | The current password or recovery key | Phishing, reuse |
| **Enrolled device** | A device still on the list | Anything nobody has noticed yet |

The attackers that matter most are combinations: the old-key holder with the reader, and the old-key holder with the server. Today, against an honest server, removing a device already locks out an old-key holder. Everything here is about what happens when the server's data or the server itself is not on the person's side, which is the threat Zuna is built around.

**Goals**, once generation `g+1` is published, with the exceptions listed in section 10:

- **G1.** An old-key holder, even with the server, can't open anything newly sealed for the account.
- **G2.** They can't get a device accepted by the account's own devices, or by a contact who has seen the link.
- **G3.** They can't change who the account trusts by planting vault items.
- **G4.** The person loses no data and does nothing new.

**Not goals:** past history, metadata, a remaining device that's compromised, and a password holder before the password changes.

## 5. What rotates

| Thing | Rotates | How |
|---|---|---|
| **Account key** | Every generation | New random 32 bytes. |
| **Identity key** | Every generation | A new lasting hybrid key, Ed25519 and ML-DSA-65, announced by a link. The root stays in `users.identity_key`, since every chain starts from it. |
| **HPKE key** | Every generation | New pair, named in the link. The last 16 secrets stay in the core, because a contact who hasn't heard yet may still seal a grant to an old key. |
| **Vault core** | Every generation | Sealed under the new account key. Holds the keys above and the older account keys until the generation closes, and then the author root of each, the last 256, which makes the item keys of what the account added under it and opens nothing. |
| **The vault's manifest and device names** (`manifest`, `device:`) | Every generation | Sealed again in the same server transaction as the rotation, since a new device believes them. |
| **Epoch keys in the vault** (`ek:`) | Every generation | Sealed again in the background. They only ever fill gaps (`saveEpochKey` in `session/groups.ts`), so they can wait. |
| **Device certificates** | Reissued, lazily | Each device publishes a new one after installing the generation, and puts it in its leaves at its next commit. Being carried keeps the old one valid until then. |
| **History grants** | No | Pending grants open with the retained HPKE secrets. New ones go to the new key. |
| **Password and recovery slots** | The sealed key every generation, the key pair only when the secret changes | Section 7. |
| **Device seal keys** | After each generation, by the device itself, keeping the last one for a rotation already under way | So a copy of a device, taken once without it being removed, stops being useful from the rotation after next. Each says which generation it's from, signed, and a device making a rotation refuses one older than it has seen, so a server can't offer an old one again. Only what this device has seen counts, so one that's never seen a newer one can't tell. |
| **Device signing keys** | No | These are the continuity contacts can check, and the MLS leaf's key. |
| **Sign-in keys** | Only when the password or recovery key changes | As today. |
| **Sessions** | Those with no device end, as on a password change today | `ApplyRotation` in `store/generations.go`. Sessions of removed devices end when they're removed, as today. |
| **Community key** | No | It's shared by the whole server. An evicted person keeps being able to read profiles if they get the server's data: a limit in `SECURITY_DETAILS.md`, unchanged. |
| **Epoch keys and file keys already given out** | No | Can't be taken back. |
| **Local database key, push key** | No | Per device. A removed device's push registration is already deleted. |

## 6. When it triggers

A server alone can say a device was removed, and each rotation costs every contact a link to follow. So past 5 in an hour, one for a removal waits its turn, and the person is told. It's never skipped.

| Event | Who rotates | Notes |
|---|---|---|
| A device is removed in Settings | The device that removed it | Right after the server accepts the removal. |
| A device signs itself out | Any other device, after a random delay | Otherwise someone with a stolen device could sign it out and vanish from the list with the keys. |
| The password changes | The device changing it | One transaction with the new password material (section 8.3). |
| The recovery key is regenerated | The device doing it | One transaction, with a new recovery slot. |
| Someone signs in with the recovery key | The new device | One transaction with the new password. |
| A ban ends | The next device to sign in | Banning revokes every device (`BanUser` and `revokeAll` in `store/users.go`), which the next device treats as an uncovered removal. |

Rules that apply to all of these:

- **Any device that sees a sibling revoked and no link covering it rotates after a random delay** of up to 30 seconds, and the server lets one win (section 8.4). A crash of the removing device can't leave a gap.
- **New uploads wait.** From the moment a device sees an uncovered removal until it has installed the new generation, it uploads nothing to the vault. Epoch keys stay local, flagged as not uploaded, as they are today when an upload fails. MLS reconciliation doesn't wait, so a removed device's leaves still go straight away.
- **Removals close together share one rotation,** with a short wait of about two seconds before starting, to keep the chain short.
- **Nothing periodic.** Rotation costs a link for every contact to follow, and nothing has changed if nothing has happened.
- **What the server says about a removal is believed,** as it is for reconciliation today. A server that lies makes a device get dropped. That's denial of service, which it can do anyway, and that device keeps its data.

## 7. Rewrapping without the secrets

### 7.1 Assessment of the working idea

The working idea is per-device seal keys and public-key wrappers. **It's the right core, and nothing better fits the constraint, but on its own it doesn't achieve eviction.** Three things needed correcting:

1. **Public keys are the only way.** A symmetric wrapper can only be made by someone who could also open it, and any device that could do that hands the same power to whoever steals it. So a device that doesn't know the password can only encrypt to the password if it's a public-key operation.
2. **Public keys need authenticating against an attacker who holds the old keys.** The old account key and old identity key are exactly what can't be trusted here, and anything authenticated only by them can be forged by the attacker this is meant to evict. So a device trusts slot keys it pinned, changed only through a link. Seal keys are signed by the device's own signing key.
3. **Certifying a device isn't enough to get it the new key.** With a stolen identity key and a malicious server, someone can list a fake device with a perfectly valid certificate, and a naive rotation would seal the new account key straight to them. That would defeat the whole design, and the working idea didn't cover it. This is what enrollment proofs (section 7.4) are for.

And it doesn't evict someone who knows the password. Nothing does, short of changing the password.

### 7.2 Slots

There's one slot for the password and one for the recovery key:

```
slot key    = HKDF(Argon2id master or recovery key, "zuna/slot/v1|kind|server|username")   (lowercase username)
seal pair   = hpkeKeygen()                  (X-Wing: ML-KEM-768 and X25519)
sign pair   = newLastingKey()               (Ed25519 and ML-DSA-65, a lasting hybrid key)

sealed_secret = AEAD(slot key, seal secret + sign secret + IK_0)   changes only with the secret
sealed_key    = HPKE(seal public, AK_g)                            changes every generation
```

- **A device making a generation** seals to the seal public key. It needs no secret, and no device ever stores a slot's secrets or the slot key.
- **Someone signing in** gets `sealed_secret` and `sealed_key` from the server after proving the sign-in key. They derive the slot key, open the secret, and open the account key.
- **That key could have been sealed by anyone,** the server included, so it only counts if it's the account's. `sealed_secret` names the root, and only that secret can write it, so whoever signs in requires a core that has the root and can sign with its secret. Without this, a server could seal a key of its own and put a core of its own under it, and a new device would believe everything from there on. A slot that names no root is refused.
- **Changing the secret** replaces the slot, which needs a new generation so that the slot's new public key is announced through a link.
- **Only that secret's change replaces its slot,** in the same request, proven as the change itself is: the password slot with the current password or the recovery key, as a recovery sign-in has only the recovery key, and the recovery slot with the current password, as a new recovery key is made when the old one may be lost. Every other slot is sent with only its new sealed key, and keeps the rest. A rotation names each slot the account has once, and adds none, and the server refuses it unless the slots it would keep are the ones the link's `slots_hash` names, which are what every device goes on sealing to (`nextSlots` and `slotsHash` in `api/generations.go`). That's the `slots_hash` every app reads, as the server takes a link only in the one form apps write it (appendix A). So a device that knows neither secret, a stolen one included, can't put a slot of its own in place of the account's and go on getting every new account key once it's removed, unless the server helps it (section 10).
- **Guessing passwords offline costs the same as today.** A server can test a guess against `sealed_secret`, at one Argon2id per guess, as it could against the symmetric wrapper before. The limit in `SECURITY_DETAILS.md` doesn't change.
- **The slot key has its own HKDF label** and is bound to the server and username, like the sign-in key (`derivePasswordKeys` in `crypto.ts`).
- **No new crypto functions.** Random key pairs sealed under the slot key need only what exists on both platforms, whereas deriving the pairs from the secret would need a new binding in Rust, wasm and Swift.

### 7.3 Device seal keys

A device generates a seal key when it's created, and registers the public half with a signature by its own signing key, which says the generation it's from. No step is involved.

A rotating device checks that signature against the signing key it already knows for that device, so the server can't swap in a key of its own. An attacker would need the device's signing key, and that only comes with the device, which is the case of a device still enrolled.

Seal secrets stay in the device's sealed account state. They give nothing extra if stolen: anyone who can read a device's seal secret can also read the account key beside it.

### 7.4 Enrollment proofs

When a device signs in, it has just opened a slot, so it signs itself with the slot's signing key:

```
proof = Sign(slot sign secret, "zuna/device-enroll/v1|user|device|" + signing key)
```

A device making a generation only carries a device if one of these is true:

1. The previous link already carried it.
2. It has a valid enrollment proof from a slot this device has pinned.

Anything else isn't carried, is revoked in the same transaction, and raises the warning that already exists for a device that isn't really someone's (`removeStaleLeaves` in `session/changes.ts`). The same check applies to leaves of this person's own devices, so a ghost of yourself gets removed from any tree you share, even if its certificate is valid. It also applies to whoever signed a link (section 9.1).

So a stolen identity key and a malicious server can't get a fake device the new account key, unless the attacker also knows the password or recovery key.

### 7.5 Alternatives considered

| Alternative | Verdict | Why |
|---|---|---|
| **An MLS group of the account's own devices,** in place of seal keys | Rejected | It looks stronger, with forward secrecy and healing per device, but a device holds the account key anyway, and the new core holds older ones, so stealing a seal secret gives nothing more. The price is real: a hidden group on every platform, a dependency between a device's identity and a group whose tree checks depend on that identity, and rotation split across two transactions. |
| **Another device approves each new device** | Rejected | A step for the person, and impossible when every device is lost. |
| **Rewrap only when the secret is next entered** | Rejected on its own | A new device can't reach the new key until then, and a recovery sign-in would lose history. It's what the migration has to do for slots, not an alternative to them. |
| **Keep the account key and rotate only what's below it** | Rejected | The holder of the old key opens whatever is below it. |
| **OPAQUE or another OPRF for the password** | Separate question | It would stop offline guessing by someone holding the server's data, without a key from the server. It doesn't help rewrap, and it doesn't stop a malicious server. |
| **Pre-rotation** (each link commits to a hash of the next identity key, as in KERI) | Rejected | The next secret has to reach new devices without a step, so anyone who can enroll gets it. A stolen device already has it. Under the constraint, it stops nobody who isn't already stopped. |
| **Seal to each device's Ed25519 key converted to X25519** | Rejected | It would need no registration, so even a device that hasn't updated could be sealed to. It uses one key for signing and for encryption, and a dedicated key needs only one background request. And it wouldn't be post-quantum, as an X-Wing seal key is. |
| **A key transparency log** | Out of scope here, built since | It catches a server showing people different chains. It was thought to need someone independent to watch it, which Zuna doesn't have, but every device already reads every account, so the members' devices watch it themselves: [KEY_TRANSPARENCY.md](KEY_TRANSPARENCY.md). Trees shared with contacts still do part of this (section 9.2). |
| **Keep the identity secret out of the vault** | Rejected | A new device could then only get a certificate from another device, which is a step. |

## 8. A rotation, step by step

### 8.1 The objects

The exact formats are in appendix A. In short:

- **The link** states the generation, a hash of the previous link, the new identity and HPKE public keys, a commitment to the new account key, a hash of the slots, the devices carried and removed, and who signed. It has three signatures: by the previous identity key (authority), by the new one (possession), and by the signing device (continuity).
- **The key commitment** is `HKDF(AK_g, "zuna/account-key-commit/v1|user|g")`. XChaCha20-Poly1305 doesn't commit to its key, so this lets every device check it was handed the same key the link names, which stops a rotator or server from giving devices different keys.
- **The bundle** seals only `AK_g`, 32 bytes. Everything else comes from the core, opened with that key.
- **The core** holds the head identity and HPKE keys, the root secret, the older account keys and HPKE secrets, the author roots of older account keys whose generation closed, the slots' public keys, and the generation closed so far.

### 8.2 The order

```mermaid
sequenceDiagram
  participant D as Rotating device
  participant S as Server
  participant O as Other devices
  participant C as Contacts
  D->>S: Revoke device (or nothing, for a password change)
  Note over D: Uploads to the vault wait
  D->>D: 1. Generate keys, store intent
  D->>D: 2. Build link, core, slots, bundles, trust items
  D->>S: 3. POST rotate (expected generation)
  S->>S: One transaction, compare and swap
  S-->>O: account (new generation)
  S-->>C: user (new generation)
  D->>D: 4. Install, then uploads resume
  O->>S: 5. Fetch link, bundle, core, then install
  C->>S: 5. Fetch link, then check and accept
  D->>S: 6. Publish new certificate and key packages
  D->>S: 7. Seal older vault items again, then close
  D->>C: 8. New certificate in each leaf at the next commit
```

1. **Generate and store the intent.** New account, identity and HPKE keys, stored with what prompted the rotation, sealed at rest in one local transaction. From here until it's settled, a restart uses these keys and no others.
2. **Build the request.** Re-read the device list from the server. Decide who's carried (section 7.4). Build the link, core, slots' sealed keys, a bundle for each carried device with a seal key, the re-sealed trust items, and a signature by the new head over the profile, if the current head's key signed it, as a contact would check it. Store the request's hash in the intent.
3. **Send it.** The server does all of this in one transaction, or none of it: checks the expected generation, checks the link and that the slots it would keep are the ones the link names (section 7.2), stores everything, replaces the slots' sealed keys, ends sessions with no device, and revokes anyone the link lists as removed. The trust items count towards the vault's quota and its 500,000 items by what they add to it: sealed again under the same IDs, they add a few bytes at most, so a full account, as one a stolen device filled would be, still rotates and throws that device out. Only a rotation that grows the vault more than 4 MiB past its quota, or 1,024 items past its limit, is refused (`putRotationItems`).
4. **Install.** Replace the account state in the index database, then record the head in the server's database and clear the intent. These are two databases, so this order matters (section 8.3). Uploads resume, under the new key.
5. **Others follow** (section 9).
6. **New certificate and key packages.** Devices build the MLS client again with the new certificate and top up key packages. One-time packages already on the server stay valid, since the device is carried.
7. **Seal everything else again and close** (section 8.5).
8. **Refresh leaves.** A device whose leaf has an older certificate makes an update commit there as the group syncs, or before it next sends, whichever comes first (`rotateIfOld` and `leafIsBehind` in `session/sending.ts`), using `leaf_node_parameters`. The older certificate stays valid until then, because it's carried.

### 8.3 What a crash does

| Crash | State | What happens on restart |
|---|---|---|
| Before the intent is stored | Nothing has changed, except the revocation if that was sent | The device sees an uncovered removal, and rotates. |
| After the intent, before sending | Only this device knows the keys | Resumes with the same keys. |
| While sending, reply lost | Unknown | Asks the server for its generation. If the generation at the intent's number has the intent's link hash, it succeeded: go to install. If it has another link, another device won: go to section 8.4. If the server is behind, send the same bytes again, which the server treats as the same request. |
| After the server accepted, before installing | Published. Other devices may already be on it | As above, it finds its own link and installs. |
| Between the index database and the server's database | The account state is new, the chain isn't | On start, an intent whose generation equals the account's only finishes the second write. |
| During sealing older items | Partly done | Resumes by asking the server for what's still under an older generation (`GET /api/vault/older`). Sealing is idempotent, and any device can take over. |
| The device is lost after publishing | Others have the generation | Any device at this generation seals older items and closes. |
| The device is lost before publishing | Nothing happened | Another device sees the uncovered removal and rotates. |

The password change in the same transaction matters. If the rotation came first, the old password's slot would hold the new key for a moment. If the password change came first, a crash would leave the keys unrotated, although the intent would still finish it. One request avoids both.

A recovery sign-in makes its device first, then changes the password in the rotation's one transaction (`recover` in `account.ts`), since rotating needs a device session. A crash before it leaves an extra device on the list and the old password in place, and the person simply tries again.

### 8.4 Two devices at once

The server accepts one rotation per generation, and refuses the other with `409 stale_generation`, as it does for commits (`stale_epoch`).

That holds for one that lost to a rotation that replaced a slot or changed the password, which reads the account's slots and sign-in material after its generation and so may read the winner's. Before refusing a rotation as not valid, or its proof of the password as wrong, the server reads the generation again, and answers `409` if it moved (`handleRotate` in `api/generations.go`): `400` is final to the device that sent it, and the rotation would be dropped.

The loser discards its intent, follows the winner's link like any other device, and then checks whether what it wanted is done: is the device it removed gone from the list, and does the slot it replaced match? If not, it rotates again on top. Its new password is safe in this: the password-change request failed as a whole, so it's sent again.

Devices changing during a rotation:

- **The server refuses a link that doesn't account for every active device,** with `409 devices_changed`, and the device starts again from the new list.
- **The server refuses a link that carries a revoked device,** for the same reason.
- **A device registering at an old generation is refused,** so a sign-in racing a rotation fetches its keys again.

### 8.5 Sealing older items, and closing a generation

Vault items gain a `generation` column that the client supplies and the label binds, so a server that lies about it only makes the item fail to open. Generation 0 keeps today's label, and no account changes format until its first rotation.

- **Only epoch keys are sealed again.** Anything else older is deleted, since the rotation already carried what the rotating device believes, and an older copy may be something planted under a stolen key.
- **Sealing again keeps an item's `seq`,** so other devices, which already hold the contents, don't fetch up to 500,000 items again.
- **An item sealed again is no larger than it was,** as the same contents sealed under another key are exactly as large, so the server refuses one that's larger, and sealing again isn't counted towards the quota.
- **A write can't lower an item's generation,** and writes at anything but the current generation are refused.
- **Pace:** 200 items a request, in the background, under the write limit. The largest vault possible takes 2,500 requests.
- **Closing:** once nothing older remains, a device publishes a new core, under the same key, saying that generation is closed. From then on clients refuse anything older, and the older account keys leave the core. Each leaves its author root behind (`olderAuthors`, the last 256), which opens nothing and only makes the item keys of what the account added under it, so that its devices can still change or delete that.

What does this buy, given that an old-key holder may have copied the ciphertext already?

1. An old-key holder who gets the server's data only later sees nothing they can open.
2. Trust items can never again be planted under an old key. They're only ever accepted at the current generation, which is why they're sealed in the rotation's own transaction rather than in the background.
3. Planted `ek:` items can't block a gap after closing. Before closing, a planted key can make one old epoch unreadable on a new device (it fills the gap first, `saveEpochKey`), which is denial of service, and it's possible today.

A read position sealed under the account key stays until it's next written, so clients try the keys they hold, newest first (`applyReadState` in `session/groups.ts`). The worst an old-key holder with the server can do is mark messages as read, since positions only go forward, and that stops at closing.

## 9. How devices and contacts learn

### 9.1 The account's other devices

A device learns from an `account` frame, from the `user` frame, or from its first sync, which catches up on the account's keys before it reads the vault (`syncAccount`, then `syncVault`, in `session/lifecycle.ts`). It then:

1. Fetches the links it's missing, and takes them in order. A device that was offline through several generations needs only the newest bundle, since the core holds the older keys.
2. Checks each link: its generation is the next one, its previous hash is right, the previous and new identity keys signed it, it lists each device once, the log of keys names it for that generation, and the signer is a device this device accepts (section 7.4). A link the log doesn't name yet waits until it does. One under this device's own ID is its own only with its own key beside it.
3. Checks that it's carried. **If it isn't,** it has been removed: this is the existing signed-out state (`signedOut` in `session/lifecycle.ts`), and it erases nothing.
4. Opens the bundle with its seal secret, and checks the result against the link's key commitment.
5. Opens the core with that key, and checks that the generation, identity key, HPKE key and slot hash all match the link.
6. Saves the account state, which reaches the index database through `onAccountChanged`.

An attacker with the old identity key and the server can write a link that passes step 2's signature checks, but the signer also has to be accepted, and that takes a carried device or a slot. Sealing a bundle to a device is something anyone can do, which is why step 4 checks it against a link that had to pass step 2.

A stolen device that was carried by the previous link does pass, for a sibling that hasn't seen the real link yet, so this is listed in section 10.

A carried device whose seal key couldn't be sealed to, such as one the server had lost, is carried with no bundle. Once its seal key is back on record, any device at the current generation seals a bundle to it, once it has checked the device is carried and the key is signed by that device. This is **late delivery**, which needs no new link.

### 9.2 Contacts

Contacts learn from the `user` frame or `GET /api/users` (`store/users.go:194`), since a rotation bumps `updated_at`. A contact fetches the links it's missing and checks that each follows from the one before, signed by the previous and new keys. Then it applies this rule:

**A leaf or device of a person counts only if its certificate is signed by that person's identity key at some generation, for the signing key the leaf uses, and the device is carried by every link after that generation.**

Certificates from generation 0 are signed by the root. Beyond that it's today's check (`certificateStanding` in `session/chains.ts`), and failing it leads where it does today: not genuine, removed, warned about. So a certificate made with an old identity key after the fact fails, because its device isn't on the list, and it's the signed list rather than the server's `revoked_at` that says so.

Details that follow from this:

- **The first valid link for a generation wins, and stays.** A contact keeps its chain in `identity_chain`, and shares its position through the vault's manifest (`chains`), so a new device of theirs starts from what the account knows. The manifest's `pins` keeps the root the chain starts from. A different valid link for a generation already held is proof of a fork: the contact keeps its chain and raises the existing `changed` warning.
- **A shorter chain from the server changes nothing.** A server can't take a contact back.
- **A certificate with a newer generation than the contact holds** makes it fetch the links. If the chain really doesn't reach that generation, the leaf is treated as not genuine. A server that withholds links can therefore get a real device removed, and it rejoins with the existing warning (`joinExternal` in `session/joining.ts`). That's disruption, and it shows.
- **Trees are how a contact can't be kept in the dark.** The tree is shared and its hash binds every member, so once a real device refreshes its leaf, every contact in that group sees a newer generation and asks for it. To hide a rotation from a contact, a server has to split the group, which stops the real person's messages reaching them. This is the closest thing to gossip available without a central service.
- **Devices that have left stay usable for checking old messages.** A device a contact already knew stays as `revoked`, whatever the server says. A device first seen after the link, with a certificate from an older generation, isn't accepted at all, unless this contact has no history with the person, in which case it's accepted as revoked only. Messages use the device's signing key as they do today (`checkEnvelope` in `crypto.ts`), with `couldBeSent` still applied.
- **The HPKE key for grants comes from the head link,** which is signed, rather than from the server's field.
- **Profiles are checked against the head,** with a signature the rotating device makes over the existing ciphertext, so nothing has to be encrypted again.
- **The rotating device signs only a profile its account signed.** What the server lists as the account's profile is the server's word, so the device checks it under the current head first, as a contact would. One that doesn't hold, swapped or with its signature missing, it signs nothing for: once it has installed the generation, it puts up its own copy, sealed and signed under the new key (`putProfileAgain` in `session/management.ts`, and again at its next catch-up if that fails). That copy only ever came from a profile that opened under the account's own key. A device that never held one, such as one that signed in after the swap, puts nothing up: contacts keep the copy they hold, and anyone new sees the username, until the person next saves their profile. Either way the rotation goes through, and nobody is asked or told anything.

### 9.3 What a contact sees

| | Rotation with continuity | Rotation without continuity | Fork, or a link that doesn't verify |
|---|---|---|---|
| **Updated client, not verified** | Nothing | Nothing | The existing `changed` warning |
| **Updated client, verified** | Nothing. Stays verified | The badge goes back to unverified, with a neutral line in the chat (owner's decision 2) | The existing `changed` warning |

**Continuity** means that the device that signed the link has held a leaf in a tree this contact shares with that person for at least a week, as this contact observed it. It's measured on the contact's own clock, in a local table written when a tree is checked. A week matches the longest an epoch stays unrotated (`EPOCH_MAX_AGE_MS` in `session/shared.ts`).

The tree is what gives this its force: a fake device in a tree shared with the real person is seen by their real devices, which remove it and warn (section 7.4). So a malicious server can't quietly age a fake device.

An everyday password change on a device someone has had for months therefore shows nothing to anyone. Someone who signs in on a new device and changes their password there, or signs out and back in on their only device, loses their badge with verified contacts, because that's the same thing an attacker would look like.

### 9.4 Pinning and the emoji check

The current tables stay as they are, keeping the root:

- `pinned_identities`, and `pins` in the manifest, keep the root key.
- `verified`, and `verified` in the manifest, keep the root key too.
- The manifest's `trust` records the generation a verification reached.

So someone is verified if the root matches and their `trust` reaches the current head, whether by comparing emoji at that head or through a link with continuity.

Pressing "they match" (`markVerified`) says which key the emoji covered, and that's the only key it goes by, since the press is exactly when a server would choose to answer differently. That's also how someone gets out of `changed` after a fork: they keep the chain they hold if that's what they compared, or adopt the one the server shows if it ends in exactly that key. A server's `identity_key` is only pinned if the emoji covered it, with no chain held. If nothing fits any more, nothing changes, and they're asked to compare again.

**The emoji covers the heads,** because only that catches a fork: two people comparing see the same emoji only if they hold the same head.

| Emoji compared | Means |
|---|---|
| Match | Each holds the other's real head, and no fork stands between them |
| Mismatch | Today's meaning, except that a server can cause it by showing the two people different chains. That's a false alarm, and the same people can compare again |

## 10. What an attacker can do at each step

"Holder" is the old-key holder. Where the holder is listed with the server, read the same for a reader, without the writes.

| Step | Holder, honest server | Server alone | Holder and server together |
|---|---|---|---|
| **Before anyone acts** | With the password: sign in, get all keys, register a device (which is listed, and asked about on each of the account's devices). With a device: everything it can do. Without either: nothing | Can't read content. Can delay or withhold, and guess passwords offline | Open all new vault items, and so read new messages. Sign a device any contact accepts, which only counts once it's in the log of keys, where the account's own devices see it and give the alert. Plant trust items. Today's worst case |
| **1. Removal accepted, not published** | Session gone. Nothing, without the password | Can refuse the rotation. The device retries, and uploads stay paused, so nothing new is sealed under the old key. Can claim other devices were removed | Open what's already there. New epoch keys stop arriving. Can still add a ghost to contacts' groups, but own devices won't carry it |
| **2. Published, others not yet updated** | Nothing | Can withhold the link from contacts or siblings, though the log of keys names it, so they know a generation is missing and their copies of the person's new certificates wait for it. Can't serve an old generation to a brand-new device, whose sign-in reads the log's newer link. Can't forge a link | Can forge a fork at this generation and show it to contacts who haven't got the real one, which has to be in the log, where the account's own devices see a link they didn't make, or in a second log, which the first message between a contact and anyone shown the first gives away. Unverified contacts accept it silently, verified ones drop their badge. Siblings refuse it, unless it's signed by a stolen device from the previous link and they haven't seen the real one. Doesn't get the real new account key |
| **3. Contacts updated, older items being sealed** | Nothing | Can stall the sealing, which is safe | Can open older items it has. Planted trust items are refused. Planted `ek:` items can block a gap on a new device. A ghost signed by the old key is removed and warned about by contacts |
| **4. Closed, leaves refreshed** | Nothing | Metadata and delay, as today | Can read what was sealed under keys it holds, from its own copies. Can show a chain of its own to someone with no history with this person, in a second log of keys, until they exchange a message with anyone shown the real one, or compare emoji |

### What can't be stopped

1. **Reading what they could already read.** Everything under keys they hold, for as long as they keep a copy, or as long as the items stay there. That includes all past history in the vault.
2. **Someone who knows the password or recovery key,** until it changes. No device stores the recovery key, so a password thief never sees it, and it needn't change with the password. A stolen recovery key needs replacing, and that remains the person's choice, in Settings as today.
3. **A rotation by someone with a session.** Someone with the password can register a device and rotate first, leaving the real person's devices off the list. They could already remove those devices and change both secrets today. Rotation adds no power, and the devices dropped see themselves signed out. Question 9 asks whether the recovery key should outrank this.
4. **Forks shown to anyone who hasn't got the real link.** A contact who sees the attacker's link first follows it until a shared tree or the emoji shows otherwise. This needs the old identity key and the server together. If the attacker also holds a stolen long-standing device, the fork even passes the continuity check, and a sibling that was offline during the real rotation can be misled too, into installing an account key the attacker chose. The server would then have to keep that sibling apart from the real chain, and every tree it shares with the person's other devices or with an updated contact gives the fork away.
5. **A brand-new device being served an old generation, or keys chosen by a holder.** It has nothing to compare with, so it believes the newest thing the server shows. A server alone can only do this with generations that really happened. A holder, who has the root secret because every core does, can also make up a core and an account key the slot's check accepts, and read what that device then seals under it. It's found out quickly: an updated contact sees a certificate from an old generation that isn't carried, or one from a chain they don't hold, and removes and warns about it, and other devices of the account do the same. A device that already knows the account refuses a different root before erasing anything.
6. **Forged old messages.** A removed device with old epoch keys and a colluding server can still present a message in an epoch before it left, which is possible today. `couldBeSent` only stops it for later epochs (`sendable.ts`).
7. **Denial of service.** A server can refuse rotations. Keys stay safe, since uploads wait, but a new device's history falls behind. After a day of failing, the device says so with the existing security event (owner's decision 4).
8. **Metadata.** The server sees when an account rotates, and can guess why. It already sees devices being removed.
9. **A slot replaced by an enrolled device with the server's help.** It's the server that refuses a slot sent without its secret (section 7.2), so a server siding with a device, such as a stolen one before it's removed, can take a slot of that device's own under a link that names it. The account's devices follow the link like any other, and seal each new account key to that slot from then on, after the device is removed too, until that secret changes. Closing this takes a rule that devices check: a slot's change signed by the slot it replaces, which isn't built.

## 11. Versions

There's been no release, so nothing is kept for clients or servers from before any of this: an account has both slots from sign-up, every certificate is signed by the identity key of the generation it names, every device registers a seal key that says its generation, and the server has none of the older routes or wrappers. A client and a server have to be of the same version. Once there's a release, a change to any of this will need a plan for the versions in between.

"Zuna accounts keep the same key for life" stopped being true with the identity chain, on the verify screens (`Overlays.tsx`, `ui/overlays/verify.rs` in the native app, `VerifyView.swift`) and in `SECURITY.md`.

## 12. Not built

Dropping the root secret from the core. Signing in checks that a core can sign with the root secret, so that has to change with it: to the link chain from the root, checked as far as the head's key commitment, which has to be available before a device exists.

## 13. Questions

### For the reviewer

1. **Slots.** Is a random HPKE pair and a random lasting signing key, both sealed under an HKDF output of the Argon2id master, a sound replacement for a symmetric wrapper? Anything in using one Argon2id output for the sign-in key and the slot key beyond the labels (`derivePasswordKeys`)?
2. **Enrollment proofs.** Do they really stop a fake device from getting the new key on an account with both slots, as section 7.4 claims? Can rule 3 of that section be narrowed for accounts with one slot?
3. **Key commitment.** Is `HKDF(AK_g, label)` in a public link safe, and enough to stop different keys being given to different devices? Should sealed-to-slot and sealed-to-device keys bind the link's hash in HPKE's associated data as proposed, or is there a better way?
4. **The link.** Is it right that there are three signatures, and is the possession signature worth having? Signing a link's exact JSON bytes did leave one ambiguity, found in review: the server read them with a decoder that took a key in any letters' case and the last of a key given twice, so one link could name one set of slots to the server and another to every app. A link is now taken only in its one form, byte for byte (appendix A). Is that enough, or is it worth a binary format, as certificates now have, which can't be read two ways to begin with?
6. **Continuity.** Does "held a leaf in a shared tree for a week" mean what section 9.3 says, against a server that splits trees? Is a week right, and should the rule apply to unverified contacts at all? Is it right that a non-continuous rotation is quiet, rather than the loud `changed`?
7. **The emoji.** It covers the heads only (section 9.4). Is there anything a server gains by showing two people different chains, beyond a false mismatch?
9. **Who outranks whom.** Should the recovery key outrank a hostile rotation? A recovery slot's signing key could sign a link that wins over another at the same generation, so someone who took over with a stolen password couldn't keep the owner out. That only holds if a password alone can no longer replace the recovery key, as it can today, which would be a change in itself.
10. **Replay within a generation.** Answered: what an account trusts is one manifest, under a number that only goes up, and the core carries the number it had reached, so a new device won't take an older one (`manifest.ts`, `manifest` in `VaultCore`).
11. **Credential changes in MLS.** Is changing a `BasicCredential` in a self-update, keeping the signature key, sound in RFC 9420 terms, given that the tree check is what validates it? OpenMLS 0.9.2 accepts it, including for members who joined afterwards by Welcome and by external commit (`a_commit_gives_a_leaf_its_new_certificate` in `mls.rs`), which says it works, not that it's sound.
13. **Post-quantum.** Built since this was asked, with MLS in the same change, as either alone leaves the other open ([POST_QUANTUM.md](POST_QUANTUM.md)): slots, bundles and grants are sealed with X-Wing, ML-KEM-768 and X25519 together, under `zuna/account-slot/v2` and `zuna/account-bundle/v2`, and identity keys, slots' signing keys and links are signed with Ed25519 and ML-DSA-65 together. Is anything in a rotation's design weaker for the larger keys, or for a link checked with hybrid signatures?
15. **Seal key generations.** A seal key now also has a signature saying its generation, and the log of keys has an entry for each one a device registers, so a rotation seals only to the newest the log has for that device, which a device that never saw it can tell too. What a device has seen is only what's left while the log can't be read. Should a rotation also refuse a seal key from too far behind the current generation, at the cost of leaving out a device that's been away?
16. **What a slot proves.** A slot's sealed secret names the root, and whoever signs in requires a core that can sign with its secret. That stops a server alone, but not a holder, who has the root secret. Is there something a device can publish without the secret, that someone who signs in can check, that a holder can't make? Slots can't be rewritten without their secret, so it would have to come from the slot's public half or a link.

### For the owner

These were built as this document recommended, when the owner said to build it without waiting for answers. Each is still the owner's to change.

1. **The bridge.** Gone, with the accounts from before slots it was for.
2. **The neutral line.** When a verified contact's badge drops, a line in the chat says so and asks for nothing: "Dave's security key changed since you verified it. You can compare keys again if you'd like." The alternative is only the badge changing. The line is more honest, since a dropped badge is easy to miss, but it's worth checking against the constraint: it's a notice, not a step.
3. **Retiring compatibility.** Done before any release, apart from dropping the root secret (section 12).
4. **A rotation that keeps failing.** After a day, the device raises the existing security event. It asks for nothing, but it's a message people didn't get before. The alternative is silence, with uploads paused.
5. **Signing out and back in.** With one device, this rotates and drops badges with verified contacts (section 9.3). An attacker signing out a stolen device looks the same, which is why it isn't exempt.

## 14. What people see

Checked against the constraint. Nothing here asks anyone to do anything they don't already do.

| Who | What | Asked to do |
|---|---|---|
| Someone removing a device or changing a password | Nothing new | Nothing |
| Someone recovering | Nothing new. No new recovery key to save | Nothing |
| A contact, usually | Nothing | Nothing |
| A verified contact, when the person signed in on a new device | The badge goes back to unverified, possibly with a line in the chat | Nothing. Comparing again stays optional |
| A contact, during an actual attack | The existing `changed` warning | The existing choice to compare |

## Appendix A: formats

Hashes are SHA-256. Signed JSON is signed as the exact bytes sent. Every signature is a hybrid one: a device's, or a lasting key's for identity keys and slots.

### Link

```
payload = {
  v: 1, user, gen,
  prev,                 H(previous payload), or H("zuna/identity-chain/v1/root|" | user | "|" | IK_0) at gen 1
  identity, hpke,       public keys of this generation
  key_commit,           HKDF(AK_gen, no salt, "zuna/account-key-commit/v1|user|gen", 32)
  slots_hash,           H("zuna/account-slots/v1" | slot(password) | slot(recovery)), each 1 | seal | sign, or 0 if absent
  devices,              [{ id, key }], sorted by id
  removed,              [device id]
  signer                device id
}
by_prev   = Sign(IK_(gen-1), "zuna/identity-link/v1" | payload)
by_new    = Sign(IK_gen,     "zuna/identity-link/v1" | payload)
by_device = Sign(signer,     "zuna/identity-link/v1" | payload)
```

**The link's one form.** The payload is `JSON.stringify` of exactly these keys, in this order, with nothing between: `v` and `gen` as integers, `user`, `signer` and the IDs as text, every key and hash as standard base64 with its padding, `devices` sorted by ID with each one `{"id","key"}` in that order, and `removed` as a list of IDs (`linkPayload` in `generations.ts`). The server takes a link only in that form, byte for byte: it reads the payload, writes what it read again in that form, and refuses the link unless that gives back the bytes it was sent (`readLink` in `api/generations.go`). Its decoder takes a key in any letters' case, the last of a key given twice, and keys it doesn't know, where every app reads the payload with `JSON.parse` and its exact keys, so without this one payload could be two links: `slots_hash` and `Slots_Hash` side by side named one set of slots to the server, which checked those, and another to every device of the account, which pinned those and then had every rotation it made refused, for good. The same went for the devices a link lists and the ones it removes. Text the form would have to escape, which no ID needs, isn't taken at all. Every app holds a link to the same form, whether a rotation sent it, the server handed it over or it was kept from before (`parseLinkPayload`): it writes what it read again and compares, so a link taken any other way, or made up by a server, is no link to it. Links have been written in this one form since generations were built (`7b384a0d`), so no link on any server is in another.

### Keys sealed for someone

```
bundle     = HPKE(device seal public, info "zuna/account-bundle/v2|user|device|gen", aad H(link payload), AK_gen)
sealed_key = HPKE(slot seal public,   info "zuna/account-slot/v2/key|kind|username|gen", aad H(link payload), AK_gen)

HPKE is X-Wing, ML-KEM-768 and X25519, with HKDF-SHA-256 and ChaCha20-Poly1305.
```

The slot's label uses the lowercase username because a new account's slots are made before it has an ID. At generation 0 there's no link, so the associated data is empty.

### Slots and devices

```
slot key      = HKDF(master or recovery key, no salt, "zuna/slot/v1|kind|server|username", 32)
sealed_secret = AEAD(slot key, { seal, sign, root }, "zuna/account-slot/v1/secret|kind")
seal proof    = Sign(device key, "zuna/device-seal/v2|user|device|gen|" | seal public)
enroll proof  = Sign(slot sign,  "zuna/device-enroll/v1|user|device|" | device key)
```

### Certificates

```
payload     = 3 | length | user | length | device | gen (u32) | device key (1,345 bytes)
certificate = payload | Sign(IK_gen, "zuna/device-cert/v3" | payload)       4.8 KB in all
```

Anything else, or one whose key isn't a device's, is refused (`createCertificate`, `parseCertificate` in `crypto.ts`).

### Sealed at rest on the server

```
core       = AEAD(AK_gen, { gen, closed, root pair, identity pair, hpke pair, older account keys,
                            older author roots, older hpke secrets, community key,
                            slot public keys, the manifest's number },
                  "zuna/vault-core/v2|user|gen")                     gen >= 1
core       = AEAD(AK_0, the same, "zuna/vault-core/v1")              gen = 0
vault item = AEAD(AK_gen, data, "zuna/vault-item/v2|gen|id")        gen >= 1
vault item = AEAD(AK_0,   data, "zuna/vault-item/<id>")             gen = 0
profile_sig = Sign(IK_gen, "zuna/profile-sig/v2|user|gen|" | profile ciphertext)
```

The core has a limit of its own, 64 KiB (`maxVaultCoreBytes`), as its hybrid keys alone come to many kilobytes. Closing a generation removes its account key and keeps its author root, 32 bytes, as each HPKE secret that stays costs.

### Server

Columns on `users`: `key_generation`, `identity_head`, `profile_sig`. On `devices`: `seal_key`, `seal_generation`, `seal_proof`, `enroll_proof`. On `vault_items`: `generation`.

New tables: `identity_links`, `account_slots`, `account_bundles`. All of this is at the end of `migrations` in `store/migrations.go`, and of `postgresMigrations` in `store/postgres.go`.

| Route | Wrapper | Purpose |
|---|---|---|
| `POST /api/account/rotate` | `withDevice`, `proven`, tightly limited | The transaction in section 8.2 |
| `GET /api/account` | `withDevice` | Generation, this device's bundle, the core |
| `POST /api/account/bundles` | `withDevice`, `proven` | Late delivery |
| `POST /api/account/core` | `withDevice`, `proven` | Closing a generation. Guarded by the generation |
| `PUT /api/devices/{id}/seal-key` | `withDevice`, `proven`, own device only | Registering a seal key, with its generation. Tells the account's other devices, which is what late delivery starts from |
| `PUT /api/devices/{id}/certificate` | `withDevice`, `proven`, own device only | Publishing a new certificate |
| `GET /api/users/{id}/identity-links` | `withDevice` | A person's links, after a given generation |
| `GET /api/vault`, `GET /api/vault/older` | `withDevice` | The vault, with generations |
| `PUT /api/vault`, `POST /api/vault/reseal` | `withDevice`, `proven` | Writing it, and sealing it again |
| `GET /api/history-grants` | `withDevice` | Grants, which a device deletes once it has handled them |

`POST /api/auth/register` takes both slots. `POST /api/auth/login` and `/recover` give the slot for the secret used, the generation and the link at the head. `POST /api/devices` takes the generation the device signed in at, its seal key and the proof of its generation, and its enrollment proof, and refuses an old generation.

### On the device

`AccountState` gains the seal key pair and the last one. The generation, head and root keys, older keys and pinned slot public keys are in its `core`. A local migration adds `identity_chain`, `identity_state` and `device_first_leaf`, at the end of `MIGRATIONS`. The intent goes in `kv`.
