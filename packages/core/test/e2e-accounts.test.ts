// End-to-end tests of presence and read state, verification, preferences, notifications from
// a push, administration, deleting an account, reporting someone, and sessions ending.

import { beforeAll, describe, expect, it } from "vitest";
import { notifyTiming } from "../src/notify";
import { notifiedChats, previewPush, pushTiming } from "../src/push";
import { presenceTiming } from "../src/presence";
import type { CoreEvent, MessageView } from "../src/types";
import { createDecipheriv, createHmac } from "node:crypto";
import { FakeRelay, TestApp, sleep, waitFor } from "./helpers";
import { startServer, PRESENCE_LINGER, server, relay, alice, bob, carol, invite } from "./e2e-setup";

startServer();

// Several tests here use alice and bob's direct messages, which start with a first message.
beforeAll(async () => {
  alice.session.sendMessage(`user:${bob.userId}`, { text: "hello" });
  await waitFor(() => bob.texts(`user:${alice.userId}`).includes("hello"), "bob to have alice's first message");
});

describe("presence and read state", () => {
  it("relays typing, encrypted, to others only", async () => {
    const groupId = alice.session.getConversations().find((item) => item.key === `user:${bob.userId}`)!.groupId!;
    bob.events.length = 0;
    alice.session.sendTyping(groupId);
    await waitFor(() => bob.events.some((event) => event.type === "typing" && event.userId === alice.userId), "the typing signal");
  });

  it("shows nobody typing on a signal its device didn't sign, or one sent again later (Z3-12)", async () => {
    const groupId = alice.session.getConversations().find((item) => item.key === `user:${bob.userId}`)!.groupId!;
    const { frameSigned, sealEnvelope, sealSignal } = await import("../src/crypto");
    const { toBase64 } = await import("../src/encoding");
    const session = bob.session as any;
    const epoch = session.mlsEpoch(groupId) as number;
    const key = session.epochKey(groupId, epoch);
    const own = (alice.session as any).account;
    const signed = (at: number, by = own) =>
      toBase64(frameSigned(epoch, sealEnvelope(key, by.deviceSecret, "typing", groupId, "typing", epoch, { at }, { userId: alice.userId, deviceId: by.deviceId })));
    bob.events.length = 0;
    session.onLiveTyping({ group_id: groupId, user_id: alice.userId, data: toBase64(sealSignal(key, "typing", groupId, epoch, {})) });
    session.onLiveTyping({ group_id: groupId, user_id: alice.userId, data: signed(Date.now() - 10 * 60_000) });
    session.onLiveTyping({ group_id: groupId, user_id: alice.userId, data: signed(Date.now(), session.account) });
    expect(bob.events.some((event) => event.type === "typing")).toBe(false);
    session.onLiveTyping({ group_id: groupId, user_id: alice.userId, data: signed(Date.now()) });
    expect(bob.events.some((event) => event.type === "typing" && event.userId === alice.userId)).toBe(true);
  });

  it("syncs read positions, unread counts and receipts", async () => {
    const aliceKey = `user:${alice.userId}`;
    alice.session.sendMessage(`user:${bob.userId}`, { text: "unread one" });
    await waitFor(() => bob.texts(aliceKey).includes("unread one"), "the message");
    await waitFor(() => bob.session.getConversations().find((item) => item.key === aliceKey)!.unread > 0, "the unread count");
    const conversation = bob.session.getConversations().find((item) => item.key === aliceKey)!;
    const { messages } = await bob.session.loadMessages(conversation.groupId!);
    const newest = messages[messages.length - 1]!.seq!;
    await bob.session.markRead(conversation.groupId!, newest);
    expect(bob.session.getConversations().find((item) => item.key === aliceKey)!.unread).toBe(0);
    await waitFor(() => {
      const view = alice.session.getConversations().find((item) => item.key === `user:${bob.userId}`)!;
      return (view.readBy[bob.userId] ?? 0) >= newest;
    }, "alice to see the read receipt");
  });

  it("sends a read position again if it never reached the server, as when a tab closes while it's on its way", async () => {
    const reader = await new TestApp("ines").open();
    await reader.register(invite, "ines");
    try {
      await waitFor(() => alice.session.getUsers().some((user) => user.id === reader.userId), "alice to see ines");
      const aliceKey = `user:${alice.userId}`;
      alice.session.sendMessage(`user:${reader.userId}`, { text: "read, then cut off" });
      await waitFor(() => reader.texts(aliceKey).includes("read, then cut off"), "delivery");
      const conversation = reader.session.getConversations().find((item) => item.key === aliceKey)!;
      const { messages } = await reader.session.loadMessages(conversation.groupId!);
      const seq = messages.find((message) => message.text === "read, then cut off")!.seq!;
      const api = (reader.session as any).api;
      api.setRead = () => Promise.reject(new TypeError("Load failed"));
      await reader.session.markRead(conversation.groupId!, seq);
      expect(reader.session.getConversations().find((item) => item.key === aliceKey)!.unread).toBe(0);
      const seen = () => alice.session.getConversations().find((item) => item.key === `user:${reader.userId}`)!.readBy[reader.userId] ?? 0;
      await sleep(300);
      expect(seen()).toBeLessThan(seq);
      // Opened again, the app sends it, though the chat already looks read there.
      await reader.restart();
      await waitFor(() => seen() >= seq, "alice to see the read receipt after all");
    } finally {
      reader.client.stop();
    }
  });

  it("keeps read positions private when receipts are off", async () => {
    await bob.session.updatePreferences({ sendReadReceipts: false });
    const aliceKey = `user:${alice.userId}`;
    const before = alice.session.getConversations().find((item) => item.key === `user:${bob.userId}`)!.readBy[bob.userId] ?? 0;
    alice.session.sendMessage(`user:${bob.userId}`, { text: "quiet read" });
    await waitFor(() => bob.texts(aliceKey).includes("quiet read"), "delivery");
    const conversation = bob.session.getConversations().find((item) => item.key === aliceKey)!;
    const { messages } = await bob.session.loadMessages(conversation.groupId!);
    await bob.session.markRead(conversation.groupId!, messages[messages.length - 1]!.seq!);
    await sleep(300);
    const after = alice.session.getConversations().find((item) => item.key === `user:${bob.userId}`)!.readBy[bob.userId] ?? 0;
    expect(after).toBe(before);
    await bob.session.updatePreferences({ sendReadReceipts: true });
  });

  it("shows someone online only while they use the app, offline as soon as they stop, with when they stopped as last seen", async () => {
    const phone = await new TestApp("grace-phone").open();
    await phone.register(invite, "grace");
    const graceId = phone.userId;
    const grace = () => alice.session.getUsers().find((user) => user.id === graceId);
    try {
      await waitFor(() => grace() !== undefined, "alice to see grace");
      // Connected but not on screen, as a phone woken for a push or a window in the tray is: not online.
      await sleep(500);
      expect(grace()!.online).toBe(false);

      // On screen with another server's chats shown: online only there, as Telegram is only in the account shown.
      phone.client.setActive(true, "another-server");
      await sleep(500);
      expect(grace()!.online).toBe(false);
      phone.client.setActive(true, phone.serverId);
      await waitFor(() => grace()?.online === true, "grace online with this server shown");
      phone.client.setActive(false);
      await waitFor(() => grace()?.online === false, "grace offline again");

      // Leaving, as a phone locked or a window left: offline at once, as on Telegram.
      phone.client.setActive(true);
      await waitFor(() => grace()?.online === true, "grace online");
      const left = Date.now();
      phone.client.setActive(false);
      await waitFor(() => grace()?.online === false, "grace offline as soon as she left", PRESENCE_LINGER / 2);
      expect(grace()!.lastSeenAt).toBeGreaterThanOrEqual(left - 1000);
      expect(grace()!.lastSeenAt).toBeLessThan(left + 1000);

      // Back on screen and then the connection gone, without a word: online until the linger is up.
      phone.client.setActive(true);
      await waitFor(() => grace()?.online === true, "grace online again");
      const closed = Date.now();
      phone.client.suspend();
      await sleep(PRESENCE_LINGER / 2);
      expect(grace()!.online).toBe(true);
      await waitFor(() => grace()?.online === false, "grace offline once the connection was gone", PRESENCE_LINGER * 4);
      expect(grace()!.lastSeenAt).toBeGreaterThanOrEqual(closed - 1000);

      // Quitting while on screen: offline at once, as Telegram's says before it quits.
      await phone.restart();
      phone.client.setActive(true);
      await waitFor(() => grace()?.online === true, "grace online once more");
      phone.client.stop();
      await waitFor(() => grace()?.online === false, "grace offline as soon as she quit", PRESENCE_LINGER / 2);

      // Hiding it shows nobody as online, even while they use the app.
      await phone.restart();
      await phone.session.setHideLastSeen(true);
      phone.client.setActive(true);
      await waitFor(() => grace()?.hidesLastSeen === true, "alice to hear grace hid it");
      await sleep(500);
      expect(grace()!.online).toBe(false);
    } finally {
      phone.client.stop();
    }
  });

  it("tells an app closed while someone went offline when they were last seen, and keeps it", async () => {
    const phone = await new TestApp("heidi-phone").open();
    await phone.register(invite, "heidi");
    // Past the margin an app asks for changes with, so heidi as she is now isn't among them.
    await sleep(5_500);
    const viewer = await new TestApp("ivan").open();
    await viewer.register(invite, "ivan");
    const heidiId = phone.userId;
    const heidi = (app: TestApp) => app.session.getUsers().find((user) => user.id === heidiId);
    try {
      await waitFor(() => heidi(viewer) !== undefined && heidi(alice) !== undefined, "ivan and alice to see heidi");
      expect(heidi(viewer)!.lastSeenAt).toBeNull();

      // Ivan's app is closed while heidi comes and goes, which changes nothing else about her.
      viewer.client.stop();
      phone.client.setActive(true);
      await waitFor(() => heidi(alice)?.online === true, "heidi online");
      const left = Date.now();
      phone.client.setActive(false);
      await waitFor(() => heidi(alice)?.online === false, "heidi offline");
      await viewer.restart();
      expect(heidi(viewer)!.lastSeenAt).toBeGreaterThanOrEqual(left - 1000);
      expect(heidi(viewer)!.lastSeenAt).toBeLessThan(left + 1000);

      // What the server says of her is kept for when the app opens again, before it has caught up.
      phone.client.setActive(true);
      await waitFor(() => heidi(viewer)?.online === true, "ivan to see heidi online");
      phone.client.setActive(false);
      await waitFor(() => heidi(viewer)?.online === false, "ivan to see her go");
      const cached = (viewer.session as any).db.get("SELECT data FROM users WHERE id = ?", [heidiId]);
      expect((viewer.session as any).openJson("user", heidiId, cached.data).lastSeenAt).toBe(heidi(viewer)!.lastSeenAt);
    } finally {
      phone.client.stop();
      viewer.client.stop();
    }
  });

  it("shows someone online for a while to whoever sees them write, type or read their messages, as Telegram does", async () => {
    Object.assign(presenceTiming, { actedOnlineMs: 1_500 });
    const phone = await new TestApp("judy-phone").open();
    await phone.register(invite, "judy");
    const judyId = phone.userId;
    const judy = (app: TestApp) => app.session.getUsers().find((user) => user.id === judyId);
    try {
      await waitFor(() => judy(alice) !== undefined && judy(carol) !== undefined, "alice and carol to see judy");
      // A message to alice, the app never on screen, as a reply from a notification.
      const sent = Date.now();
      phone.session.sendMessage(`user:${alice.userId}`, { text: "from the lock screen" });
      await waitFor(() => judy(alice)?.online === true, "alice to see judy online for writing");
      // Carol isn't in their chat, and the server says nothing of it.
      expect(judy(carol)!.online).toBe(false);
      await waitFor(() => judy(alice)?.online === false, "and offline after a while", 8_000);
      expect(judy(alice)!.lastSeenAt).toBeGreaterThanOrEqual(sent);
      expect(judy(alice)!.lastSeenAt).toBeLessThan(sent + 1_500 + 3_000);
      expect(judy(carol)!.lastSeenAt).toBeNull();

      // Typing.
      const groupId = phone.session.getConversations().find((item) => item.key === `user:${alice.userId}`)!.groupId!;
      phone.session.sendTyping(groupId);
      await waitFor(() => judy(alice)?.online === true, "alice to see judy online for typing");
      await waitFor(() => judy(alice)?.online === false, "and offline after", 8_000);

      // Reading alice's messages in their direct message.
      alice.session.sendMessage(`user:${judyId}`, { text: "read me" });
      await waitFor(() => phone.texts(`user:${alice.userId}`).includes("read me"), "judy to have alice's message");
      const { messages } = await phone.session.loadMessages(groupId);
      await phone.session.markRead(groupId, messages[messages.length - 1]!.seq!);
      await waitFor(() => judy(alice)?.online === true, "alice to see judy online for reading");
    } finally {
      Object.assign(presenceTiming, { actedOnlineMs: 30_000 });
      phone.client.stop();
    }
  });
});

