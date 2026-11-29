package api_test

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"zuna/server/internal/api"
	"zuna/server/internal/hybrid"
	"zuna/server/internal/store"
)

// A link is taken only in the one form an app writes it, byte for byte, since the
// server checks it with Go's decoder and every app acts on it with JSON.parse: a
// payload the two read differently would have the server check one link and the
// apps follow another (docs/ACCOUNT_KEY_ROTATION.md, "The link's one form").

// slotsOf is what signing in with each secret gives of the account's slots.
func (k *keyed) slotsOf(name string, password, recovery byte) [2]store.Slot {
	k.h.t.Helper()
	var out struct {
		Slot *store.Slot `json:"slot"`
	}
	var slots [2]store.Slot
	k.h.mustDo("POST", "/api/auth/login", "", map[string]any{"username": name, "auth_key": bytesOf(32, password)}, &out)
	slots[0], out.Slot = *out.Slot, nil
	k.h.mustDo("POST", "/api/auth/recover", "", map[string]any{"username": name, "recovery_auth_key": bytesOf(32, recovery)}, &out)
	slots[1] = *out.Slot
	return slots
}

// generationOf is the account's generation, and how many links it has.
func (k *keyed) generationOf() (int64, int) {
	k.h.t.Helper()
	var me store.PublicUser
	k.h.mustDo("GET", "/api/users/"+k.userID, k.token, nil, &me)
	var links struct {
		Links []store.IdentityLink `json:"links"`
	}
	k.h.mustDo("GET", "/api/users/"+k.userID+"/identity-links?after=0", k.token, nil, &links)
	return me.KeyGeneration, len(links.Links)
}

// signedRotation is a rotation to the next generation with exactly this payload, signed
// as an app signs one, keeping the account's slots.
func (k *keyed) signedRotation(payload []byte, next *hybrid.Key) map[string]any {
	generation := int64(len(k.links)) + 1
	return map[string]any{
		"slots":               k.keptSlots(),
		"expected_generation": generation - 1,
		"link": map[string]any{
			"generation": generation, "payload": payload, "by_prev": signed(k.head, payload), "by_new": signed(next, payload), "by_device": signed(k.device, payload),
		},
		"vault_core": []byte("core at the new generation"),
	}
}

// withTrailingBits is a padded base64 text with the bits after its last byte set, which
// lenient decoders read as the same bytes.
func withTrailingBits(text string) string {
	const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
	last := strings.TrimRight(text, "=")
	at := strings.IndexByte(alphabet, last[len(last)-1])
	return last[:len(last)-1] + string(alphabet[at|1]) + text[len(last):]
}

// valueIn is how the app's form writes one field's value.
func valueIn(t *testing.T, fields map[string]any, key string) string {
	t.Helper()
	one := string(appLink(t, map[string]any{key: fields[key]}))
	return strings.TrimSuffix(strings.TrimPrefix(one, `{"`+key+`":`), "}")
}

