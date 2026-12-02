package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
)

// Perm is a set of permissions, one bit each, as roles hold them and channels change them
// for a role (docs/PERMISSIONS_PLAN.md). The apps see them by name.
type Perm uint64

const (
	PermServerManage Perm = 1 << iota
	PermChannelsManage
	PermSoundsManage
	PermEmotesManage
	PermInvitesCreate
	PermInvitesManage
	PermMembersBan
	PermReportsView
	PermGroupsCreate
	PermBotsCreate
	// What a channel can change for a role, from here on.
	PermChannelView
	PermMessagesSend
	PermMessagesFiles
	PermMessagesReact
	PermMessagesPin
	PermMessagesModerate
	PermSlowExempt
	PermVoiceJoin
	PermVoiceSpeak
	PermVoiceCamera
	PermVoiceScreen
	PermVoiceSounds
	PermVoiceWatch
	PermVoiceModerate
	permEnd
)

// PermAll is every permission there is, which the owner and Admin hold.
const PermAll = permEnd - 1

// ChannelPerms are the permissions a channel can allow or refuse a role there.
const ChannelPerms = PermAll &^ (PermChannelView - 1)

// botPerms is the most a bot may ever hold, whatever Member does: it never moderates,
// manages, invites, makes groups or bots, or takes part in voice.
const botPerms = PermChannelView | PermMessagesSend | PermMessagesFiles | PermMessagesReact | PermMessagesPin

// BotChannelPerms is what a bot may always do in a channel it was given, whatever the
// channel says of Member.
const BotChannelPerms = PermChannelView | PermMessagesSend | PermMessagesFiles

// MemberDefault is what Member holds on a new server: everything but managing and
// moderating, inviting, making bots and sharing a screen.
const MemberDefault = PermChannelView | PermMessagesSend | PermMessagesFiles | PermMessagesReact | PermMessagesPin |
	PermGroupsCreate | PermVoiceJoin | PermVoiceSpeak | PermVoiceCamera | PermVoiceScreen | PermVoiceSounds | PermVoiceWatch

var permNames = [...]string{
	"server.manage", "channels.manage", "sounds.manage", "emotes.manage", "invites.create", "invites.manage",
	"members.ban", "reports.view", "groups.create", "bots.create",
	"channel.view", "messages.send", "messages.files", "messages.react", "messages.pin", "messages.moderate",
	"slow.exempt", "voice.join", "voice.speak", "voice.camera", "voice.screen", "voice.sounds", "voice.watch",
	"voice.moderate",
}

// Names lists a set's permissions by name, in their order.
func (p Perm) Names() []string {
	names := []string{}
	for i, name := range permNames {
		if p&(1<<i) != 0 {
			names = append(names, name)
		}
	}
	return names
}

// ParsePerm is a permission by its name.
func ParsePerm(name string) (Perm, bool) {
	if i := slices.Index(permNames[:], name); i >= 0 {
		return 1 << i, true
	}
	return 0, false
}

func (p Perm) MarshalJSON() ([]byte, error) { return json.Marshal(p.Names()) }

// UnmarshalJSON reads a list of names, and refuses one that isn't a permission.
func (p *Perm) UnmarshalJSON(data []byte) error {
	var names []string
	if err := json.Unmarshal(data, &names); err != nil {
		return err
	}
	*p = 0
	for _, name := range names {
		perm, ok := ParsePerm(name)
		if !ok {
			return fmt.Errorf("no permission is called %q", name)
		}
		*p |= perm
	}
	return nil
}

// The built-in roles' IDs. Every other role's is one an app made up, as for a channel.
const (
	RoleOwner  = "owner"
	RoleAdmin  = "admin"
	RoleMember = "member"
)

// MaxRoles is how many roles of its own making a server may have.
const MaxRoles = 50

