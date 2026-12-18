// Roles of a server's own making, and what everyone may do by them (docs/PERMISSIONS.md):
// each a promise the apps keep, or an attack they turn away.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Api, decode } from "../src/api";
import { openRoleDetails, sealRoleDetails } from "../src/roles";
import type { CoreEvent, MessageView, Permission } from "../src/types";
import { loadCrypto, sleep, TestApp, TestServer, waitFor } from "./helpers";

let server: TestServer;
let alice: TestApp;
let bob: TestApp;
let carol: TestApp;
let invite = "";

const received = (app: TestApp, text: string): MessageView | undefined =>
  app.events
    .filter((event): event is Extract<CoreEvent, { type: "message" }> => event.type === "message")
    .map((event) => event.message)
    .filter((message) => message.text === text && message.status === "sent")
    .at(-1);
const joined = (app: TestApp, id: string) => !!app.session.getChannels().find((item) => item.id === id)?.conversation?.ready;
const sees = (app: TestApp, id: string) => app.session.getChannels().some((item) => item.id === id);
const roleOf = (app: TestApp, userId: string) => app.session.getUsers().find((user) => user.id === userId)?.role;
const memberMay = (): Permission[] => alice.session.getRoles().find((role) => role.id === "member")!.permissions;
const warnings = (app: TestApp) => app.events.filter((event) => event.type === "security");
const tree = (app: TestApp, id: string) => (app.session as unknown as { treeUsers(group: string): string[] }).treeUsers(id);

/** Holds every app's requests to one of the server's paths until let go, as a slow network might. */
function holding(path: string): () => void {
  const real = globalThis.fetch;
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname === path) await gate;
    return real(input, init);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = real;
    release();
  };
}

/**
 * Signs alice in on a new device while the server's answers to `path` are held back, and lets them
 * go once it has held a channel's keys and looked at who's in it, as someone coming back into it has it do.
 */
async function newDeviceWithout(path: string, channelId: string): Promise<TestApp> {
  const device = await new TestApp("alice-new").open();
  const release = holding(path);
  try {
    const signingIn = device.login(server.url, "alice");
    const session = () =>
      device.session as unknown as {
        hasMlsGroup(id: string): boolean;
        rolesRead: boolean;
        api: Api;
        applyGroup(group: Awaited<ReturnType<Api["group"]>>): void;
        withLock<T>(id: string, run: () => Promise<T>): Promise<T>;
        reconcile(id: string): Promise<void>;
      };
    await waitFor(() => !!device.serverId && session().hasMlsGroup(channelId), "the new device to come into the channel", 15_000);
    // With everything but what's held back, which comes right after the roles at the start.
    if (path !== "/api/roles") await waitFor(() => session().rolesRead, "the new device to have the roles", 15_000);
    session().applyGroup(await session().api.group(channelId));
    await session().withLock(channelId, () => session().reconcile(channelId));
    await sleep(3_000);
    release();
    await signingIn;
  } finally {
    release();
  }
  return device;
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
  carol = await new TestApp("carol").open();
  await carol.register(invite, "carol");
  await waitFor(() => alice.session.getUsers().length === 3, "alice to see everyone");
});

afterAll(async () => {
  for (const app of [alice, bob, carol]) app?.client.stop();
  await server?.stop();
});