describe("verification", () => {
  it("shows both people the same emoji and remembers the result", async () => {
    const fromAlice = alice.session.safetyCheck(bob.userId)!;
    const fromBob = bob.session.safetyCheck(alice.userId)!;
    expect(fromAlice.emoji).toHaveLength(16);
    expect(fromAlice.emoji).toEqual(fromBob.emoji);
    expect(fromAlice.trust).toBe("unverified");

    await alice.session.markVerified(bob.userId, alice.session.safetyCheck(bob.userId)!.covers);
    expect(alice.session.safetyCheck(bob.userId)!.trust).toBe("verified");
  });

  it("warns loudly if the server swaps someone's identity key", async () => {
    alice.events.length = 0;
    const session = alice.session as any;
    const real = await session.api.user(bob.userId);
    const fake = { ...real, identity_key: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))) };
    session.applyUser(fake);
    expect(alice.events.some((event) => event.type === "security")).toBe(true);
    expect(alice.session.safetyCheck(bob.userId)!.trust).toBe("changed");
    session.applyUser(real);
    expect(alice.session.safetyCheck(bob.userId)!.trust).toBe("verified");
  });

  it("rejects device certificates not signed by the pinned identity", async () => {
    const session = alice.session as any;
    const real = await session.api.user(bob.userId);
    const { createCertificate } = await import("../src/crypto");
    const { signingKeygen } = await import("@zuna/crypto");
    const attacker = signingKeygen();
    const device = signingKeygen();
    const certificate = createCertificate(attacker.secretKey, { userId: bob.userId, deviceId: "f".repeat(32), signatureKey: device.publicKey });
    const withGhost = {
      ...real,
      devices: [
        ...real.devices,
        {
          id: "f".repeat(32),
          user_id: bob.userId,
          certificate: btoa(String.fromCharCode(...certificate)),
          signature_key: btoa(String.fromCharCode(...device.publicKey)),
          created_at: 0,
          last_seen_at: 0,
        },
      ],
    };
    const applied = session.applyUser(withGhost);
    expect(applied.devices.has("f".repeat(32))).toBe(false);
    session.applyUser(real);
  });
});

