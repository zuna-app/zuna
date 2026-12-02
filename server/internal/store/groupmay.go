package store

import (
	"context"
	"database/sql"
	"errors"
)

// GroupMay is what a group's members who aren't admins may do, as its roster says: the server
// can't read the roster, so it keeps a copy from its admins' commits, and holds members to it
// for what goes by a named route (docs/PERMISSIONS_PLAN.md, "Groups: what members may do").
type GroupMay int64

const (
	// GroupMaySend is writing, reacting and sending files, which the apps hold members to.
	GroupMaySend GroupMay = 1 << iota
	// GroupMayPin is pinning and unpinning, which the apps hold members to.
	GroupMayPin
	// GroupMayAdd is adding people, which the server holds members to in their commits.
	GroupMayAdd
	// GroupMayDetails is changing the group's name, description and picture.
	GroupMayDetails
)

var groupMayNames = map[string]GroupMay{"send": GroupMaySend, "pin": GroupMayPin, "add": GroupMayAdd, "details": GroupMayDetails}

// ParseGroupMay is what a roster's list says members may, or false if it isn't one.
func ParseGroupMay(names []string) (GroupMay, bool) {
	var may GroupMay
	for _, name := range names {
		bit, ok := groupMayNames[name]
		if !ok || may&bit != 0 {
			return 0, false
		}
		may |= bit
	}
	return may, true
}

// GroupMemberMay is what a group's members may, as the server's copy of its roster says.
func (d *DB) GroupMemberMay(ctx context.Context, groupID string) (GroupMay, error) {
	var may GroupMay
	err := d.sql.QueryRowContext(ctx, `SELECT member_may FROM groups WHERE id = ?`, groupID).Scan(&may)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrNotFound
	}
	return may, err
}
