package api_test

// A voice channel with a user limit keeps its seats for the devices let into its room: one that
// was refused a token can't take one by saying on its socket that it's there.

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"zuna/server/internal/api"
)

// roomsLiveKit stands in for LiveKit, knowing who's in which room: whoever a test says came in,
// until the server takes them out.
type roomsLiveKit struct {
	mu     sync.Mutex
	in     map[string]bool
	looked int
}

func newRoomsLiveKit(t *testing.T) (*roomsLiveKit, string) {
	t.Helper()
	fake := &roomsLiveKit{in: map[string]bool{}}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Room     string `json:"room"`
			Identity string `json:"identity"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		fake.mu.Lock()
		defer fake.mu.Unlock()
		switch strings.TrimPrefix(r.URL.Path, "/twirp/livekit.RoomService/") {
		case "GetParticipant":
			fake.looked++
			if !fake.in[body.Room+" "+body.Identity] {
				w.WriteHeader(http.StatusNotFound)
				w.Write([]byte(`{"code":"not_found","msg":"participant not found"}`))
				return
			}
			w.Write([]byte(`{"identity":"` + body.Identity + `"}`))
		case "RemoveParticipant":
			delete(fake.in, body.Room+" "+body.Identity)
			w.Write([]byte("{}"))
		default:
			w.Write([]byte("{}"))
		}
	}))
	t.Cleanup(server.Close)
	return fake, "ws" + strings.TrimPrefix(server.URL, "http")
}

// come has a device come into a room, as it does with the token it was given.
func (f *roomsLiveKit) come(room string, c *client) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.in[room+" "+c.identity()] = true
}

func (f *roomsLiveKit) has(room string, c *client) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.in[room+" "+c.identity()]
}

func (f *roomsLiveKit) lookups() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.looked
}

// seats is a voice channel with a user limit, everyone in it, and the media server behind it.
type seats struct {
	h       *harness
	media   *roomsLiveKit
	owner   *client
	channel string
	invite  string
}

func newSeats(t *testing.T, limit int) *seats {
	t.Helper()
	media, url := newRoomsLiveKit(t)
	h := newHarness(t, withLiveKit(url))
	owner := h.owner()
	channel := owner.createChannel("voice", limit)
	owner.joinChannel(channel.ID, false)
	return &seats{h: h, media: media, owner: owner, channel: channel.ID, invite: owner.newInvite()}
}

func (s *seats) member(name string) *client {
	s.h.t.Helper()
	c := s.h.register(name, s.invite)
	c.joinChannel(s.channel, false)
	return c
}

// token asks for a token to the channel's room, and says what came back.
func (s *seats) token(c *client) (int, any) {
	s.h.t.Helper()
	status, body := s.h.do("POST", "/api/channels/"+s.channel+"/voice", c.token, map[string]any{}, nil)
	return status, body["error"]
}

// joins has someone come in as an app does: a token, the room, and then saying so.
func (s *seats) joins(c *client) *socket {
	s.h.t.Helper()
	if status, code := s.token(c); status != http.StatusOK {
		s.h.t.Fatalf("%s's token: %d %v", c.userID, status, code)
	}
	s.media.come(s.channel, c)
	ws := c.connect()
	ws.sendVoice(s.channel, map[string]any{})
	ws.ping()
	return ws
}

// says has a device say it's in the channel, on its socket, and waits until that's been dealt with.
func (s *seats) says(ws *socket, voice map[string]any) {
	s.h.t.Helper()
	ws.sendVoice(s.channel, voice)
	ws.ping()
}

// in is who's in the channel, by user, as everyone is told.
func (s *seats) in() map[string]api.VoiceState {
	s.h.t.Helper()
	var listed struct {
		Voice []api.VoiceState `json:"voice"`
	}
	s.h.mustDo("GET", "/api/channels", s.owner.token, nil, &listed)
	in := map[string]api.VoiceState{}
	for _, state := range listed.Voice {
		if state.ChannelID == s.channel {
			in[state.UserID] = state
		}
	}
	return in
}

func (s *seats) disconnect(c *client) {
	s.h.t.Helper()
	s.h.mustDo("POST", "/api/channels/"+s.channel+"/voice/users/"+c.userID+"/disconnect", s.owner.token, map[string]any{}, nil)
}

// A member refused a token for a full channel who says on her socket that she's in it anyway is
// told nothing and counted nowhere, so the people in it get their tokens to come back.
func TestAFullChannelTakesNobodyInWithoutAToken(t *testing.T) {
	s := newSeats(t, 2)
	bob, carol, dave := s.member("bob"), s.member("carol"), s.member("dave")
	s.joins(bob)
	s.joins(dave)
	if status, code := s.token(carol); status != http.StatusForbidden || code != "channel_full" {
		t.Fatalf("carol's token for the full channel: %d %v", status, code)
	}
	carols := carol.connect()
	s.says(carols, map[string]any{})
	s.says(carol.connect(), map[string]any{"muted": true})
	if in := s.in(); len(in) != 2 {
		t.Fatalf("a channel of two has %d in it", len(in))
	}
	if kinds := carols.heard(); len(kinds) != 0 {
		t.Fatalf("carol heard %v", kinds)
	}
	for _, c := range []*client{bob, dave} {
		if status, code := s.token(c); status != http.StatusOK {
			t.Fatalf("someone in the channel asking to come back got %d %v", status, code)
		}
	}
}

// Whoever got a token comes in, even past the limit for winning a race for the last seat, as
// does an admin, who may be in a full channel; and someone in it changes what they're doing.
func TestAFullChannelTakesWhoeverWasLetIn(t *testing.T) {
	s := newSeats(t, 2)
	bob, carol, dave := s.member("bob"), s.member("carol"), s.member("dave")
	s.joins(bob)
	// Carol and dave ask at once for the last seat, and both are given a token.
	for _, c := range []*client{carol, dave} {
		if status, code := s.token(c); status != http.StatusOK {
			t.Fatalf("a token for the last seat: %d %v", status, code)
		}
	}
	daves, carols := dave.connect(), carol.connect()
	s.says(daves, map[string]any{})
	s.says(carols, map[string]any{})
	// The owner, an admin, comes in past the limit, which an admin may with or without a token.
	s.says(s.owner.connect(), map[string]any{})
	if in := s.in(); len(in) != 4 {
		t.Fatalf("of four let in, %d are in", len(in))
	}
	// Muting, a camera and a share, said by someone in it, are taken as ever.
	s.says(carols, map[string]any{"muted": true, "camera": true, "screen": true})
	if state := s.in()[carol.userID]; !state.Muted || !state.Camera || !state.Screen {
		t.Fatalf("carol's change wasn't taken: %+v", state)
	}
	if s.media.lookups() != 0 {
		t.Fatalf("LiveKit was asked %d times about devices this server let in", s.media.lookups())
	}
}

// Someone in a full channel whose pass has run out, as it does an hour after their token on a
// server whose apps reach LiveKit directly, stays in as their socket comes back and says so, and
// goes on changing what they're doing.
func TestSomeoneInAFullChannelStaysInAsTheirSocketComesBack(t *testing.T) {
	s := newSeats(t, 2)
	bob, dave := s.member("bob"), s.member("dave")
	bobs := s.joins(bob)
	s.joins(dave)
	s.h.srv.RunOutRoomPasses()
	// LiveKit's word isn't what keeps him in.
	s.media.mu.Lock()
	s.media.in = map[string]bool{}
	s.media.mu.Unlock()
	s.says(bobs, map[string]any{"muted": true})
	bobs.ws.CloseNow()
	again := bob.connect()
	s.says(again, map[string]any{"muted": true, "camera": true})
	if state, in := s.in()[bob.userID]; !in || !state.Muted || !state.Camera {
		t.Fatalf("bob, in the channel, saying so again: %v %+v", in, state)
	}
	if s.media.lookups() != 0 {
		t.Fatalf("LiveKit was asked %d times", s.media.lookups())
	}
}

// An admin's disconnect of someone holding a seat lasts once the seat is taken: with nothing to
// show they were let in, saying they're there again changes nothing.
func TestSomeoneAnAdminDisconnectedStaysOutOfAFullChannel(t *testing.T) {
	s := newSeats(t, 2)
	bob, carol, dave, erin := s.member("bob"), s.member("carol"), s.member("dave"), s.member("erin")
	s.joins(bob)
	// Carol takes the free seat without a token, as anyone could take it with one.
	carols := carol.connect()
	s.says(carols, map[string]any{})
	if status, code := s.token(dave); status != http.StatusForbidden || code != "channel_full" {
		t.Fatalf("dave's token: %d %v", status, code)
	}
	s.disconnect(carol)
	s.joins(dave)
	s.says(carols, map[string]any{})
	s.says(carol.connect(), map[string]any{})
	if _, in := s.in()[carol.userID]; in {
		t.Fatal("carol came back into the full channel after an admin disconnected her")
	}

	// So does someone who was let in, and whose app says they're there again without asking.
	s.disconnect(dave)
	if s.media.has(s.channel, dave) {
		t.Fatal("dave wasn't taken out of the room")
	}
	s.joins(erin)
	s.says(dave.connect(), map[string]any{})
	if in := s.in(); len(in) != 2 || in[dave.userID].UserID != "" {
		t.Fatalf("dave came back into the full channel: %v", in)
	}
	if status, code := s.token(dave); status != http.StatusForbidden || code != "channel_full" {
		t.Fatalf("dave's token: %d %v", status, code)
	}
}

// After a restart this server knows nobody in voice, and the apps say again where they are: in a
// channel past its limit, as with an admin in it, whoever LiveKit has in the room is taken back,
// and nobody else.
func TestAfterARestartWhoeverIsInTheRoomComesBackIntoAFullChannel(t *testing.T) {
	s := newSeats(t, 2)
	bob, carol, dave := s.member("bob"), s.member("carol"), s.member("dave")
	sockets := map[*client]*socket{}
	for _, c := range []*client{bob, dave, s.owner} {
		sockets[c] = s.joins(c)
	}
	s.h.srv.ForgetVoice()
	for _, c := range []*client{s.owner, bob, dave} {
		s.says(sockets[c], map[string]any{})
	}
	s.says(carol.connect(), map[string]any{})
	in := s.in()
	if len(in) != 3 || in[carol.userID].UserID != "" {
		t.Fatalf("after a restart the channel has %v", in)
	}
	// LiveKit was asked about dave, who came back once it was full, and carol, and nobody else.
	if s.media.lookups() != 2 {
		t.Fatalf("LiveKit was asked %d times", s.media.lookups())
	}
}
