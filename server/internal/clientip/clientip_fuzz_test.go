package clientip

import (
	"net"
	"net/http"
	"net/netip"
	"strings"
	"testing"
)

// Whatever a caller sends as its address and its proxies' headers: a caller nobody
// trusts is taken for its connection's address, whatever it claims, and anyone else for
// its connection, an address its proxies added, or the one Cloudflare names.
func FuzzResolve(f *testing.F) {
	f.Add("127.0.0.1:1", "1.1.1.1, 2.2.2.2, 9.9.9.9", "", "", uint8(1), uint8(64))
	f.Add("10.1.2.3:443", "::ffff:10.0.0.1,8.8.8.8", "10.0.0.2", "4.4.4.4", uint8(3), uint8(48))
	f.Add("[2606:4700::1]:443", "", "", "2001:db8::1", uint8(2), uint8(200))
	f.Add("[fe80::1%eth0]:1", "fe80::2%x", "", "", uint8(1), uint8(0))
	f.Add("not an address", "1.1.1.1", "", "", uint8(0), uint8(64))
	resolvers := []func() (*Resolver, error){
		func() (*Resolver, error) { return New(false, nil, false) },
		func() (*Resolver, error) { return New(true, nil, false) },
		func() (*Resolver, error) { return New(true, nil, true) },
		func() (*Resolver, error) { return New(true, []string{"10.0.0.0/8", "2001:db8::/32", "::ffff:192.0.2.1"}, true) },
	}
	f.Fuzz(func(t *testing.T, remote, forwarded, forwardedAgain, connecting string, mode, bits uint8) {
		r, err := resolvers[int(mode)%len(resolvers)]()
		if err != nil {
			t.Fatal(err)
		}
		req := &http.Request{RemoteAddr: remote, Header: http.Header{}}
		claimed := map[string]bool{}
		for _, value := range []string{forwarded, forwardedAgain} {
			if value == "" {
				continue
			}
			req.Header.Add("X-Forwarded-For", value)
			for _, part := range strings.Split(value, ",") {
				if hop, err := netip.ParseAddr(strings.TrimSpace(part)); err == nil {
					claimed[hop.Unmap().String()] = true
				}
			}
		}
		if connecting != "" {
			req.Header.Set("CF-Connecting-IP", connecting)
		}
		got := r.Address(req)
		r.KeyWithin(req, int(bits))

		host, _, err := net.SplitHostPort(remote)
		if err != nil {
			host = remote
		}
		peer, err := netip.ParseAddr(host)
		if err != nil {
			if got != host {
				t.Fatalf("%q, which isn't an address, was taken as %s", remote, got)
			}
			return
		}
		peer = peer.Unmap()
		fromCloudflare := r.cloudflare && isCloudflare(peer)
		if !r.isTrusted(peer) && !fromCloudflare && got != peer.String() {
			t.Fatalf("%s, trusted by nobody, was taken for %s", remote, got)
		}
		if got == peer.String() || claimed[got] {
			return
		}
		if named, err := netip.ParseAddr(strings.TrimSpace(connecting)); err == nil && r.cloudflare && named.Unmap().String() == got {
			return
		}
		t.Fatalf("%s was taken for %s, which nothing named", remote, got)
	})
}
