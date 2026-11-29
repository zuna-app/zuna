package api

import (
	"bytes"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strconv"

	"zuna/server/internal/hybrid"
	"zuna/server/internal/store"
)

// Generations of an account's keys. The server orders them and can't read them.
// docs/ACCOUNT_KEY_ROTATION.md has the design.

const identityLinkLabel = "zuna/identity-link/v1"

// How many links someone's chain is read in at a time.
const maxLinksRead = 200

func validSlot(slot store.Slot) bool {
	return (slot.Kind == "password" || slot.Kind == "recovery") && len(slot.SealKey) == hpkePublicSize && hybrid.IsPublic(slot.SignKey, hybrid.Lasting) &&
		len(slot.SealedSecret) > 0 && len(slot.SealedSecret) <= maxDetailBytes && len(slot.SealedKey) > 0 && len(slot.SealedKey) <= maxDetailBytes
}

// validNewSlots is a pair of slots, one of each, as a new account has.
func validNewSlots(slots []store.Slot) bool {
	return len(slots) == 2 && validSlot(slots[0]) && validSlot(slots[1]) && slots[0].Kind != slots[1].Kind
}

// nextSlots are the slots a rotation leaves an account with: one for each it has,
// and none added. A slot sent with only its new key keeps the rest of what's
// stored, and one sent whole replaces it, which replaced says.
func nextSlots(stored map[string]store.Slot, sent []store.Slot) ([]store.Slot, map[string]bool, bool) {
	if len(sent) != len(stored) {
		return nil, nil, false
	}
	slots := []store.Slot{}
	replaced := map[string]bool{}
	for _, slot := range sent {
		old, ok := stored[slot.Kind]
		if !ok || slices.ContainsFunc(slots, func(other store.Slot) bool { return other.Kind == slot.Kind }) {
			return nil, nil, false
		}
		if len(slot.SealKey) == 0 && len(slot.SignKey) == 0 && len(slot.SealedSecret) == 0 {
			slot.SealKey, slot.SignKey, slot.SealedSecret = old.SealKey, old.SignKey, old.SealedSecret
		} else {
			replaced[slot.Kind] = true
		}
		if !validSlot(slot) {
			return nil, nil, false
		}
		slots = append(slots, slot)
	}
	return slots, replaced, true
}

// slotsHash is what a link says of the slots, as slotsHash in packages/core/src/generations.ts
// makes it: each kind's public keys, in a fixed order, or a zero for one that's absent.
func slotsHash(slots []store.Slot) []byte {
	sum := sha256.New()
	sum.Write([]byte("zuna/account-slots/v1"))
	for _, kind := range []string{"password", "recovery"} {
		at := slices.IndexFunc(slots, func(slot store.Slot) bool { return slot.Kind == kind })
		if at < 0 {
			sum.Write([]byte{0})
			continue
		}
		sum.Write([]byte{1})
		sum.Write(slots[at].SealKey)
		sum.Write(slots[at].SignKey)
	}
	return sum.Sum(nil)
}

func (s *Server) handleAccount(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	state, err := s.db.Account(r.Context(), sess.UserID, sess.DeviceID)
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, state)
}

// linkPayload is what a link says, as readLink reads it.
type linkPayload struct {
	V         int64        `json:"v"`
	User      string       `json:"user"`
	Gen       int64        `json:"gen"`
	Prev      []byte       `json:"prev"`
	Identity  []byte       `json:"identity"`
	Hpke      []byte       `json:"hpke"`
	KeyCommit []byte       `json:"key_commit"`
	SlotsHash []byte       `json:"slots_hash"`
	Devices   []linkDevice `json:"devices"`
	Removed   []string     `json:"removed"`
	Signer    string       `json:"signer"`
}

type linkDevice struct {
	ID  string `json:"id"`
	Key []byte `json:"key"`
}

