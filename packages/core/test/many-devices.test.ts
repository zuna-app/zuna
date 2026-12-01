// A group of people who each use several devices. With hybrid keys a group's tree takes
// about 10 KB a device, and the commit that starts it a key package of 13.8 KB for each,
// which the server's limit on a commit's size has to make room for (docs/POST_QUANTUM.md).

import { afterAll, beforeAll, describe, it } from "vitest";
import { TestApp, TestServer, loadCrypto, waitFor } from "./helpers";

const PEOPLE = 6;
const DEVICES_EACH = 4;

let server: TestServer;
/** Each person's devices, the first of which signed up. */
const people: TestApp[][] = [];

beforeAll(async () => {
  loadCrypto();
  server = new TestServer({ tokenScale: 10 });
  await server.start();
  let invite = "";
  for (let n = 0; n < PEOPLE; n++) {
    const name = `person${n}`;
    const first = await new TestApp(`${name}-laptop`).open();
    if (invite) {
      await first.register(invite, name);
    } else {
      await first.register(server.setupLink, name);
      invite = await first.session.createInvite(0, 0);
    }
    const devices = [first];
    for (let device = 1; device < DEVICES_EACH; device++) {
      const more = await new TestApp(`${name}-device${device}`).open();
      await more.login(server.url, name);
      devices.push(more);
    }
    people.push(devices);
  }
  await waitFor(() => people[0]![0]!.session.getUsers().length === PEOPLE, "everyone to be listed");
});

afterAll(async () => {
  for (const app of people.flat()) app.client.stop();
  await server?.stop();
});

describe("people with several devices each", () => {
  it("start a group of twenty devices, add four more, and all of them read it", async () => {
    const owner = people[0]![0]!;
    const starting = people.slice(0, PEOPLE - 1);
    const last = people[PEOPLE - 1]!;
    // One commit adds all twenty devices, which a limit of 8 KiB a device refused past sixteen.
    const groupId = await owner.session.createGroup(
      "Everyone's devices",
      starting.slice(1).map((devices) => devices[0]!.userId),
      false,
    );
    const chat = `group:${groupId}`;
    for (const app of starting.flat()) {
      await waitFor(() => app.session.getConversations().some((item) => item.key === chat), `${app.name} to have the group`);
    }
    await owner.session.addMembers(groupId, [last[0]!.userId]);
    for (const app of last) {
      await waitFor(() => app.session.getConversations().some((item) => item.key === chat), `${app.name} to have the group`);
    }
    const sender = last[DEVICES_EACH - 1]!;
    await sender.session.sendMessage(chat, { text: "from the newest device" });
    for (const app of people.flat()) {
      await waitFor(() => app.texts(chat).includes("from the newest device"), `${app.name} to have the message`);
    }
  });
});
