package api

import (
	"context"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"zuna/server/internal/store"
)

func TestWaitingPushesGoOrStayAsTheyShould(t *testing.T) {
	var w waitingPushes
	var sent atomic.Int64
	send := func() { sent.Add(1) }
	before := time.Now().Add(-time.Second)

	// Two messages held in one chat; one deleted, the other sent when its time comes.
	w.hold("g", "u", "m1", before, time.Hour, send)
	w.hold("g", "u", "m2", before, 10*time.Millisecond, send)
	w.deleted("g", "m1")
	deadline := time.Now().Add(5 * time.Second)
	for sent.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if sent.Load() != 1 {
		t.Fatalf("sent %d", sent.Load())
	}
	// One taken twice is only sent once.
	if w.take("g", "u", &waitingPush{}) {
		t.Fatal("a push nobody held was taken")
	}

	// Read, what's held goes unsent, and a push for something sent before the read isn't held.
	w.hold("g", "u", "m3", before, time.Hour, send)
	w.read("g", "u")
	if !w.readSince("g", "u", before) {
		t.Fatal("the read wasn't seen")
	}
	w.hold("g", "u", "m4", before, time.Hour, send)
	if len(w.chats["g"]["u"]) != 0 {
		t.Fatalf("held after a read: %d", len(w.chats["g"]["u"]))
	}
	// Reads from long ago are let go of.
	w.reads["old|u"] = time.Now().Add(-2 * readsKept)
	w.swept = time.Time{}
	w.read("other", "u")
	if _, kept := w.reads["old|u"]; kept {
		t.Fatal("an old read was kept")
	}

	// Stopping, everything held is sent at once, but what's being sent already isn't sent again.
	w.hold("h", "u", "m5", time.Now(), time.Hour, send)
	w.hold("h", "v", "m6", time.Now(), time.Hour, send)
	fired := &waitingPush{messageID: "m7", timer: time.AfterFunc(0, func() {}), send: send}
	time.Sleep(10 * time.Millisecond)
	w.chats["h"]["u"] = append(w.chats["h"]["u"], fired)
	count := sent.Load()
	w.release()
	if got := sent.Load() - count; got != 2 {
		t.Fatalf("released %d", got)
	}
}

func TestNotifiedChatsAreKeptAndForgotten(t *testing.T) {
	var saved []string
	n := notifiedChats{}
	n.add("d", "g1")
	n.restore(map[string][]string{"d": {"g2"}, "e": {"g3"}})
	n.save = func(deviceID string, groupIDs []string) { saved = append(saved, deviceID+":"+strings.Join(groupIDs, ",")) }
	n.add("d", "g4")
	listed := func(deviceID string) []string {
		groups, _ := n.list(deviceID)
		return groups
	}
	if !n.has("d", "g2") || !n.has("d", "g4") || n.has("d", "g9") {
		t.Fatalf("chats: %v", listed("d"))
	}
	n.remove("d", "g2")
	n.remove("d", "never")
	// Read elsewhere, a chat isn't shown until it's written in again, and then with when that was.
	n.readElsewhere("d", "g4", 7)
	n.readElsewhere("d", "never", 8)
	if _, read := n.list("d"); n.has("d", "g4") || len(read) != 0 {
		t.Fatalf("after reading elsewhere: %v, read %v", listed("d"), read)
	}
	n.add("d", "g4")
	if _, read := n.list("d"); !n.has("d", "g4") || len(read) != 1 || read["g4"] != 7 {
		t.Fatalf("after another message: %v, read %v", listed("d"), read)
	}
	// Read on the device itself, there's nothing left for a time to clear.
	n.remove("d", "g4")
	n.add("d", "g4")
	if _, read := n.list("d"); len(read) != 0 {
		t.Fatalf("after reading it there: read %v", read)
	}
	n.readElsewhere("e", "g3", 9)
	n.forget("e", "nobody")
	n.add("e", "g3")
	if _, read := n.list("e"); len(read) != 0 || len(saved) == 0 {
		t.Fatalf("e: %v, read %v, saved %v", listed("e"), read, saved)
	}
}

func TestPushesWithoutRelaysOrADatabase(t *testing.T) {
	s := backgroundServer(t)
	// No relays: nothing at all is done.
	s.pushMessage("g", false, &store.Message{ID: "m"})
	s.pushClearing([]string{"u"}, "", "g", nil, 0)

	// With a relay, but the database failing, it says so and sends nothing.
	s.cfg.PushRelays = []string{"http://127.0.0.1:1"}
	s.db.FailStatements(func(string) bool { return true })
	defer s.db.FailStatements(nil)
	s.pushMessage(store.NewID(), false, &store.Message{ID: "m"})
	s.pushClearing([]string{store.NewID()}, "", store.NewID(), map[string]string{}, 0)
	s.restoreNotified(context.Background())
	time.Sleep(50 * time.Millisecond)
}

// RemoveExpired removes the disappearing messages that are due, as the background loop does each minute.
func (s *Server) RemoveExpired(ctx context.Context) {
	s.removeExpired(ctx)
}

func TestAChatsDisappearedMessagesAreNamedInListsThatFit(t *testing.T) {
	ids := []string{strings.Repeat("a", 36), strings.Repeat("b", 36), strings.Repeat("c", 36)}
	if lists := listsOf(ids, 74); len(lists) != 2 || lists[0] != ids[0]+","+ids[1] || lists[1] != ids[2] {
		t.Fatalf("lists = %q", lists)
	}
	// One longer than the limit still goes, alone.
	if lists := listsOf(ids, 10); len(lists) != 3 {
		t.Fatalf("lists = %q", lists)
	}
	if lists := listsOf(nil, 10); len(lists) != 0 {
		t.Fatalf("lists = %q", lists)
	}
}