// readLink reads a link's payload only if it's exactly what an app writes, byte for byte:
// what Go's decoder makes of it, written again as buildLink in packages/core/src/generations.ts
// writes it. Go's decoder takes a key in any letters' case, the last of a key given twice,
// and keys it doesn't know, where every app reads a link with JSON.parse and its exact keys,
// so a payload the two could read differently would have this server check one link and
// every app follow another, such as one naming slots the server doesn't keep. A payload in
// the app's one form reads the same to both.
func readLink(raw []byte) (linkPayload, bool) {
	var payload linkPayload
	if json.Unmarshal(raw, &payload) != nil {
		return linkPayload{}, false
	}
	written, ok := payload.appForm()
	if !ok || !bytes.Equal(written, raw) {
		return linkPayload{}, false
	}
	return payload, true
}

// appForm writes a link's payload as buildLink does: JSON.stringify of an object with these
// keys in this order, bytes in standard base64 with padding, devices sorted by ID, and
// nothing between. Only text JSON.stringify writes as it is can be written here, so a link
// whose text would need escaping, which no app's IDs do, isn't in its form.
func (p linkPayload) appForm() ([]byte, bool) {
	ok := true
	out := make([]byte, 0, 4096)
	text := func(s string) {
		for i := 0; i < len(s); i++ {
			if c := s[i]; c < 0x20 || c > 0x7e || c == '"' || c == '\\' {
				ok = false
			}
		}
		out = append(append(append(out, '"'), s...), '"')
	}
	data := func(b []byte) { out = append(base64.StdEncoding.AppendEncode(append(out, '"'), b), '"') }
	// What JSON.stringify writes an integer as, which it can hold exactly.
	number := func(n int64) {
		if n > maxSafeInteger || n < -maxSafeInteger {
			ok = false
		}
		out = strconv.AppendInt(out, n, 10)
	}
	key := func(name string) { out = append(append(append(out, ',', '"'), name...), '"', ':') }

	out = append(out, `{"v":`...)
	number(p.V)
	key("user")
	text(p.User)
	key("gen")
	number(p.Gen)
	key("prev")
	data(p.Prev)
	key("identity")
	data(p.Identity)
	key("hpke")
	data(p.Hpke)
	key("key_commit")
	data(p.KeyCommit)
	key("slots_hash")
	data(p.SlotsHash)
	key("devices")
	out = append(out, '[')
	for i, device := range p.Devices {
		// Sorted, each once. For text of ASCII alone, Go's order is JavaScript's.
		if i > 0 {
			ok = ok && p.Devices[i-1].ID < device.ID
			out = append(out, ',')
		}
		out = append(out, `{"id":`...)
		text(device.ID)
		out = append(out, `,"key":`...)
		data(device.Key)
		out = append(out, '}')
	}
	out = append(out, ']')
	key("removed")
	out = append(out, '[')
	for i, id := range p.Removed {
		if i > 0 {
			out = append(out, ',')
		}
		text(id)
	}
	out = append(out, ']')
	key("signer")
	text(p.Signer)
	out = append(out, '}')
	return out, ok
}

// The largest integer JavaScript's numbers hold exactly, as Number.isSafeInteger takes them.
const maxSafeInteger = 1<<53 - 1

func rootLinkHash(userID string, root []byte) []byte {
	sum := sha256.Sum256(append([]byte("zuna/identity-chain/v1/root|"+userID+"|"), root...))
	return sum[:]
}

func signedLink(public, payload, signature []byte) bool {
	return hybrid.Verify(public, append([]byte(identityLinkLabel), payload...), signature)
}