describe("roles", () => {
  it("are listed to everyone in their order, their names and colours sealed from the server", async () => {
    expect(bob.session.getRoles().map((role) => role.builtin)).toEqual(["owner", "admin", "member"]);
    const id = await alice.session.createRole({ name: "Moderators", colour: 3, permissions: ["members.ban"] });
    await waitFor(() => bob.session.getRoles().some((role) => role.id === id && role.name === "Moderators"), "bob to see the role");
    const role = bob.session.getRoles().find((item) => item.id === id)!;
    expect(role).toMatchObject({ builtin: null, colour: 3, position: 2, permissions: ["members.ban"], unreadable: false });

    // The server holds what it may do and its place, never what it's called.
    const api = new Api(server.url);
    api.token = (bob.session as unknown as { account: { token: string } }).account.token;
    const listed = (await api.roles()).find((item) => item.id === id)!;
    expect(new TextDecoder().decode(decode(listed.details!))).not.toContain("Moderators");

    await alice.session.updateRole(id, { name: "Mods" });
    await waitFor(() => bob.session.getRoles().find((item) => item.id === id)?.name === "Mods", "bob to see it renamed");
    await alice.session.deleteRole(id);
    await waitFor(() => !bob.session.getRoles().some((item) => item.id === id), "bob to see it gone");
  });

  it("are only named by the owner's or an admin's device", async () => {
    const id = await alice.session.createRole({ name: "Real", permissions: [] });
    await waitFor(() => bob.session.getRoles().some((role) => role.id === id && role.name === "Real"), "bob to see the role");
    // Carol has the community key, but isn't an admin: what she signs isn't taken.
    const account = (carol.session as unknown as { account: { core: { communityKey: Uint8Array }; userId: string; deviceId: string; deviceSecret: Uint8Array } }).account;
    const forged = sealRoleDetails(account.core.communityKey, id, { name: "Forged", colour: 1 }, 99, { userId: account.userId, deviceId: account.deviceId }, account.deviceSecret);
    expect(openRoleDetails(account.core.communityKey, id, forged)).not.toBeNull();
    // The owner's app is made to send them: the server takes the owner's request, but every app checks who signed what's inside.
    await alice.session.api.updateRole(id, { details: forged });
    await (bob.session as unknown as { syncRoles(): Promise<void> }).syncRoles();
    expect(bob.session.getRoles().find((role) => role.id === id)?.name).toBe("Real");
    await alice.session.deleteRole(id);
  });

  it("say what everyone may do, which the apps read and work out none of", async () => {
    expect(bob.session.getSelf().may).not.toContain("channels.manage");
    expect(bob.session.getSelf().may).not.toContain("roles.manage");
    expect(alice.session.getSelf().may).toContain("roles.manage");
    await expect(bob.session.createChannel({ type: "text", name: "nope" })).rejects.toThrow();

    // Given a role that may manage channels, bob makes one, and everyone takes its name from him.
    const builders = await alice.session.createRole({ name: "Builders", permissions: [...memberMay(), "channels.manage"] });
    await alice.session.setServerRole(bob.userId, builders);
    await waitFor(() => bob.session.getSelf().may.includes("channels.manage"), "bob to hear he may manage channels");
    const id = await bob.session.createChannel({ type: "text", name: "workshop" });
    await waitFor(() => carol.session.getChannels().find((item) => item.id === id)?.name === "workshop", "carol to take its name from bob");
    await bob.session.deleteChannel(id);
    await alice.session.setServerRole(bob.userId, "member");
    await alice.session.deleteRole(builders);
  });

  it("are in an order: someone acts on another only from a role above theirs", async () => {
    await alice.session.setServerRole(bob.userId, "admin");
    await waitFor(() => roleOf(carol, bob.userId) === "admin", "carol to hear bob is an admin");
    const users = (app: TestApp) => Object.fromEntries(app.session.getUsers().map((user) => [user.id, user.outranked]));
    expect(users(alice)).toMatchObject({ [bob.userId]: true, [carol.userId]: true, [alice.userId]: false });
    await waitFor(() => users(bob)[carol.userId] === true, "bob to outrank carol");
    expect(users(bob)[alice.userId]).toBe(false);
    expect(users(carol)[bob.userId]).toBe(false);
    // An admin can't give Admin, which is the owner's to give.
    await expect(bob.session.setServerRole(carol.userId, "admin")).rejects.toThrow();
    await alice.session.setServerRole(bob.userId, "member");
  });
});