describe("preferences", () => {
  it("syncs pinned and hidden conversations between devices", async () => {
    const key = `user:${carol.userId}`;
    await bob.session.updatePreferences({ pinned: [key], hidden: [`user:${alice.userId}`] });
    const conversations = bob.session.getConversations();
    expect(conversations[0]!.key).toBe(key);
    expect(conversations.find((item) => item.key === `user:${alice.userId}`)!.hidden).toBe(true);

    const second = await new TestApp("bob-second").open();
    await second.login(server.url, "bob");
    await waitFor(() => second.session.getPreferences().pinned.includes(key), "preferences on the second device");
    second.client.stop();
    await bob.session.updatePreferences({ pinned: [], hidden: [] });
  });
});

describe("notifications from a push", () => {
  const extension = (app: TestApp) => ({ db: app.db, deviceKey: app.deviceKey });
  const received = (app: TestApp, text: string) =>
    app.events
      .filter((event): event is Extract<CoreEvent, { type: "message" }> => event.type === "message")
      .map((event) => event.message)
      .find((message: MessageView) => message.text === text)!;

  it("words a pushed message as the connected session does", async () => {
    const text = "push me a **note**";
    alice.session.sendMessage(`user:${bob.userId}`, { text });
    await waitFor(() => bob.events.some((event) => event.type === "notify" && event.body === "push me a note"), "bob's notification");
    const notify = bob.events.filter((event) => event.type === "notify").at(-1) as Extract<CoreEvent, { type: "notify" }>;
    const message = received(bob, text);
    const preview = await previewPush(extension(bob), bob.serverId, message.groupId, message.id);
    expect(preview).toMatchObject({
      title: notify.title,
      body: notify.body,
      conversationKey: notify.conversationKey,
      decrypted: true,
      muted: false,
      hidden: false,
      sender: { id: alice.userId, name: "alice" },
      text: "push me a note",
    });
    expect(preview.group).toBeUndefined();
    expect(preview.sender?.picture).toBeUndefined();
  });

  it("says only that there's a message, when the app wouldn't trust whose it is", async () => {
    alice.session.sendMessage(`user:${bob.userId}`, { text: "trust me" });
    await waitFor(() => bob.texts(`user:${alice.userId}`).includes("trust me"), "delivery to bob");
    const message = received(bob, "trust me");
    const session = bob.session as any;
    const generic = { body: "New message", decrypted: false };

    const row = session.messageRow(message.groupId, message.id);
    session.db.run("INSERT INTO device_departures(group_id, user_id, device_id, epoch) VALUES(?, ?, ?, ?)", [message.groupId, row.sender_user, row.sender_device, session.sealJson("departure", `${message.groupId}/${row.sender_user}/${row.sender_device}`, row.epoch)]);
    expect(await previewPush(extension(bob), bob.serverId, message.groupId, message.id)).toMatchObject(generic);
    session.db.run("DELETE FROM device_departures WHERE group_id = ? AND user_id = ? AND device_id = ?", [message.groupId, row.sender_user, row.sender_device]);

    const sender = session.users.get(alice.userId);
    const trust = sender.trust;
    sender.trust = "changed";
    session.persistUser(sender);
    expect(await previewPush(extension(bob), bob.serverId, message.groupId, message.id)).toMatchObject(generic);
    sender.trust = trust;
    session.persistUser(sender);
    expect(await previewPush(extension(bob), bob.serverId, message.groupId, message.id)).toMatchObject({ text: "trust me", decrypted: true });
  });

  it("brings the sender's and the group's pictures when asked", async () => {
    const face = new Uint8Array(70_000).map((_, i) => (i * 7) & 255);
    const crest = new Uint8Array(500).fill(3);
    await alice.session.updateProfile({}, new Blob([face], { type: "image/png" }));
    const groupId = await alice.session.createGroup("Picture club", [bob.userId], false);
    await alice.session.updateGroupMeta(groupId, {}, new Blob([crest], { type: "image/png" }));
    await waitFor(() => bob.session.getConversations().some((item) => item.groupId === groupId && item.avatar), "bob to see the group's picture");
    await waitFor(() => !!bob.session.getUsers().find((user) => user.id === alice.userId)?.avatar, "bob to see alice's picture");
    alice.session.sendMessage(`group:${groupId}`, { text: "say cheese" });
    await waitFor(() => bob.texts(`group:${groupId}`).includes("say cheese"), "delivery to bob");

    const preview = await previewPush(extension(bob), bob.serverId, groupId, received(bob, "say cheese").id, true);
    expect(preview).toMatchObject({ title: "Picture club", body: "alice: say cheese", text: "say cheese", group: { name: "Picture club" } });
    expect(Buffer.from(preview.sender!.picture!, "base64").equals(Buffer.from(face))).toBe(true);
    expect(Buffer.from(preview.group!.picture!, "base64").equals(Buffer.from(crest))).toBe(true);
    await alice.session.updateProfile({ avatar: null }, null);
  });

  it("knows a muted chat, unless the message mentions you", async () => {
    const groupId = await alice.session.createGroup("Push club", [bob.userId], false);
    await waitFor(() => bob.session.getConversations().some((item) => item.groupId === groupId), "bob to join");
    const key = `group:${groupId}`;
    await bob.session.updatePreferences({ muted: [key] });
    alice.session.sendMessage(key, { text: "quiet please" });
    alice.session.sendMessage(key, { text: "hey @bob", mentions: [bob.userId] });
    await waitFor(() => bob.texts(key).includes("hey @bob"), "delivery to bob");

    const quiet = await previewPush(extension(bob), bob.serverId, groupId, received(bob, "quiet please").id);
    expect(quiet).toMatchObject({ title: "Push club", body: "alice: quiet please", conversationKey: key, muted: true, counts: false });
    const mention = await previewPush(extension(bob), bob.serverId, groupId, received(bob, "hey @bob").id);
    // It shows, but a muted chat's messages don't count, as in the app.
    expect(mention).toMatchObject({ body: "alice: hey @bob", muted: false, counts: false });
    await bob.session.updatePreferences({ muted: [] });
    expect(await previewPush(extension(bob), bob.serverId, groupId, received(bob, "quiet please").id)).toMatchObject({ muted: false, counts: true });
  });

  it("tells someone of a reaction to their own message, as it comes and from a push, and nobody else", async () => {
    const groupId = await bob.session.createGroup("Reaction club", [alice.userId, carol.userId], false);
    const key = `group:${groupId}`;
    await waitFor(() => [alice, carol].every((app) => app.session.getConversations().some((item) => item.groupId === groupId)), "everyone to join");
    const sent = bob.session.sendMessage(key, { text: "react to **this**" });
    await waitFor(() => [alice, carol].every((app) => app.texts(key).includes("react to **this**")), "delivery");
    const reactions = (app: TestApp) => app.events.filter((event): event is Extract<CoreEvent, { type: "notify" }> => event.type === "notify" && !!event.reactionId);
    const before = reactions(bob).length;

    await alice.session.toggleReaction(groupId, sent.id, "👍");
    await waitFor(() => reactions(bob).length > before, "bob's notification");
    const notify = reactions(bob).at(-1)!;
    expect(notify).toMatchObject({ title: "Reaction club", body: "alice reacted 👍 to your message “react to this”", conversationKey: key, groupId, messageId: sent.id });
    // A phone woken for it words it the same, and counts nothing.
    const preview = await previewPush(extension(bob), bob.serverId, groupId, sent.id, false, notify.reactionId);
    expect(preview).toMatchObject({ title: notify.title, body: notify.body, text: "Reacted 👍 to your message “react to this”", decrypted: true, muted: false, hidden: false, counts: false, sender: { id: alice.userId, name: "alice" } });
    // Nobody else's: carol's phone, woken for it too, shows nothing, and her app says nothing.
    expect(await previewPush(extension(carol), carol.serverId, groupId, sent.id, false, notify.reactionId)).toMatchObject({ hidden: true, counts: false });
    expect(reactions(carol)).toHaveLength(0);
    expect(await previewPush(extension(bob), bob.serverId, groupId, sent.id, false, "a".repeat(32))).toMatchObject({ hidden: true, counts: false });

    // A muted chat says nothing of reactions, as of messages that don't mention you.
    await bob.session.updatePreferences({ muted: [key] });
    expect(await previewPush(extension(bob), bob.serverId, groupId, sent.id, false, notify.reactionId)).toMatchObject({ muted: true, counts: false });
    const muted = reactions(bob).length;
    await carol.session.toggleReaction(groupId, sent.id, "🎉");
    const seen = (emoji: string) => bob.events.some((event) => event.type === "message" && event.message.id === sent.id && event.message.reactions.some((item) => item.key === emoji));
    await waitFor(() => seen("🎉"), "bob to see carol's reaction");
    await sleep(300);
    expect(reactions(bob)).toHaveLength(muted);
    await bob.session.updatePreferences({ muted: [] });

    // An emote is called by its name, and one taken back is nothing to show.
    await alice.session.toggleReaction(groupId, sent.id, "👍");
    await waitFor(async () => (await previewPush(extension(bob), bob.serverId, groupId, sent.id, false, notify.reactionId)).hidden, "the reaction to be taken back");
    const emotes = reactions(bob).length;
    await alice.session.toggleReaction(groupId, sent.id, "catJAM", { id: "01F6MQ33FG000FFJ97ZB8MWV52" });
    await waitFor(() => reactions(bob).length > emotes, "the emote's notification");
    expect(reactions(bob).at(-1)!.body).toBe("alice reacted :catJAM: to your message “react to this”");
  });

  it("has the server push sealed IDs through a relay, muted chats' too", async () => {
    const key = new Uint8Array(32).fill(9);
    const registration = "a".repeat(32);
    const dm = `user:${alice.userId}`;
    await expect(
      bob.session.setPush({ relay: "https://elsewhere.example", handle: "bob-phone", key, registration }),
    ).rejects.toMatchObject({ code: "relay_not_allowed" });
    await bob.session.setPush({ relay: relay.url, handle: "bob-phone", key, registration });

    const open = (push: FakeRelay["pushes"][number]) => {
      const sealed = Buffer.from(push.data.p, "base64");
      const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, 12));
      decipher.setAAD(Buffer.from(`zuna/push/v1|${registration}`));
      decipher.setAuthTag(sealed.subarray(sealed.length - 16));
      return JSON.parse(Buffer.concat([decipher.update(sealed.subarray(12, sealed.length - 16)), decipher.final()]).toString());
    };
    const before = relay.pushes.length;
    const sent = alice.session.sendMessage(`user:${bob.userId}`, { text: "wake up" });
    await waitFor(() => relay.pushes.length > before, "a push for bob");
    const push = relay.pushes.at(-1)!;
    // The relay and Apple see the collapse ID, so it can't be the same on each recipient's phone.
    const collapseId = createHmac("sha256", key).update(`zuna/push-collapse/v1|${sent.id}`).digest("hex").slice(0, 32);
    expect(push).toMatchObject({ handle: "bob-phone", data: { r: registration }, collapse_id: collapseId });
    expect(open(push)).toEqual({ g: sent.groupId, m: sent.id });

    // Muting the DM tells the server, for its calls alone: its messages are pushed all the same, and the phone hides them.
    await bob.session.updatePreferences({ muted: [dm] });
    const muted = relay.pushes.length;
    const shh = alice.session.sendMessage(`user:${bob.userId}`, { text: "shh" });
    await waitFor(() => relay.pushes.length > muted, "the muted chat's push");
    expect(open(relay.pushes.at(-1)!)).toEqual({ g: shh.groupId, m: shh.id });
    await bob.session.updatePreferences({ muted: [] });

    // Turned off, nothing more is pushed.
    await bob.session.setPush(null);
    const quiet = relay.pushes.length;
    alice.session.sendMessage(`user:${bob.userId}`, { text: "anyone?" });
    await waitFor(() => bob.texts(dm).includes("anyone?"), "delivery to bob");
    await sleep(2_000);
    expect(relay.pushes.length).toBe(quiet);
  });

  it("tells a phone whether the server left a message for it to show, and which chats it still counts as showing", async () => {
    const key = new Uint8Array(32).fill(7);
    const registration = "b".repeat(32);
    await bob.session.setPush({ relay: relay.url, handle: "bob-phone", key, registration });
    const open = (push: FakeRelay["pushes"][number]): Record<string, string> | null => {
      if (push.data.r !== registration) return null;
      const sealed = Buffer.from(push.data.p, "base64");
      const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, 12));
      decipher.setAAD(Buffer.from(`zuna/push/v1|${registration}`));
      decipher.setAuthTag(sealed.subarray(sealed.length - 16));
      return JSON.parse(Buffer.concat([decipher.update(sealed.subarray(12, sealed.length - 16)), decipher.final()]).toString());
    };
    const pushed = (kind: string, find: (fields: Record<string, string>) => boolean) => relay.pushes.some((push) => push.type === kind && find(open(push) ?? {}));
    const groupId = await alice.session.createGroup("Hand or pocket", [bob.userId], false);
    const chat = `group:${groupId}`;
    // What the server counts of this chat: another test's muted chat is pushed too, and shows nothing.
    const notifiedHere = async () => {
      const { groups, read } = await notifiedChats(extension(bob), bob.serverId);
      return { groups: groups.filter((id) => id === groupId), read: Object.fromEntries(Object.entries(read).filter(([id]) => id === groupId)) };
    };
    await waitFor(() => bob.session.getConversations().some((item) => item.key === chat), "bob to have the group");
    const notify = (text: string) => bob.events.find((event): event is Extract<CoreEvent, { type: "notify" }> => event.type === "notify" && event.body === `alice: ${text}`);
    // What the server last told bob's device it takes it for.
    const seenInUse = () => (bob.session as unknown as { seenInUse: boolean }).seenInUse;
    const laptop = await new TestApp("bob-laptop").open();
    try {
      await laptop.login(server.url, "bob");
      await waitFor(() => laptop.session.getConversations().some((item) => item.key === chat), "the laptop to have the group");
      expect(await notifiedHere()).toEqual({ groups: [], read: {} });

      // Put away, the server pushes it the message, and the app leaves it to the push.
      bob.client.setActive(false);
      await waitFor(() => !seenInUse(), "the server to take the phone as put away");
      const pocket = alice.session.sendMessage(chat, { text: "in your pocket" });
      await waitFor(() => !!notify("in your pocket"), "the phone to hear of the message");
      expect(notify("in your pocket")!.inUse).toBe(false);
      await waitFor(() => pushed("alert", (fields) => fields.m === pocket.id), "its push");
      expect(await previewPush(extension(bob), bob.serverId, groupId, pocket.id)).toMatchObject({ sentAt: received(bob, "in your pocket").createdAt });
      expect(await notifiedHere()).toEqual({ groups: [groupId], read: {} });

      // Read at the laptop, the phone is told to clear it, with when it was read, and no longer counts as showing it.
      const before = Date.now();
      await waitFor(() => laptop.texts(chat).includes("in your pocket"), "delivery to the laptop");
      await laptop.session.markRead(groupId, received(laptop, "in your pocket").seq!);
      await waitFor(() => pushed("clear", (fields) => fields.t === "read" && fields.g === groupId), "the push that clears it");
      const read = relay.pushes.map(open).find((fields) => fields?.t === "read" && fields.g === groupId)!;
      expect(Number(read.a)).toBeGreaterThanOrEqual(received(bob, "in your pocket").createdAt);
      expect(Math.abs(Number(read.a) - before)).toBeLessThan(5_000);
      expect(await notifiedHere()).toEqual({ groups: [], read: {} });

      // In hand, nothing is pushed: it's the app's to show, and counts as shown all the same.
      bob.client.setActive(true);
      await waitFor(() => seenInUse(), "the server to take the phone as in use");
      const hand = alice.session.sendMessage(chat, { text: "in your hand" });
      await waitFor(() => !!notify("in your hand"), "the phone to hear of the message");
      expect(notify("in your hand")!.inUse).toBe(true);
      await waitFor(async () => (await notifiedHere()).groups.includes(groupId), "the phone to count as showing it");
      expect(pushed("alert", (fields) => fields.m === hand.id)).toBe(false);
      // The chat it shows again was read at the laptop before this message came: what the phone still
      // shows from before then goes, whether or not the push that said so ever reached it.
      expect((await notifiedHere()).read).toEqual({ [groupId]: Number(read.a) });
      expect(received(bob, "in your pocket").createdAt).toBeLessThanOrEqual(Number(read.a));
      expect(received(bob, "in your hand").createdAt).toBeGreaterThan(Number(read.a));

      // Put away as a message comes, before the server hears of it: it went by what it knew
      // and pushed nothing, so the app shows it, at once, though its person has left.
      // With someone at the laptop too, that's a moment's wait, as for a device in use, not the
      // half minute of one put away, which the app wouldn't be running for.
      laptop.client.setActive(true);
      await waitFor(() => bob.session.isActiveElsewhere(), "the phone to hear the laptop is in use");
      const session = bob.session as unknown as { active: boolean; leftHereAt: number };
      session.active = false;
      session.leftHereAt = Date.now();
      const leaving = alice.session.sendMessage(chat, { text: "as you leave" });
      await waitFor(() => bob.texts(chat).includes("as you leave"), "delivery to the phone");
      await waitFor(() => !!notify("as you leave"), "the phone to show it itself", notifyTiming.bothDelay + 2_000);
      expect(notify("as you leave")!.inUse).toBe(true);
      await sleep(300);
      expect(pushed("alert", (fields) => fields.m === leaving.id)).toBe(false);
    } finally {
      bob.client.setActive(false);
      await waitFor(() => !seenInUse(), "the server to take the phone as put away");
      await bob.session.setPush(null);
      laptop.client.stop();
    }
  });

  it("holds notifications back while the person is on another device, as Telegram does", async () => {
    const telegram = { ...notifyTiming };
    Object.assign(notifyTiming, { elsewhereRecently: 4_000, elsewhereDelay: 1_000, bothDelay: 300 });
    const phone = await new TestApp("bob-phone").open();
    try {
      await phone.login(server.url, "bob");
      // A chat of its own, as earlier tests read bob's chat with alice far ahead.
      const groupId = await alice.session.createGroup("Desk or phone", [bob.userId], false);
      const chat = `group:${groupId}`;
      await waitFor(() => bob.session.getConversations().some((item) => item.key === chat), "the laptop to have the group");
      await waitFor(() => phone.session.getConversations().some((item) => item.key === chat), "the phone to have the group");
      const shown = (app: TestApp, text: string) => app.events.some((event) => event.type === "notify" && event.body === `alice: ${text}`);
      // How long each of bob's devices took to notify about a message once it had it.
      const waited = async (text: string) => {
        alice.session.sendMessage(chat, { text });
        const on = async (app: TestApp, name: string) => {
          await waitFor(() => app.texts(chat).includes(text), `delivery to the ${name}`);
          const arrived = Date.now();
          await waitFor(() => shown(app, text), `the ${name}'s notification of "${text}"`);
          return Date.now() - arrived;
        };
        const [laptop, phoneWait] = await Promise.all([on(bob, "laptop"), on(phone, "phone")]);
        return { laptop, phone: phoneWait };
      };

      // Bob on his phone: it notifies at once, and the laptop waits, then shows what he didn't read there.
      phone.client.setActive(true);
      await waitFor(() => bob.session.isActiveElsewhere(), "the laptop to hear the phone is in use");
      expect(bob.events.filter((event) => event.type === "activity").at(-1)).toMatchObject({ elsewhere: true });
      const onPhone = await waited("where are you?");
      expect(onPhone.phone).toBeLessThan(500);
      expect(onPhone.laptop).toBeGreaterThanOrEqual(900);

      // Read on the phone meanwhile, it doesn't show on the laptop at all.
      alice.session.sendMessage(chat, { text: "read me there" });
      await waitFor(() => phone.texts(chat).includes("read me there"), "delivery to the phone");
      const read = received(phone, "read me there");
      await phone.session.markRead(read.groupId, read.seq!);
      await waitFor(() => bob.texts(chat).includes("read me there"), "delivery to the laptop");
      await sleep(1_300);
      expect(shown(bob, "read me there")).toBe(false);

      // Using both: a moment's wait on each.
      bob.client.setActive(true);
      await sleep(300);
      const both = await waited("both of them?");
      for (const wait of [both.laptop, both.phone]) {
        expect(wait).toBeGreaterThanOrEqual(200);
        expect(wait).toBeLessThan(900);
      }

      // Put down after the laptop, the phone was used more recently: it notifies at once, and the laptop waits.
      bob.client.setActive(false);
      await sleep(300);
      phone.client.setActive(false);
      await waitFor(() => !bob.session.isActiveElsewhere(), "the phone to be put away");
      await sleep(300);
      const putDown = await waited("still there?");
      expect(putDown.phone).toBeLessThan(500);
      expect(putDown.laptop).toBeGreaterThanOrEqual(900);

      // Not lately: both at once.
      await sleep(4_000);
      const later = await waited("anyone?");
      expect(later.phone).toBeLessThan(500);
      expect(later.laptop).toBeLessThan(500);
    } finally {
      Object.assign(notifyTiming, telegram);
      phone.client.stop();
    }
  });

  it("hides your own messages, and names the chat when the message can't be read", async () => {
    bob.session.sendMessage(`user:${alice.userId}`, { text: "my own words" });
    await waitFor(() => alice.texts(`user:${bob.userId}`).includes("my own words"), "delivery to alice");
    const own = received(bob, "my own words");
    expect(await previewPush(extension(bob), bob.serverId, own.groupId, own.id)).toMatchObject({ hidden: true, counts: false });

    // One that can't be read counts, as it may well be unread.
    const missing = await previewPush(extension(bob), bob.serverId, own.groupId, "no-such-message");
    expect(missing).toMatchObject({ title: "alice", body: "New message", decrypted: false, conversationKey: `user:${alice.userId}`, counts: true });
  });

  it("asks for the message again when the server couldn't be reached", async () => {
    alice.session.sendMessage(`user:${bob.userId}`, { text: "are you there" });
    await waitFor(() => bob.texts(`user:${alice.userId}`).includes("are you there"), "delivery to bob");
    const message = received(bob, "are you there");
    const real = globalThis.fetch;
    const timing = { ...pushTiming };
    Object.assign(pushTiming, { retries: [10, 10] });
    let failures = 0;
    // A phone a push woke may be a moment from having a network.
    const failing = (times: number) => {
      failures = 0;
      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes(`/messages/${message.id}`) && failures < times) {
          failures++;
          return Promise.reject(new TypeError("fetch failed"));
        }
        return real(input, init);
      }) as typeof fetch;
    };
    try {
      failing(2);
      expect(await previewPush(extension(bob), bob.serverId, message.groupId, message.id)).toMatchObject({ text: "are you there", decrypted: true });
      expect(failures).toBe(2);
      // It only has so long, so it gives up, and says what it can.
      failing(Infinity);
      const unreached = await previewPush(extension(bob), bob.serverId, message.groupId, message.id, true);
      expect(unreached).toMatchObject({ title: "alice", body: "New message", decrypted: false, chat: { id: alice.userId, name: "alice" } });
      expect(failures).toBe(3);
    } finally {
      globalThis.fetch = real;
      Object.assign(pushTiming, timing);
    }
  });

  it("reads a message from an epoch that began while the phone slept, and keeps nothing of it", async () => {
    const phone = await new TestApp("bob-phone").open();
    await phone.login(server.url, "bob");
    const chat = `user:${alice.userId}`;
    const face = new Uint8Array(900).map((_, i) => (i * 5) & 255);
    await alice.session.updateProfile({}, new Blob([face], { type: "image/png" }));
    await waitFor(() => !!phone.session.getUsers().find((user) => user.id === alice.userId)?.avatar, "the phone to see alice's picture");
    alice.session.sendMessage(`user:${bob.userId}`, { text: "before you sleep" });
    await waitFor(() => phone.texts(chat).includes("before you sleep"), "delivery to the phone");
    const groupId = phone.session.getConversations().find((item) => item.key === chat)!.groupId!;
    const asleep = (phone.session as any).mlsEpoch(groupId) as number;
    phone.client.stop();
    await sleep(50);
    const kept = async () => {
      const db = await phone.db.open(`zuna-server-${phone.serverId}`);
      return JSON.stringify([db.all("SELECT k, v FROM mls_kv ORDER BY k"), db.all("SELECT epoch, key FROM epoch_keys WHERE group_id = ? ORDER BY epoch", [groupId])]);
    };
    const before = await kept();

    // The group's keys are renewed, as they are each week, and whenever someone's device comes or goes.
    const renew = async () => {
      const session = alice.session as any;
      await session.withLock(groupId, () => session.commitWithRetry(groupId, async () => ({ kind: "update" })));
    };
    await renew();
    await renew();
    alice.session.sendMessage(`user:${bob.userId}`, { text: "while you slept" });
    await waitFor(() => bob.texts(chat).includes("while you slept"), "delivery to bob's laptop");
    const message = received(bob, "while you slept");
    expect((bob.session as any).messageRow(groupId, message.id).epoch).toBe(asleep + 2);

    const preview = await previewPush(extension(phone), phone.serverId, groupId, message.id, true);
    expect(preview).toMatchObject({ title: "alice", body: "while you slept", text: "while you slept", decrypted: true, sender: { id: alice.userId, name: "alice" } });
    expect(await kept()).toBe(before);

    // What the app wouldn't take as theirs still isn't worded as theirs: a message from a device that wasn't in the epoch's tree.
    const session = bob.session as any;
    const { sealEnvelope } = await import("../src/crypto");
    const { toBase64 } = await import("../src/encoding");
    const stranger = (carol.session as any).account;
    const epoch = asleep + 2;
    const id = "f".repeat(message.id.length);
    const envelope = sealEnvelope(session.epochKey(groupId, epoch), stranger.deviceSecret, "message", groupId, id, epoch, { text: "not alice", by: { user: carol.userId, device: stranger.deviceId } }, { userId: carol.userId, deviceId: stranger.deviceId });
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).includes(`/messages/${id}`)) return real(input, init);
      const answer = (await (await real(String(input).replace(id, message.id), init)).json()) as Record<string, unknown>;
      return new Response(JSON.stringify({ ...answer, id, envelope: toBase64(envelope) }), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    try {
      // It still says which chat, with the chat's picture, and nothing of who wrote it.
      const unread = await previewPush(extension(phone), phone.serverId, groupId, id, true);
      expect(unread).toMatchObject({ title: "alice", body: "New message", decrypted: false, chat: { id: alice.userId, name: "alice" } });
      expect(unread.sender).toBeUndefined();
      expect(Buffer.from(unread.chat!.picture!, "base64").equals(Buffer.from(face))).toBe(true);
    } finally {
      globalThis.fetch = real;
    }

    // A device of alice's signs in, which comes into the chat by itself. What her first device then says is read,
    // and what the new one says isn't yet: whether it's hers is the app's to check, with what it knows of her keys.
    const second = await new TestApp("alice-second").open();
    await second.login(server.url, "alice");
    try {
      await waitFor(() => (second.session as any).hasMlsGroup(groupId), "alice's second device to come into the chat");
      await waitFor(() => (bob.session as any).mlsEpoch(groupId) > epoch && (alice.session as any).mlsEpoch(groupId) === (bob.session as any).mlsEpoch(groupId), "everyone awake to see it come");
      alice.session.sendMessage(`user:${bob.userId}`, { text: "from the one you know" });
      await waitFor(() => bob.texts(chat).includes("from the one you know"), "delivery to bob's laptop");
      const known = await previewPush(extension(phone), phone.serverId, groupId, received(bob, "from the one you know").id);
      expect(known).toMatchObject({ body: "from the one you know", decrypted: true, sender: { id: alice.userId } });
      second.session.sendMessage(`user:${bob.userId}`, { text: "from the one you don't" });
      await waitFor(() => bob.texts(chat).includes("from the one you don't"), "delivery to bob's laptop");
      const unknown = await previewPush(extension(phone), phone.serverId, groupId, received(bob, "from the one you don't").id);
      expect(unknown).toMatchObject({ title: "alice", body: "New message", decrypted: false, chat: { id: alice.userId, name: "alice" } });
      expect(unknown.chat!.picture).toBeUndefined();
    } finally {
      second.client.stop();
    }
    expect(await kept()).toBe(before);

    // Back awake, the app takes the same steps itself, and holds what the preview read.
    await phone.open();
    await phone.online();
    await waitFor(() => phone.texts(chat).includes("from the one you don't"), "the phone to catch up");
    expect(phone.texts(chat)).toContain("while you slept");
    phone.client.stop();
    await alice.session.updateProfile({ avatar: null }, null);
  });

  it("follows a group it was let into, but not past a change to who's in it", async () => {
    const phone = await new TestApp("bob-pocket").open();
    await phone.login(server.url, "bob");
    const groupId = await alice.session.createGroup("Night shift", [bob.userId], false);
    const chat = `group:${groupId}`;
    alice.session.sendMessage(chat, { text: "roll call" });
    await waitFor(() => phone.texts(chat).includes("roll call"), "delivery to the phone");
    phone.client.stop();
    await sleep(50);

    const session = alice.session as any;
    await session.withLock(groupId, () => session.commitWithRetry(groupId, async () => ({ kind: "update" })));
    alice.session.sendMessage(chat, { text: "still here?" });
    await waitFor(() => bob.texts(chat).includes("still here?"), "delivery to bob's laptop");
    const here = await previewPush(extension(phone), phone.serverId, groupId, received(bob, "still here?").id);
    expect(here).toMatchObject({ title: "Night shift", body: "alice: still here?", decrypted: true, group: { name: "Night shift" } });

    // Whether carol may be let in is the app's to check, with what it knows of the group, so the preview stops there.
    await alice.session.addMembers(groupId, [carol.userId]);
    alice.session.sendMessage(chat, { text: "meet carol" });
    await waitFor(() => bob.texts(chat).includes("meet carol"), "delivery to bob's laptop");
    const met = await previewPush(extension(phone), phone.serverId, groupId, received(bob, "meet carol").id);
    expect(met).toMatchObject({ title: "Night shift", body: "New message", decrypted: false });
  });
});

