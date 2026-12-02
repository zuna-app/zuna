package api_test

import (
	"net/http"
	"slices"

	"zuna/server/internal/store"
)

// roles lists the server's roles as anyone is told them.
func (c *client) roles() []map[string]any {
	c.h.t.Helper()
	var out struct {
		Roles []map[string]any `json:"roles"`
	}
	c.h.mustDo("GET", "/api/roles", c.token, nil, &out)
	return out.Roles
}

// permissionsOf is what a role may do, by name.
func (c *client) permissionsOf(role string) []string {
	c.h.t.Helper()
	for _, r := range c.roles() {
		if r["id"] == role {
			names := []string{}
			for _, name := range r["permissions"].([]any) {
				names = append(names, name.(string))
			}
			return names
		}
	}
	c.h.t.Fatalf("there's no role %q", role)
	return nil
}

// setPermissions gives a role what it may do, as its admins do.
func (c *client) setPermissions(role string, names []string) {
	c.h.t.Helper()
	c.h.mustDo("PATCH", "/api/roles/"+role, c.token, map[string]any{"permissions": names}, nil)
}

// grantMember lets Member do more.
func (c *client) grantMember(names ...string) {
	c.h.t.Helper()
	held := c.permissionsOf("member")
	for _, name := range names {
		if !slices.Contains(held, name) {
			held = append(held, name)
		}
	}
	c.setPermissions("member", held)
}

// refuseMember lets Member do less.
func (c *client) refuseMember(names ...string) {
	c.h.t.Helper()
	held := slices.DeleteFunc(c.permissionsOf("member"), func(name string) bool { return slices.Contains(names, name) })
	c.setPermissions("member", held)
}

// newRole makes a role of the server's own, with what it may do, and says its ID.
func (c *client) newRole(names ...string) string {
	c.h.t.Helper()
	id := store.NewID()
	if names == nil {
		names = []string{}
	}
	c.h.mustDo("POST", "/api/roles", c.token, map[string]any{"id": id, "details": []byte("sealed role"), "permissions": names}, nil)
	return id
}

// giveRole gives someone a role, and fails the test if that's refused.
func (c *client) giveRole(userID, role string) {
	c.h.t.Helper()
	if status, body := c.h.do("PUT", "/api/admin/users/"+userID+"/role", c.token, map[string]any{"role": role}, nil); status != http.StatusOK {
		c.h.t.Fatalf("giving a role gave %d %v", status, body)
	}
}
