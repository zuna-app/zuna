package api_test

import (
	"encoding/json"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"testing"

	"zuna/server/internal/store"
)

// Every route the server's admins had to themselves asks for its permission: someone whose role
// lacks it is refused, and someone given a role with it alone gets past the check.
func TestEachRouteAsksForItsPermission(t *testing.T) {
	h := newHarness(t)
	owner := h.owner()
	carol := h.register("carol", owner.newInvite())
	dave := h.register("dave", owner.newInvite())
	channel := owner.createChannel("text", 0)

	for _, route := range []struct {
		perm, method, path string
		body               any
	}{
		{"server.manage", "PATCH", "/api/admin/settings", map[string]any{"name": "Renamed"}},
		{"channels.manage", "POST", "/api/channels", map[string]any{"id": store.NewID(), "type": "text", "details": []byte("sealed"), "proof": []byte("proof")}},
		{"channels.manage", "PATCH", "/api/channels/" + channel.ID, map[string]any{"details": []byte("sealed")}},
		{"channels.manage", "PUT", "/api/channels/order", map[string]any{"ids": []string{channel.ID}}},
		{"sounds.manage", "POST", "/api/sounds", map[string]any{"id": store.NewID(), "details": []byte("sealed")}},
		{"members.ban", "GET", "/api/admin/bans", nil},
		{"reports.view", "GET", "/api/admin/reports", nil},
		{"invites.create", "POST", "/api/invites", map[string]any{}},
		{"bots.create", "POST", "/api/bots", map[string]any{"username": "helper"}},
		{"groups.create", "POST", "/api/groups", map[string]any{"kind": "group"}},
	} {
		if route.perm == "groups.create" {
			owner.refuseMember("groups.create")
		}
		if status, _ := h.do(route.method, route.path, carol.token, route.body, nil); status != http.StatusForbidden {
			t.Errorf("%s %s without %s: %d", route.method, route.path, route.perm, status)
		}
		role := owner.newRole(route.perm)
		owner.giveRole(carol.userID, role)
		if status, body := h.do(route.method, route.path, carol.token, route.body, nil); status == http.StatusForbidden {
			t.Errorf("%s %s with %s: %d %v", route.method, route.path, route.perm, status, body)
		}
		owner.giveRole(carol.userID, store.RoleMember)
		h.mustDo("DELETE", "/api/roles/"+role, owner.token, nil, nil)
	}

	// Whose invites someone sees: their own with invites.create, everyone's with invites.manage.
	owner.grantMember("invites.create")
	dave.newInvite()
	listed := func(c *client) int {
		var out struct {
			Invites []map[string]any `json:"invites"`
		}
		h.mustDo("GET", "/api/invites", c.token, nil, &out)
		return len(out.Invites)
	}
	// Carol made one above, with a role that may.
	if n := listed(carol); n != 1 {
		t.Fatalf("someone with invites.create sees %d invites", n)
	}
	inviters := owner.newRole("invites.manage")
	owner.giveRole(carol.userID, inviters)
	if n := listed(carol); n < 3 {
		t.Fatalf("someone with invites.manage sees %d invites", n)
	}
}