describe("administration", () => {
  it("bans a member, ending their access and cleaning up their devices", async () => {
    const mallory = await new TestApp("mallory").open();
    await mallory.register(invite, "mallory");
    await waitFor(() => alice.session.getUsers().some((user) => user.username === "mallory"), "alice to see mallory");
    const malloryId = mallory.userId;
    mallory.session.sendMessage(`user:${alice.userId}`, { text: "hello" });
    await waitFor(() => alice.texts(`user:${malloryId}`).includes("hello"), "first message");
    const groupId = alice.session.getConversations().find((item) => item.key === `user:${malloryId}`)!.groupId!;

    mallory.events.length = 0;
    await alice.session.banUser(malloryId);
    await waitFor(() => mallory.events.some((event) => event.type === "signed_out"), "mallory to be signed out");
    await waitFor(() => !((alice.session as any).treeUsers(groupId) as string[]).includes(malloryId), "mallory's leaves to be removed");
    mallory.client.stop();
    await expect(mallory.login(server.url, "mallory")).rejects.toThrow();
  });

  it("keeps a direct message with someone banned theirs on a device that comes later", async () => {
    const nina = await new TestApp("nina-laptop").open();
    await nina.register(invite, "nina");
    const omar = await new TestApp("omar-laptop").open();
    await omar.register(invite, "omar");
    const omarId = omar.userId;
    await waitFor(() => omar.session.getUsers().some((user) => user.id === nina.userId), "omar to see nina");
    omar.session.sendMessage(`user:${nina.userId}`, { text: "before the ban" });
    const key = `user:${omarId}`;
    await waitFor(() => nina.texts(key).includes("before the ban"), "omar's message");

    await alice.session.banUser(omarId);
    const phone = await new TestApp("nina-phone").open();
    await phone.login(server.url, "nina");
    await waitFor(() => phone.texts(key).includes("before the ban"), "omar's message on a new device", 30_000);
    expect(phone.session.getConversations().find((item) => item.key === key)?.title).toBe("omar");
    for (const app of [nina, omar, phone]) app.client.stop();
  });

  it("lists who is banned for admins, and lets them back in once unbanned", async () => {
    const pia = await new TestApp("pia-laptop").open();
    await pia.register(invite, "pia");
    const piaId = pia.userId;
    await waitFor(() => alice.session.getUsers().some((user) => user.id === piaId), "alice to see pia");
    pia.session.sendMessage(`user:${alice.userId}`, { text: "before the ban" });
    await waitFor(() => alice.texts(`user:${piaId}`).includes("before the ban"), "pia's first message");

    await alice.session.banUser(piaId);
    const bans = await alice.session.getBans();
    expect(bans[0]).toMatchObject({ userId: piaId, bannedBy: alice.userId });
    expect(bans[0]!.bannedAt).toBeGreaterThan(Date.now() - 60_000);
    pia.client.stop();

    await alice.session.unbanUser(piaId);
    expect((await alice.session.getBans()).some((ban) => ban.userId === piaId)).toBe(false);
    await waitFor(() => alice.session.getUsers().find((user) => user.id === piaId)?.banned === false, "alice to see pia unbanned");
    const back = await new TestApp("pia-phone").open();
    await back.login(server.url, "pia");
    back.session.sendMessage(`user:${alice.userId}`, { text: "after the unban" });
    await waitFor(() => alice.texts(`user:${piaId}`).includes("after the unban"), "pia's message after the unban", 30_000);
    alice.session.sendMessage(`user:${piaId}`, { text: "welcome back" });
    await waitFor(() => back.texts(`user:${alice.userId}`).includes("welcome back"), "alice's reply", 30_000);
    await waitFor(() => back.texts(`user:${alice.userId}`).includes("before the ban"), "what pia sent before the ban", 30_000);
    back.client.stop();
  });

  it("creates invite links that carry the community key and can be revoked", async () => {
    const link = await alice.session.createInvite(1, 3600);
    const preview = await alice.client.previewInvite(link);
    expect(preview.communityKey).toBeTruthy();
    expect(preview.setup).toBe(false);
    const invites = await alice.session.invites();
    const code = invites.find((item) => link.includes(item.code))!.code;
    await alice.session.revokeInvite(code);
    await expect(alice.client.previewInvite(link)).rejects.toThrow();
  });
});