// Manager says whether a role is the owner's or Admin, who manage roles, channels'
// permissions and listed bots, and nobody else ever does.
func Manager(role string) bool { return role == RoleOwner || role == RoleAdmin }

// Rank is a role's place, higher above lower: the owner, Admin, the server's own roles
// in the order its admins put them, then Member. Someone acts on another person only
// from a role above theirs.
func Rank(role string, position int) int {
	switch role {
	case RoleOwner:
		return MaxRoles + 3
	case RoleAdmin:
		return MaxRoles + 2
	case RoleMember:
		return 0
	}
	return MaxRoles + 1 - min(max(position, 0), MaxRoles)
}

// Role is one of a server's roles. The server can't read what it's called or its colour,
// which are sealed with the community key in Details, and a built-in role has none.
type Role struct {
	ID          string `json:"id"`
	Details     []byte `json:"details,omitempty"`
	Permissions Perm   `json:"permissions"`
	position    int
}

// Roles lists a server's roles in their order: the owner, Admin, its own, then Member.
func (d *DB) Roles(ctx context.Context) ([]*Role, error) {
	return rolesIn(ctx, d.sql)
}

func rolesIn(ctx context.Context, q handle) ([]*Role, error) {
	rows, err := q.QueryContext(ctx, `SELECT id, details, permissions, position FROM roles`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	roles := []*Role{}
	for rows.Next() {
		var role Role
		var perms int64
		if err := rows.Scan(&role.ID, &role.Details, &perms, &role.position); err != nil {
			return nil, err
		}
		role.Permissions = Perm(perms) & PermAll
		if Manager(role.ID) {
			role.Permissions = PermAll
		}
		roles = append(roles, &role)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	slices.SortStableFunc(roles, func(a, b *Role) int { return Rank(b.ID, b.position) - Rank(a.ID, a.position) })
	return roles, nil
}

// RoleOf is someone's role, its place, and whether their account was deleted, for checks
// that need no more of them.
func (d *DB) RoleOf(ctx context.Context, userID string) (role string, rank int, deleted bool, err error) {
	var position int
	var deletedAt *int64
	err = d.sql.QueryRowContext(ctx, `SELECT u.role, COALESCE(r.position, 0), u.deleted_at FROM users u LEFT JOIN roles r ON r.id = u.role WHERE u.id = ?`, userID).
		Scan(&role, &position, &deletedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return "", 0, false, ErrNotFound
	}
	return role, Rank(role, position), deletedAt != nil, err
}

// RoleRank is a role's place, or ErrNotFound if there's no such role.
func (d *DB) RoleRank(ctx context.Context, id string) (int, error) {
	var position int
	err := d.sql.QueryRowContext(ctx, `SELECT position FROM roles WHERE id = ?`, id).Scan(&position)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrNotFound
	}
	return Rank(id, position), err
}

// CreateRole makes a role of the server's own, at the bottom of its own, just above Member.
func (d *DB) CreateRole(ctx context.Context, id string, details []byte, perms Perm) error {
	return d.tx(ctx, func(tx handle) error {
		var count, last int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*), COALESCE(MAX(position), -1) FROM roles WHERE id NOT IN (?, ?, ?)`, RoleOwner, RoleAdmin, RoleMember).Scan(&count, &last); err != nil {
			return err
		}
		if count >= MaxRoles {
			return ErrLimit
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO roles(id, details, position, permissions, created_at) VALUES(?, ?, ?, ?, ?)`,
			id, details, last+1, int64(perms&PermAll), Now()); err != nil {
			if isUniqueViolation(err) {
				return ErrConflict
			}
			return err
		}
		return appendRules(ctx, tx, RulesEntry{Kind: RulesRole, Subject: id, Allowed: perms & PermAll})
	})
}

