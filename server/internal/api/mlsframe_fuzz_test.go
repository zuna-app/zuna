package api

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"testing"
)

// The outside of an MLS message, whatever bytes come as one: reading it never fails
// inside, and what passes as a commit, a group info, a welcome or a key package starts
// the way RFC 9420 says that one does, for the group and epoch it was asked about.
func FuzzMLSFrames(f *testing.F) {
	vector := func(data []byte) []byte { return append([]byte{byte(len(data))}, data...) }
	header := func(wire uint16) []byte { return binary.BigEndian.AppendUint16([]byte{0, 1}, wire) }
	public := append(append(header(wirePublicMessage), vector([]byte("g"))...), 0, 0, 0, 0, 0, 0, 0, 3, senderNewMemberCommit, 0, contentCommit)
	private := append(append(header(wirePrivateMessage), vector([]byte("g"))...), 0, 0, 0, 0, 0, 0, 0, 3, contentCommit, 0, 1, 's', 1, 'c')
	info := append(append(header(wireGroupInfo), 0, 1, 0, mlsSuite), append(vector([]byte("g")), 0, 0, 0, 0, 0, 0, 0, 3)...)
	f.Add(public, "g", int64(3))
	f.Add(private, "g", int64(3))
	f.Add(info, "g", int64(3))
	f.Add(append(header(wireWelcome), 0, mlsSuite), "", int64(0))
	f.Add([]byte{0, 1, 0, mlsSuite, 0x80, 0, 1, 0x2c}, "", int64(0))
	f.Add([]byte{0x40, 0xff, 0xc0}, "g", int64(-1))
	f.Fuzz(func(t *testing.T, data []byte, groupID string, epoch int64) {
		starts := func(wire uint16) bool { return bytes.HasPrefix(data, header(wire)) }
		if validCommitFrame(data, groupID, epoch) && !starts(wirePublicMessage) && !starts(wirePrivateMessage) {
			t.Fatalf("%x passed as a commit", data)
		}
		if validGroupInfoFrame(data, groupID, epoch) && !starts(wireGroupInfo) {
			t.Fatalf("%x passed as a group info", data)
		}
		if validWelcomeFrame(data) && !bytes.HasPrefix(data, append(header(wireWelcome), 0, mlsSuite)) {
			t.Fatalf("%x passed as a welcome", data)
		}
		if validKeyPackageFrame(data) && !bytes.HasPrefix(data, []byte{0, 1, 0, mlsSuite}) {
			t.Fatalf("%x passed as a key package", data)
		}
		r := &frameReader{data: data, ok: true}
		for r.ok {
			before := len(r.data)
			got := r.vector()
			if r.ok && before-len(r.data) < len(got) {
				t.Fatalf("a vector of %d bytes from %d", len(got), before)
			}
		}
	})
}

// A link's payload, whatever bytes come as one: readLink takes only the one form the apps
// write, so whatever it takes, it writes again byte for byte, is JSON, and every key in it
// is one of the payload's, in its place, once.
func FuzzReadLink(f *testing.F) {
	f.Add([]byte(`{"v":1,"user":"u","gen":2,"prev":"AQ==","identity":"","hpke":"","key_commit":"","slots_hash":"","devices":[{"id":"a","key":"Ag=="},{"id":"b","key":""}],"removed":["c"],"signer":"a"}`))
	f.Add([]byte(`{"v":1,"user":"u","gen":2,"prev":"","identity":"","hpke":"","key_commit":"","slots_hash":"","devices":[],"removed":[],"signer":""}`))
	f.Add([]byte(`{"V":1,"user":"u","user":"v","extra":true}`))
	f.Add([]byte(`{"v":9007199254740993,"user":"A","prev":null}`))
	keys := []string{"v", "user", "gen", "prev", "identity", "hpke", "key_commit", "slots_hash", "devices", "removed", "signer"}
	f.Fuzz(func(t *testing.T, raw []byte) {
		payload, ok := readLink(raw)
		if !ok {
			return
		}
		written, formed := payload.appForm()
		if !formed || !bytes.Equal(written, raw) {
			t.Fatalf("%s was taken and writes as %s", raw, written)
		}
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.UseNumber()
		if token, err := decoder.Token(); err != nil || token != json.Delim('{') {
			t.Fatalf("%s was taken and isn't an object", raw)
		}
		for i := 0; decoder.More(); i++ {
			key, err := decoder.Token()
			if err != nil || i >= len(keys) || key != keys[i] {
				t.Fatalf("%s was taken with %v in place of %d", raw, key, i)
			}
			var value json.RawMessage
			if err := decoder.Decode(&value); err != nil {
				t.Fatalf("%s was taken: %v", raw, err)
			}
		}
	})
}
