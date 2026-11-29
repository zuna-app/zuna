package api_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"
	"time"

	"zuna/server/internal/api"
	"zuna/server/internal/store"
)

// ringRelay stands in for the push relay, counting the calls each phone was rung for.
type ringRelay struct {
	*httptest.Server
	mu    sync.Mutex
	rings map[string]int
}

func newRingRelay(t *testing.T) *ringRelay {
	t.Helper()
	relay := &ringRelay{rings: map[string]int{}}
	relay.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var push struct {
			Handle string `json:"handle"`
			Type   string `json:"type"`
		}
		_ = json.NewDecoder(r.Body).Decode(&push)
		if push.Type == "call" {
			relay.mu.Lock()
			relay.rings[push.Handle]++
			relay.mu.Unlock()
		}
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(relay.Close)
	return relay
}

func (r *ringRelay) rang() map[string]int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return copyCounts(r.rings)
}

func copyCounts(m map[string]int) map[string]int {
	out := make(map[string]int, len(m))
	for key, value := range m {
		out[key] = value
	}
	return out
}

// phone signs someone up whose phone the relay rings, under the call handle "voip-<name>".
func (r *ringRelay) phone(h *harness, name, invite string) *client {
	h.t.Helper()
	person := h.register(name, invite)
	h.mustDo("PUT", "/api/push", person.token, map[string]any{"relay": r.URL, "handle": "phone-" + name, "call_handle": "voip-" + name, "key": bytesOf(32, 5), "registration": store.NewID()}, nil)
	return person
}

// ringsWith is a server whose rings reach a relay, with room to sign many people up.
func ringsWith(t *testing.T, relay *ringRelay) *harness {
	return newHarness(t, func(cfg *api.Config) { cfg.PushRelays = []string{relay.URL}; cfg.AuthBurst = 200 })
}

// startCall has a device start a call in a conversation, ringing if it asks to, and says
// whom the call rang, as a member there hears it.
func startCall(caller *socket, member *socket, groupID string, ring bool) []string {
	caller.t.Helper()
	caller.sendVoice(groupID, map[string]any{"ring": ring})
	call := member.waitForCall(groupID)
	if call == nil {
		caller.t.Fatalf("no call started in %s", groupID)
	}
	return call.Ringing
}

// endCall has the device that's alone in a call leave it, which ends it.
func endCall(caller *socket, member *socket, groupID string) {
	caller.t.Helper()
	caller.sendVoice("", nil)
	if member.waitForCall(groupID) != nil {
		caller.t.Fatalf("the call in %s didn't end", groupID)
	}
}

// ringAgain rings people from inside a call, and says whom it's ringing then.
func ringAgain(h *harness, caller *client, member *socket, groupID string, users []string, before *api.Call) []string {
	h.t.Helper()
	if status, body := h.do("POST", "/api/groups/"+groupID+"/call/ring", caller.token, map[string]any{"users": users}, nil); status != http.StatusOK {
		h.t.Fatalf("ringing again gave %d %v", status, body)
	}
	call := member.callBy(groupID, before)
	if call == nil {
		h.t.Fatal("the call ended")
	}
	return call.Ringing
}

// One member makes conversations with the same people, as freely as anyone may, and starts a
// call in each, every call leaving the one before: each person is rung by them four times in
// all, not four times a conversation.
func TestRingsAreCountedByWhoRingsWhomInWhicheverConversation(t *testing.T) {
	relay := newRingRelay(t)
	h := ringsWith(t, relay)
	owner := h.owner()
	invite := owner.newInvite()
	var victims []*client
	for _, name := range []string{"ann", "ben", "cat"} {
		victims = append(victims, relay.phone(h, name, invite))
	}
	mallory := h.register("mallory", invite)
	var groups []*store.Group
	for range 30 {
		groups = append(groups, mallory.group(victims...))
	}
	ws := mallory.connect()
	start := time.Now()
	for range 2 {
		for _, group := range groups {
			ws.sendVoice(group.ID, map[string]any{"ring": true})
			time.Sleep(50 * time.Millisecond)
		}
	}
	ws.sendVoice("", nil)
	ws.ping()
	took := time.Since(start)
	time.Sleep(time.Second)
	rang := relay.rang()
	t.Logf("60 calls over 30 conversations with the same three people in %v rang their phones %v", took.Round(time.Millisecond), rang)
	for _, name := range []string{"ann", "ben", "cat"} {
		if rang["voip-"+name] > 4 {
			t.Errorf("%s's phone was rung %d times by one member in %v", name, rang["voip-"+name], took.Round(time.Second))
		}
	}
}