// UpdateRole changes a role's sealed details, if given, and its permissions, if given. The
// owner's and Admin can't be changed, and Member has no details.
func (d *DB) UpdateRole(ctx context.Context, id string, details []byte, perms *Perm) error {
	if Manager(id) || (id == RoleMember && details != nil) {
		return ErrForbidden
	}
	return d.tx(ctx, func(tx handle) error {
		var before int64
		err := tx.QueryRowContext(ctx, `SELECT permissions FROM roles WHERE id = ?`, id).Scan(&before)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if details != nil {
			if _, err := tx.ExecContext(ctx, `UPDATE roles SET details = ? WHERE id = ?`, details, id); err != nil {
				return err
			}
		}
		if perms == nil || Perm(before) == *perms&PermAll {
			return nil
		}
		if _, err := tx.ExecContext(ctx, `UPDATE roles SET permissions = ? WHERE id = ?`, int64(*perms&PermAll), id); err != nil {
			return err
		}
		if err := appendRules(ctx, tx, RulesEntry{Kind: RulesRole, Subject: id, Allowed: *perms & PermAll}); err != nil {
			return err
		}
		return dropBotsFromHidden(ctx, tx)
	})
}

// OrderRoles puts the server's own roles in the order given, the first highest. Those left
// out, such as one made a moment ago, stay under them.
func (d *DB) OrderRoles(ctx context.Context, ids []string) error {
	return d.tx(ctx, func(tx handle) error {
		if _, err := tx.ExecContext(ctx, `UPDATE roles SET position = position + ? WHERE id NOT IN (?, ?, ?)`, len(ids), RoleOwner, RoleAdmin, RoleMember); err != nil {
			return err
		}
		for position, id := range ids {
			if Manager(id) || id == RoleMember {
				return ErrForbidden
			}
			if _, err := tx.ExecContext(ctx, `UPDATE roles SET position = ? WHERE id = ?`, position, id); err != nil {
				return err
			}
		}
		// Numbered again from the top, so that places stay small.
		ordered, err := rolesIn(ctx, tx)
		if err != nil {
			return err
		}
		position := 0
		for _, role := range ordered {
			if Manager(role.ID) || role.ID == RoleMember {
				continue
			}
			if _, err := tx.ExecContext(ctx, `UPDATE roles SET position = ? WHERE id = ?`, position, role.ID); err != nil {
				return err
			}
			position++
		}
		return nil
	})
}

// DeleteRole deletes one of the server's own roles. Its people become members, and what
// channels said of it goes with it. It says who held it.
func (d *DB) DeleteRole(ctx context.Context, id string) ([]string, error) {
	if Manager(id) || id == RoleMember {
		return nil, ErrForbidden
	}
	var held []string
	err := d.tx(ctx, func(tx handle) error {
		res, err := tx.ExecContext(ctx, `DELETE FROM roles WHERE id = ?`, id)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return ErrNotFound
		}
		if held, err = collectStrings(ctx, tx, `SELECT id FROM users WHERE role = ? ORDER BY id`, id); err != nil {
			return err
		}
		now := Now()
		if _, err := tx.ExecContext(ctx, `UPDATE users SET role = ?, updated_at = ? WHERE role = ?`, RoleMember, now, id); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM channel_roles WHERE role_id = ?`, id); err != nil {
			return err
		}
		if err := appendRules(ctx, tx, RulesEntry{Kind: RulesRoleGone, Subject: id}); err != nil {
			return err
		}
		for _, user := range held {
			if err := appendRules(ctx, tx, RulesEntry{Kind: RulesUser, Subject: user, Ref: RoleMember}); err != nil {
				return err
			}
		}
		return nil
	})
	return held, err
}

// SetRole gives someone a role, which has to be one: never the owner's, which is one person's.
func (d *DB) SetRole(ctx context.Context, userID, role string) error {
	if role == RoleOwner {
		return ErrForbidden
	}
	return d.tx(ctx, func(tx handle) error {
		var one int
		err := tx.QueryRowContext(ctx, `SELECT 1 FROM roles WHERE id = ?`, role).Scan(&one)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		var current string
		err = tx.QueryRowContext(ctx, `SELECT role FROM users WHERE id = ?`, userID).Scan(&current)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil || current == role {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE users SET role = ?, updated_at = ? WHERE id = ?`, role, Now(), userID); err != nil {
			return err
		}
		return appendRules(ctx, tx, RulesEntry{Kind: RulesUser, Subject: userID, Ref: role})
	})
}

