// The backup fixture's records (fixtures/backup), which backup-format.test.ts writes and reads
// back, and archive.test.ts opens as an archive.

import { toBase64, utf8 } from "../src/encoding";
import type { BackupRecord } from "../src/backup/records";

/** The ID of the one file in the fixture. */
export const FIXTURE_FILE = "0123456789abcdef0123456789abcdef";

/**
 * The fixture's records: one of each kind, as version 1 writes them, a picture's chunk sealed with
 * its own key, as the server held it, after its `file`. archive.test.ts opens it as an archive.
 */
export function fixtureRecords(): { records: BackupRecord[]; fileKey: string; filePrefix: string; plain: number[] } {
  const fileKey = toBase64(new Uint8Array(32).fill(7));
  const filePrefix = toBase64(new Uint8Array(15).fill(9));
  const plain = [...utf8("a picture's bytes")];
  const attachment = { fileId: FIXTURE_FILE, key: fileKey, prefix: filePrefix, chunks: 1, name: "picture.png", mime: "image/png", size: plain.length };
  const at = Date.UTC(2026, 10, 30, 12);
  return {
    fileKey,
    filePrefix,
    plain,
    records: [
      {
        t: "meta",
        id: "fe".repeat(16),
        createdAt: at,
        app: "0.5.0",
        server: { name: "Fixture server", url: "https://zuna.example", icon: null, iconMime: null },
        account: { userId: "a".repeat(32), username: "alice" },
        files: true,
        filesMissing: 0,
        offline: false,
        coverage: [{ group: "1".repeat(32), held: 3, total: 3 }],
      },
      { t: "user", id: "a".repeat(32), username: "alice", role: "owner", profile: { displayName: "Alice" }, bot: null, deleted: false },
      { t: "user", id: "b".repeat(32), username: "bob", role: "member", profile: { displayName: "Bob", bio: "Hi" }, bot: null, deleted: false },
      {
        t: "group",
        id: "1".repeat(32),
        kind: "group",
        peerId: null,
        name: "Friends",
        description: "",
        avatar: null,
        createdAt: at - 3000,
        members: [
          { userId: "a".repeat(32), role: "admin", joinedAt: at - 3000 },
          { userId: "b".repeat(32), role: "member", joinedAt: at - 3000 },
        ],
        channel: null,
      },
      { t: "message", group: "1".repeat(32), id: "c1".repeat(16), seq: 1, sender: "a".repeat(32), createdAt: at - 2000, editedAt: null, pinnedAt: null, pinnedBy: null, body: { text: "Hello, Bob" } },
      {
        t: "message",
        group: "1".repeat(32),
        id: "c2".repeat(16),
        seq: 2,
        sender: "b".repeat(32),
        createdAt: at - 1000,
        editedAt: at - 500,
        pinnedAt: at,
        pinnedBy: "a".repeat(32),
        body: { text: "Hi Alice, here's a picture", replyTo: "c1".repeat(16), attachments: [attachment], reactions: [{ key: "👍", userIds: ["a".repeat(32)] }] },
      },
      { t: "file", id: attachment.fileId, chunks: 1, size: plain.length + 16 },
    ],
  };
}
