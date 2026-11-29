package api_test

import (
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"zuna/server/internal/api"
	"zuna/server/internal/hybrid"
)

// A rotation built for a generation that isn't the account's any more is told it lost
// (409 stale_generation), which an app starts again from, and never that it isn't valid
// (400) or that its password is wrong (403), which an app gives up on for good. It reads
// the account's slots and sign-in material after its generation, so one that lost to a
// rotation that changed them reads the winner's.

var raceKDF = map[string]any{"salt": bytesOf(16, 8), "memory": 65536, "iterations": 3, "parallelism": 1}

// passwordChange is a rotation that replaces the password slot, proven with the password
// given, which it changes to the one after.
func (k *keyed) passwordChange(carried map[string][]byte, current, next byte, slot byte) map[string]any {
	k.h.t.Helper()
	body, key := k.replacingSlots(carried, []string{}, wholeSlot("password", slot))
	body["password"] = map[string]any{"current_auth_key": bytesOf(32, current), "kdf": raceKDF, "auth_key": bytesOf(32, next)}
	body["next"] = key
	return body
}

// heldAtTheSlots sends loser, holds it once it has read the account's generation and is
// about to read its slots, lets winner go through, and then lets the loser go on.
func heldAtTheSlots(t *testing.T, owner *keyed, loser, winner map[string]any) (int, map[string]any) {
	t.Helper()
	h := owner.h
	reached, release := make(chan struct{}), make(chan struct{})
	var held atomic.Bool
	h.db.FailStatements(func(query string) bool {
		if strings.HasPrefix(query, "SELECT kind, seal_key") && held.CompareAndSwap(false, true) {
			close(reached)
			<-release
		}
		return false
	})
	defer h.db.FailStatements(nil)
	var status int
	var resp map[string]any
	done := make(chan struct{})
	go func() {
		defer close(done)
		status, resp = h.do("POST", "/api/account/rotate", owner.token, loser, nil)
	}()
	<-reached
	if got, resp := h.do("POST", "/api/account/rotate", owner.token, winner, nil); got != http.StatusOK {
		t.Fatalf("the winner got %d %v", got, resp)
	}
	close(release)
	<-done
	return status, resp
}

func TestARotationThatLostARaceIsToldSo(t *testing.T) {
	cases := []struct {
		what  string
		loser func(owner *keyed, carried map[string][]byte) map[string]any
	}{
		{"a rotation keeping both slots", func(owner *keyed, carried map[string][]byte) map[string]any {
			body, _ := owner.rotation(carried, []string{})
			return body
		}},
		{"a password change, with the password the winner changed", func(owner *keyed, carried map[string][]byte) map[string]any {
			return owner.passwordChange(carried, 'o', 'q', 7)
		}},
		{"a new recovery key", func(owner *keyed, carried map[string][]byte) map[string]any {
			body, _ := owner.replacingSlots(carried, []string{}, wholeSlot("recovery", 7))
			body["recovery"] = map[string]any{"current_auth_key": bytesOf(32, 'o'), "recovery_auth_key": bytesOf(32, 'y')}
			return body
		}},
	}
	for _, c := range cases {
		t.Run(c.what, func(t *testing.T) {
			h := newHarness(t, func(cfg *api.Config) { cfg.Unlimited = true })
			owner := h.signUp("owner", h.invite)
			carried := map[string][]byte{owner.client.device: publicOf(owner.device)}
			loser := c.loser(owner, carried)
			winner := owner.passwordChange(carried, 'o', 'n', 3)
			delete(loser, "next")
			delete(winner, "next")
			status, resp := heldAtTheSlots(t, owner, loser, winner)
			if status != http.StatusConflict || resp["error"] != "stale_generation" {
				t.Fatalf("the loser got %d %v", status, resp)
			}
			if generation, links := owner.generationOf(); generation != 1 || links != 1 {
				t.Fatalf("the account is at generation %d with %d links", generation, links)
			}
		})
	}
}

func TestRacingRotationsLoseWithAConflict(t *testing.T) {
	h := newHarness(t, func(cfg *api.Config) { cfg.Unlimited = true })
	owner := h.signUp("owner", h.invite)
	carried := map[string][]byte{owner.client.device: publicOf(owner.device)}
	password := byte('o')
	for round := range 30 {
		changed := password + 1
		bodies := []map[string]any{owner.passwordChange(carried, password, changed, byte(round+10))}
		for range 5 {
			body, next := owner.rotation(carried, []string{})
			body["next"] = next
			bodies = append(bodies, body)
		}
		statuses := make([]int, len(bodies))
		answers := make([]map[string]any, len(bodies))
		var wait sync.WaitGroup
		for i, body := range bodies {
			sent := map[string]any{}
			for key, value := range body {
				if key != "next" {
					sent[key] = value
				}
			}
			wait.Go(func() { statuses[i], answers[i] = h.do("POST", "/api/account/rotate", owner.token, sent, nil) })
		}
		wait.Wait()
		won := -1
		for i, status := range statuses {
			switch {
			case status == http.StatusOK && won < 0:
				won = i
			case status == http.StatusConflict && answers[i]["error"] == "stale_generation":
			default:
				t.Fatalf("round %d: %v %v", round, statuses, answers)
			}
		}
		if won < 0 {
			t.Fatalf("round %d: nobody won: %v", round, statuses)
		}
		owner.accepted(bodies[won], bodies[won]["next"].(*hybrid.Key))
		if won == 0 {
			password = changed
		}
	}
}
