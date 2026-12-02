package api

import (
	"context"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"zuna/server/internal/store"
)

// The server's admins are told how much of the disk its data is on is free while it's
// running out, and their apps show it until it isn't: uploads stop with MinFreeDiskMB
// left (diskIsFull), and the database, which needs room to write, stops after that.
const (
	// How often the disk is measured.
	storageInterval = time.Minute
	// Admins are warned with this much more than uploads leave free,
	lowDiskHeadroom = 4 << 30
	// or with less than this share of the disk free, whichever comes first.
	lowDiskShare = 20
	// How far the free space has to move, while it's low, for the admins to be told again.
	storageStep = 100 << 20
)

// StorageStatus is what the server's admins are told about its disk.
type StorageStatus struct {
	Free  uint64 `json:"free"`
	Total uint64 `json:"total"`
	// Level is "ok", "low" while there's still room but not much, or "full" once
	// uploads have stopped.
	Level string `json:"level"`
}

// storageWatch is what the admins were last told, so that they're told again only when
// that changed.
type storageWatch struct {
	mu   sync.Mutex
	told *StorageStatus
}

// diskSpace measures the disk the server's data and files are on.
func (s *Server) diskSpace() (free, total uint64, err error) {
	if s.cfg.DiskSpace != nil {
		return s.cfg.DiskSpace()
	}
	return diskSpace(s.cfg.DataDir)
}

// minFreeDisk is how much of the disk uploads leave free, which is nothing without a limit.
func (s *Server) minFreeDisk() uint64 {
	if s.cfg.MinFreeDiskMB < 0 {
		return 0
	}
	return uint64(s.cfg.MinFreeDiskMB) << 20
}

func (s *Server) storageStatus() (StorageStatus, error) {
	free, total, err := s.diskSpace()
	if err != nil {
		return StorageStatus{}, err
	}
	status := StorageStatus{Free: free, Total: total, Level: "ok"}
	floor := s.minFreeDisk()
	switch {
	case free < floor:
		status.Level = "full"
	case free < max(floor+lowDiskHeadroom, total/lowDiskShare):
		status.Level = "low"
	}
	return status, nil
}

// handleStorage is how an admin's app learns where the disk stands as it connects, and
// the storage event whenever that changes.
func (s *Server) handleStorage(w http.ResponseWriter, _ *http.Request, _ *store.Session) {
	status, err := s.storageStatus()
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, status)
}

// checkStorage measures the disk and tells the admins' devices when what their apps
// show would change: whether it's running out, and while it is, how much is left.
func (s *Server) checkStorage(ctx context.Context) {
	status, err := s.storageStatus()
	if err != nil {
		slog.Warn("couldn't measure the disk", "error", err)
		return
	}
	s.storage.mu.Lock()
	last := s.storage.told
	changed := last == nil || last.Level != status.Level || (status.Level != "ok" && distance(last.Free, status.Free) >= storageStep)
	if changed {
		s.storage.told = &status
	}
	s.storage.mu.Unlock()
	if !changed {
		return
	}
	if last == nil || last.Level != status.Level {
		switch status.Level {
		case "full":
			slog.Error("the disk is full: uploads have stopped until some space is freed", "free_mb", status.Free>>20, "total_mb", status.Total>>20)
		case "low":
			slog.Warn("the disk is running out of space", "free_mb", status.Free>>20, "total_mb", status.Total>>20)
		default:
			if last != nil {
				slog.Info("the disk has room again", "free_mb", status.Free>>20, "total_mb", status.Total>>20)
			}
		}
	}
	// An app asks as it connects, so a server that just started with room has nothing to tell.
	if last == nil && status.Level == "ok" {
		return
	}
	admins, err := s.db.ServerAdmins(ctx)
	if err != nil {
		slog.Warn("couldn't tell the admins about the disk", "error", err)
		return
	}
	s.hub.ToUsers(admins, Event{Type: "storage", Data: status})
}

func distance(a, b uint64) uint64 {
	if a > b {
		return a - b
	}
	return b - a
}
