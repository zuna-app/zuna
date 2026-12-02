package api_test

import (
	"context"
	"net/http"
	"sync/atomic"
	"testing"

	"zuna/server/internal/api"
)

// fakeDisk is a disk of 100 GiB whose free space a test sets.
type fakeDisk struct{ free atomic.Uint64 }

const gib = 1 << 30

func (d *fakeDisk) space() (uint64, uint64, error) { return d.free.Load(), 100 * gib, nil }

func storageHarness(t *testing.T, free uint64) (*harness, *fakeDisk) {
	disk := &fakeDisk{}
	disk.free.Store(free)
	return newHarness(t, func(cfg *api.Config) { cfg.DiskSpace = disk.space }), disk
}

func TestOnlyAdminsLearnHowFullTheDiskIs(t *testing.T) {
	h, disk := storageHarness(t, 50*gib)
	owner := h.owner()
	bob := h.register("bob", owner.newInvite())
	carol := h.register("carol", owner.newInvite())
	h.mustDo("PUT", "/api/admin/users/"+carol.userID+"/role", owner.token, map[string]any{"role": "admin"}, nil)

	if status, _ := h.do("GET", "/api/admin/storage", bob.token, nil, nil); status != http.StatusForbidden {
		t.Fatalf("a member asking about the disk got %d", status)
	}
	var status api.StorageStatus
	for _, step := range []struct {
		free  uint64
		level string
	}{
		{50 * gib, "ok"},
		// A twentieth of the disk, which on this one is more than 4 GiB above where uploads stop.
		{5*gib + 1, "ok"},
		{5*gib - 1, "low"},
		// Uploads stop with 1 GiB left.
		{1 * gib, "low"},
		{1*gib - 1, "full"},
		{0, "full"},
	} {
		disk.free.Store(step.free)
		for _, admin := range []*client{owner, carol} {
			h.mustDo("GET", "/api/admin/storage", admin.token, nil, &status)
			if status.Level != step.level || status.Free != step.free || status.Total != 100*gib {
				t.Fatalf("with %d bytes free: %+v, want %s", step.free, status, step.level)
			}
		}
	}
}

func TestAdminsAreToldAsTheDiskRunsOutAndRecovers(t *testing.T) {
	h, disk := storageHarness(t, 50*gib)
	owner := h.owner()
	bob := h.register("bob", owner.newInvite())
	ctx := context.Background()
	admin := owner.connect()
	member := bob.connect()

	// A server that starts with room has nothing to say.
	h.srv.CheckStorage(ctx)
	disk.free.Store(3 * gib)
	h.srv.CheckStorage(ctx)
	told := admin.waitFor("storage")
	if told["level"] != "low" || told["free"] != float64(3*gib) || told["total"] != float64(100*gib) {
		t.Fatalf("the admin was told %v", told)
	}
	// Less than a step further isn't worth telling, and a step is.
	disk.free.Store(3*gib - 50<<20)
	h.srv.CheckStorage(ctx)
	disk.free.Store(3*gib - 100<<20)
	h.srv.CheckStorage(ctx)
	if told := admin.waitFor("storage"); told["free"] != float64(3*gib-100<<20) {
		t.Fatalf("the admin was told %v", told)
	}
	disk.free.Store(gib / 2)
	h.srv.CheckStorage(ctx)
	if told := admin.waitFor("storage"); told["level"] != "full" {
		t.Fatalf("the admin was told %v", told)
	}
	disk.free.Store(60 * gib)
	h.srv.CheckStorage(ctx)
	if told := admin.waitFor("storage"); told["level"] != "ok" {
		t.Fatalf("the admin was told %v", told)
	}
	// Room stays room, however it moves, and the member heard none of it: each hears of
	// the next change to someone before anything more about the disk.
	disk.free.Store(40 * gib)
	h.srv.CheckStorage(ctx)
	h.mustDo("PATCH", "/api/me", bob.token, map[string]any{"hide_last_seen": true}, nil)
	for who, socket := range map[string]*socket{"the admin": admin, "a member": member} {
		for next := ""; next != "user"; {
			if next = socket.next(); next == "storage" {
				t.Fatalf("%s was told about the disk", who)
			}
		}
	}
	// Uploads stop where the warning said they would.
	disk.free.Store(gib - 1)
	if status, body := h.do("POST", "/api/files", bob.token, map[string]any{"chunk_count": 1, "total_size": 10}, nil); status != http.StatusInsufficientStorage || body["error"] != "storage_full" {
		t.Fatalf("an upload on a full disk got %d %v", status, body)
	}
}