// Roles, giving them, channels' permissions and listed bots are the owner's and Admin's alone,
// whatever a role of the server's own may do.
func TestOnlyTheOwnerAndAdminsManageRoles(t *testing.T) {
	h := newHarness(t)
	owner := h.owner()
	carol := h.register("carol", owner.newInvite())
	dave := h.register("dave", owner.newInvite())
	channel := owner.createChannel("text", 0)
	everything := []string{}
	for perm := store.Perm(1); perm <= store.PermAll; perm <<= 1 {
		everything = append(everything, perm.Names()...)
	}
	all := owner.newRole(everything...)
	owner.giveRole(carol.userID, all)
	other := owner.newRole()

	for _, route := range []struct {
		method, path string
		body         any
	}{
		{"POST", "/api/roles", map[string]any{"id": store.NewID(), "details": []byte("sealed"), "permissions": []string{}}},
		{"PATCH", "/api/roles/" + other, map[string]any{"permissions": everything}},
		{"PUT", "/api/roles/order", map[string]any{"ids": []string{all, other}}},
		{"DELETE", "/api/roles/" + other, nil},
		{"PUT", "/api/admin/users/" + dave.userID + "/role", map[string]any{"role": other}},
		{"PUT", "/api/channels/" + channel.ID + "/permissions", map[string]any{"permissions": map[string]any{}}},
		{"GET", "/api/admin/storage", nil},
	} {
		if status, _ := h.do(route.method, route.path, carol.token, route.body, nil); status != http.StatusForbidden {
			t.Errorf("%s %s by a role with every permission: %d", route.method, route.path, status)
		}
	}
	// Everyone sees the roles, in their order.
	roles := dave.roles()
	var ids []string
	for _, role := range roles {
		ids = append(ids, role["id"].(string))
	}
	if !slices.Equal(ids, []string{"owner", "admin", all, other, "member"}) {
		t.Fatalf("the roles, in order: %v", ids)
	}
	h.mustDo("PUT", "/api/roles/order", owner.token, map[string]any{"ids": []string{other, all}}, nil)
	if roles := dave.roles(); roles[2]["id"] != other || roles[3]["id"] != all {
		t.Fatalf("ordered again: %v", roles)
	}
	// The built-in roles stay as they are.
	for _, route := range []struct{ method, path string }{{"PATCH", "/api/roles/admin"}, {"DELETE", "/api/roles/member"}, {"DELETE", "/api/roles/owner"}} {
		if status, _ := h.do(route.method, route.path, owner.token, map[string]any{"permissions": []string{}}, nil); status != http.StatusForbidden {
			t.Errorf("%s %s: %d", route.method, route.path, status)
		}
	}
	if status, _ := h.do("PATCH", "/api/roles/member", owner.token, map[string]any{"permissions": []string{"server.manage"}, "details": []byte("named")}, nil); status != http.StatusForbidden {
		t.Errorf("naming Member: %d", status)
	}
	if status, _ := h.do("PATCH", "/api/roles/member", owner.token, map[string]any{"permissions": []string{"flying"}}, nil); status != http.StatusBadRequest {
		t.Errorf("a permission that isn't one: %d", status)
	}
}

// Someone acts on another person only from a role above theirs, and only the owner gives or
// takes Admin.
func TestRolesAreInAnOrder(t *testing.T) {
	h := newHarness(t)
	owner := h.owner()
	admin := h.register("admin", owner.newInvite())
	other := h.register("other", owner.newInvite())
	high := h.register("high", owner.newInvite())
	low := h.register("low", owner.newInvite())
	peer := h.register("peer", owner.newInvite())
	member := h.register("member", owner.newInvite())
	owner.giveRole(admin.userID, store.RoleAdmin)
	owner.giveRole(other.userID, store.RoleAdmin)
	moderators := owner.newRole("members.ban")
	helpers := owner.newRole("members.ban")
	owner.giveRole(high.userID, moderators)
	owner.giveRole(peer.userID, moderators)
	owner.giveRole(low.userID, helpers)

	ban := func(by, of *client) int {
		status, _ := h.do("POST", "/api/admin/users/"+of.userID+"/ban", by.token, nil, nil)
		return status
	}
	run(t, []expect{
		{"a role at the same place", http.StatusForbidden, func() int { return ban(high, peer) }},
		{"a role above", http.StatusForbidden, func() int { return ban(low, high) }},
		{"an admin, by another", http.StatusForbidden, func() int { return ban(admin, other) }},
		{"the owner, by an admin", http.StatusForbidden, func() int { return ban(admin, owner) }},
		{"an admin giving Admin", http.StatusForbidden, func() int {
			status, _ := h.do("PUT", "/api/admin/users/"+member.userID+"/role", admin.token, map[string]any{"role": "admin"}, nil)
			return status
		}},
		{"anyone giving the owner's", http.StatusBadRequest, func() int {
			status, _ := h.do("PUT", "/api/admin/users/"+member.userID+"/role", owner.token, map[string]any{"role": "owner"}, nil)
			return status
		}},
		{"a role that isn't there", http.StatusBadRequest, func() int {
			status, _ := h.do("PUT", "/api/admin/users/"+member.userID+"/role", owner.token, map[string]any{"role": store.NewID()}, nil)
			return status
		}},
		{"a role below", http.StatusOK, func() int { return ban(high, low) }},
		{"a member, from any role that may", http.StatusOK, func() int { return ban(peer, member) }},
	})
	// An admin gives the server's own roles to whoever's below them.
	owner.giveRole(other.userID, store.RoleMember)
	admin.giveRole(other.userID, moderators)
	if role := other.roleOf(other.userID); role != moderators {
		t.Fatalf("given %q", role)
	}
}

// roleOf is someone's role as anyone is told it.
func (c *client) roleOf(userID string) string {
	c.h.t.Helper()
	var out map[string]any
	c.h.mustDo("GET", "/api/users/"+userID, c.token, nil, &out)
	return out["role"].(string)
}

