package api

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httputil"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"zuna/server/internal/store"
)

const (
	// A token only has to last until it's used: LiveKit keeps a connected
	// participant's fresh by itself.
	voiceTokenTTL  = 5 * time.Minute
	liveKitTimeout = 5 * time.Second
	// A device that lost its connection to this server may still be in the room, and
	// usually comes straight back, so it isn't taken out of the channel straight away.
	voiceSocketGrace = 20 * time.Second
	// roomPassLife is how long a device is taken to be possibly in a room after the last sign
	// of it there that this server sees: a token given, a connection through /livekit/ coming in
	// or closing, or LiveKit's word that it came in. A device that came in stays as long as its
	// connection does, which only a connection through /livekit/ shows, so it's far longer than
	// a token lasts.
	roomPassLife = time.Hour
)

// sourceNames is what a token calls something to publish, as LiveKit's API names it.
func sourceNames(sources []string) []string {
	names := make([]string, len(sources))
	for index, source := range sources {
		names[index] = strings.ToUpper(source)
	}
	return names
}

// voiceUpdate is what a device says about itself in a voice channel or a call.
type voiceUpdate struct {
	Muted    bool `json:"muted"`
	Deafened bool `json:"deafened"`
	Camera   bool `json:"camera"`
	Screen   bool `json:"screen"`
	// Ring says this device is starting a call, so the conversation's other members are rung.
	// It only does anything for the first device into a call, and an app says it once.
	Ring bool `json:"ring,omitempty"`
}

// VoiceState is one device in a voice channel, as it says. That's enough for showing
// who's there, which is all this is for: what a device can really do in the room is
// up to LiveKit, and what it can hear is up to MLS.
type VoiceState struct {
	ChannelID   string `json:"channel_id"`
	UserID      string `json:"user_id"`
	DeviceID    string `json:"device_id"`
	Muted       bool   `json:"muted"`
	Deafened    bool   `json:"deafened"`
	ServerMuted bool   `json:"server_muted"`
	Camera      bool   `json:"camera"`
	Screen      bool   `json:"screen"`
	Since       int64  `json:"since"`
	// Call says the room is a direct message's or a group's, which only its members hear about.
	Call bool `json:"call,omitempty"`
	// Restricted says the room is a channel's that some role doesn't see, which only its
	// members hear about too. Apps go by the channel itself, so it isn't sent.
	Restricted bool `json:"-"`
}

// voiceChange is the frame that tells everyone a device's state, or that it left.
type voiceChange struct {
	ChannelID string      `json:"channel_id"`
	DeviceID  string      `json:"device_id"`
	UserID    string      `json:"user_id"`
	Call      bool        `json:"call,omitempty"`
	State     *VoiceState `json:"state"`
}

// voiceRooms is who's in the voice channels and the calls. It's kept in memory, since
// apps say again when they reconnect, and a restart ends nothing in LiveKit.
type voiceRooms struct {
	mu     sync.Mutex
	states map[string]*VoiceState
	// People an admin has muted, until one unmutes them.
	muted map[string]bool
	// The devices that have been let share a screen.
	shares map[string]*screenShare
	timers map[string]*time.Timer
	// The calls going on, by conversation, and how many rings there have been.
	calls map[string]*callState
	rings uint64
	// The rooms each device was let into lately, whether or not it said it's there, so that
	// it's taken out of them when it may no longer be in them, as a device that never says so
	// has no state.
	passes map[roomPassKey]*roomPass
}

type roomPassKey struct{ deviceID, room string }

// roomPass is a device's way into a room: whose it is, until when it's kept, and how many
// connections it has open through /livekit/, which keep it as long as they last.
type roomPass struct {
	userID string
	until  time.Time
	open   int
}

func newVoiceRooms() *voiceRooms {
	return &voiceRooms{states: map[string]*VoiceState{}, muted: map[string]bool{}, shares: map[string]*screenShare{}, timers: map[string]*time.Timer{}, calls: map[string]*callState{}, passes: map[roomPassKey]*roomPass{}}
}

