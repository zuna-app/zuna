// What the apps hold everyone to, for what's sealed and names nobody to the server, by the rules of its
// own time (docs/PERMISSIONS_PLAN.md, "Who holds whom to what"): each test an attack or a promise.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { previewPush } from "../src/push";
import type { CoreEvent, MessageView, Permission } from "../src/types";
import { loadCrypto, TestApp, TestServer, waitFor } from "./helpers";

let server: TestServer;
let alice: TestApp;
let bob: TestApp;
let invite = "";

const received = (app: TestApp, text: string): MessageView | undefined =>
  app.events
    .filter((event): event is Extract<CoreEvent, { type: "message" }> => event.type === "message")
    .map((event) => event.message)
    .filter((message) => message.text === text)
    .at(-1);
const joined = (app: TestApp, id: string) => !!app.session.getChannels().find((item) => item.id === id)?.conversation?.ready;
const shown = async (app: TestApp, id: string, text: string) => (await app.session.loadMessages(id)).messages.some((item) => item.text === text && item.status === "sent");
const memberMay = (): Permission[] => alice.session.getRoles().find((role) => role.id === "member")!.permissions;
const extension = (app: TestApp) => ({ db: app.db, deviceKey: app.deviceKey });

/** A changed app: what it holds its own person to, it doesn't, until it's put back. */
function changed(app: TestApp): () => void {
  const session = app.session as unknown as { assertMay: unknown };
  session.assertMay = () => undefined;
  return () => delete session.assertMay;
}

/** Sends a message and waits until the server has it, which an honest app would then show if it may. */
async function onServer(app: TestApp, id: string, text: string): Promise<string> {
  app.session.sendMessage(`group:${id}`, { text });
  let found = "";
  await waitFor(async () => {
    const own = received(app, text);
    if (own?.status === "sent") found = own.id;
    return !!found;
  }, `"${text}" to reach the server`);
  return found;
}

beforeAll(async () => {
  loadCrypto();
  server = new TestServer();
  await server.start();
  alice = await new TestApp("alice").open();
  await alice.register(server.setupLink, "alice");
  invite = await alice.session.createInvite(0, 0);
  bob = await new TestApp("bob").open();
  await bob.register(invite, "bob");
  await waitFor(() => alice.session.getUsers().length === 2, "alice to see bob");
});

afterAll(async () => {
  for (const app of [alice, bob]) app?.client.stop();
  await server?.stop();
});

describe("a read-only channel", () => {
  it("keeps what a changed app writes there out of sight, for a newcomer too, and tells no phone", async () => {
    const id = await alice.session.createChannel({ type: "text", name: "news" });
    await alice.session.setChannelPermissions(id, { member: { allowed: [], refused: ["messages.send"] } });
    await waitFor(() => joined(bob, id), "bob to come in", 15_000);
    await waitFor(() => bob.session.getChannels().find((item) => item.id === id)?.conversation?.may.includes("messages.send") === false, "bob to hear he may not write");

    // His own app refuses him.
    expect(() => bob.session.sendMessage(`group:${id}`, { text: "honest" })).toThrow();
    // Past the margin, so that it can't have crossed the change on the wire.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    // A changed one sends it anyway, which the server can't tell from anyone's.
    const honest = changed(bob);
    const messageId = await onServer(bob, id, "sneaky");
    honest();
    alice.session.sendMessage(`group:${id}`, { text: "from the owner" });
    await waitFor(() => shown(alice, id, "from the owner"), "alice's own to show");
    expect(await shown(alice, id, "sneaky")).toBe(false);
    expect(await previewPush(extension(alice), alice.serverId, id, messageId)).toMatchObject({ hidden: true });

    // Someone who comes later judges it the same, by the rules of its time.
    const carol = await new TestApp("carol").open();
    try {
      await carol.register(invite, "carol");
      await waitFor(() => joined(carol, id), "carol to come in", 15_000);
      await waitFor(() => shown(carol, id, "from the owner"), "carol to read the owner's", 15_000);
      expect(await shown(carol, id, "sneaky")).toBe(false);
    } finally {
      carol.client.stop();
    }
  }, 60_000);
});

