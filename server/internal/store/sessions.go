package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// CreateSession starts a session for an account, which has to be there still: a sign-in
// reads the account before it gets here, and it may have been deleted or banned since.
func (d *DB) CreateSession(ctx context.Context, tokenHash []byte, userID string) error {
	return d.tx(ctx, func(tx handle) error {
		if err := standing(ctx, tx, userID); err != nil {
			return err
		}
		now := Now()
		_, err := tx.ExecContext(ctx, `INSERT INTO sessions(token_hash, user_id, created_at, last_used_at) VALUES(?,?,?,?)`,
			tokenHash, userID, now, now)
		return err
	})
}

// standing says whether an account is neither deleted nor banned, with ErrNotFound if not.
func standing(ctx context.Context, tx handle, userID string) error {
	var one int
	err := tx.QueryRowContext(ctx, `SELECT 1 FROM users WHERE id = ? AND banned_at IS NULL AND deleted_at IS NULL`, userID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	return err
}

// presentUser says whether an account can still be added to a conversation or reported:
// ErrNotFound if there's none, and ErrForbidden, unlike standing, if it was banned or deleted.
func presentUser(ctx context.Context, tx handle, userID string) error {
	var gone sql.NullInt64
	err := tx.QueryRowContext(ctx, `SELECT COALESCE(banned_at, deleted_at) FROM users WHERE id = ?`, userID).Scan(&gone)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if gone.Valid {
		return ErrForbidden
	}
	return nil
}

// Session is an authenticated request's identity.
type Session struct {
	UserID   string
	DeviceID string
	Username string
	Role     string
	// Perms is what their role lets them do on the whole server, and Rank its place,
	// read with the session so that no route asks again.
	Perms Perm
	Rank  int
	// Bot says the account is one a program runs, which is held to a bot's rules.
	Bot bool
}

// Manages says whether they're the owner or an admin, who alone manage roles.
func (s *Session) Manages() bool { return Manager(s.Role) }

const (
	// A session without a device is only the moment between signing in and
	// registering one. It appears nowhere the person could notice it, so it
	// doesn't get to last.
	devicelessSessionLife = 10 * time.Minute
	// A session nobody has used for this long is over.
	sessionIdleLife = 365 * 24 * time.Hour
	// When a session was last used is written at most this often.
	lastUsedResolution = time.Hour
)

func (d *DB) SessionByToken(ctx context.Context, tokenHash []byte) (*Session, error) {
	var s Session
	var device sql.NullString
	var createdAt, lastUsedAt int64
	var bot int
	var perms, memberPerms int64
	var position int
	var known bool
	err := d.sql.QueryRowContext(ctx, `SELECT s.user_id, s.device_id, u.username, u.role, s.created_at, s.last_used_at,
		CASE WHEN b.id IS NULL THEN 0 ELSE 1 END, COALESCE(r.permissions, 0), COALESCE(r.position, 0), r.id IS NOT NULL,
		(SELECT permissions FROM roles WHERE id = 'member')
		FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN bots b ON b.id = u.id LEFT JOIN devices d ON d.id = s.device_id
		LEFT JOIN roles r ON r.id = u.role
		WHERE s.token_hash = ? AND u.banned_at IS NULL AND u.deleted_at IS NULL
			AND (s.device_id IS NULL OR (d.id IS NOT NULL AND d.revoked_at IS NULL))`, tokenHash).
		Scan(&s.UserID, &device, &s.Username, &s.Role, &createdAt, &lastUsedAt, &bot, &perms, &position, &known, &memberPerms)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	now := Now()
	if (!device.Valid && now-createdAt > devicelessSessionLife.Milliseconds()) || now-lastUsedAt > sessionIdleLife.Milliseconds() {
		return nil, ErrNotFound
	}
	if now-lastUsedAt > lastUsedResolution.Milliseconds() {
		if _, err := d.sql.ExecContext(ctx, `UPDATE sessions SET last_used_at = ? WHERE token_hash = ?`, now, tokenHash); err != nil {
			return nil, err
		}
	}
	s.DeviceID = device.String
	s.Bot = bot != 0
	// A role deleted a moment ago is Member's, as its people are about to be.
	if !known {
		s.Role, perms, position = RoleMember, memberPerms, 0
	}
	s.Perms, s.Rank = Effective(s.Role, Perm(perms)&PermAll, nil), Rank(s.Role, position)
	// A bot has no role: it may do what Member may, and never moderates or manages.
	if s.Bot {
		s.Role, s.Perms, s.Rank = RoleMember, Perm(memberPerms)&botPerms, 0
	}
	return &s, nil
}

func (d *DB) DeleteSession(ctx context.Context, tokenHash []byte) error {
	_, err := d.sql.ExecContext(ctx, `DELETE FROM sessions WHERE token_hash = ?`, tokenHash)
	return err
}

// DeleteExpiredSessions forgets sessions that no longer work.
func (d *DB) DeleteExpiredSessions(ctx context.Context) error {
	now := Now()
	_, err := d.sql.ExecContext(ctx, `DELETE FROM sessions WHERE (device_id IS NULL AND created_at < ?) OR last_used_at < ?`,
		now-devicelessSessionLife.Milliseconds(), now-sessionIdleLife.Milliseconds())
	return err
}

// SignInAttempts is what's kept of one account's sign-in attempts, as Unix milliseconds.
type SignInAttempts struct {
	Account  string
	Attempts int
	Until    int64
	Seen     int64
}

// RecentSignInAttempts lists the accounts tried since a moment.
func (d *DB) RecentSignInAttempts(ctx context.Context, since int64) ([]SignInAttempts, error) {
	rows, err := d.sql.QueryContext(ctx, `SELECT account, attempts, until_at, seen_at FROM sign_in_attempts WHERE seen_at >= ?`, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []SignInAttempts
	for rows.Next() {
		var a SignInAttempts
		if err := rows.Scan(&a.Account, &a.Attempts, &a.Until, &a.Seen); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func (d *DB) SaveSignInAttempts(ctx context.Context, a SignInAttempts) error {
	_, err := d.sql.ExecContext(ctx, `INSERT INTO sign_in_attempts(account, attempts, until_at, seen_at) VALUES(?,?,?,?)
		ON CONFLICT(account) DO UPDATE SET attempts = excluded.attempts, until_at = excluded.until_at, seen_at = excluded.seen_at`,
		a.Account, a.Attempts, a.Until, a.Seen)
	return err
}

// DeleteSignInAttemptsBefore forgets accounts nobody has tried since a moment.
func (d *DB) DeleteSignInAttemptsBefore(ctx context.Context, before int64) error {
	_, err := d.sql.ExecContext(ctx, `DELETE FROM sign_in_attempts WHERE seen_at < ?`, before)
	return err
}

// --- Devices ---