// pass notes that a device may be in a room now, and forgets the passes that have run out,
// which keeps the record to the rooms devices were let into within roomPassLife.
func (v *voiceRooms) pass(userID, deviceID, room string) *roomPass {
	v.mu.Lock()
	defer v.mu.Unlock()
	now := time.Now()
	for key, pass := range v.passes {
		if pass.open == 0 && now.After(pass.until) {
			delete(v.passes, key)
		}
	}
	key := roomPassKey{deviceID, room}
	pass := v.passes[key]
	if pass == nil || pass.userID != userID {
		pass = &roomPass{userID: userID}
		v.passes[key] = pass
	}
	pass.until = now.Add(roomPassLife)
	return pass
}

// connected notes a connection into a room through /livekit/, and gives what to call as it closes.
func (v *voiceRooms) connected(userID, deviceID, room string) func() {
	pass := v.pass(userID, deviceID, room)
	v.mu.Lock()
	pass.open++
	v.mu.Unlock()
	return func() {
		v.mu.Lock()
		defer v.mu.Unlock()
		pass.open--
		pass.until = time.Now().Add(roomPassLife)
	}
}

// takePasses forgets the passes the match picks, and says whose they were, and for which room.
func (v *voiceRooms) takePasses(match func(userID, deviceID, room string) bool) []VoiceState {
	v.mu.Lock()
	defer v.mu.Unlock()
	var taken []VoiceState
	for key, pass := range v.passes {
		if match(pass.userID, key.deviceID, key.room) {
			taken = append(taken, VoiceState{ChannelID: key.room, UserID: pass.userID, DeviceID: key.deviceID})
			delete(v.passes, key)
		}
	}
	return taken
}

// inChannels is who's in the voice channels, which everyone may know. Calls are left out.
func (v *voiceRooms) inChannels() []VoiceState {
	v.mu.Lock()
	defer v.mu.Unlock()
	states := make([]VoiceState, 0, len(v.states))
	for _, state := range v.states {
		if !state.Call {
			states = append(states, *state)
		}
	}
	sort.Slice(states, func(i, j int) bool { return states[i].Since < states[j].Since })
	return states
}

// setRestricted says, of every voice channel's room, whether it's for its members' ears
// alone, as some role stops or starts seeing its channel.
func (v *voiceRooms) setRestricted(restricted func(channelID string) bool) {
	v.mu.Lock()
	defer v.mu.Unlock()
	for _, state := range v.states {
		if !state.Call {
			state.Restricted = restricted(state.ChannelID)
		}
	}
}

// takeOut removes the devices it's told to from their rooms, along with their shares, and
// ends any call left with nobody in it. It says who went and which calls ended.
func (v *voiceRooms) takeOut(leaving func(*VoiceState) bool) ([]VoiceState, []string) {
	v.mu.Lock()
	defer v.mu.Unlock()
	var gone []VoiceState
	for device, state := range v.states {
		if leaving(state) {
			gone = append(gone, *state)
			delete(v.states, device)
			delete(v.shares, device)
			v.stopTimer(device)
		}
	}
	return gone, v.endEmptyCalls(gone)
}

func (v *voiceRooms) isMuted(userID string) bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.muted[userID]
}

// full says whether a voice channel with a user limit has no seat for someone: as many other
// people are in it as it takes, and they aren't an admin, who may come in past it. A token is
// refused by it, and a device saying it's come in is held to it, so the two always agree.
// Called with the lock held.
func (v *voiceRooms) full(channelID string, limit int, userID string, admin bool) bool {
	if limit <= 0 || admin {
		return false
	}
	people := map[string]bool{}
	for _, state := range v.states {
		if state.ChannelID == channelID && state.UserID != userID {
			people[state.UserID] = true
		}
	}
	return len(people) >= limit
}

// seatFor says whether what a device says of itself in a voice channel may count it there: it's
// in it already, there's a seat for it, or it was let into the room, by a token, a connection
// through /livekit/ or LiveKit's word, so that a seat is never taken by saying so alone. Called
// with the lock held.
func (v *voiceRooms) seatFor(channelID string, limit int, userID, deviceID string, admin bool) bool {
	if state := v.states[deviceID]; state != nil && state.ChannelID == channelID {
		return true
	}
	if !v.full(channelID, limit, userID, admin) {
		return true
	}
	pass := v.passes[roomPassKey{deviceID, channelID}]
	return pass != nil && pass.userID == userID && (pass.open > 0 || time.Now().Before(pass.until))
}