// checkLink is the honest server's part: a link has to follow from the one before
// and be signed by the keys it says. Clients check all of it again for themselves,
// so this only stops a mistake from reaching every contact.
func checkLink(payload linkPayload, link store.IdentityLink, userID, deviceID string, expected int64, head []byte, previous *store.IdentityLink) bool {
	if payload.V != 1 || payload.User != userID || payload.Gen != expected+1 || payload.Signer != deviceID ||
		!hybrid.IsPublic(payload.Identity, hybrid.Lasting) || len(payload.Hpke) != hpkePublicSize || len(payload.KeyCommit) != sha256.Size ||
		link.Generation != payload.Gen {
		return false
	}
	var prev []byte
	if previous == nil {
		prev = rootLinkHash(userID, head)
	} else {
		sum := sha256.Sum256(previous.Payload)
		prev = sum[:]
	}
	if subtle.ConstantTimeCompare(payload.Prev, prev) != 1 {
		return false
	}
	// Each device once, as every app holds a link to: one named twice would be taken here
	// and refused by everyone else, which would leave the account's chain where nobody follows.
	var signer []byte
	named := map[string]bool{}
	for _, device := range payload.Devices {
		if named[device.ID] {
			return false
		}
		named[device.ID] = true
		if device.ID == deviceID {
			signer = device.Key
		}
	}
	return signedLink(head, link.Payload, link.ByPrev) && signedLink(payload.Identity, link.Payload, link.ByNew) && signedLink(signer, link.Payload, link.ByDevice)
}

