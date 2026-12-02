package store

import (
	"context"
	"database/sql"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// A permission's bit is kept in databases and logs, so none may ever move.
func TestPermissionsKeepTheirBits(t *testing.T) {
	for name, bit := range map[string]Perm{"server.manage": 1, "invites.create": 16, "bots.create": 512, "channel.view": 1024, "voice.screen": 1 << 20, "voice.moderate": 1 << 23} {
		if perm, ok := ParsePerm(name); !ok || perm != bit {
			t.Fatalf("%s is %d", name, perm)
		}
	}
	if PermAll != 1<<24-1 {
		t.Fatalf("every permission is %d", PermAll)
	}
}

func TestANewServerStartsWithItsBuiltInRoles(t *testing.T) {
	db := openTestDB(t)
	roles, err := db.Roles(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, role := range roles {
		ids = append(ids, role.ID)
	}
	if !slices.Equal(ids, []string{RoleOwner, RoleAdmin, RoleMember}) {
		t.Fatalf("a new server's roles: %v", ids)
	}
	if roles[0].Permissions != PermAll || roles[1].Permissions != PermAll || roles[2].Permissions != MemberDefault {
		t.Fatalf("what they may do: %v %v %v", roles[0].Permissions.Names(), roles[1].Permissions.Names(), roles[2].Permissions.Names())
	}
}

// A server from before roles keeps everyone able to do what they could: its admins stay
// admins, Member gets what members could do, as its settings said, an admin-only channel is one
// Member doesn't see, and the rules log starts with all of it at time 0.
func TestAServerFromBeforeRolesKeepsWhatEveryoneCouldDo(t *testing.T) {
	onlySQLite(t)
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "zuna.db")
	old, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	before := slices.IndexFunc(migrations, func(m string) bool { return strings.Contains(m, "CREATE TABLE roles") })
	user := func(id, role string) string {
		return `INSERT INTO users(id, username, username_key, role, kdf_salt, kdf_memory, kdf_iterations, kdf_parallelism, auth_hash, auth_salt,
			recovery_hash, recovery_salt, identity_key, hpke_key, hpke_key_sig, vault_core, created_at, updated_at)
			VALUES('` + id + `', '` + id + `', '` + id + `', '` + role + `', x'01', 1, 1, 1, x'01', x'01', x'01', x'01', x'01', x'01', x'01', x'01', 1, 1)`
	}
	statements := append(slices.Clone(migrations[:before]),
		"PRAGMA user_version = "+strconv.Itoa(before),
		user("o", "owner"), user("a", "admin"), user("m", "member"),
		`INSERT INTO settings(key, value) VALUES('allow_member_invites', 'true'), ('allow_member_bots', 'false'),
			('screen_share', '{"who":"admins","sound":true,"admins_exempt":false,"max_per_channel":0,"max_per_server":0,"max_height":0,"max_fps":0,"max_kbps":0}')`,
		`INSERT INTO groups(id, kind, created_by, created_at) VALUES('hidden', 'channel', 'o', 1), ('slow', 'channel', 'o', 1)`,
		`INSERT INTO channels(id, type, position, details, created_by, created_at, admin_only, slow_mode) VALUES('hidden', 'text', 0, x'01', 'o', 1, 1, 0), ('slow', 'text', 1, x'01', 'o', 1, 0, 30)`,
		`INSERT INTO group_members(group_id, user_id, role, joined_at) VALUES('hidden', 'a', 'admin', 1), ('slow', 'm', 'member', 1), ('slow', 'o', 'admin', 1)`,
	)
	for _, statement := range statements {
		if _, err := old.ExecContext(ctx, statement); err != nil {
			t.Fatalf("%v: %s", err, statement)
		}
	}
	old.Close()

	db, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	roles, err := db.Roles(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if member := roles[len(roles)-1]; member.ID != RoleMember || member.Permissions != MemberDefault&^PermVoiceScreen|PermInvitesCreate {
		t.Fatalf("Member may %v", member.Permissions.Names())
	}
	for _, id := range []string{"o", "a", "m"} {
		if role, _, _, err := db.RoleOf(ctx, id); err != nil || role != map[string]string{"o": RoleOwner, "a": RoleAdmin, "m": RoleMember}[id] {
			t.Fatalf("%s is %q, %v", id, role, err)
		}
	}
	overrides, err := db.ChannelOverrides(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if overrides["hidden"][RoleMember].Refused != PermChannelView || len(overrides["slow"]) != 0 {
		t.Fatalf("what channels say of roles: %+v", overrides)
	}
	for _, id := range []string{"hidden", "slow"} {
		if _, err := db.Channel(ctx, id); err != nil {
			t.Fatal(err)
		}
	}
	if admins, err := collectStrings(ctx, db.sql, `SELECT user_id FROM group_members WHERE role = 'admin'`); err != nil || len(admins) != 0 {
		t.Fatalf("channel admins left: %v %v", admins, err)
	}
	settings, err := db.Settings(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, kept := settings["allow_member_invites"]; kept || !strings.Contains(settings["screen_share"], `"on":true`) || strings.Contains(settings["screen_share"], "who") {
		t.Fatalf("settings: %+v", settings)
	}
	entries, head, err := db.RulesAfter(ctx, 0, 100, func(string) bool { return true })
	if err != nil {
		t.Fatal(err)
	}
	var said []string
	for _, e := range entries {
		if e.At != 0 {
			t.Fatalf("an entry at %d", e.At)
		}
		said = append(said, e.Kind+":"+e.Subject+":"+e.Ref)
	}
	want := []string{"role:member:", "user:a:admin", "user:o:owner", "channel:hidden:member", "slow:slow:"}
	if !slices.Equal(said, want) || head != int64(len(want)) || entries[0].Allowed != MemberDefault&^PermVoiceScreen|PermInvitesCreate ||
		entries[3].Refused != PermChannelView || entries[4].Seconds != 30 {
		t.Fatalf("the rules log starts %v, at %d: %+v", said, head, entries)
	}
}

// The rules log names a channel's entries, and leaves out those of channels someone doesn't see.
func TestTheRulesLogLeavesOutChannelsNotSeen(t *testing.T) {
	db := openTestDB(t)
	ctx := context.Background()
	if err := db.CreateRole(ctx, NewID(), []byte("x"), PermChannelView); err != nil {
		t.Fatal(err)
	}
	head, err := db.RulesHead(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := appendRulesForTest(db, RulesEntry{Kind: RulesSlow, Subject: "seen", Seconds: 5}); err != nil {
		t.Fatal(err)
	}
	if err := appendRulesForTest(db, RulesEntry{Kind: RulesSlow, Subject: "unseen", Seconds: 5}); err != nil {
		t.Fatal(err)
	}
	entries, to, err := db.RulesAfter(ctx, head, 100, func(channel string) bool { return channel == "seen" })
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Subject != "seen" || to != head+2 {
		t.Fatalf("read %+v up to %d", entries, to)
	}
	// A page that fills says where to go on from.
	entries, to, err = db.RulesAfter(ctx, 0, 1, func(string) bool { return true })
	if err != nil || len(entries) != 1 || to != entries[0].Seq {
		t.Fatalf("a page of one: %+v up to %d, %v", entries, to, err)
	}
	unseen, err := db.ChannelRules(ctx, "unseen")
	if err != nil || len(unseen) != 1 {
		t.Fatalf("a channel's part: %+v %v", unseen, err)
	}
}

func appendRulesForTest(db *DB, e RulesEntry) error {
	return db.tx(context.Background(), func(tx handle) error { return appendRules(context.Background(), tx, e) })
}
