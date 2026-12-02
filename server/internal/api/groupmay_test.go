package api_test

import (
	"net/http"
	"testing"
)

// What a group's members may do is its roster's, which the server keeps a copy of from its admins'
// commits alone: a member adds people only while it lets them, never takes anyone out or hands on
// history, changes the details only while it lets them, and never says what members may.
func TestAGroupsMembersMayWhatItsRosterLets(t *testing.T) {
	h := newHarness(t)
	owner := h.owner()
	bob := h.register("bob", owner.newInvite())
	carol := h.register("carol", owner.newInvite())
	dave := h.register("dave", owner.newInvite())
	robot := owner.runBot("robot", map[string]any{"listed": true, "add": "anyone"})
	group := newGroup(h, owner)
	owner.start(group)
	epoch := int64(1)
	commit := func(c *client, extra map[string]any, want int) {
		t.Helper()
		status, resp := c.commit(group, epoch, extra)
		if status != want {
			t.Fatalf("%v gave %d %v, not %d", extra, status, resp, want)
		}
		if status == http.StatusOK {
			epoch++
		}
	}
	details := func(c *client, body map[string]any) int {
		t.Helper()
		status, _ := h.do("PUT", "/api/groups/"+group+"/meta", c.token, body, nil)
		return status
	}
	commit(owner, map[string]any{"add_users": []string{bob.userID, robot.userID}}, http.StatusOK)

	// As a roster that says nothing has it, members neither add people nor change the details.
	commit(bob, map[string]any{"add_users": []string{carol.userID}}, http.StatusForbidden)
	if status := details(bob, map[string]any{"meta": []byte("named"), "epoch": epoch}); status != http.StatusForbidden {
		t.Fatalf("a member changing the details gave %d", status)
	}
	// Nor does anyone but an admin say what members may, or say it with what isn't one.
	commit(bob, map[string]any{"member_may": []string{"send", "pin", "add"}}, http.StatusForbidden)
	commit(owner, map[string]any{"member_may": []string{"send", "flying"}}, http.StatusBadRequest)
	commit(owner, map[string]any{"member_may": []string{"send", "send"}}, http.StatusBadRequest)

	commit(owner, map[string]any{"member_may": []string{"send", "pin", "add", "details"}}, http.StatusOK)
	commit(bob, map[string]any{"add_users": []string{carol.userID}}, http.StatusOK)
	// Still never take anyone out, hand on history, or say what members may.
	commit(bob, map[string]any{"remove_users": []string{carol.userID}}, http.StatusForbidden)
	commit(bob, map[string]any{"add_users": []string{dave.userID}, "history_grants": []map[string]any{{"user_id": dave.userID, "data": []byte("keys")}}}, http.StatusForbidden)
	commit(bob, map[string]any{"member_may": []string{"send"}}, http.StatusForbidden)
	// A bot brings nobody in, whatever members may.
	commit(robot, map[string]any{"add_users": []string{dave.userID}}, http.StatusForbidden)
	if status := details(bob, map[string]any{"meta": []byte("named"), "epoch": epoch}); status != http.StatusOK {
		t.Fatalf("a member changing the details, as they may, gave %d", status)
	}
	// Whether history is shared stays the admins'.
	if status := details(bob, map[string]any{"meta": []byte("named"), "epoch": epoch, "history_visible": true}); status != http.StatusForbidden {
		t.Fatalf("a member sharing history gave %d", status)
	}

	commit(owner, map[string]any{"member_may": []string{"send", "pin"}}, http.StatusOK)
	commit(bob, map[string]any{"add_users": []string{dave.userID}}, http.StatusForbidden)
	if status := details(bob, map[string]any{"meta": []byte("named"), "epoch": epoch}); status != http.StatusForbidden {
		t.Fatalf("a member changing the details once they may not gave %d", status)
	}
}
