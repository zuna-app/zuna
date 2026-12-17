package store

import (
	"context"
	"strconv"
)

// DeleteMessagesOlderThan applies the server's retention policy. It returns
// the files no message uses any more, including on an error, for the batches
// that were deleted before it.
func (d *DB) DeleteMessagesOlderThan(ctx context.Context, cutoff int64) ([]string, error) {
	files, _, err := d.deleteMessagesWhere(ctx, retentionBatch(), cutoff)
	return files, err
}

// MessageRef names one message.
type MessageRef struct {
	GroupID string
	ID      string
}

// DeleteExpiredMessages removes the disappearing messages that are due by now,
// pinned or not. It returns the files no message uses any more, as
// DeleteMessagesOlderThan does, and the messages it removed, whose
// notifications phones take back.
func (d *DB) DeleteExpiredMessages(ctx context.Context, now int64) ([]string, []MessageRef, error) {
	return d.deleteMessagesWhere(ctx, expiryBatch(), now)
}

// deleteBatch is how many messages one transaction deletes. The first delete
// after retention is turned on can reach most of a server's messages, and one
// transaction for all of them would hold SQLite's write lock past every other
// writer's busy timeout, or be a serializable transaction in PostgreSQL bound
// to collide.
var deleteBatch = 1000

// retentionBatch and expiryBatch pick a batch of messages to delete. Each goes in
// the order of the indexed column it picks by: in any other, such as the primary
// key's, SQLite would read every message to fill a batch, with the write lock
// held, whenever fewer than a batch are due, as they are nearly every time.
func retentionBatch() string {
	return `SELECT group_id, id FROM messages WHERE created_at < ? AND pinned_at IS NULL ORDER BY created_at LIMIT ` + strconv.Itoa(deleteBatch)
}

func expiryBatch() string {
	return `SELECT group_id, id FROM messages WHERE expires_at IS NOT NULL AND expires_at <= ? ORDER BY expires_at LIMIT ` + strconv.Itoa(deleteBatch)
}

// deleteMessagesWhere deletes the messages a batch query on one argument picks,
// a batch at a time, and returns the files no message uses any more and the
// messages it deleted.
func (d *DB) deleteMessagesWhere(ctx context.Context, batch string, arg int64) ([]string, []MessageRef, error) {
	var removed []string
	var gone []MessageRef
	for {
		var fileIDs []string
		var deleted []MessageRef
		err := d.tx(ctx, func(tx handle) error {
			deleted = nil
			used, err := collectStrings(ctx, tx, `SELECT DISTINCT file_id FROM file_refs WHERE (group_id, message_id) IN (`+batch+`)`, arg)
			if err != nil {
				return err
			}
			rows, err := tx.QueryContext(ctx, `DELETE FROM messages WHERE (group_id, id) IN (`+batch+`) RETURNING group_id, id`, arg)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var message MessageRef
				if err := rows.Scan(&message.GroupID, &message.ID); err != nil {
					return err
				}
				deleted = append(deleted, message)
			}
			if err := rows.Err(); err != nil {
				return err
			}
			rows.Close()
			fileIDs, err = unreferenced(ctx, tx, used)
			return err
		})
		if err != nil {
			return removed, gone, err
		}
		removed = append(removed, fileIDs...)
		gone = append(gone, deleted...)
		if len(deleted) < deleteBatch {
			return removed, gone, nil
		}
		if err := ctx.Err(); err != nil {
			return removed, gone, err
		}
	}
}

func collectStrings(ctx context.Context, tx handle, query string, args ...any) ([]string, error) {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var values []string
	for rows.Next() {
		var value string
		if err := rows.Scan(&value); err != nil {
			return nil, err
		}
		values = append(values, value)
	}
	return values, rows.Err()
}

// unreferenced keeps the files nothing uses any more. A forwarded message shares
// its original's files, so they stay until the last copy is gone, and someone's
// picture or a group's stays whatever messages come and go.
func unreferenced(ctx context.Context, tx handle, fileIDs []string) ([]string, error) {
	if len(fileIDs) == 0 {
		return nil, nil
	}
	unique := make([]string, 0, len(fileIDs))
	seen := make(map[string]struct{}, len(fileIDs))
	for _, id := range fileIDs {
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		unique = append(unique, id)
	}

	const chunk = 256
	used := make(map[string]struct{})
	var args []any
	for start := 0; start < len(unique); start += chunk {
		batch := unique[start:min(start+chunk, len(unique))]
		args = args[:0]
		for _, id := range batch {
			args = append(args, id)
		}
		ph := placeholders(len(batch))
		for _, query := range []string{
			`SELECT DISTINCT file_id FROM file_refs WHERE file_id IN (` + ph + `)`,
			`SELECT DISTINCT avatar_file FROM users WHERE avatar_file IN (` + ph + `)`,
			`SELECT id FROM files WHERE standalone = 1 AND id IN (` + ph + `)`,
		} {
			found, err := collectStrings(ctx, tx, query, args...)
			if err != nil {
				return nil, err
			}
			for _, id := range found {
				used[id] = struct{}{}
			}
		}
	}

	var orphaned []string
	for _, id := range unique {
		if _, ok := used[id]; !ok {
			orphaned = append(orphaned, id)
		}
	}
	return orphaned, nil
}

// inSeenMessage is true when file ?1 is in a message user ?2 can see, in a
// conversation they belong to: one sent after they could see it from, which is who may read it.
const inSeenMessage = `EXISTS(SELECT 1 FROM file_refs r JOIN group_members m ON m.group_id = r.group_id
	JOIN messages msg ON msg.group_id = r.group_id AND msg.id = r.message_id
	WHERE r.file_id = ?1 AND m.user_id = ?2 AND msg.seq > m.visible_from_seq)`


// --- Files ---