func (s *Server) handleRotate(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	var body struct {
		ExpectedGeneration int64              `json:"expected_generation"`
		Link               store.IdentityLink `json:"link"`
		VaultCore          []byte             `json:"vault_core"`
		ProfileSig         []byte             `json:"profile_sig"`
		Slots              []store.Slot       `json:"slots"`
		Bundles            []store.Bundle     `json:"bundles"`
		Items              []store.VaultItem  `json:"items"`
		Password           *struct {
			CurrentAuthKey  []byte          `json:"current_auth_key"`
			RecoveryAuthKey []byte          `json:"recovery_auth_key"`
			KDF             store.KDFParams `json:"kdf"`
			AuthKey         []byte          `json:"auth_key"`
		} `json:"password"`
		Recovery *struct {
			CurrentAuthKey  []byte `json:"current_auth_key"`
			RecoveryAuthKey []byte `json:"recovery_auth_key"`
		} `json:"recovery"`
	}
	if !readJSONUpTo(w, r, maxVaultBody, &body) {
		return
	}
	if !s.rotateLimiter.Allow(sess.UserID) {
		writeError(w, http.StatusTooManyRequests, "rate_limited", "This account's keys have changed too many times. Try again in a moment.")
		return
	}
	valid := len(body.VaultCore) > 0 && len(body.VaultCore) <= maxVaultCoreBytes && len(body.ProfileSig) <= hybrid.LastingSignatureSize && validVaultItems(body.Items)
	for _, slot := range body.Slots {
		// A slot that isn't new keeps what it had, and only gets the new key.
		slotValid := slot.Kind == "password" || slot.Kind == "recovery"
		valid = valid && slotValid && len(slot.SealedKey) > 0 && len(slot.SealedKey) <= maxDetailBytes
	}
	payload, read := readLink(body.Link.Payload)
	if !valid || !read {
		writeError(w, http.StatusBadRequest, "bad_request", "That rotation isn't valid.")
		return
	}

	current, head, previous, err := s.db.Head(r.Context(), sess.UserID)
	if err != nil {
		writeFailure(w, err)
		return
	}
	if current != body.ExpectedGeneration {
		s.staleRotation(w, r, sess.UserID, body.ExpectedGeneration, current, body.Link.Payload)
		return
	}
	// What's read from here on, the slots and the sign-in material, may be a newer
	// generation's, if another rotation went through since the head was read, and a
	// rotation built for an older one has lost, which its device starts again from: it
	// mustn't be told it isn't valid, which its device gives up on for good. Only a
	// rotation changes those, under a generation that only goes up, so a refusal stands
	// when the generation read again is still the one this rotation was built for.
	lost := func() bool {
		now, _, _, err := s.db.Head(r.Context(), sess.UserID)
		switch {
		case err != nil:
			writeFailure(w, err)
		case now != body.ExpectedGeneration:
			s.staleRotation(w, r, sess.UserID, body.ExpectedGeneration, now, body.Link.Payload)
		default:
			return false
		}
		return true
	}
	if !checkLink(payload, body.Link, sess.UserID, sess.DeviceID, body.ExpectedGeneration, head, previous) {
		writeError(w, http.StatusBadRequest, "bad_request", "This key rotation doesn't follow the previous one.")
		return
	}

	// Every slot gets the new key, and a slot is only replaced along with the secret
	// that opens it, proven below: otherwise a device, with neither secret, could
	// leave itself a way back in once it's removed. What's stored is what the link
	// names, since that's what every device goes on sealing to.
	stored, err := s.db.Slots(r.Context(), sess.UserID)
	if err != nil {
		writeFailure(w, err)
		return
	}
	slots, replaced, ok := nextSlots(stored, body.Slots)
	if !ok || replaced["password"] != (body.Password != nil) || replaced["recovery"] != (body.Recovery != nil) ||
		subtle.ConstantTimeCompare(slotsHash(slots), payload.SlotsHash) != 1 {
		if !lost() {
			writeError(w, http.StatusBadRequest, "bad_request", "That rotation isn't valid.")
		}
		return
	}

	rotation := store.Rotation{
		UserID:       sess.UserID,
		TokenHash:    hashToken(bearerToken(r)),
		Expected:     body.ExpectedGeneration,
		Link:         body.Link,
		Carried:      map[string][]byte{},
		Removed:      payload.Removed,
		IdentityHead: payload.Identity,
		VaultCore:    body.VaultCore,
		ProfileSig:   body.ProfileSig,
		Slots:        slots,
		Bundles:      body.Bundles,
		Items:        body.Items,
		Quota:        s.vaultQuotaBytes(),
		MostItems:    maxVaultItems,
	}
	for _, device := range payload.Devices {
		rotation.Carried[device.ID] = device.Key
	}
	for i := range rotation.Items {
		rotation.Items[i].Generation = payload.Gen
	}

	creds, err := s.credentialsOf(r, sess)
	if err != nil {
		writeFailure(w, err)
		return
	}
	// Checking the current password or recovery key counts as a sign-in does, or a
	// session token would be a faster way to guess it.
	proving := body.Password != nil || body.Recovery != nil
	if proving && !s.trySignIn(w, r, sess.Username) {
		return
	}
	if p := body.Password; p != nil {
		proved := subtle.ConstantTimeCompare(saltedHash(creds.AuthSalt, p.CurrentAuthKey), creds.AuthHash) == 1 ||
			subtle.ConstantTimeCompare(saltedHash(creds.RecoverySalt, p.RecoveryAuthKey), creds.RecoveryHash) == 1
		if !proved {
			if !lost() {
				writeError(w, http.StatusForbidden, "invalid_credentials", "Your current password isn't correct.")
			}
			return
		}
		if !validKDF(p.KDF) || len(p.AuthKey) != 32 {
			writeError(w, http.StatusBadRequest, "bad_request", "The new password data is incomplete.")
			return
		}
		salt := newSalt()
		rotation.Password = &store.PasswordChange{KDF: p.KDF, AuthHash: saltedHash(salt, p.AuthKey), AuthSalt: salt}
	}
	if c := body.Recovery; c != nil {
		if subtle.ConstantTimeCompare(saltedHash(creds.AuthSalt, c.CurrentAuthKey), creds.AuthHash) != 1 {
			if !lost() {
				writeError(w, http.StatusForbidden, "invalid_credentials", "Your current password isn't correct.")
			}
			return
		}
		if len(c.RecoveryAuthKey) != 32 {
			writeError(w, http.StatusBadRequest, "bad_request", "The new recovery key data is incomplete.")
			return
		}
		salt := newSalt()
		rotation.Recovery = &store.RecoveryChange{Hash: saltedHash(salt, c.RecoveryAuthKey), Salt: salt}
	}
	if proving {
		s.signInSucceeded(r, sess.Username)
	}

	if err := s.db.ApplyRotation(r.Context(), rotation); err != nil {
		writeFailure(w, err)
		return
	}
	for _, id := range payload.Removed {
		s.hub.ToUsers([]string{sess.UserID}, Event{Type: "device_revoked", Data: map[string]string{"device_id": id}})
		s.deviceGone(r.Context(), sess.UserID, id)
		s.hub.Disconnect(sess.UserID, id)
	}
	s.notified.forget(payload.Removed...)
	s.hub.ToUsersExcept([]string{sess.UserID}, sess.DeviceID, Event{Type: "account", Data: map[string]int64{"generation": payload.Gen}})
	s.broadcastUser(r, sess.UserID)
	writeOK(w)
}

