package api_test

// Every route asked anything: any path, query and body, from nobody, from three people
// with their devices' signatures or without, and sealed with a group's send key or not,
// on a server with something of everything in it. Whatever it's asked, a route must answer
// with a refusal of its own, never fail inside or hang.
//
// `go test` asks each route twice, as its seeds; `go test -fuzz FuzzRoutes -run '^$'
// ./internal/api` keeps asking.

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"
)

// What the fuzzer leaves alone: the socket, which a request can't open, and what reaches
// 7TV, which a test mustn't.
var unfuzzed = map[string]bool{
	"GET /api/ws":                 true,
	"PUT /api/admin/emote-set":    true,
	"GET /api/emotes/{id}/{file}": true,
}

type route struct{ method, pattern string }

// serverRoutes reads the routes from server.go itself, so that a new one is asked too.
func serverRoutes(tb testing.TB) []route {
	source, err := os.ReadFile("server.go")
	if err != nil {
		tb.Fatal(err)
	}
	var routes []route
	for _, match := range regexp.MustCompile(`mux\.HandleFunc\("([A-Z]+) (/[^"]*)"`).FindAllStringSubmatch(string(source), -1) {
		if !unfuzzed[match[1]+" "+match[2]] {
			routes = append(routes, route{match[1], strings.ReplaceAll(match[2], "{$}", "")})
		}
	}
	if len(routes) < 100 {
		tb.Fatalf("read only %d routes from server.go", len(routes))
	}
	return routes
}

var pathParameter = regexp.MustCompile(`\{[a-z]+\}`)

func FuzzRoutes(f *testing.F) {
	routes := serverRoutes(f)
	w := newWorld(f)
	ids := []string{
		w.owner.userID, w.bob.userID, w.carol.userID, w.owner.device, w.bob.device,
		w.dm.ID, w.group.ID, w.message.ID, w.text.ID, w.voice.ID, w.file, w.owner.newInvite(), "0",
	}
	people := []*client{nil, w.owner, w.bob, w.carol}
	sendSecret := sendSecretFor(w.dm.ID, 1)
	fuzzClient := &http.Client{Timeout: 10 * time.Second}

	for i := range routes {
		f.Add(uint16(i), uint8(1), uint8(0), "", "", []byte("{}"))
		f.Add(uint16(i), uint8(2), uint8(1), "x", "limit=-1", []byte(`{"id":"","kind":"dm","peer_id":null}`))
	}

	// route picks the route; who is the person (its lowest two bits), whether to leave the
	// device's signature off (4) and whether to seal it as a member of the DM would (8);
	// pick is which known ID goes in the path, or the fuzzer's own param when it's odd.
	f.Fuzz(func(t *testing.T, routeIndex uint16, who uint8, pick uint8, param, query string, body []byte) {
		r := routes[int(routeIndex)%len(routes)]
		n := 0
		path := pathParameter.ReplaceAllStringFunc(r.pattern, func(string) string {
			n++
			if pick&1 == 1 {
				return url.PathEscape(param)
			}
			return ids[(int(pick>>1)+n)%len(ids)]
		})
		target := w.h.url + path
		if query != "" {
			target += "?" + query
		}
		req, err := http.NewRequest(r.method, target, bytes.NewReader(body))
		if err != nil {
			return
		}
		req.Header.Set("Content-Type", "application/json")
		person := people[who&3]
		if person != nil {
			req.Header.Set("Authorization", "Bearer "+person.token)
			if who&4 == 0 {
				w.h.signing.Lock()
				key := w.h.keys[person.token]
				w.h.signedAt = w.h.signedAt.Add(time.Millisecond)
				if now := time.Now(); now.After(w.h.signedAt) {
					w.h.signedAt = now
				}
				at := w.h.signedAt
				w.h.signing.Unlock()
				signedPath := req.URL.EscapedPath()
				if req.URL.RawQuery != "" {
					signedPath += "?" + req.URL.RawQuery
				}
				for name, value := range proofHeaders(key, r.method, signedPath, body, at) {
					req.Header.Set(name, value)
				}
			}
		}
		if who&8 != 0 {
			at := time.Now().UnixMilli() + sealedAt.Add(1)
			tokenSum := sha256.Sum256(nil)
			bodySum := sha256.Sum256(body)
			input := fmt.Appendf(nil, "zuna/sealed/v1|%s|%s|%d|%d|", r.method, req.URL.EscapedPath(), at, 1)
			input = append(append(input, tokenSum[:]...), bodySum[:]...)
			req.Header.Set("X-Zuna-Time", strconv.FormatInt(at, 10))
			req.Header.Set("X-Zuna-Epoch", "1")
			req.Header.Set("X-Zuna-Seal", base64.StdEncoding.EncodeToString(ed25519.Sign(sendSecret, input)))
		}
		resp, err := fuzzClient.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", r.method, req.URL, err)
		}
		answer, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		// Voice answers 503 on a server without LiveKit, as this one is, which is its own refusal.
		if resp.StatusCode >= 500 && resp.StatusCode != http.StatusServiceUnavailable {
			t.Fatalf("%s %s from %d, body %q: %d %s", r.method, req.URL, who, body, resp.StatusCode, answer)
		}
	})
}