describe("deleting an account", () => {
  it("erases it, signs out its other devices, and leaves what it sent readable", async () => {
    const zoe = await new TestApp("zoe-laptop").open();
    await zoe.register(invite, "zoe");
    const zoeId = zoe.userId;
    const zoePhone = await new TestApp("zoe-phone").open();
    await zoePhone.login(server.url, "zoe");
    const yara = await new TestApp("yara-laptop").open();
    await yara.register(invite, "yara");
    await waitFor(() => yara.session.getUsers().some((user) => user.id === zoeId), "yara to see zoe");
    zoe.session.sendMessage(`user:${yara.userId}`, { text: "keep this" });
    const key = `user:${zoeId}`;
    await waitFor(() => yara.texts(key).includes("keep this"), "zoe's message");
    await waitFor(() => zoePhone.texts(`user:${yara.userId}`).includes("keep this"), "zoe's message on her phone");
    const groupId = yara.session.getConversations().find((item) => item.key === key)!.groupId!;

    await expect(zoe.client.deleteAccount(zoe.serverId, "not my password")).rejects.toThrow();
    expect(zoe.client.listServers()).toHaveLength(1);

    zoe.events.length = 0;
    await zoe.client.deleteAccount(zoe.serverId, "correct horse battery");
    expect(zoe.client.listServers()).toEqual([]);
    expect(zoe.events.some((event) => event.type === "signed_out")).toBe(false);

    // Nothing is erased on the server's word: the phone is signed out, and keeps what it has.
    await waitFor(() => zoePhone.events.some((event) => event.type === "signed_out" && event.reason === "account_deleted"), "the phone to be signed out");
    expect(zoePhone.texts(`user:${yara.userId}`)).toContain("keep this");

    await waitFor(() => yara.session.getUsers().find((user) => user.id === zoeId)?.deleted === true, "yara to see the account go");
    expect(yara.session.getUsers().find((user) => user.id === zoeId)).toMatchObject({ displayName: "Deleted account", username: "", avatar: null, bio: "" });
    expect(yara.session.getConversations().find((item) => item.key === key)?.title).toBe("Deleted account");
    expect(yara.texts(key)).toEqual(["keep this"]);
    await waitFor(() => !((yara.session as any).treeUsers(groupId) as string[]).includes(zoeId), "zoe's leaves to be removed");

    // A device that comes later still reads it, checked against the devices the account had.
    const yaraPhone = await new TestApp("yara-phone").open();
    await yaraPhone.login(server.url, "yara");
    await waitFor(() => yaraPhone.texts(key).includes("keep this"), "zoe's message on a new device", 30_000);
    expect(yaraPhone.session.getConversations().find((item) => item.key === key)?.title).toBe("Deleted account");

    // Nobody can sign in to it, and its name is free for someone else.
    const again = await new TestApp("zoe-again").open();
    await expect(again.login(server.url, "zoe")).rejects.toThrow();
    await again.register(invite, "zoe");
    expect(again.userId).not.toBe(zoeId);
    for (const app of [zoe, zoePhone, yara, yaraPhone, again]) app.client.stop();
  });
});