// Override is what a channel says of a role there: what it allows and refuses beyond the
// role's own permissions. What it says nothing of is as the role has it.
type Override struct {
	Allowed Perm `json:"allowed"`
	Refused Perm `json:"refused"`
}

// Valid says whether an override only touches what a channel may change, and never
// allows and refuses the same.
func (o Override) Valid() bool {
	return o.Allowed&^ChannelPerms == 0 && o.Refused&^ChannelPerms == 0 && o.Allowed&o.Refused == 0
}

// Effective is what a role may do where a channel says this of it, if anything.
func Effective(role string, perms Perm, override *Override) Perm {
	if Manager(role) {
		return PermAll
	}
	if override != nil {
		perms = perms&^override.Refused | override.Allowed
	}
	return perms
}

// ChannelOverrides is what each channel says of each role, by channel and role.
func (d *DB) ChannelOverrides(ctx context.Context) (map[string]map[string]Override, error) {
	return overridesIn(ctx, d.sql, "")
}

func overridesIn(ctx context.Context, q handle, channelID string) (map[string]map[string]Override, error) {
	query := `SELECT channel_id, role_id, allowed, refused FROM channel_roles`
	args := []any{}
	if channelID != "" {
		query += ` WHERE channel_id = ?`
		args = append(args, channelID)
	}
	rows, err := q.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	overrides := map[string]map[string]Override{}
	for rows.Next() {
		var channel, role string
		var allowed, refused int64
		if err := rows.Scan(&channel, &role, &allowed, &refused); err != nil {
			return nil, err
		}
		if overrides[channel] == nil {
			overrides[channel] = map[string]Override{}
		}
		overrides[channel][role] = Override{Allowed: Perm(allowed) & ChannelPerms, Refused: Perm(refused) & ChannelPerms}
	}
	return overrides, rows.Err()
}

// ChannelOverride is what a channel says of one role, if anything.
func (d *DB) ChannelOverride(ctx context.Context, channelID, role string) (*Override, error) {
	var allowed, refused int64
	err := d.sql.QueryRowContext(ctx, `SELECT allowed, refused FROM channel_roles WHERE channel_id = ? AND role_id = ?`, channelID, role).Scan(&allowed, &refused)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &Override{Allowed: Perm(allowed) & ChannelPerms, Refused: Perm(refused) & ChannelPerms}, nil
}

// SetChannelPermissions replaces what a channel says of roles. A role left out is as its
// own permissions have it there, and the owner's and Admin are never changed.
func (d *DB) SetChannelPermissions(ctx context.Context, channelID string, overrides map[string]Override) error {
	return d.tx(ctx, func(tx handle) error {
		var one int
		err := tx.QueryRowContext(ctx, `SELECT 1 FROM channels WHERE id = ?`, channelID).Scan(&one)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		return setOverrides(ctx, tx, channelID, overrides)
	})
}