func (v *voiceRooms) deviceIn(channelID, deviceID string) bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	state := v.states[deviceID]
	return state != nil && state.ChannelID == channelID
}

func (v *voiceRooms) stopTimer(deviceID string) {
	if timer := v.timers[deviceID]; timer != nil {
		timer.Stop()
		delete(v.timers, deviceID)
	}
}

// liveKitConfigured reports whether voice channels can be joined here.
func (s *Server) liveKitConfigured() bool {
	return (s.cfg.LiveKitURL != "" || s.cfg.LiveKitInternalURL != "") && s.cfg.LiveKitKey != "" && s.cfg.LiveKitSecret != ""
}

// liveKitPublicURL is where apps reach the media server: its own address, or through
// this server, which means one address and one certificate to look after.
func (s *Server) liveKitPublicURL() string {
	if s.cfg.LiveKitURL != "" {
		return s.cfg.LiveKitURL
	}
	base := strings.TrimRight(s.cfg.PublicURL, "/")
	return strings.Replace(strings.Replace(base, "https://", "wss://", 1), "http://", "ws://", 1) + "/livekit"
}

// liveKitProxy hands /livekit/ to the media server. Only a token to join a room gets
// through, for a device the room is for now (admission.go), and the media server decides
// the rest from it, so this adds no way in. Media doesn't come this way: only the
// signaling that sets it up.
func (s *Server) liveKitProxy() http.Handler {
	target, err := url.Parse(s.cfg.LiveKitInternalURL)
	if err != nil {
		panic(err)
	}
	if target.Scheme == "ws" {
		target.Scheme = "http"
	} else if target.Scheme == "wss" {
		target.Scheme = "https"
	}
	proxy := &httputil.ReverseProxy{
		Rewrite: func(request *httputil.ProxyRequest) {
			request.SetURL(target)
			request.Out.URL.Path = strings.TrimPrefix(request.In.URL.Path, "/livekit")
			request.Out.URL.RawPath = ""
			// The media server has no use for where a caller is, and would write it to its
			// log. Rewrite already leaves out Forwarded and the X-Forwarded- headers, and
			// these are the others LiveKit reads an address from.
			request.Out.Header.Del("CF-Connecting-IP")
			request.Out.Header.Del("X-Real-IP")
			passOnToken(request)
		},
		// The middleware already said who may call, and saying it twice means nobody may.
		ModifyResponse: func(response *http.Response) error {
			for name := range response.Header {
				if strings.HasPrefix(http.CanonicalHeaderKey(name), "Access-Control-") {
					response.Header.Del(name)
				}
			}
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) {
			slog.Warn("reaching the media server", "error", err)
			writeError(w, http.StatusBadGateway, "voice_unavailable", "The media server isn't answering.")
		},
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token, claims, admitted, err := s.mayEnter(r)
		if err != nil {
			writeFailure(w, err)
			return
		} else if !admitted {
			writeFailure(w, store.ErrForbidden)
			return
		}
		// A connection here is the device in the room, for as long as it lasts.
		userID, deviceID, _ := strings.Cut(claims.Subject, ".")
		defer s.voice.connected(userID, deviceID, claims.Video.Room)()
		r = r.WithContext(context.WithValue(r.Context(), enteringWith{}, token))
		// A socket here lasts as long as the call, far longer than a request's body may take.
		controller := http.NewResponseController(w)
		_ = controller.SetReadDeadline(time.Time{})
		_ = controller.SetWriteDeadline(time.Time{})
		proxy.ServeHTTP(w, r)
	})
}

func (s *Server) liveKitToken(identity string, video map[string]any) (string, error) {
	now := time.Now()
	return signLiveKitToken(s.cfg.LiveKitSecret, map[string]any{
		"iss":   s.cfg.LiveKitKey,
		"sub":   identity,
		"nbf":   now.Add(-time.Minute).Unix(),
		"exp":   now.Add(voiceTokenTTL).Unix(),
		"video": video,
	})
}

