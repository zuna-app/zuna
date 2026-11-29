package api

import (
	"strconv"
	"testing"
)

// The ring limit holds however many pairs of people ring each other: a table filled with them,
// as one member ringing everyone on a big server would fill it, forgets nobody's used rings,
// and leaves everyone else's as they were.
func TestFillingTheRingLimitsTableFreesNobody(t *testing.T) {
	s := backgroundServer(t)
	rings := func(caller string) bool {
		return len(s.mayRing(&callState{rang: map[ringPair]bool{}}, caller, []string{"victim"})) == 1
	}
	for range ringBurst {
		if !rings("mallory") {
			t.Fatal("the first calls didn't ring")
		}
	}
	if rings("mallory") {
		t.Fatal("a call past the limit rang")
	}
	for i := range 300_000 {
		s.ringLimiter.Allow("mallory|someone-" + strconv.Itoa(i))
	}
	if rings("mallory") {
		t.Fatal("filling the table freed mallory to ring again")
	}
	if !rings("alice") {
		t.Fatal("filling the table kept someone else's call from ringing")
	}
}