func setOverrides(ctx context.Context, tx handle, channelID string, overrides map[string]Override) error {
	for role, override := range overrides {
		if Manager(role) || !override.Valid() {
			return ErrForbidden
		}
		var one int
		err := tx.QueryRowContext(ctx, `SELECT 1 FROM roles WHERE id = ?`, role).Scan(&one)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
	}
	before, err := overridesIn(ctx, tx, channelID)
	if err != nil {
		return err
	}
	held := before[channelID]
	roles := map[string]bool{}
	for role := range held {
		roles[role] = true
	}
	for role := range overrides {
		roles[role] = true
	}
	ordered := make([]string, 0, len(roles))
	for role := range roles {
		ordered = append(ordered, role)
	}
	slices.Sort(ordered)
	for _, role := range ordered {
		was, wanted := held[role], overrides[role]
		if was == wanted {
			continue
		}
		if wanted == (Override{}) {
			if _, err := tx.ExecContext(ctx, `DELETE FROM channel_roles WHERE channel_id = ? AND role_id = ?`, channelID, role); err != nil {
				return err
			}
		} else if _, err := tx.ExecContext(ctx, `INSERT INTO channel_roles(channel_id, role_id, allowed, refused) VALUES(?, ?, ?, ?)
			ON CONFLICT(channel_id, role_id) DO UPDATE SET allowed = excluded.allowed, refused = excluded.refused`,
			channelID, role, int64(wanted.Allowed), int64(wanted.Refused)); err != nil {
			return err
		}
		if err := appendRules(ctx, tx, RulesEntry{Kind: RulesChannel, Subject: channelID, Ref: role, Allowed: wanted.Allowed, Refused: wanted.Refused}); err != nil {
			return err
		}
	}
	return dropBotsFromHidden(ctx, tx)
}

// Visibility is what decides who sees which channel: each role's permissions, what each
// channel says of them, and the channels each bot was given.
type Visibility struct {
	roles     map[string]Perm
	overrides map[string]map[string]Override
	bots      map[string]map[string]bool
}

// Visibility reads what decides who sees which channel, as it is now.
func (d *DB) Visibility(ctx context.Context) (*Visibility, error) {
	return visibilityIn(ctx, d.sql)
}

func visibilityIn(ctx context.Context, q handle) (*Visibility, error) {
	roles, err := rolesIn(ctx, q)
	if err != nil {
		return nil, err
	}
	v := &Visibility{roles: map[string]Perm{}, bots: map[string]map[string]bool{}}
	for _, role := range roles {
		v.roles[role.ID] = role.Permissions
	}
	if v.overrides, err = overridesIn(ctx, q, ""); err != nil {
		return nil, err
	}
	rows, err := q.QueryContext(ctx, `SELECT bot_id, channel_id FROM bot_channels`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var bot, channel string
		if err := rows.Scan(&bot, &channel); err != nil {
			return nil, err
		}
		if v.bots[bot] == nil {
			v.bots[bot] = map[string]bool{}
		}
		v.bots[bot][channel] = true
	}
	return v, rows.Err()
}

// Perms is what someone with a role may do in a channel, or on the server with none. A
// role that isn't there any more is Member's.
func (v *Visibility) Perms(role, channelID string) Perm {
	perms, ok := v.roles[role]
	if !ok {
		role, perms = RoleMember, v.roles[RoleMember]
	}
	if channelID == "" {
		return Effective(role, perms, nil)
	}
	var override *Override
	if o, ok := v.overrides[channelID][role]; ok {
		override = &o
	}
	return Effective(role, perms, override)
}

// Overrides is what a channel says of each role, by role.
func (v *Visibility) Overrides(channelID string) map[string]Override {
	overrides := map[string]Override{}
	for role, override := range v.overrides[channelID] {
		overrides[role] = override
	}
	return overrides
}

// Sees says whether someone sees a channel: by their role, or for a bot whether it was given it.
func (v *Visibility) Sees(role string, bot bool, userID, channelID string) bool {
	if bot {
		return v.bots[userID][channelID]
	}
	return v.Perms(role, channelID)&PermChannelView != 0
}

// Restricted says whether some role doesn't see a channel, so that who's in its voice
// channel is told only to those in it.
func (v *Visibility) Restricted(channelID string) bool {
	for role := range v.roles {
		if v.Perms(role, channelID)&PermChannelView == 0 {
			return true
		}
	}
	return false
}