describe("the rules of their time", () => {
  it("keeps what someone wrote while they could, and hides what they wrote after their role was taken", async () => {
    const id = await alice.session.createChannel({ type: "text", name: "writers" });
    await alice.session.setChannelPermissions(id, { member: { allowed: [], refused: ["messages.send"] } });
    const writers = await alice.session.createRole({ name: "Writers", permissions: memberMay() });
    await alice.session.setServerRole(bob.userId, writers);
    await waitFor(() => !!bob.session.getChannels().find((item) => item.id === id)?.conversation?.may.includes("messages.send"), "bob to hear he may write", 15_000);
    await onServer(bob, id, "while a writer");

    await alice.session.setServerRole(bob.userId, "member");
    await waitFor(() => bob.session.getChannels().find((item) => item.id === id)?.conversation?.may.includes("messages.send") === false, "bob to hear he may not");
    // Past the margin, so that it can't have crossed the change on the wire.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const honest = changed(bob);
    await onServer(bob, id, "after it was taken");
    honest();
    alice.session.sendMessage(`group:${id}`, { text: "marker" });
    await waitFor(() => shown(alice, id, "marker"), "alice's own to show");
    expect(await shown(alice, id, "while a writer")).toBe(true);
    expect(await shown(alice, id, "after it was taken")).toBe(false);
    await alice.session.deleteRole(writers);
  }, 60_000);

  it("lets through what crossed a change by less than the margin", async () => {
    const id = await alice.session.createChannel({ type: "text", name: "crossing" });
    await waitFor(() => joined(bob, id), "bob to come in", 15_000);
    const honest = changed(bob);
    // Taken and sent at once: it reaches the server within two seconds of the change.
    await alice.session.setChannelPermissions(id, { member: { allowed: [], refused: ["messages.send"] } });
    await onServer(bob, id, "just in time");
    honest();
    await waitFor(() => shown(alice, id, "just in time"), "alice to show what crossed the change", 15_000);
  }, 60_000);
});

describe("what changes a message", () => {
  it("changes nothing for a pin, a reaction or an edit someone's role couldn't make", async () => {
    const id = await alice.session.createChannel({ type: "text", name: "locked" });
    await waitFor(() => joined(bob, id), "bob to come in", 15_000);
    const messageId = await onServer(bob, id, "first version");
    await waitFor(() => shown(alice, id, "first version"), "alice to read it");
    await alice.session.setChannelPermissions(id, { member: { allowed: [], refused: ["messages.send", "messages.pin", "messages.react"] } });
    await waitFor(() => bob.session.getChannels().find((item) => item.id === id)?.conversation?.may.includes("messages.pin") === false, "bob to hear he may not pin");
    await new Promise((resolve) => setTimeout(resolve, 2500));

    await expect(bob.session.setPinned(id, messageId, true)).rejects.toThrow();
    await expect(bob.session.toggleReaction(id, messageId, "👍")).rejects.toThrow();
    const honest = changed(bob);
    await bob.session.setPinned(id, messageId, true);
    await bob.session.toggleReaction(id, messageId, "👍");
    bob.session.editMessage(id, messageId, "second version", {}, []);
    await waitFor(async () => (await bob.session.messageById(id, messageId))?.editedAt !== null, "the edit to go");
    honest();

    // Alice reads it again from the server, and none of it counts.
    alice.session.sendMessage(`group:${id}`, { text: "marker" });
    await waitFor(() => shown(alice, id, "marker"), "alice's own to show");
    const seen = (await alice.session.loadMessages(id)).messages.find((item) => item.id === messageId);
    expect(seen).toMatchObject({ text: "first version", pinnedAt: null, reactions: [] });
  }, 60_000);
});