// staleRotation answers a rotation built for a generation the account has moved past:
// the same one sent again, by a device that never heard the answer, went through, and
// any other lost.
func (s *Server) staleRotation(w http.ResponseWriter, r *http.Request, userID string, expected, current int64, payload []byte) {
	links, err := s.db.IdentityLinks(r.Context(), userID, expected, 1)
	if err != nil {
		writeFailure(w, err)
		return
	}
	if len(links) == 1 && bytes.Equal(links[0].Payload, payload) {
		writeOK(w)
		return
	}
	writeFailure(w, &store.GenerationConflictError{Current: current})
}

func (s *Server) handleBundles(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	var body struct {
		Generation int64          `json:"generation"`
		Bundles    []store.Bundle `json:"bundles"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if err := s.db.PutBundles(r.Context(), sess.UserID, body.Generation, body.Bundles); err != nil {
		writeFailure(w, err)
		return
	}
	s.hub.ToUsersExcept([]string{sess.UserID}, sess.DeviceID, Event{Type: "account", Data: map[string]int64{"generation": body.Generation}})
	writeOK(w)
}

func (s *Server) handleCloseGeneration(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	var body struct {
		Generation int64  `json:"generation"`
		VaultCore  []byte `json:"vault_core"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if len(body.VaultCore) == 0 || len(body.VaultCore) > maxVaultCoreBytes {
		writeError(w, http.StatusBadRequest, "bad_request", "The vault data isn't valid.")
		return
	}
	if err := s.db.CloseGeneration(r.Context(), sess.UserID, body.Generation, body.VaultCore); err != nil {
		writeFailure(w, err)
		return
	}
	s.hub.ToUsersExcept([]string{sess.UserID}, sess.DeviceID, Event{Type: "account", Data: map[string]int64{"generation": body.Generation}})
	writeOK(w)
}

// ownDevice refuses a device speaking for another one.
func ownDevice(w http.ResponseWriter, r *http.Request, sess *store.Session) bool {
	if r.PathValue("id") != sess.DeviceID {
		writeError(w, http.StatusForbidden, "forbidden", "A device can only change what's its own.")
		return false
	}
	return true
}

func (s *Server) handleSealKey(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	if !ownDevice(w, r, sess) {
		return
	}
	var body struct {
		SealKey        []byte `json:"seal_key"`
		SealGeneration *int64 `json:"seal_generation"`
		SealProof      []byte `json:"seal_proof"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if len(body.SealKey) != hpkePublicSize || body.SealGeneration == nil || len(body.SealProof) != hybrid.DeviceSignatureSize {
		writeError(w, http.StatusBadRequest, "bad_request", "That key isn't valid.")
		return
	}
	if !s.sealKeyLimiter.Allow(sess.DeviceID) {
		writeError(w, http.StatusTooManyRequests, "rate_limited", "That's too many changes at once. Please wait a moment.")
		return
	}
	changed, err := s.db.SetDeviceSealKey(r.Context(), sess.UserID, sess.DeviceID, body.SealKey, *body.SealGeneration, body.SealProof)
	if err != nil {
		writeFailure(w, err)
		return
	}
	// The one the log has already, sent again, changes nothing, and nobody is told of it.
	if !changed {
		writeOK(w)
		return
	}
	s.hub.ToUsersExcept([]string{sess.UserID}, sess.DeviceID, Event{Type: "account"})
	s.broadcastUser(r, sess.UserID)
	writeOK(w)
}

func (s *Server) handleCertificate(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	if !ownDevice(w, r, sess) {
		return
	}
	var body struct {
		Certificate []byte `json:"certificate"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if len(body.Certificate) == 0 || len(body.Certificate) > maxDetailBytes {
		writeError(w, http.StatusBadRequest, "bad_request", "That certificate isn't valid.")
		return
	}
	if !s.certificateLimiter.Allow(sess.DeviceID) {
		writeError(w, http.StatusTooManyRequests, "rate_limited", "That's too many changes at once. Please wait a moment.")
		return
	}
	changed, err := s.db.SetDeviceCertificate(r.Context(), sess.UserID, sess.DeviceID, body.Certificate)
	if err != nil {
		writeFailure(w, err)
		return
	}
	if changed {
		s.broadcastUser(r, sess.UserID)
	}
	writeOK(w)
}

func (s *Server) handleIdentityLinks(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	if !s.canSee(w, r, sess, r.PathValue("id")) {
		return
	}
	links, err := s.db.IdentityLinks(r.Context(), r.PathValue("id"), queryInt(r, "after", 0), maxLinksRead)
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"links": links})
}