// dropBotsFromHidden takes every channel Member doesn't see from the bots given it, as a bot
// is given only channels Member sees.
func dropBotsFromHidden(ctx context.Context, tx handle) error {
	v, err := visibilityIn(ctx, tx)
	if err != nil {
		return err
	}
	bots := make([]string, 0, len(v.bots))
	for bot := range v.bots {
		bots = append(bots, bot)
	}
	slices.Sort(bots)
	for _, bot := range bots {
		for channel := range v.bots[bot] {
			if v.Perms(RoleMember, channel)&PermChannelView != 0 {
				continue
			}
			if _, err := tx.ExecContext(ctx, `DELETE FROM bot_channels WHERE bot_id = ? AND channel_id = ?`, bot, channel); err != nil {
				return err
			}
			if err := appendRules(ctx, tx, RulesEntry{Kind: RulesBot, Subject: channel, Ref: bot}); err != nil {
				return err
			}
		}
	}
	return nil
}

// ChannelPlace is someone on a channel's roster, with what decides whether they see it.
type ChannelPlace struct {
	ChannelID string
	UserID    string
	Role      string
	Bot       bool
}

// ChannelPlaces lists everyone on every channel's roster.
func (d *DB) ChannelPlaces(ctx context.Context) ([]ChannelPlace, error) {
	rows, err := d.sql.QueryContext(ctx, `SELECT m.group_id, m.user_id, u.role, CASE WHEN b.id IS NULL THEN 0 ELSE 1 END
		FROM group_members m JOIN channels c ON c.id = m.group_id JOIN users u ON u.id = m.user_id LEFT JOIN bots b ON b.id = u.id
		ORDER BY m.group_id, m.user_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	places := []ChannelPlace{}
	for rows.Next() {
		var place ChannelPlace
		var bot int
		if err := rows.Scan(&place.ChannelID, &place.UserID, &place.Role, &bot); err != nil {
			return nil, err
		}
		place.Bot = bot != 0
		places = append(places, place)
	}
	return places, rows.Err()
}

// --- The rules log ---

// The kinds of what the rules log keeps, each the whole of what it says of its subject.
const (
	// A role's permissions, in Allowed.
	RulesRole = "role"
	// A role deleted.
	RulesRoleGone = "role_gone"
	// Someone's role, in Ref.
	RulesUser = "user"
	// What a channel says of a role, in Ref: Allowed and Refused.
	RulesChannel = "channel"
	// Whether a bot, in Ref, was given a channel: given when Allowed has PermChannelView.
	RulesBot = "bot"
	// A channel's slow mode, in Seconds.
	RulesSlow = "slow"
)

// RulesEntry is one change to who may do what, at the server's time (docs/PERMISSIONS_PLAN.md,
// "The rules, as they were"). A channel's entries name it as their subject.
type RulesEntry struct {
	Seq     int64
	At      int64
	Kind    string
	Subject string
	Ref     string
	Allowed Perm
	Refused Perm
	Seconds int
}

// Channel is the channel an entry is about, if it's about one.
func (e RulesEntry) Channel() string {
	switch e.Kind {
	case RulesChannel, RulesBot, RulesSlow:
		return e.Subject
	}
	return ""
}

// MarshalJSON writes each kind of entry with names of its own.
func (e RulesEntry) MarshalJSON() ([]byte, error) {
	out := map[string]any{"seq": e.Seq, "at": e.At, "kind": e.Kind}
	switch e.Kind {
	case RulesRole:
		out["role"], out["permissions"] = e.Subject, e.Allowed
	case RulesRoleGone:
		out["role"] = e.Subject
	case RulesUser:
		out["user"], out["role"] = e.Subject, e.Ref
	case RulesChannel:
		out["channel"], out["role"], out["allowed"], out["refused"] = e.Subject, e.Ref, e.Allowed, e.Refused
	case RulesBot:
		out["channel"], out["bot"], out["given"] = e.Subject, e.Ref, e.Allowed&PermChannelView != 0
	case RulesSlow:
		out["channel"], out["seconds"] = e.Subject, e.Seconds
	}
	return json.Marshal(out)
}

// appendRules adds an entry to the rules log, after every one before it, at the server's time.
func appendRules(ctx context.Context, tx handle, e RulesEntry) error {
	var last int64
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(seq), 0) FROM rules_log`).Scan(&last); err != nil {
		return err
	}
	value := int64(e.Allowed)
	if e.Kind == RulesSlow {
		value = int64(e.Seconds)
	}
	var channel *string
	if c := e.Channel(); c != "" {
		channel = &c
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO rules_log(seq, at, kind, subject, channel_id, ref, allowed, refused) VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
		last+1, Now(), e.Kind, e.Subject, channel, e.Ref, value, int64(e.Refused)); err != nil {
		return err
	}
	if tx.ruled != nil {
		*tx.ruled = true
	}
	return nil
}

