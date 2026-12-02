package api

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"strconv"

	"zuna/server/internal/store"
)

// Roles and what they may do (docs/PERMISSIONS_PLAN.md). Who holds which role, and what each
// role may do, is the server's word: it holds people to whatever goes by a named route, and
// the apps hold them to what's sealed by the rules log.

const (
	// A role's sealed details: its name and colour, and the hybrid signature of whoever set them.
	maxRoleDetails = 16 << 10
	// How much of the rules log one answer carries.
	rulesPage = 1000
)

// permitted is for what a permission on the whole server lets someone do. Anything but a GET
// needs the device's proof, as all of it is for the whole server.
func (s *Server) permitted(perm store.Perm, next authedHandler) http.HandlerFunc {
	return s.withDevice(func(w http.ResponseWriter, r *http.Request, sess *store.Session) {
		if sess.Perms&perm == 0 {
			writeError(w, http.StatusForbidden, "forbidden", "Your role doesn't let you do this.")
			return
		}
		if r.Method != http.MethodGet && !s.checkProof(w, r, sess) {
			return
		}
		next(w, r, sess)
	})
}

// managing is for what's the owner's and Admin's alone: roles, giving them, channels'
// permissions and listed bots.
func (s *Server) managing(next authedHandler) http.HandlerFunc {
	return s.withDevice(func(w http.ResponseWriter, r *http.Request, sess *store.Session) {
		if !sess.Manages() {
			writeError(w, http.StatusForbidden, "forbidden", "Only server admins can do this.")
			return
		}
		if r.Method != http.MethodGet && !s.checkProof(w, r, sess) {
			return
		}
		next(w, r, sess)
	})
}

// mayIn says whether someone may do something in a channel, by what their role holds and
// what the channel says of it.
func (s *Server) mayIn(ctx context.Context, sess *store.Session, perm store.Perm, channelID string) (bool, error) {
	perms, err := s.permsIn(ctx, sess, channelID)
	return perms&perm != 0, err
}

// permsIn is everything someone may in a channel now: their role's, as the channel says of it.
func (s *Server) permsIn(ctx context.Context, sess *store.Session, channelID string) (store.Perm, error) {
	if sess.Manages() {
		return store.PermAll, nil
	}
	override, err := s.db.ChannelOverride(ctx, channelID, sess.Role)
	if err != nil {
		return 0, err
	}
	perms := store.Effective(sess.Role, sess.Perms, override)
	if sess.Bot {
		perms &= store.BotChannelPerms
	}
	return perms, nil
}

// userPermsIn is what someone may in a channel now, by their role, for whoever isn't asking themselves.
// Nobody in voice is a bot, so it's never one's.
func (s *Server) userPermsIn(ctx context.Context, userID, channelID string) (store.Perm, error) {
	v, err := s.db.Visibility(ctx)
	if err != nil {
		return 0, err
	}
	role, _, _, err := s.db.RoleOf(ctx, userID)
	if err != nil {
		return 0, err
	}
	return v.Perms(role, channelID), nil
}

// canModerate reports whether the actor may act on the target: only from a role above theirs,
// never on the owner or themselves. A private bot the actor shares no chat with doesn't exist
// for them.
func (s *Server) canModerate(r *http.Request, sess *store.Session, targetID string) (bool, error) {
	if seen, err := s.db.CanSee(r.Context(), sess.UserID, targetID); err != nil {
		return false, err
	} else if !seen {
		return false, store.ErrNotFound
	}
	role, rank, deleted, err := s.db.RoleOf(r.Context(), targetID)
	if err != nil {
		return false, err
	}
	if targetID == sess.UserID || role == store.RoleOwner || deleted {
		return false, nil
	}
	return sess.Rank > rank, nil
}

// handleRoles lists the server's roles in their order, which everyone may see, as roles show.
func (s *Server) handleRoles(w http.ResponseWriter, r *http.Request, _ *store.Session) {
	roles, err := s.db.Roles(r.Context())
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"roles": roles})
}

func (s *Server) handleCreateRole(w http.ResponseWriter, r *http.Request, _ *store.Session) {
	// The app names it, since what it seals is bound to the name.
	var body struct {
		ID          string     `json:"id"`
		Details     []byte     `json:"details"`
		Permissions store.Perm `json:"permissions"`
	}
	if !readJSONUpTo(w, r, maxDetailsBody, &body) {
		return
	}
	if !store.ValidID(body.ID) || len(body.Details) == 0 || len(body.Details) > maxRoleDetails {
		writeError(w, http.StatusBadRequest, "bad_request", "That role isn't valid.")
		return
	}
	if err := s.db.CreateRole(r.Context(), body.ID, body.Details, body.Permissions); err != nil {
		if errors.Is(err, store.ErrLimit) {
			writeError(w, http.StatusConflict, "limit_reached", "A server can have up to 50 roles of its own.")
			return
		}
		writeFailure(w, err)
		return
	}
	s.tellRoles()
	writeJSON(w, http.StatusCreated, map[string]string{"id": body.ID})
}