// signLiveKitToken makes the JWT LiveKit takes, signed with the secret it shares with this server.
func signLiveKitToken(secret string, claims map[string]any) (string, error) {
	payload, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	encode := base64.RawURLEncoding.EncodeToString
	unsigned := encode([]byte(`{"alg":"HS256","typ":"JWT"}`)) + "." + encode(payload)
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(unsigned))
	return unsigned + "." + encode(mac.Sum(nil)), nil
}

// voiceIdentity is who a device is in a room. It says nothing but IDs, and the
// names are in a profile only members can read. Apps derive each sender's key from
// it, so LiveKit can't pass off one person's media as another's.
func voiceIdentity(userID, deviceID string) string { return userID + "." + deviceID }

// tellVoice says what a device is doing in a room, or that it left: to everyone for a voice
// channel, and only to the conversation's members for a call or a channel some role doesn't
// see. Never to a bot, which takes no part in voice.
func (s *Server) tellVoice(state VoiceState, left bool) {
	change := voiceChange{ChannelID: state.ChannelID, DeviceID: state.DeviceID, UserID: state.UserID, Call: state.Call}
	if !left {
		change.State = &state
	}
	event := Event{Type: "voice", Data: change}
	if state.Call || state.Restricted {
		s.toPeopleIn(state.ChannelID, event)
	} else {
		s.hub.ToPeople(event)
	}
}

// voiceEnded tells a device it's out of a room, and why.
func voiceEnded(roomID, reason string) Event {
	return Event{Type: "voice_ended", Data: map[string]string{"channel_id": roomID, "reason": reason}}
}

// sendOff takes devices that were taken out of voice out of their rooms on the media server
// too, tells each why, and tells everyone else they left.
func (s *Server) sendOff(ctx context.Context, gone []VoiceState, reason string) {
	for _, state := range gone {
		s.removeFromRoom(ctx, &state)
		s.hub.ToDevice(state.UserID, state.DeviceID, voiceEnded(state.ChannelID, reason))
		s.tellVoice(state, true)
	}
}

// tellEnded tells the people in each conversation whose call ended that it did.
func (s *Server) tellEnded(ended []string) {
	for _, id := range ended {
		s.tellCall(id, nil)
	}
}

// voiceRoom is a room on the media server: a voice channel's, or a call's in a direct
// message or a group, where it's under the conversation's ID.
type voiceRoom struct {
	ID          string
	Call        bool
	UserLimit   int
	ScreenLimit int
	// Whether the soundboard plays there, which it always does in a call.
	Sounds bool
	// Whether people may watch YouTube together there, which they always may in a call.
	Watch bool
}

// roomFor is the room a request is about, of the kind its route is for, or nothing after
// saying what's wrong.
func (s *Server) roomFor(w http.ResponseWriter, r *http.Request, call bool) *voiceRoom {
	if !call {
		channel := s.voiceChannel(w, r)
		if channel == nil {
			return nil
		}
		return &voiceRoom{ID: channel.ID, UserLimit: channel.UserLimit, ScreenLimit: channel.ScreenLimit, Sounds: channel.Sounds, Watch: channel.Watch}
	}
	id := r.PathValue("id")
	kind, err := s.db.GroupKind(r.Context(), id)
	if err != nil {
		writeFailure(w, err)
		return nil
	}
	if kind != "dm" && kind != "group" {
		writeError(w, http.StatusBadRequest, "bad_request", "Calls are for direct messages and groups.")
		return nil
	}
	return &voiceRoom{ID: id, Call: true, Sounds: true, Watch: true}
}

// voiceChannel is the voice channel a request is about, or nothing after saying what's wrong.
func (s *Server) voiceChannel(w http.ResponseWriter, r *http.Request) *store.Channel {
	channel, err := s.db.Channel(r.Context(), r.PathValue("id"))
	if err != nil {
		writeFailure(w, err)
		return nil
	}
	if channel.Type != "voice" {
		writeError(w, http.StatusBadRequest, "bad_request", "That isn't a voice channel.")
		return nil
	}
	return channel
}

