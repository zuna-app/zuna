package store

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"maps"
	"strings"
	"testing"

	"zuna/server/internal/tokens"
)

// A token as a request carries it, whatever bytes come as one: what's taken is what was
// sent, part for part, and nothing else is taken.
func FuzzParseToken(f *testing.F) {
	f.Add(append(append(binary.BigEndian.AppendUint64(nil, 7), 1), make([]byte, tokens.InputLen+tokens.OutputLen)...))
	f.Add(append(append(binary.BigEndian.AppendUint64(nil, 7), 3), make([]byte, tokens.InputLen+tokens.OutputLen)...))
	f.Add([]byte{})
	f.Fuzz(func(t *testing.T, raw []byte) {
		token := ParseToken(raw)
		if token == nil {
			return
		}
		size := map[string]byte{SmallToken: 1, LargeToken: 2}[token.Size]
		again := append(append(binary.BigEndian.AppendUint64(nil, uint64(token.Period)), size), token.Input...)
		if again = append(again, token.Output...); !bytes.Equal(again, raw) {
			t.Fatalf("%x was taken as %+v", raw, token)
		}
	})
}

// A device's mutes as they're kept: whatever was kept, written back and read again it
// says the same, so a mute never changes on its way through the database.
func FuzzMutes(f *testing.F) {
	a, b := strings.Repeat("a", 32), strings.Repeat("b", 32)
	f.Add(a+","+b+":100", a, int64(50))
	f.Add(a+":100,"+b, b, int64(150))
	f.Add(a+":,"+b+":x", a, int64(0))
	f.Add(a+":-5", a, int64(-10))
	f.Fuzz(func(t *testing.T, encoded, groupID string, now int64) {
		seen := map[string]bool{}
		for _, entry := range strings.Split(encoded, ",") {
			id, until, _ := strings.Cut(entry, ":")
			if !ValidID(id) || seen[id] || strings.HasPrefix(until, "-") {
				// The server only keeps IDs, each once, until a time to come or for good (handleSetPush).
				return
			}
			seen[id] = true
		}
		read := PushRegistration{Muted: decodeMuted(encoded)}
		again := PushRegistration{Muted: decodeMuted(encodeMuted(read.Muted))}
		if !maps.Equal(read.Muted, again.Muted) || read.Mutes(groupID, now) != again.Mutes(groupID, now) {
			t.Fatalf("%q: read %v, then %v", encoded, read.Muted, again.Muted)
		}
	})
}

// Names of permissions and of what a group's members may: whatever comes, what's taken
// names only what there is, and is written back as what was asked for.
func FuzzPermissionNames(f *testing.F) {
	f.Add([]byte(`["messages.moderate","channels.manage"]`), "send,pin")
	f.Add([]byte(`["nothing"]`), "send,send")
	f.Add([]byte(`null`), "")
	f.Fuzz(func(t *testing.T, perms []byte, groupNames string) {
		var p Perm
		if json.Unmarshal(perms, &p) == nil {
			written, err := json.Marshal(p)
			if err != nil {
				t.Fatal(err)
			}
			var again Perm
			if err := json.Unmarshal(written, &again); err != nil || again != p {
				t.Fatalf("%s was taken as %s, which reads as %v", perms, written, again)
			}
		}
		var names []string
		if groupNames != "" {
			names = strings.Split(groupNames, ",")
		}
		if may, ok := ParseGroupMay(names); ok {
			for _, name := range names {
				if may&groupMayNames[name] == 0 {
					t.Fatalf("%q was taken without %s", groupNames, name)
				}
			}
			if bits := len(names); bits != popcount(uint64(may)) {
				t.Fatalf("%q was taken as %b", groupNames, may)
			}
		}
	})
}

func popcount(n uint64) int {
	count := 0
	for ; n != 0; n &= n - 1 {
		count++
	}
	return count
}