// A deleted role's people become members, and whoever stops seeing a channel by a change to
// their role, or to its permissions, is taken out of it.
func TestARoleChangingTakesPeopleOutOfWhatTheyDontSee(t *testing.T) {
	h := newHarness(t)
	owner := h.owner()
	carol := h.register("carol", owner.newInvite())
	channel := owner.createChannel("text", 0)
	staff := owner.newRole("channel.view", "messages.send")
	owner.giveRole(carol.userID, staff)
	carol.joinChannel(channel.ID, false)

	// Taken out as their role stops seeing it.
	ws := carol.connect()
	owner.setPermissions(staff, []string{"messages.send"})
	if removed := ws.waitFor("group_removed"); removed["group_id"] != channel.ID {
		t.Fatalf("told %+v", removed)
	}
	if _, err := h.db.Membership(t.Context(), channel.ID, carol.userID); err == nil {
		t.Fatal("still on its roster")
	}
	if status, _ := h.do("POST", "/api/channels/"+channel.ID+"/join", carol.token, map[string]any{"proof": []byte("proof")}, nil); status != http.StatusNotFound {
		t.Fatalf("joining a channel not seen: %d", status)
	}

	// Their role deleted, they're members, who see it.
	h.mustDo("DELETE", "/api/roles/"+staff, owner.token, nil, nil)
	if role := owner.roleOf(carol.userID); role != store.RoleMember {
		t.Fatalf("after their role was deleted, %q", role)
	}
	carol.joinChannel(channel.ID, false)
}

// The rules log keeps every change to who may do what, at the server's time, tells everyone how
// far it's come, and tells nobody of a channel they don't see.
func TestTheRulesLogIsWrittenAndServed(t *testing.T) {
	h := newHarness(t)
	owner := h.owner()
	carol := h.register("carol", owner.newInvite())
	hidden := owner.createAdminOnlyChannel("text")

	read := func(c *client, after int64) ([]map[string]any, int64) {
		t.Helper()
		var out struct {
			Entries []map[string]any `json:"entries"`
			Head    int64            `json:"head"`
		}
		h.mustDo("GET", "/api/rules?after="+strconv.FormatInt(after, 10), c.token, nil, &out)
		return out.Entries, out.Head
	}
	entries, head := read(owner, 0)
	kinds := func(entries []map[string]any) []string {
		var out []string
		for _, e := range entries {
			out = append(out, e["kind"].(string))
		}
		return out
	}
	// Member's permissions, the owner, and what the hidden channel says of Member.
	if !slices.Equal(kinds(entries), []string{"role", "user", "channel"}) || entries[2]["channel"] != hidden.ID {
		t.Fatalf("the owner reads %+v", entries)
	}
	if seen, at := read(carol, 0); !slices.Equal(kinds(seen), []string{"role", "user"}) || at != head {
		t.Fatalf("a member reads %+v, to %d", seen, at)
	}
	// Past where all that's left is about a channel they don't see, a member is given none of it, as a list,
	// and told the log's head, so that they don't take themselves to be behind it.
	var past map[string]json.RawMessage
	h.mustDo("GET", "/api/rules?after="+strconv.FormatInt(head-1, 10), carol.token, nil, &past)
	if string(past["entries"]) != "[]" || string(past["head"]) != strconv.FormatInt(head, 10) {
		t.Fatalf("a member reading past the hidden channel's part gets %s, to %s", past["entries"], past["head"])
	}
	if status, _ := h.do("GET", "/api/channels/"+hidden.ID+"/rules", carol.token, nil, nil); status != http.StatusNotFound {
		t.Fatalf("a member asking for a hidden channel's part: %d", status)
	}
	var part struct {
		Entries []map[string]any `json:"entries"`
	}
	h.mustDo("GET", "/api/channels/"+hidden.ID+"/rules", owner.token, nil, &part)
	if len(part.Entries) != 1 {
		t.Fatalf("the hidden channel's part: %+v", part.Entries)
	}

	ws := carol.connect()
	role := owner.newRole("channel.view")
	if told := ws.waitFor("rules"); told["seq"] != float64(head+1) {
		t.Fatalf("told %+v", told)
	}
	owner.giveRole(carol.userID, role)
	entries, _ = read(carol, head)
	if !slices.Equal(kinds(entries), []string{"role", "user"}) || entries[1]["user"] != carol.userID || entries[1]["role"] != role ||
		entries[0]["at"].(float64) <= 0 || !slices.Contains(entries[0]["permissions"].([]any), any("channel.view")) {
		t.Fatalf("after a role was made and given: %+v", entries)
	}
}

