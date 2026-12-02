package hybrid

import (
	"bytes"
	"testing"
)

// Signatures from anyone: whatever bytes come as a public key, a message and a signature,
// Verify answers without failing inside, and only a signature someone made holds. The
// fuzzer can't sign, so whatever it makes that holds would be one of the clients' vectors
// changed and still holding: another encoding of the same signature, or one that holds
// for another message or key.
func FuzzVerify(f *testing.F) {
	type signed struct{ public, message, signature []byte }
	var vectors []signed
	for _, path := range []string{rustVectors, goVectors} {
		for _, v := range readVectors(f, path) {
			s := signed{unhex(f, v.Public), unhex(f, v.Message), unhex(f, v.Signature)}
			vectors = append(vectors, s)
			f.Add(s.public, s.message, s.signature)
		}
	}
	f.Add([]byte{}, []byte{}, []byte{})
	f.Add([]byte{Device}, []byte("m"), []byte{Device})
	f.Fuzz(func(t *testing.T, public, message, signature []byte) {
		if !Verify(public, message, signature) {
			return
		}
		for _, v := range vectors {
			if bytes.Equal(v.public, public) && bytes.Equal(v.message, message) && bytes.Equal(v.signature, signature) {
				return
			}
		}
		t.Fatalf("a signature nobody made holds: key %x, message %x, signature %x", public, message, signature)
	})
}