// handleVoiceToken lets a member into a voice channel's room on the media server, or a
// conversation's call, which can only ever see encrypted media. The keys come from the
// channel's or the conversation's MLS group.
func (s *Server) handleVoiceToken(call bool) memberHandler {
	return func(w http.ResponseWriter, r *http.Request, sess *store.Session, member *store.GroupMember) {
		if !s.liveKitConfigured() {
			writeError(w, http.StatusServiceUnavailable, "voice_unavailable", "Voice isn't set up on this server yet.")
			return
		}
		// Bots stay out of voice channels and calls.
		if refuseBot(w, sess) {
			return
		}
		if !s.voiceLimiter.Allow(sess.UserID) {
			writeError(w, http.StatusTooManyRequests, "rate_limited", "That's too many tries at once. Please wait a moment.")
			return
		}
		room := s.roomFor(w, r, call)
		if room == nil {
			return
		}
		// In a voice channel, only whoever's role may join it comes in, and whoever may moderate it
		// comes in past its limit.
		may := store.PermAll
		if !room.Call {
			var err error
			if may, err = s.permsIn(r.Context(), sess, room.ID); err != nil {
				writeFailure(w, err)
				return
			}
			if may&store.PermVoiceJoin == 0 {
				writeError(w, http.StatusForbidden, "forbidden", "Your role doesn't let you join this voice channel.")
				return
			}
		}
		past := !room.Call && may&store.PermVoiceModerate != 0
		s.voice.mu.Lock()
		full := s.voice.full(room.ID, room.UserLimit, sess.UserID, past)
		s.voice.mu.Unlock()
		if full {
			writeError(w, http.StatusForbidden, "channel_full", "This voice channel is full.")
			return
		}
		// A new connection is sharing nothing yet, whatever the last one was doing.
		s.voice.takeShare(sess.DeviceID)
		identity := voiceIdentity(sess.UserID, sess.DeviceID)
		// No sources named is any to LiveKit, so someone who may publish none publishes nothing.
		sources := s.voice.sourcesFor(sess.UserID, sess.DeviceID, room.Call, may)
		token, err := s.liveKitToken(identity, map[string]any{
			"room":              room.ID,
			"roomJoin":          true,
			"canPublish":        len(sources) > 0,
			"canSubscribe":      true,
			"canPublishData":    false,
			"canPublishSources": sources,
		})
		if err != nil {
			writeFailure(w, err)
			return
		}
		s.voice.pass(sess.UserID, sess.DeviceID, room.ID)
		writeJSON(w, http.StatusOK, map[string]any{"url": s.liveKitPublicURL(), "token": token, "identity": identity, "server_muted": !room.Call && s.voice.isMuted(sess.UserID)})
	}
}