func (s *Server) handleUpdateRole(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	var body struct {
		Details     []byte      `json:"details"`
		Permissions *store.Perm `json:"permissions"`
	}
	if !readJSONUpTo(w, r, maxDetailsBody, &body) {
		return
	}
	if len(body.Details) > maxRoleDetails {
		writeError(w, http.StatusBadRequest, "bad_request", "That role isn't valid.")
		return
	}
	id := r.PathValue("id")
	var details []byte
	if len(body.Details) > 0 {
		details = body.Details
	}
	if err := s.db.UpdateRole(r.Context(), id, details, body.Permissions); err != nil {
		writeFailure(w, err)
		return
	}
	if body.Permissions != nil {
		if err := s.settleChannels(r, sess.UserID); err != nil {
			writeFailure(w, err)
			return
		}
		s.enforceScreenRules(r.Context())
	}
	s.tellRoles()
	writeOK(w)
}

func (s *Server) handleOrderRoles(w http.ResponseWriter, r *http.Request, _ *store.Session) {
	var body struct {
		IDs []string `json:"ids"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if len(body.IDs) > store.MaxRoles || slices.ContainsFunc(body.IDs, func(id string) bool { return !store.ValidID(id) }) {
		writeError(w, http.StatusBadRequest, "bad_request", "That role isn't valid.")
		return
	}
	if err := s.db.OrderRoles(r.Context(), body.IDs); err != nil {
		writeFailure(w, err)
		return
	}
	s.tellRoles()
	writeOK(w)
}

func (s *Server) handleDeleteRole(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	held, err := s.db.DeleteRole(r.Context(), r.PathValue("id"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	if err := s.settleChannels(r, sess.UserID); err != nil {
		writeFailure(w, err)
		return
	}
	s.enforceScreenRules(r.Context())
	for _, user := range held {
		s.broadcastUser(r, user)
	}
	s.tellRoles()
	writeOK(w)
}

// handleSetRole gives someone a role, from a role above theirs: Admin only by the owner, and
// never the owner's, which is one person's. A bot holds none.
func (s *Server) handleSetRole(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	var body struct {
		Role string `json:"role"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if body.Role == store.RoleOwner || (body.Role != store.RoleAdmin && body.Role != store.RoleMember && !store.ValidID(body.Role)) {
		writeError(w, http.StatusBadRequest, "bad_request", "Unknown role.")
		return
	}
	targetID := r.PathValue("id")
	allowed, err := s.canModerate(r, sess, targetID)
	if err != nil {
		writeFailure(w, err)
		return
	}
	current, _, _, err := s.db.RoleOf(r.Context(), targetID)
	if err != nil {
		writeFailure(w, err)
		return
	}
	if !allowed || ((body.Role == store.RoleAdmin || current == store.RoleAdmin) && sess.Role != store.RoleOwner) {
		writeError(w, http.StatusForbidden, "forbidden", "You can't change this person's role.")
		return
	}
	if bot, err := s.db.BotRules(r.Context(), targetID); err != nil {
		writeFailure(w, err)
		return
	} else if bot != nil {
		writeError(w, http.StatusForbidden, "bot", "A bot can't be given a role.")
		return
	}
	if _, err := s.db.RoleRank(r.Context(), body.Role); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusBadRequest, "bad_request", "Unknown role.")
			return
		}
		writeFailure(w, err)
		return
	}
	if err := s.db.SetRole(r.Context(), targetID, body.Role); err != nil {
		writeFailure(w, err)
		return
	}
	if err := s.settleChannels(r, sess.UserID, targetID); err != nil {
		writeFailure(w, err)
		return
	}
	s.enforceScreenRules(r.Context())
	s.broadcastUser(r, targetID)
	writeOK(w)
}

