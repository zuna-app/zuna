package api

import "time"

// What the tests outside the package do to this server's memory of voice, which only time or a
// restart would do otherwise.

// RunOutRoomPasses has every device's pass to a room run out, as an hour without a sign of it
// would, unless a connection through /livekit/ still holds it.
func (s *Server) RunOutRoomPasses() {
	s.voice.mu.Lock()
	defer s.voice.mu.Unlock()
	for _, pass := range s.voice.passes {
		pass.until = time.Now().Add(-time.Second)
	}
}

// ForgetVoice forgets everything this server keeps in memory about who's in voice, as a
// restart does, while LiveKit's rooms go on.
func (s *Server) ForgetVoice() {
	s.voice.mu.Lock()
	defer s.voice.mu.Unlock()
	for device := range s.voice.timers {
		s.voice.stopTimer(device)
	}
	for _, call := range s.voice.calls {
		for user := range call.ringing {
			call.stopRinging(user)
		}
	}
	s.voice.states = map[string]*VoiceState{}
	s.voice.shares = map[string]*screenShare{}
	s.voice.calls = map[string]*callState{}
	s.voice.passes = map[roomPassKey]*roomPass{}
}