// Within a call, ringing someone again takes nothing from how often they may be rung, and ringing
// someone for the first time in it is counted for them alone.
func TestRingingSomeoneAgainInACallIsFreeAndEachPersonIsCountedApart(t *testing.T) {
	h := newHarness(t)
	alice := h.owner()
	invite := alice.newInvite()
	erin := h.register("erin", invite)
	frank := h.register("frank", invite)
	group := alice.group(erin, frank)
	alices := alice.connect()
	erins := erin.connect()
	erins.ping()

	// A call started without ringing, which rings erin from inside it, and after each time she
	// declines, rings her again.
	if rung := startCall(alices, erins, group.ID, false); len(rung) != 0 {
		t.Fatalf("a call that didn't ask to rang %v", rung)
	}
	for range 6 {
		if rung := ringAgain(h, alice, erins, group.ID, []string{erin.userID}, nil); !slices.Equal(rung, []string{erin.userID}) {
			t.Fatalf("ringing erin rang %v", rung)
		}
		h.mustDo("POST", "/api/groups/"+group.ID+"/call/decline", erin.token, map[string]any{}, nil)
		erins.waitForCall(group.ID)
	}
	endCall(alices, erins, group.ID)

	// That was one of the four times alice may ring erin in a row, and none of frank's: three
	// more calls ring them both, the next frank alone, and the one after that nobody.
	both := []string{erin.userID, frank.userID}
	slices.Sort(both)
	for index, want := range [][]string{both, both, both, {frank.userID}, {}} {
		if rung := startCall(alices, erins, group.ID, true); !slices.Equal(rung, want) {
			t.Fatalf("call %d rang %v, not %v", index+1, rung, want)
		}
		endCall(alices, erins, group.ID)
	}

	// Past the limit, ringing from inside a call rings nobody, says nothing's wrong, and tells nobody.
	startCall(alices, erins, group.ID, false)
	if status, _ := h.do("POST", "/api/groups/"+group.ID+"/call/ring", alice.token, map[string]any{}, nil); status != http.StatusOK {
		t.Fatalf("ringing past the limit gave %d", status)
	}
	if kinds := erins.heard(); slices.Contains(kinds, "call") {
		t.Fatalf("ringing past the limit was heard: %v", kinds)
	}
}

// A group call rings everyone in it, twenty people, and the next ones do too.
func TestAGroupCallRingsTwentyPeople(t *testing.T) {
	h := newHarness(t, func(cfg *api.Config) { cfg.AuthBurst = 200 })
	owner := h.owner()
	invite := owner.newInvite()
	var people []*client
	for i := range 20 {
		people = append(people, h.register("p"+itoa(int64(i)), invite))
	}
	group := owner.group(people...)
	owners := owner.connect()
	listener := people[0].connect()
	listener.ping()
	for try := range 4 {
		if rung := startCall(owners, listener, group.ID, true); len(rung) != 20 {
			t.Fatalf("group call %d rang %d of 20", try+1, len(rung))
		}
		endCall(owners, listener, group.ID)
	}
}

// untilEnded reads what's heard of a conversation's call until it ends.
func untilEnded(member *socket, groupID string) {
	member.t.Helper()
	for member.waitForCall(groupID) != nil {
	}
}

// Two people calling each other back and forth, in their direct messages and in the groups they're
// both in, the way they would on a busy afternoon, are never kept from ringing. The test runs it in
// a moment, which a person would take minutes over: four calls each way in a row, as many as ring
// at once, then once every 15 seconds, more than anyone waiting for an answer could start.
func TestTwoPeopleCallingEachOtherAreNotLimited(t *testing.T) {
	h := newHarness(t)
	owner := h.owner()
	invite := owner.newInvite()
	alice := h.register("alice", invite)
	bob := h.register("bob", invite)
	carol := h.register("carol", invite)
	dm := alice.dm(bob.userID)
	groups := []*store.Group{alice.group(bob, carol), bob.group(alice, carol), carol.group(alice, bob)}
	alices, bobs, carols := alice.connect(), bob.connect(), carol.connect()
	carols.ping()
	rings := func(caller *socket, other *socket, groupID string, who *client) {
		t.Helper()
		if rung := startCall(caller, other, groupID, true); !slices.Contains(rung, who.userID) {
			t.Fatalf("a call in %s rang %v, not %s", groupID, rung, who.userID)
		}
	}

	// Alice calls bob, who declines; she tries again, and he answers, until the call drops for
	// them both; and she calls again.
	rings(alices, bobs, dm.ID, bob)
	h.mustDo("POST", "/api/groups/"+dm.ID+"/call/decline", bob.token, map[string]any{}, nil)
	bobs.waitForCall(dm.ID)
	endCall(alices, bobs, dm.ID)
	rings(alices, bobs, dm.ID, bob)
	bobs.sendVoice(dm.ID, map[string]any{})
	bobs.waitForCall(dm.ID)
	bobs.sendVoice("", nil)
	endCall(alices, bobs, dm.ID)
	rings(alices, bobs, dm.ID, bob)
	endCall(alices, bobs, dm.ID)

	// Bob calls alice back in the dm, and in each of their groups.
	alices.heard()
	rings(bobs, alices, dm.ID, alice)
	endCall(bobs, alices, dm.ID)
	for _, group := range groups {
		rings(bobs, carols, group.ID, alice)
		endCall(bobs, carols, group.ID)
	}

	// Then they call each other at once: one call, which whoever's second joins, ringing nobody.
	bobs.heard()
	alices.sendVoice(dm.ID, map[string]any{"ring": true})
	bobs.sendVoice(dm.ID, map[string]any{"ring": true})
	alices.ping()
	bobs.ping()
	list := alice.calls()
	if len(list.Calls) != 1 || len(list.Calls[0].Ringing) != 0 || len(list.Voice) != 2 {
		t.Fatalf("calling each other at once made %+v", list)
	}
	alices.sendVoice("", nil)
	bobs.sendVoice("", nil)
	untilEnded(bobs, dm.ID)
}