const rulesColumns = `seq, at, kind, subject, ref, allowed, refused`

func scanRules(rows *sql.Rows) ([]RulesEntry, error) {
	defer rows.Close()
	entries := []RulesEntry{}
	for rows.Next() {
		var e RulesEntry
		var allowed, refused int64
		if err := rows.Scan(&e.Seq, &e.At, &e.Kind, &e.Subject, &e.Ref, &allowed, &refused); err != nil {
			return nil, err
		}
		if e.Kind == RulesSlow {
			e.Seconds = int(allowed)
		} else {
			e.Allowed, e.Refused = Perm(allowed)&PermAll, Perm(refused)&PermAll
		}
		entries = append(entries, e)
	}
	return entries, rows.Err()
}

// RulesHead is how far the rules log has come.
func (d *DB) RulesHead(ctx context.Context) (int64, error) {
	var head int64
	err := d.sql.QueryRowContext(ctx, `SELECT COALESCE(MAX(seq), 0) FROM rules_log`).Scan(&head)
	return head, err
}

// RulesAfter is up to limit entries of the rules log after a place, but those about a
// channel that sees says isn't seen, and how far the log had come when it was read.
func (d *DB) RulesAfter(ctx context.Context, after int64, limit int, sees func(channelID string) bool) ([]RulesEntry, int64, error) {
	var entries []RulesEntry
	var head int64
	err := d.tx(ctx, func(tx handle) error {
		// A list even when none of it is for the reader, who still goes on from the head.
		entries = []RulesEntry{}
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(seq), 0) FROM rules_log`).Scan(&head); err != nil {
			return err
		}
		// Read in pages, as some may be left out, until the limit's filled or the log ends.
		from := after
		for len(entries) < limit && from < head {
			rows, err := tx.QueryContext(ctx, `SELECT `+rulesColumns+` FROM rules_log WHERE seq > ? AND seq <= ? ORDER BY seq LIMIT ?`, from, head, limit)
			if err != nil {
				return err
			}
			page, err := scanRules(rows)
			if err != nil {
				return err
			}
			if len(page) == 0 {
				break
			}
			for _, e := range page {
				from = e.Seq
				if channel := e.Channel(); channel == "" || sees(channel) {
					entries = append(entries, e)
					if len(entries) == limit {
						break
					}
				}
			}
		}
		// Where the reader is to go on from: the head when all of it was read.
		if len(entries) == limit {
			head = from
		}
		return nil
	})
	return entries, head, err
}

// ChannelRules is all a channel's part of the rules log, for someone who's come to see it.
func (d *DB) ChannelRules(ctx context.Context, channelID string) ([]RulesEntry, error) {
	rows, err := d.sql.QueryContext(ctx, `SELECT `+rulesColumns+` FROM rules_log WHERE channel_id = ? ORDER BY seq`, channelID)
	if err != nil {
		return nil, err
	}
	return scanRules(rows)
}