func TestALinkIsTakenOnlyAsAnAppWritesIt(t *testing.T) {
	h := newHarness(t, func(cfg *api.Config) { cfg.Unlimited = true })
	owner := h.signUp("owner", h.invite)
	before := owner.slotsOf("owner", 'o', 'p')

	// A second device, so that a link lists two and their order counts.
	var login struct {
		Token string `json:"token"`
	}
	h.mustDo("POST", "/api/auth/login", "", map[string]any{"username": "owner", "auth_key": bytesOf(32, 'o')}, &login)
	second, secondKey := store.NewID(), newDeviceKey(t)
	h.mustDo("POST", "/api/devices", login.Token, newDevice(second, publicOf(secondKey)), nil)

	next := newKey(t)
	prev := sha256.Sum256(append([]byte("zuna/identity-chain/v1/root|"+owner.userID+"|"), publicOf(owner.root)...))
	fields := map[string]any{
		"v": 1, "user": owner.userID, "gen": 1, "prev": prev[:], "identity": publicOf(next), "hpke": hpkeShape(5),
		"key_commit": bytesOf(32, 6), "slots_hash": slotsHashOf(owner.slots),
		"devices": []map[string]any{{"id": owner.client.device, "key": publicOf(owner.device)}, {"id": second, "key": publicOf(secondKey)}},
		"removed": []string{}, "signer": owner.client.device,
	}
	honest := string(appLink(t, fields))
	value := func(key string) string { return valueIn(t, fields, key) }
	// changed is the honest payload with old made new, which has to be in it.
	changed := func(old, new string) string {
		t.Helper()
		if !strings.Contains(honest, old) {
			t.Fatalf("%q isn't in the payload", old)
		}
		return strings.Replace(honest, old, new, 1)
	}
	added := func(extra string) string { return strings.TrimSuffix(honest, "}") + "," + extra + "}" }
	low, high := owner.client.device, second
	if high < low {
		low, high = high, low
	}
	devices := map[string][]byte{owner.client.device: publicOf(owner.device), second: publicOf(secondKey)}
	device := func(id string) string {
		return `{"id":"` + id + `","key":"` + base64.StdEncoding.EncodeToString(devices[id]) + `"}`
	}
	firstDevice := device(low)
	firstKey := base64.StdEncoding.EncodeToString(devices[low])
	commit := base64.StdEncoding.EncodeToString(bytesOf(32, 6))
	previous := base64.StdEncoding.EncodeToString(prev[:])
	identity := base64.StdEncoding.EncodeToString(publicOf(next))
	signer := owner.client.device

	cases := []struct{ what, payload string }{}
	for _, key := range linkKeys {
		cases = append(cases,
			struct{ what, payload string }{key + " twice", added(`"` + key + `":` + value(key))},
			struct{ what, payload string }{key + " again in other letters", added(`"` + strings.ToUpper(key[:1]) + key[1:] + `":` + value(key))},
			struct{ what, payload string }{key + " in other letters alone", changed(`"`+key+`":`, `"`+strings.ToUpper(key)+`":`)},
			struct{ what, payload string }{key + " left out", strings.Replace(strings.Replace(honest, `"`+key+`":`+value(key)+`,`, "", 1), `,"`+key+`":`+value(key), "", 1)},
			struct{ what, payload string }{key + " as null", changed(`"`+key+`":`+value(key), `"`+key+`":null`)},
		)
	}
	cases = append(cases, []struct{ what, payload string }{
		{"slots_hash again in other letters, naming other slots", added(`"Slots_Hash":"` + base64.StdEncoding.EncodeToString(bytesOf(32, 9)) + `"`)},
		{"devices again in other letters, naming fewer", added(`"Devices":[` + device(owner.client.device) + `]`)},
		{"removed again in other letters, naming a device", added(`"Removed":["` + second + `"]`)},
		{"signer again in other letters", added(`"SIGNER":"` + second + `"`)},
		{"a key nobody knows, last", added(`"note":"hello"`)},
		{"a key nobody knows, first", changed(`{"v":1`, `{"note":"hello","v":1`)},
		{"a key written with an escape", changed(`"v":1`, `"\u0076":1`)},
		{"slots_hash written with an escape", changed(`"slots_hash":`, `"slots\u005fhash":`)},
		{"a value written with an escape", changed(`"signer":"`+signer, `"signer":"\u00`+fmt.Sprintf("%x", signer[0])+signer[1:])},
		{"base64 written with an escape", changed(`"prev":"`+previous[:4], `"prev":"`+previous[:3]+`\u00`+fmt.Sprintf("%x", previous[3]))},
		{"base64 with a line break in it", changed(`"prev":"`+previous[:4], `"prev":"`+previous[:4]+`\n`)},
		{"base64 with bits after its end", changed(`"prev":"`+previous, `"prev":"`+withTrailingBits(previous))},
		{"base64 without its padding", changed(`"prev":"`+previous, `"prev":"`+strings.TrimRight(previous, "="))},
		{"base64 of the URL's alphabet", changed(`"identity":"`+identity, `"identity":"`+base64.URLEncoding.EncodeToString(publicOf(next)))},
		{"key_commit without its padding", changed(`"key_commit":"`+commit, `"key_commit":"`+strings.TrimRight(commit, "="))},
		{"a key commitment of another length", changed(`"key_commit":"`+commit, `"key_commit":"`+base64.StdEncoding.EncodeToString(bytesOf(31, 6)))},
		{"keys in another order", changed(`"user":"`+owner.userID+`","gen":1`, `"gen":1,"user":"`+owner.userID+`"`)},
		{"key_commit after slots_hash", changed(`"key_commit":`+value("key_commit")+`,"slots_hash":`+value("slots_hash"), `"slots_hash":`+value("slots_hash")+`,"key_commit":`+value("key_commit"))},
		{"devices out of order", changed(device(low)+","+device(high), device(high)+","+device(low))},
		{"a device's keys in another order", changed(firstDevice, `{"key":"`+firstKey+`","id":"`+low+`"}`)},
		{"a device with a key nobody knows", changed(firstDevice, strings.TrimSuffix(firstDevice, "}")+`,"name":"phone"}`)},
		{"a device's id again in other letters", changed(firstDevice, strings.TrimSuffix(firstDevice, "}")+`,"ID":"`+high+`"}`)},
		{"a device's key again in other letters", changed(firstDevice, strings.TrimSuffix(firstDevice, "}")+`,"Key":"`+base64.StdEncoding.EncodeToString(devices[high])+`"}`)},
		{"a device's id in other letters alone", changed(firstDevice, strings.Replace(firstDevice, `"id"`, `"Id"`, 1))},
		{"a device's id as null", changed(firstDevice, `{"id":null,"key":"`+firstKey+`"}`)},
		{"a device's key as null", changed(firstDevice, `{"id":"`+low+`","key":null}`)},
		{"a device as null", changed(firstDevice, `null`)},
		{"a space after the brace", changed(`{"v"`, `{ "v"`)},
		{"a space after a colon", changed(`"v":1`, `"v": 1`)},
		{"a space before the payload", " " + honest},
		{"a line break after it", honest + "\n"},
		{"a byte-order mark before it", "\xEF\xBB\xBF" + honest},
		{"a second object after it", honest + "{}"},
		{"a value after it", honest + `"x"`},
		{"v written as 1.0", changed(`"v":1`, `"v":1.0`)},
		{"v written as 1e0", changed(`"v":1`, `"v":1e0`)},
		{"gen written as 1.0", changed(`"gen":1`, `"gen":1.0`)},
		{"gen written as 1E0", changed(`"gen":1`, `"gen":1E0`)},
		{"gen written as 10e-1", changed(`"gen":1`, `"gen":10e-1`)},
		{"gen as text", changed(`"gen":1`, `"gen":"1"`)},
		{"a removed device with a letter outside ASCII", changed(`"removed":[]`, `"removed":["é"]`)},
		{"a removed device written with an escape", changed(`"removed":[]`, `"removed":["\u00e9"]`)},
		{"a removed device with a control character", changed(`"removed":[]`, `"removed":["\u0007"]`)},
	}...)

	for _, c := range cases {
		if c.payload == honest {
			t.Fatalf("%s: the payload is the honest one", c.what)
		}
		status, resp := h.do("POST", "/api/account/rotate", owner.token, owner.signedRotation([]byte(c.payload), next), nil)
		if status != http.StatusBadRequest {
			t.Errorf("%s: got %d %v, want 400", c.what, status, resp)
		}
		if generation, links := owner.generationOf(); generation != 0 || links != 0 {
			t.Fatalf("%s: the account is at generation %d with %d links", c.what, generation, links)
		}
	}
	after := owner.slotsOf("owner", 'o', 'p')
	for i := range before {
		if !bytes.Equal(before[i].SealKey, after[i].SealKey) || !bytes.Equal(before[i].SignKey, after[i].SignKey) ||
			!bytes.Equal(before[i].SealedSecret, after[i].SealedSecret) || !bytes.Equal(before[i].SealedKey, after[i].SealedKey) {
			t.Fatalf("the %s slot changed", before[i].Kind)
		}
	}

	// The same link as an app writes it goes through.
	h.mustDo("POST", "/api/account/rotate", owner.token, owner.signedRotation([]byte(honest), next), nil)
	if generation, links := owner.generationOf(); generation != 1 || links != 1 {
		t.Fatalf("the honest link left the account at generation %d with %d links", generation, links)
	}
}

