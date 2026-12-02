package api

import (
	"net/http"

	"zuna/server/internal/store"
)

// Invites can't last longer than this, or be used more often.
const (
	maxInviteLifeSeconds = 10 * 365 * 24 * 3600
	maxInviteUses        = 1_000_000
)

func (s *Server) handleInviteInfo(w http.ResponseWriter, r *http.Request) {
	invite, err := s.db.ValidInvite(r.Context(), r.PathValue("code"))
	if err != nil {
		writeError(w, http.StatusNotFound, "invalid_invite", "This invite link has expired or was already used.")
		return
	}
	// Whoever holds a working invite may hear a little more about what it's for.
	info, err := s.serverInfo(r)
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"setup": invite.GrantsRole == "owner",
		// A bot's setup link, which only the bot it was made for signs up with.
		"bot":    invite.GrantsRole == "bot",
		"server": info,
	})
}

// invitesOf says whose invites someone may see and revoke: everyone's with invites.manage,
// their own with invites.create, and nobody's without either, which a bot never has.
func invitesOf(sess *store.Session) (string, bool) {
	switch {
	case sess.Perms&store.PermInvitesManage != 0:
		return "", true
	case sess.Perms&store.PermInvitesCreate != 0:
		return sess.UserID, true
	}
	return "", false
}

func (s *Server) handleListInvites(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	whose, allowed := invitesOf(sess)
	if !allowed {
		writeError(w, http.StatusForbidden, "forbidden", "Your role doesn't let you do this.")
		return
	}
	invites, err := s.db.Invites(r.Context(), whose)
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"invites": invites})
}

func (s *Server) handleCreateInvite(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	if sess.Perms&store.PermInvitesCreate == 0 {
		writeError(w, http.StatusForbidden, "forbidden", "Your role doesn't let you do this.")
		return
	}
	var body struct {
		MaxUses      int   `json:"max_uses"`
		ExpiresInSec int64 `json:"expires_in_seconds"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if body.MaxUses < 0 || body.MaxUses > maxInviteUses || body.ExpiresInSec < 0 || body.ExpiresInSec > maxInviteLifeSeconds {
		writeError(w, http.StatusBadRequest, "bad_request", "Those invite settings aren't valid.")
		return
	}
	var expires *int64
	if body.ExpiresInSec > 0 {
		at := store.Now() + body.ExpiresInSec*1000
		expires = &at
	}
	code := randomToken(9)
	if err := s.db.CreateInvite(r.Context(), code, sess.UserID, "member", body.MaxUses, expires); err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"code": code})
}

func (s *Server) handleRevokeInvite(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	whose, allowed := invitesOf(sess)
	if !allowed {
		writeError(w, http.StatusForbidden, "forbidden", "Your role doesn't let you do this.")
		return
	}
	if err := s.db.RevokeInvite(r.Context(), r.PathValue("code"), whose); err != nil {
		writeFailure(w, err)
		return
	}
	writeOK(w)
}