describe("a group", () => {
  let dana: TestApp;
  let erin: TestApp;
  const conversation = (app: TestApp, id: string) => app.session.getConversations().find((item) => item.key === `group:${id}`);
  const inGroup = (app: TestApp, id: string) => !!conversation(app, id)?.ready;

  beforeAll(async () => {
    dana = await new TestApp("dana").open();
    await dana.register(invite, "dana");
    erin = await new TestApp("erin").open();
    await erin.register(invite, "erin");
    await waitFor(() => alice.session.getUsers().length >= 4, "alice to see dana and erin");
  });

  afterAll(() => {
    for (const app of [dana, erin]) app?.client.stop();
  });

  it("lets its members add people only while its roster says so, and they hand on no history", async () => {
    const id = await alice.session.createGroup("planning", [bob.userId], true);
    await waitFor(() => inGroup(bob, id), "bob to come in", 15_000);
    expect(conversation(bob, id)!.memberMay).toEqual(["send", "pin"]);
    expect(conversation(bob, id)!.may).not.toContain("group.add");
    await expect(bob.session.addMembers(id, [dana.userId])).rejects.toThrow();
    await onServer(alice, id, "before dana");

    await alice.session.setGroupMay(id, ["send", "pin", "add"]);
    await waitFor(() => !!conversation(bob, id)?.may.includes("group.add"), "bob to hear he may add people", 15_000);
    await bob.session.addMembers(id, [dana.userId]);
    await waitFor(() => inGroup(dana, id), "dana to come in", 15_000);
    bob.session.sendMessage(`group:${id}`, { text: "welcome dana" });
    await waitFor(() => shown(dana, id, "welcome dana"), "dana to read bob's welcome", 15_000);
    // Bob, who isn't an admin, hands on nothing from before, though the group shares its history.
    expect(await shown(dana, id, "before dana")).toBe(false);
  }, 60_000);

  it("keeps what a member wrote and pinned while they could, and nothing of what they did after", async () => {
    const id = await alice.session.createGroup("quiet", [bob.userId], false);
    await waitFor(() => inGroup(bob, id), "bob to come in", 15_000);
    const before = await onServer(bob, id, "while he could");
    await bob.session.setPinned(id, before, true);
    await waitFor(async () => (await alice.session.messageById(id, before))?.pinnedAt != null, "alice to see bob's pin", 15_000);

    await alice.session.setGroupMay(id, []);
    await waitFor(() => conversation(bob, id)?.may.includes("messages.send") === false, "bob to hear he may not write", 15_000);
    expect(conversation(bob, id)!.may).toEqual([]);
    expect(() => bob.session.sendMessage(`group:${id}`, { text: "honest" })).toThrow();
    // A changed app sends, and unpins, anyway: what it seals now is judged by the roster of its epoch.
    const honest = changed(bob);
    const after = await onServer(bob, id, "after it was taken");
    await bob.session.setPinned(id, before, false);
    honest();
    alice.session.sendMessage(`group:${id}`, { text: "marker" });
    await waitFor(() => shown(alice, id, "marker"), "alice's own to show");
    expect(await shown(alice, id, "while he could")).toBe(true);
    expect(await shown(alice, id, "after it was taken")).toBe(false);
    expect((await alice.session.messageById(id, before))?.pinnedAt).not.toBeNull();
    // Nor is a phone told of it.
    expect(await previewPush(extension(alice), alice.serverId, id, after)).toMatchObject({ hidden: true });
  }, 60_000);

  it("lets a member change its name only while its roster says so, and never how long messages last", async () => {
    const id = await alice.session.createGroup("named", [erin.userId], false);
    await waitFor(() => inGroup(erin, id), "erin to come in", 15_000);
    await expect(erin.session.updateGroupMeta(id, { name: "erin's" })).rejects.toThrow();

    await alice.session.setGroupMay(id, ["send", "pin", "details"]);
    await waitFor(() => !!conversation(erin, id)?.may.includes("group.details"), "erin to hear she may change it", 15_000);
    await erin.session.updateGroupMeta(id, { name: "renamed by erin" });
    await waitFor(() => conversation(alice, id)?.title === "renamed by erin", "alice to see erin's name for it", 15_000);
    await expect(erin.session.setDisappearing(id, 3600)).rejects.toThrow();

    // A changed app signs a timer with its name anyway: the name doesn't stand, nor the timer, as the timer is the admins'.
    const session = erin.session as unknown as { isGroupAdmin: unknown };
    session.isGroupAdmin = () => true;
    try {
      await erin.session.updateGroupMeta(id, { name: "and a timer", disappearAfter: 3600 });
    } finally {
      delete session.isGroupAdmin;
    }
    alice.session.sendMessage(`group:${id}`, { text: "marker" });
    await waitFor(() => shown(alice, id, "marker"), "alice's own to show");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(conversation(alice, id)).toMatchObject({ title: "renamed by erin", disappearAfter: 0 });
  }, 60_000);
});