// updateVoice takes what a device says it's doing in a voice channel or a call. Being in
// one on a second device ends it on the first, which is told why.
func (s *Server) updateVoice(ctx context.Context, c *conn, frame clientFrame) {
	// A bot takes no part in voice, so what it says of itself goes nowhere, as a bot's
	// socket saying it's being used does.
	if c.quiet {
		return
	}
	if frame.Voice == nil || frame.GroupID == "" {
		s.leaveVoice(c.userID, c.deviceID, false)
		return
	}
	if !store.ValidID(frame.GroupID) {
		return
	}
	if _, err := s.db.Membership(ctx, frame.GroupID, c.userID); err != nil {
		return
	}
	// A conversation that isn't a channel has calls, and a text channel has neither.
	call, restricted, limit, admin := false, false, 0, false
	if channel, err := s.db.Channel(ctx, frame.GroupID); errors.Is(err, store.ErrNotFound) {
		call = true
	} else if err != nil || channel.Type != "voice" {
		return
	} else {
		v, err := s.db.Visibility(ctx)
		if err != nil {
			return
		}
		role, _, _, err := s.db.RoleOf(ctx, c.userID)
		if err != nil {
			return
		}
		restricted, limit = v.Restricted(channel.ID), channel.UserLimit
		// Only whoever's role may join it is in it, and whoever may moderate it comes in past its limit.
		perms := v.Perms(role, channel.ID)
		if perms&store.PermVoiceJoin == 0 {
			return
		}
		admin = perms&store.PermVoiceModerate != 0
	}
	var ring []string
	if call && frame.Voice.Ring {
		// A call rings people, never a bot.
		people, err := s.db.GroupPeople(ctx, frame.GroupID)
		if err != nil {
			return
		}
		ring = people
	}

	s.voice.mu.Lock()
	// A full channel takes in only a device that was let into its room: one that was refused a
	// token, saying it's there, would take a seat from whoever's in it. One this server holds
	// nothing for, as after a restart, is taken on LiveKit's word that it's in the room.
	if !call && !s.voice.seatFor(frame.GroupID, limit, c.userID, c.deviceID, admin) {
		s.voice.mu.Unlock()
		if !s.voiceLimiter.Allow(c.userID) || !s.inLiveKitRoom(ctx, frame.GroupID, c.userID, c.deviceID) {
			return
		}
		s.voice.pass(c.userID, c.deviceID, frame.GroupID)
		s.voice.mu.Lock()
		if !s.voice.seatFor(frame.GroupID, limit, c.userID, c.deviceID, admin) {
			s.voice.mu.Unlock()
			return
		}
	}
	s.voice.stopTimer(c.deviceID)
	previous := s.voice.states[c.deviceID]
	// A move to another room counts as leaving the first.
	var gone []VoiceState
	if previous != nil && previous.ChannelID != frame.GroupID {
		gone = append(gone, *previous)
		previous = nil
		delete(s.voice.shares, c.deviceID)
	}
	state := &VoiceState{
		ChannelID: frame.GroupID,
		UserID:    c.userID,
		DeviceID:  c.deviceID,
		Muted:     frame.Voice.Muted,
		Deafened:  frame.Voice.Deafened,
		// An admin's mute is for the server's voice channels: a call is between the people in it.
		ServerMuted: !call && s.voice.muted[c.userID],
		Camera:      frame.Voice.Camera,
		Screen:      frame.Voice.Screen,
		Since:       store.Now(),
		Call:        call,
		Restricted:  restricted,
	}
	if previous != nil {
		state.Since = previous.Since
	}
	s.voice.states[c.deviceID] = state
	// Only a person's latest device stays in.
	var others []VoiceState
	for device, other := range s.voice.states {
		if other.UserID == c.userID && device != c.deviceID {
			others = append(others, *other)
			delete(s.voice.states, device)
			delete(s.voice.shares, device)
			s.voice.stopTimer(device)
		}
	}
	var callView *Call
	if call && s.joinCall(frame.GroupID, c.userID, ring) {
		callView = s.voice.calls[frame.GroupID].view(frame.GroupID)
	}
	ended := s.voice.endEmptyCalls(append(gone, others...))
	joined := *state
	s.voice.mu.Unlock()

	for _, left := range gone {
		s.tellVoice(left, true)
	}
	for _, other := range others {
		s.hub.ToDevice(other.UserID, other.DeviceID, voiceEnded(other.ChannelID, "elsewhere"))
		s.tellVoice(other, true)
	}
	s.tellVoice(joined, false)
	if callView != nil {
		s.tellCall(frame.GroupID, callView)
	}
	s.tellEnded(ended)
}

// leaveVoice takes a device out of voice. One that went quiet, rather than saying it
// left, is taken out of the media server's room too, where it could still be talking
// and listening. One that said so has left the room already, and may be on its way
// back in, which taking it out would cut short.
func (s *Server) leaveVoice(userID, deviceID string, quiet bool) {
	gone, ended := s.voice.takeOut(func(state *VoiceState) bool { return state.DeviceID == deviceID && state.UserID == userID })
	for _, state := range gone {
		if quiet {
			s.removeFromRoom(context.Background(), &state)
		}
		s.tellVoice(state, true)
	}
	s.tellEnded(ended)
}