// Z-01, the way around 84dbd27a that review found: a link whose slots_hash the server
// read from one key and every app from another. The server kept the account's slots, the
// apps pinned the device's, and every later rotation, which names those, was refused.
func TestALinkCantNameOtherSlotsToTheAppsThanToTheServer(t *testing.T) {
	h := newHarness(t, func(cfg *api.Config) { cfg.AuthBurst = 100_000 })
	owner := h.signUp("owner", h.invite)
	carried := map[string][]byte{owner.client.device: publicOf(owner.device)}
	before := owner.slotsOf("owner", 'o', 'p')

	// What an app reads names slots of the device's own, and what the server reads, the account's.
	mine := map[string][2][]byte{"password": {hpkeShape(9), lastingShape(10)}, "recovery": {hpkeShape(9), lastingShape(10)}}
	real := owner.slots
	owner.slots = mine
	body, next := owner.rotation(carried, nil)
	owner.slots = real
	link := body["link"].(map[string]any)
	payload := link["payload"].([]byte)
	payload = append(payload[:len(payload)-1], []byte(`,"Slots_Hash":"`+base64.StdEncoding.EncodeToString(slotsHashOf(real))+`"}`)...)
	link["payload"], link["by_prev"], link["by_new"], link["by_device"] = payload, signed(owner.head, payload), signed(next, payload), signed(owner.device, payload)
	body["slots"] = owner.keptSlots()

	if status, resp := h.do("POST", "/api/account/rotate", owner.token, body, nil); status != http.StatusBadRequest {
		t.Fatalf("a link with slots_hash and Slots_Hash, and no proof, gave %d %v", status, resp)
	}
	if generation, links := owner.generationOf(); generation != 0 || links != 0 {
		t.Fatalf("the account moved to generation %d, with %d links", generation, links)
	}
	if after := owner.slotsOf("owner", 'o', 'p'); !bytes.Equal(after[0].SealKey, before[0].SealKey) || !bytes.Equal(after[1].SignKey, before[1].SignKey) {
		t.Fatal("the slots changed")
	}

	// The account goes on rotating: a plain rotation, a new password, and a new recovery key.
	owner.rotate()
	body, next = owner.replacingSlots(carried, nil, wholeSlot("password", 3))
	body["password"] = map[string]any{"current_auth_key": bytesOf(32, 'o'), "kdf": map[string]any{"salt": bytesOf(16, 8), "memory": 65536, "iterations": 3, "parallelism": 1}, "auth_key": bytesOf(32, 'n')}
	h.mustDo("POST", "/api/account/rotate", owner.token, body, nil)
	owner.accepted(body, next)
	body, next = owner.replacingSlots(carried, nil, wholeSlot("recovery", 5))
	body["recovery"] = map[string]any{"current_auth_key": bytesOf(32, 'n'), "recovery_auth_key": bytesOf(32, 'y')}
	h.mustDo("POST", "/api/account/rotate", owner.token, body, nil)
	owner.accepted(body, next)
	owner.slotsOf("owner", 'n', 'y')
}