describe("reporting someone", () => {
  it("tells the admins whom and why, once, and nothing else", async () => {
    const quinn = await new TestApp("quinn-laptop").open();
    await quinn.register(invite, "quinn");
    const rex = await new TestApp("rex-laptop").open();
    await rex.register(invite, "rex");
    await waitFor(() => quinn.session.getUsers().some((user) => user.id === rex.userId), "quinn to see rex");

    await quinn.session.reportUser(rex.userId, "harassment");
    expect(quinn.session.getPreferences().reported).toEqual([rex.userId]);
    await expect(quinn.session.reportUser(rex.userId, "spam")).rejects.toThrow("already");
    await expect(quinn.session.getReports()).rejects.toThrow();
    // Quinn's other devices know too, so none offers to report rex again.
    const quinnPhone = await new TestApp("quinn-phone").open();
    await quinnPhone.login(server.url, "quinn");
    await waitFor(() => quinnPhone.session.getPreferences().reported?.includes(rex.userId) ?? false, "quinn's phone to know rex was reported");
    quinnPhone.client.stop();

    const reports = await alice.session.getReports();
    expect(reports.find((report) => report.userId === rex.userId)).toMatchObject({ count: 1, reasons: ["harassment"] });
    await alice.session.dismissReports(rex.userId);
    expect((await alice.session.getReports()).some((report) => report.userId === rex.userId)).toBe(false);
    for (const app of [quinn, rex]) app.client.stop();
  });
});