// deviceGone takes a device that's revoked out of voice, and out of every room it was let
// into, whether or not it said it's there.
func (s *Server) deviceGone(ctx context.Context, userID, deviceID string) {
	s.leaveVoice(userID, deviceID, true)
	s.removePasses(ctx, func(user, device, _ string) bool { return user == userID && device == deviceID })
}

// removePasses takes the devices whose passes the match picks out of those rooms on the media
// server, where they may be without having said so.
func (s *Server) removePasses(ctx context.Context, match func(userID, deviceID, room string) bool) {
	for _, state := range s.voice.takePasses(match) {
		s.removeFromRoom(ctx, &state)
	}
}

// voiceSocketClosed gives a device a moment to come back and say it's still there,
// which stops the clock. One that comes back without saying so, such as an app that
// restarted, has left. A new socket that got in before this one closed has already said.
func (s *Server) voiceSocketClosed(c *conn) {
	if s.hub.DeviceConnected(c.userID, c.deviceID) {
		return
	}
	s.voice.mu.Lock()
	defer s.voice.mu.Unlock()
	if s.voice.states[c.deviceID] == nil {
		return
	}
	s.voice.stopTimer(c.deviceID)
	s.voice.timers[c.deviceID] = time.AfterFunc(s.voiceGrace(), func() { s.leaveVoice(c.userID, c.deviceID, true) })
}

// voiceGrace is how long that moment is, which tests make shorter.
func (s *Server) voiceGrace() time.Duration {
	if s.cfg.VoiceGrace > 0 {
		return s.cfg.VoiceGrace
	}
	return voiceSocketGrace
}

// endVoiceFor takes someone out of every voice channel, and out of their calls too if
// they're leaving the server, and tells them why.
func (s *Server) endVoiceFor(ctx context.Context, userID, reason string, calls bool) {
	gone, ended := s.voice.takeOut(func(state *VoiceState) bool { return state.UserID == userID && (calls || !state.Call) })
	s.sendOff(ctx, gone, reason)
	s.tellEnded(ended)
	// Leaving the server, they may be in no room at all.
	if calls {
		s.removePasses(ctx, func(user, _, _ string) bool { return user == userID })
	}
}

// endVoiceIn empties a room, when its channel or conversation is going.
func (s *Server) endVoiceIn(ctx context.Context, roomID string) {
	gone, _ := s.voice.takeOut(func(state *VoiceState) bool { return state.ChannelID == roomID })
	// Deleting the room takes out everyone in it.
	s.voice.takePasses(func(_, _, room string) bool { return room == roomID })
	s.voice.mu.Lock()
	if call := s.voice.calls[roomID]; call != nil {
		for user := range call.ringing {
			call.stopRinging(user)
		}
		delete(s.voice.calls, roomID)
	}
	s.voice.mu.Unlock()
	if s.liveKitConfigured() {
		if err := s.callLiveKit(ctx, roomID, "DeleteRoom", map[string]any{"room": roomID}); err != nil {
			slog.Warn("closing a room on the media server", "error", err)
		}
	}
	// A conversation's members have been told it's gone, which ends its call for them.
	for _, state := range gone {
		s.hub.ToDevice(state.UserID, state.DeviceID, voiceEnded(roomID, "deleted"))
		if !state.Call {
			s.tellVoice(state, true)
		}
	}
}

// mayModerateVoice says whether someone may act on another in a voice channel: their role
// may moderate it, and is above the other's. It says nothing more once it's answered the
// request itself, as when the channel isn't there.
func (s *Server) mayModerateVoice(w http.ResponseWriter, r *http.Request, sess *store.Session, target string) (may, answered bool) {
	channelID := r.PathValue("id")
	if !store.ValidID(channelID) {
		writeError(w, http.StatusNotFound, "not_found", "That channel doesn't exist.")
		return false, true
	}
	if _, err := s.db.Channel(r.Context(), channelID); err != nil {
		writeFailure(w, err)
		return false, true
	}
	moderates, err := s.mayIn(r.Context(), sess, store.PermVoiceModerate, channelID)
	if err != nil {
		writeFailure(w, err)
		return false, true
	}
	above, err := s.canModerate(r, sess, target)
	if err != nil {
		writeFailure(w, err)
		return false, true
	}
	return moderates && above, false
}