// A bot has no role: it can't be given one, and is given only channels Member sees.
func TestABotHasNoRole(t *testing.T) {
	h := newHarness(t)
	owner := h.owner()
	bot := owner.runBot("helper", map[string]any{"listed": true})
	role := owner.newRole("channel.view")
	if status, body := h.do("PUT", "/api/admin/users/"+bot.userID+"/role", owner.token, map[string]any{"role": role}, nil); status != http.StatusForbidden || body["error"] != "bot" {
		t.Fatalf("giving a bot a role: %d %v", status, body)
	}
	hidden := owner.createAdminOnlyChannel("text")
	if status, _ := h.do("PUT", "/api/bots/"+bot.userID+"/channels", owner.token, map[string]any{"channels": []string{hidden.ID}}, nil); status != http.StatusForbidden {
		t.Fatalf("giving a bot a channel Member doesn't see: %d", status)
	}
	open := owner.createChannel("text", 0)
	h.mustDo("PUT", "/api/bots/"+bot.userID+"/channels", owner.token, map[string]any{"channels": []string{open.ID}}, nil)
	bot.joinChannel(open.ID, false)
	// Member no longer seeing it, the bot isn't given it, and is taken out.
	owner.refuseMember("channel.view")
	if _, err := h.db.Membership(t.Context(), open.ID, bot.userID); err == nil {
		t.Fatal("a bot is still in a channel Member doesn't see")
	}
	if given, err := h.db.BotChannels(t.Context(), bot.userID); err != nil || len(given) != 0 {
		t.Fatalf("a bot still has %v, %v", given, err)
	}
}

// An answer that carries messages says how far the rules log had come, so that an app reads that far
// before it judges them.
func TestAnswersWithMessagesSayHowFarTheRulesLogHasCome(t *testing.T) {
	h := newHarness(t)
	owner := h.owner()
	channel := owner.createChannel("text", 0)
	owner.newRole("channel.view")
	head, err := h.db.RulesHead(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/messages", "/changes?after=0", "/pins"} {
		req, _ := http.NewRequest("GET", h.url+"/api/groups/"+channel.ID+path, nil)
		req.Header.Set("Authorization", "Bearer "+owner.token)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != http.StatusOK || res.Header.Get("X-Zuna-Rules") != strconv.FormatInt(head, 10) || !strings.Contains(res.Header.Get("Access-Control-Expose-Headers"), "X-Zuna-Rules") {
			t.Fatalf("%s: %d, rules %q of %d", path, res.StatusCode, res.Header.Get("X-Zuna-Rules"), head)
		}
	}
}

// A channel made for some roles is never there for anyone else, not even a moment, and only the owner
// and admins say what a channel says of a role, whoever may manage channels.
func TestAChannelsPermissionsAreTheOwnersAndAdmins(t *testing.T) {
	h := newHarness(t)
	owner := h.owner()
	builder := h.register("builder", owner.newInvite())
	member := h.register("member", owner.newInvite())
	owner.giveRole(builder.userID, owner.newRole("channel.view", "channels.manage"))
	private := map[string]any{"member": map[string]any{"allowed": []string{}, "refused": []string{"channel.view"}}}
	made := func(c *client, permissions any) int {
		status, _ := h.do("POST", "/api/channels", c.token, map[string]any{
			"id": store.NewID(), "type": "text", "details": []byte("sealed"), "proof": []byte("proof-" + c.userID), "permissions": permissions,
		}, nil)
		return status
	}
	ws := member.connect()
	run(t, []expect{
		{"someone who may manage channels, making one for some roles", http.StatusForbidden, func() int { return made(builder, private) }},
		{"the same, for everyone", http.StatusCreated, func() int { return made(builder, map[string]any{}) }},
		{"a role that isn't one", http.StatusBadRequest, func() int { return made(owner, map[string]any{"admin": map[string]any{"refused": []string{"channel.view"}}}) }},
		{"the owner, making one for some roles", http.StatusCreated, func() int { return made(owner, private) }},
	})
	ws.waitFor("channels")
	var list struct {
		Channels []store.Channel `json:"channels"`
	}
	h.mustDo("GET", "/api/channels", member.token, nil, &list)
	if len(list.Channels) != 1 {
		t.Fatalf("a member is listed %d channels", len(list.Channels))
	}
	if status, _ := h.do("PUT", "/api/channels/"+list.Channels[0].ID+"/permissions", builder.token, map[string]any{"permissions": private}, nil); status != http.StatusForbidden {
		t.Fatalf("someone who may manage channels setting one's permissions: %d", status)
	}
}