describe("seeing what the server keeps", () => {
  it("shows the account's own data in plain words, with nothing to guess the password from", async () => {
    const wren = await new TestApp("wren-laptop").open();
    await wren.register(invite, "wren");
    const wrenPhone = await new TestApp("wren-phone").open();
    await wrenPhone.login(server.url, "wren");
    await waitFor(() => wren.session.getUsers().some((user) => user.id === alice.userId), "wren to see alice");
    wren.session.sendMessage(`user:${alice.userId}`, { text: "what does the server know?" });
    await waitFor(() => alice.texts(`user:${wren.userId}`).includes("what does the server know?"), "wren's message");
    // Someone reported wren, which wren shouldn't learn from this.
    await alice.session.reportUser(wren.userId, "harassment");

    const exported = await wren.session.exportServerData();
    expect(exported.fileName).toMatch(/^zuna-[\w.-]+-wren-\d{4}-\d{2}-\d{2}\.json$/);
    const raw = JSON.parse(exported.json);
    expect(raw.account).toMatchObject({ id: wren.userId, username: "wren" });
    expect(raw.devices).toHaveLength(2);
    expect(raw.sign_in.auth_hash_size).toBeGreaterThan(0);
    for (const secret of ["\"auth_hash\"", "\"recovery_hash\"", "\"sealed_secret\"", "\"sealed_key\"", "\"code\"", "\"handle\"", "harassment", (wren.session as any).api.token, (wrenPhone.session as any).api.token]) {
      expect(exported.json).not.toContain(secret);
    }

    const section = (id: string) => exported.sections.find((item) => item.id === id)!;
    expect(exported.sections.map((item) => item.id)).toEqual(["account", "sign-in", "devices", "conversations", "vault", "files", "sending", "keys", "not-kept"]);
    expect(section("account").rows.find((row) => row.label === "Username")).toMatchObject({ value: "@wren", kind: "readable" });
    expect(section("account").rows.find((row) => row.label === "Profile")?.kind).toBe("encrypted");
    expect(section("account").rows.find((row) => row.label === "Reports about you")).toMatchObject({ value: "Left out", kind: "withheld" });
    expect(section("sign-in").rows.filter((row) => row.kind === "withheld")).toHaveLength(4);
    const devices = section("devices").rows;
    expect(devices).toHaveLength(2);
    expect(devices[0]!.label).toMatch(/this device/i);
    const chat = section("conversations").rows.find((row) => row.label === "Direct message with @alice")!;
    expect(chat.kind).toBe("readable");
    expect(chat.note).toContain(`On your devices: “${wren.session.getUsers().find((user) => user.id === alice.userId)!.displayName}”`);
    expect(chat.note).toMatch(/\d+ messages? \([\d.]+ (bytes|KB), encrypted\)/);
    expect(section("sending").rows[0]!.value).not.toBe("None kept");
    expect(section("not-kept").rows.every((row) => row.kind === "none")).toBe(true);

    // Each sees only their own.
    const theirs = JSON.parse((await alice.session.exportServerData()).json);
    expect(theirs.account.id).toBe(alice.userId);
    expect(theirs.devices.map((device: { id: string }) => device.id)).not.toContain((wren.session as any).account.deviceId);
    await alice.session.dismissReports(wren.userId);
    for (const app of [wren, wrenPhone]) app.client.stop();
  });
});

describe("sessions end cleanly", () => {
  it("erases local data when signing out of a server", async () => {
    const temp = await new TestApp("temp").open();
    await temp.register(invite, "temporary");
    const serverId = temp.serverId;
    await temp.client.leaveServer(serverId);
    expect(temp.client.listServers()).toEqual([]);
    expect(() => temp.client.session(serverId)).toThrow();
  });
});