// handleChannelPermissions replaces what a channel says of roles, which is for the owner and
// admins alone, as it's a role's permissions in one place.
func (s *Server) handleChannelPermissions(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	var body struct {
		Permissions map[string]store.Override `json:"permissions"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if len(body.Permissions) > store.MaxRoles+1 {
		writeError(w, http.StatusBadRequest, "bad_request", "Those permissions aren't valid.")
		return
	}
	for role, override := range body.Permissions {
		if store.Manager(role) || (role != store.RoleMember && !store.ValidID(role)) || !override.Valid() {
			writeError(w, http.StatusBadRequest, "bad_request", "Those permissions aren't valid.")
			return
		}
	}
	id := r.PathValue("id")
	if err := s.db.SetChannelPermissions(r.Context(), id, body.Permissions); err != nil {
		writeFailure(w, err)
		return
	}
	if err := s.settleChannels(r, sess.UserID); err != nil {
		writeFailure(w, err)
		return
	}
	s.enforceScreenRules(r.Context())
	s.broadcastChannels()
	writeOK(w)
}

// settleChannels takes whoever no longer sees a channel off its roster and out of its voice
// channel, after their role, its permissions or a channel's changed, and tells everyone the
// channels changed, so that whoever came to see one is listed it and joins. Only the users
// named are looked at, or everyone without any. The members' apps then take their devices
// out of its MLS group, as for anyone the roster doesn't name.
func (s *Server) settleChannels(r *http.Request, actor string, users ...string) error {
	ctx := r.Context()
	v, err := s.db.Visibility(ctx)
	if err != nil {
		return err
	}
	places, err := s.db.ChannelPlaces(ctx)
	if err != nil {
		return err
	}
	gone := map[string][]string{}
	var channels []string
	for _, place := range places {
		if len(users) > 0 && !slices.Contains(users, place.UserID) {
			continue
		}
		if !v.Sees(place.Role, place.Bot, place.UserID, place.ChannelID) {
			if gone[place.ChannelID] == nil {
				channels = append(channels, place.ChannelID)
			}
			gone[place.ChannelID] = append(gone[place.ChannelID], place.UserID)
		}
	}
	for _, channelID := range channels {
		if err := s.takeOutOfChannel(r, channelID, actor, gone[channelID]); err != nil {
			return err
		}
	}
	s.voice.setRestricted(v.Restricted)
	s.settleVoice(ctx, v)
	s.broadcastChannels()
	return nil
}

// settleVoice holds everyone in a voice channel to what their role may there now: whoever may no
// longer join it is taken out, and LiveKit is told what the rest may publish, which takes down a
// microphone or camera their role no longer lets them use.
func (s *Server) settleVoice(ctx context.Context, v *store.Visibility) {
	s.voice.mu.Lock()
	var present []VoiceState
	for _, state := range s.voice.states {
		if !state.Call {
			present = append(present, *state)
		}
	}
	s.voice.mu.Unlock()
	roles := map[string]string{}
	out := map[string]bool{}
	for _, state := range present {
		role, ok := roles[state.UserID]
		if !ok {
			var err error
			if role, _, _, err = s.db.RoleOf(ctx, state.UserID); err != nil {
				continue
			}
			roles[state.UserID] = role
		}
		if v.Perms(role, state.ChannelID)&store.PermVoiceJoin == 0 {
			out[state.DeviceID] = true
			continue
		}
		if s.liveKitConfigured() {
			if err := s.updateRoomSources(ctx, state.ChannelID, false, state.UserID, state.DeviceID); err != nil {
				slog.Debug("telling LiveKit what someone may publish", "error", err)
			}
		}
	}
	if len(out) == 0 {
		return
	}
	gone, ended := s.voice.takeOut(func(state *VoiceState) bool { return !state.Call && out[state.DeviceID] })
	s.sendOff(ctx, gone, "disconnected")
	s.tellEnded(ended)
}

// tellRoles tells everyone the roles changed, so that their apps read them again.
func (s *Server) tellRoles() {
	s.hub.ToAll(Event{Type: "roles"})
}

// tellRules tells everyone how far the rules log has come, once a change to it is kept.
func (s *Server) tellRules() {
	head, err := s.db.RulesHead(context.Background())
	if err != nil {
		slog.Warn("reading how far the rules log has come", "error", err)
		return
	}
	s.hub.ToAll(Event{Type: "rules", Data: map[string]int64{"seq": head}})
}

// sayRulesHead says, on an answer that carries messages, how far the rules log had come once
// they were read, so that an app judges them by no less of it: it reads the rest first.
func (s *Server) sayRulesHead(w http.ResponseWriter, r *http.Request) {
	if head, err := s.db.RulesHead(r.Context()); err == nil {
		w.Header().Set("X-Zuna-Rules", strconv.FormatInt(head, 10))
	}
}

// handleRules is the rules log after a place, but what's about channels someone doesn't see.
// Someone who comes to see one asks for its part of it (handleChannelRules).
func (s *Server) handleRules(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	after, err := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	if err != nil || after < 0 {
		after = 0
	}
	v, err := s.db.Visibility(r.Context())
	if err != nil {
		writeFailure(w, err)
		return
	}
	entries, head, err := s.db.RulesAfter(r.Context(), after, rulesPage, func(channelID string) bool {
		return v.Sees(sess.Role, sess.Bot, sess.UserID, channelID)
	})
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": entries, "head": head})
}

// handleChannelRules is all a channel's part of the rules log, for someone who sees it now.
func (s *Server) handleChannelRules(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	id := r.PathValue("id")
	if !store.ValidID(id) {
		writeError(w, http.StatusNotFound, "not_found", "That channel doesn't exist.")
		return
	}
	v, err := s.db.Visibility(r.Context())
	if err != nil {
		writeFailure(w, err)
		return
	}
	if _, err := s.db.Channel(r.Context(), id); err != nil || !v.Sees(sess.Role, sess.Bot, sess.UserID, id) {
		if err == nil {
			err = store.ErrNotFound
		}
		writeFailure(w, err)
		return
	}
	entries, err := s.db.ChannelRules(r.Context(), id)
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": entries})
}
