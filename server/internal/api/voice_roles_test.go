package api_test

import (
	"net/http"
	"slices"
	"testing"
)

// What someone may do in a voice channel is their role's there: joining it, speaking, the camera,
// the soundboard and starting what's watched. The server holds them to it in the token, in what
// LiveKit lets them publish, on its routes, and as their role changes while they're in it.
func TestVoiceIsHeldToEachRolesPermissions(t *testing.T) {
	fake, url := newFakeLiveKit(t)
	h := newHarness(t, withLiveKit(url))
	owner := h.owner()
	member := h.register("member", owner.newInvite())
	voice := owner.createChannel("voice", 0)
	member.joinChannel(voice.ID, false)
	refuse := func(names ...string) {
		t.Helper()
		said := map[string]any{}
		if len(names) > 0 {
			said["member"] = map[string]any{"allowed": []string{}, "refused": names}
		}
		h.mustDo("PUT", "/api/channels/"+voice.ID+"/permissions", owner.token, map[string]any{"permissions": said}, nil)
	}
	video := func() map[string]any {
		t.Helper()
		var out struct {
			Token string `json:"token"`
		}
		h.mustDo("POST", "/api/channels/"+voice.ID+"/voice", member.token, map[string]any{}, &out)
		return tokenClaims(t, out.Token)["video"].(map[string]any)
	}
	sources := func() []string {
		t.Helper()
		names := []string{}
		for _, source := range video()["canPublishSources"].([]any) {
			names = append(names, source.(string))
		}
		return names
	}
	if got := sources(); !slices.Equal(got, []string{"camera", "microphone"}) {
		t.Fatalf("as Member may by default, the token lets them publish %v", got)
	}

	// A channel where Member only listens.
	refuse("voice.speak", "voice.camera", "voice.sounds", "voice.watch")
	// None named would be any to LiveKit, so it says they publish nothing.
	if got, publish := sources(), video()["canPublish"]; len(got) != 0 || publish != false {
		t.Fatalf("a listener's token lets them publish %v (%v)", got, publish)
	}
	if status, body := h.do("POST", "/api/channels/"+voice.ID+"/voice/sound", member.token, map[string]any{"data": []byte("a sound")}, nil); status != http.StatusForbidden {
		t.Fatalf("a sound from someone who may not play one gave %d %v", status, body)
	}
	if status, body := h.do("POST", "/api/channels/"+voice.ID+"/voice/watch", member.token, map[string]any{"data": []byte("play")}, nil); status != http.StatusForbidden {
		t.Fatalf("starting a video from someone who may not gave %d %v", status, body)
	}
	// Asking what's on changes nothing, which anyone in the room may: from outside it, it's only that they aren't.
	if status, body := h.do("POST", "/api/channels/"+voice.ID+"/voice/watch", member.token, map[string]any{"data": []byte("what's on?"), "ask": true}, nil); status != http.StatusConflict {
		t.Fatalf("asking what's on gave %d %v", status, body)
	}

	// In the room, a change to their role's say there is passed on to LiveKit, and once they may not
	// join it, they're taken out and turned away.
	refuse()
	ws := member.inVoice(voice.ID)
	refuse("voice.speak")
	if got := fake.allowed(t); got != "CAMERA" {
		t.Fatalf("after speaking was taken, LiveKit was told they may publish %q", got)
	}
	refuse("voice.join")
	if ended := ws.waitFor("voice_ended"); ended["channel_id"] != voice.ID {
		t.Fatalf("got %+v", ended)
	}
	if removed := fake.last("RemoveParticipant"); removed["identity"] != member.userID+"."+member.device {
		t.Fatalf("LiveKit was asked to remove %+v", removed)
	}
	if status, _ := h.do("POST", "/api/channels/"+voice.ID+"/voice", member.token, map[string]any{}, nil); status != http.StatusForbidden {
		t.Fatalf("a token for someone who may not join gave %d", status)
	}
}