func (s *Server) handleVoiceDisconnect(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	target := r.PathValue("user")
	if may, answered := s.mayModerateVoice(w, r, sess, target); answered {
		return
	} else if !may {
		writeError(w, http.StatusForbidden, "forbidden", "You can't disconnect this person.")
		return
	}
	// Only from the voice channel this is about.
	channelID := r.PathValue("id")
	gone, ended := s.voice.takeOut(func(state *VoiceState) bool {
		return state.UserID == target && !state.Call && state.ChannelID == channelID
	})
	s.sendOff(r.Context(), gone, "disconnected")
	s.tellEnded(ended)
	writeOK(w)
}

func (s *Server) handleVoiceMute(w http.ResponseWriter, r *http.Request, sess *store.Session) {
	target := r.PathValue("user")
	var body struct {
		Muted bool `json:"muted"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if may, answered := s.mayModerateVoice(w, r, sess, target); answered {
		return
	} else if !may {
		writeError(w, http.StatusForbidden, "forbidden", "You can't mute this person.")
		return
	}
	s.voice.mu.Lock()
	if body.Muted {
		s.voice.muted[target] = true
	} else {
		delete(s.voice.muted, target)
	}
	var changed []VoiceState
	for _, state := range s.voice.states {
		if state.UserID == target && !state.Call {
			state.ServerMuted = body.Muted
			changed = append(changed, *state)
		}
	}
	s.voice.mu.Unlock()
	for _, state := range changed {
		if s.liveKitConfigured() {
			if err := s.updateRoomSources(r.Context(), state.ChannelID, false, state.UserID, state.DeviceID); err != nil {
				slog.Warn("muting someone in a voice channel", "error", err)
			}
		}
		s.tellVoice(state, false)
	}
	writeOK(w)
}

// removeFromRoom takes a device, and with it anything it shares, out of a room, and forgets
// its pass there.
func (s *Server) removeFromRoom(ctx context.Context, state *VoiceState) {
	s.voice.takePasses(func(user, device, room string) bool {
		return user == state.UserID && device == state.DeviceID && room == state.ChannelID
	})
	if !s.liveKitConfigured() {
		return
	}
	identity := voiceIdentity(state.UserID, state.DeviceID)
	if err := s.callLiveKit(ctx, state.ChannelID, "RemoveParticipant", map[string]any{"room": state.ChannelID, "identity": identity}); err != nil {
		slog.Debug("removing someone from a voice channel's room", "error", err)
	}
}

// inLiveKitRoom says whether LiveKit has a device in a room now, which only a token from this
// server lets it be.
func (s *Server) inLiveKitRoom(ctx context.Context, room, userID, deviceID string) bool {
	if !s.liveKitConfigured() {
		return false
	}
	err := s.callLiveKit(ctx, room, "GetParticipant", map[string]any{"room": room, "identity": voiceIdentity(userID, deviceID)})
	if err != nil {
		slog.Debug("asking whether someone is in a room", "error", err)
	}
	return err == nil
}

// callLiveKit calls LiveKit's room service with a token good for one room.
func (s *Server) callLiveKit(ctx context.Context, room, method string, body any) error {
	token, err := s.liveKitToken("zuna-server", map[string]any{"room": room, "roomAdmin": true, "roomCreate": true})
	if err != nil {
		return err
	}
	data, err := json.Marshal(body)
	if err != nil {
		return err
	}
	base := s.cfg.LiveKitInternalURL
	if base == "" {
		base = s.cfg.LiveKitURL
	}
	base = strings.TrimRight(base, "/")
	base = strings.Replace(strings.Replace(base, "wss://", "https://", 1), "ws://", "http://", 1)
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/twirp/livekit.RoomService/"+method, bytes.NewReader(data))
	if err != nil {
		return err
	}
	request.Header.Set("Authorization", "Bearer "+token)
	request.Header.Set("Content-Type", "application/json")
	response, err := s.liveKit.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	detail, _ := io.ReadAll(io.LimitReader(response.Body, 1024))
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("livekit %s: %d: %s", method, response.StatusCode, detail)
	}
	return nil
}