func (s *Server) handleVaultGet(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	items, err := s.db.VaultItems(r.Context(), sess.UserID, queryInt(r, "since", 0), queryLimit(r, 500, 1000))
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleVaultPut(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	var body struct {
		Generation int64             `json:"generation"`
		Items      []store.VaultItem `json:"items"`
	}
	if !readJSONUpTo(w, r, maxVaultBody, &body) {
		return
	}
	if !validVaultItems(body.Items) {
		writeError(w, http.StatusBadRequest, "bad_request", "A vault item isn't valid.")
		return
	}
	seq, err := s.db.PutVaultItemsAt(r.Context(), sess.UserID, body.Generation, body.Items, s.vaultQuotaBytes(), maxVaultItems)
	if errors.Is(err, store.ErrLimit) {
		writeError(w, http.StatusRequestEntityTooLarge, "too_large", "Your account's encrypted storage is full.")
		return
	}
	if err != nil {
		writeFailure(w, err)
		return
	}
	s.hub.ToUsersExcept([]string{sess.UserID}, sess.DeviceID, Event{Type: "vault", Data: map[string]int64{"seq": seq}})
	writeJSON(w, http.StatusOK, map[string]int64{"seq": seq})
}

func (s *Server) handleVaultOlder(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	generation, err := s.db.KeyGeneration(r.Context(), sess.UserID)
	if err != nil {
		writeFailure(w, err)
		return
	}
	items, err := s.db.OlderVaultItems(r.Context(), sess.UserID, generation, queryLimit(r, 500, 1000))
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleVaultReseal(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	var body struct {
		Generation int64             `json:"generation"`
		Items      []store.VaultItem `json:"items"`
		Delete     []string          `json:"delete"`
	}
	if !readJSONUpTo(w, r, maxVaultBody, &body) {
		return
	}
	if !validVaultItems(body.Items) {
		writeError(w, http.StatusBadRequest, "bad_request", "A vault item isn't valid.")
		return
	}
	if err := s.db.ResealVaultItems(r.Context(), sess.UserID, body.Generation, body.Items, body.Delete); err != nil {
		writeFailure(w, err)
		return
	}
	writeOK(w)
}