describe("a channel for some roles", () => {
  it("is seen and joined by its roles alone, and whoever stops holding one is taken out", async () => {
    const staff = await alice.session.createRole({ name: "Staff", permissions: memberMay() });
    const id = await alice.session.createChannel({ type: "text", name: "staff-room", permissions: { member: { allowed: [], refused: ["channel.view"] }, [staff]: { allowed: ["channel.view"], refused: [] } } });
    await alice.session.setServerRole(carol.userId, staff);
    await waitFor(() => joined(carol, id), "carol, staff, to come in", 15_000);
    expect(sees(bob, id)).toBe(false);
    // What the log says last is only about the channel bob doesn't see: he's given none of it, and still reads
    // the log as far as it's come, so that what comes to him after isn't held back waiting for it.
    await alice.session.setChannelPermissions(id, { member: { allowed: [], refused: ["channel.view"] }, [staff]: { allowed: ["channel.view"], refused: ["messages.pin"] } });
    const behind = (app: TestApp) => (app.session as unknown as { rulesBehind(): boolean }).rulesBehind();
    await waitFor(() => (bob.session as unknown as { rulesWanted: number }).rulesWanted >= (alice.session as unknown as { rules: { head: number } }).rules.head, "bob to hear the log moved", 15_000);
    await waitFor(() => !behind(bob), "bob to read the log as far as it's come", 15_000);
    alice.session.sendMessage(`group:${id}`, { text: "staff only" });
    await waitFor(() => !!received(carol, "staff only"), "carol to read it");

    // No longer staff, carol is taken out, and reads nothing new.
    await alice.session.setServerRole(carol.userId, "member");
    const tree = () => (alice.session as unknown as { treeUsers(group: string): string[] }).treeUsers(id);
    await waitFor(() => !tree().includes(carol.userId), "carol's keys to be taken back", 15_000);
    await waitFor(() => !sees(carol, id), "carol to stop seeing it");
    alice.session.sendMessage(`group:${id}`, { text: "after carol" });
    await waitFor(() => !!received(alice, "after carol"), "alice to send it");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(received(carol, "after carol")).toBeUndefined();
    await alice.session.deleteChannel(id);
    await alice.session.deleteRole(staff);
  });

  it("lets whoever's role may moderate there delete someone else's message, and nobody else", async () => {
    const id = await alice.session.createChannel({ type: "text", name: "moderated" });
    await waitFor(() => joined(bob, id) && joined(carol, id), "bob and carol to come in", 15_000);
    carol.session.sendMessage(`group:${id}`, { text: "a message to moderate" });
    await waitFor(() => !!received(bob, "a message to moderate"), "bob to read it");
    const message = received(bob, "a message to moderate")!;
    expect(bob.session.getChannels().find((item) => item.id === id)?.conversation?.may).not.toContain("messages.moderate");
    await expect(bob.session.deleteMessage(id, message.id)).rejects.toThrow();

    const mods = await alice.session.createRole({ name: "Mods", permissions: [...memberMay(), "messages.moderate"] });
    await alice.session.setServerRole(bob.userId, mods);
    await waitFor(() => !!bob.session.getChannels().find((item) => item.id === id)?.conversation?.may.includes("messages.moderate"), "bob to hear he may moderate");
    await waitFor(() => carol.session.getUsers().find((user) => user.id === bob.userId)?.role === mods, "carol to hear bob's role");
    await bob.session.deleteMessage(id, message.id);
    await waitFor(
      () => carol.events.some((event) => event.type === "message" && event.message.id === message.id && event.message.deletedAt !== null),
      "carol's copy to be erased",
    );
    await alice.session.setServerRole(bob.userId, "member");
    await alice.session.deleteChannel(id);
    await alice.session.deleteRole(mods);
  });

  it("holds slow mode for everyone whose role isn't exempt", async () => {
    const id = await alice.session.createChannel({ type: "text", name: "slow", slowMode: 3600 });
    await waitFor(() => joined(bob, id), "bob to come in", 15_000);
    const conversation = (app: TestApp) => app.session.getChannels().find((item) => item.id === id)?.conversation;
    expect(conversation(alice)?.may).toContain("slow.exempt");
    expect(conversation(bob)?.may).not.toContain("slow.exempt");
    const exempt = await alice.session.createRole({ name: "Regulars", permissions: [...memberMay(), "slow.exempt"] });
    await alice.session.setServerRole(bob.userId, exempt);
    await waitFor(() => !!conversation(bob)?.may.includes("slow.exempt"), "bob to hear he's exempt");
    bob.session.sendMessage(`group:${id}`, { text: "first" });
    bob.session.sendMessage(`group:${id}`, { text: "second" });
    await waitFor(() => !!received(alice, "first") && !!received(alice, "second"), "alice to read both");
    expect(conversation(bob)?.slowUntil).toBe(0);
    await alice.session.setServerRole(bob.userId, "member");
    await alice.session.deleteChannel(id);
    await alice.session.deleteRole(exempt);
  });

  it("takes nobody out by their role on a device that hasn't read the roles yet", async () => {
    const id = await alice.session.createChannel({ type: "text", name: "lobby" });
    await waitFor(() => joined(bob, id) && joined(carol, id), "bob and carol to come in", 15_000);
    const before = [alice, bob, carol].map((app) => warnings(app).length);
    // Until then, what roles hold is nothing it knows, which isn't that nobody but the owner and admins sees a channel.
    const device = await newDeviceWithout("/api/roles", id);
    await sleep(3_000);
    expect([alice, bob, carol].map((app, i) => warnings(app).slice(before[i]))).toEqual([[], [], []]);
    expect(tree(device, id)).toEqual(expect.arrayContaining([alice.userId, bob.userId, carol.userId]));
    device.client.stop();
    await alice.session.deleteChannel(id);
  });

  it("takes nobody out by what a channel says of their role, on a device that hasn't read the channels yet", async () => {
    // A role that sees no channel but the one that says it does.
    const guests = await alice.session.createRole({ name: "Guests", permissions: memberMay().filter((name) => name !== "channel.view") });
    const id = await alice.session.createChannel({ type: "text", name: "guest-room", permissions: { [guests]: { allowed: ["channel.view"], refused: [] } } });
    await alice.session.setServerRole(carol.userId, guests);
    await waitFor(() => joined(carol, id) && joined(bob, id), "carol, a guest, and bob to come in", 15_000);
    const before = [alice, bob, carol].map((app) => warnings(app).length);
    const device = await newDeviceWithout("/api/channels", id);
    await sleep(3_000);
    expect([alice, bob, carol].map((app, i) => warnings(app).slice(before[i]))).toEqual([[], [], []]);
    expect(tree(device, id)).toEqual(expect.arrayContaining([alice.userId, bob.userId, carol.userId]));
    device.client.stop();
    await alice.session.setServerRole(carol.userId, "member");
    await alice.session.deleteChannel(id);
    await alice.session.deleteRole(guests);
  });
});
