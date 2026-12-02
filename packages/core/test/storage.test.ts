// Where a server's disk stands reaches its admins' apps and nobody else's: as they connect, as
// it runs out, fills and has room again, and as someone is made an admin or stops being one.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CoreEvent } from "../src/types";
import { loadCrypto, TestApp, TestServer, waitFor } from "./helpers";

const GIB = 2 ** 30;
const TOTAL = 100 * GIB;

describe("the server's disk", () => {
  let dir = "";
  let disk = "";
  let server: TestServer;
  let alice: TestApp;
  let bob: TestApp;
  const setFree = (free: number) => writeFileSync(disk, `${free} ${TOTAL}`);
  const levels = (app: TestApp) =>
    app.events.filter((event): event is Extract<CoreEvent, { type: "storage" }> => event.type === "storage").map((event) => event.storage?.level ?? null);

  beforeAll(async () => {
    loadCrypto();
    dir = mkdtempSync(join(tmpdir(), "zuna-disk-"));
    disk = join(dir, "disk");
    setFree(3 * GIB);
    server = new TestServer({ disk });
    await server.start();
    alice = await new TestApp("alice").open();
    await alice.register(server.setupLink, "alice");
    bob = await new TestApp("bob").open();
    await bob.register(await alice.session.createInvite(0, 0), "bob");
  });

  afterAll(async () => {
    for (const app of [alice, bob]) app?.client.stop();
    await server?.stop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("is told to the admins as they connect, and to nobody else", async () => {
    await waitFor(() => alice.session.getStorage()?.level === "low", "alice to hear the disk is running out");
    expect(alice.session.getStorage()).toEqual({ free: 3 * GIB, total: TOTAL, level: "low" });
    expect(bob.session.getStorage()).toBeNull();
    expect(levels(bob).filter((level) => level !== null)).toEqual([]);
  });

  it("follows the disk as it fills and has room again", async () => {
    setFree(GIB / 2);
    await waitFor(() => alice.session.getStorage()?.level === "full", "alice to hear the disk is full");
    expect(alice.session.getStorage()!.free).toBe(GIB / 2);
    setFree(50 * GIB);
    await waitFor(() => alice.session.getStorage()?.level === "ok", "alice to hear there's room again");
    expect(levels(alice).filter((level, index, all) => level !== all[index - 1])).toEqual(["low", "full", "ok"]);
    expect(bob.session.getStorage()).toBeNull();
    expect(levels(bob).filter((level) => level !== null)).toEqual([]);
  });

  it("reaches someone made an admin, and leaves someone who's no longer one", async () => {
    setFree(2 * GIB);
    await waitFor(() => alice.session.getStorage()?.level === "low", "alice to hear the disk is running out again");
    await alice.session.setServerRole(bob.userId, "admin");
    await waitFor(() => bob.session.getStorage()?.level === "low", "bob, now an admin, to hear of the disk");
    setFree(GIB / 2);
    await waitFor(() => bob.session.getStorage()?.level === "full", "bob to hear the disk is full");
    await alice.session.setServerRole(bob.userId, "member");
    await waitFor(() => bob.session.getStorage() === null, "bob to forget the disk once he's no longer an admin");
    expect(levels(bob).at(-1)).toBeNull();
  });
});
