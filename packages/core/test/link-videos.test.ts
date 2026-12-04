// A link's video, sent as a file of the message above its preview: the sender's device
// downloads it, as it fetched the preview, and whoever it goes to plays it from the server,
// end to end through a real one. Streamable here is a stand-in, as the tests reach no site.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WebAdapter } from "../src/links";
import type { CoreEvent, MessageView } from "../src/types";
import { loadCrypto, TestApp, TestServer, waitFor } from "./helpers";

const LINK = "https://streamable.com/abc";
const API = "https://api.streamable.com/videos/abc";
const MP4 = "https://cdn.streamable.example/video/mp4/abc.mp4?Expires=1&Signature=x";
const video = new Uint8Array(1_500_000).map((_, i) => (i * 13 + (i >> 9)) & 255);

/** Streamable as the sender's device reaches it: its API, and its files, which can be taken away. */
function streamable(): WebAdapter & { fetched: string[]; downloaded: string[]; files: Map<string, Uint8Array>; answer: Record<string, unknown> } {
  const fetched: string[] = [];
  const downloaded: string[] = [];
  const files = new Map([[MP4, video]]);
  const answer: Record<string, unknown> = {
    status: 2,
    title: "Puppy!",
    files: { mp4: { status: 2, url: MP4, width: 848, height: 480, size: video.length, duration: 5.78 } },
  };
  return {
    fetched,
    downloaded,
    files,
    answer,
    async fetch(url) {
      fetched.push(url);
      if (url !== API) throw new Error(`nothing at ${url}`);
      return { url, type: "application/json", body: new TextEncoder().encode(JSON.stringify(answer)) };
    },
    async shrinkImage() {
      return null;
    },
    async download(url, maxBytes) {
      const file = files.get(url);
      if (!file || file.length > maxBytes) throw new Error("The file isn't available.");
      downloaded.push(url);
      return { url, type: "video/mp4", file: new Blob([file], { type: "video/mp4" }) };
    },
  };
}

let server: TestServer;
let alice: TestApp;
let bob: TestApp;
let web: ReturnType<typeof streamable>;
let toBob = "";

/** The latest state of a message, found by its text. */
const latest = (app: TestApp, text: string): MessageView | undefined =>
  app.events
    .filter((event): event is Extract<CoreEvent, { type: "message" }> => event.type === "message" && event.message.text === text)
    .map((event) => event.message)
    .at(-1);

const arrived = async (text: string): Promise<MessageView> => {
  await waitFor(() => latest(bob, text)?.status === "sent", `bob to get "${text}"`);
  await waitFor(() => latest(alice, text)?.status === "sent", `alice's "${text}" to be sent`);
  return latest(bob, text)!;
};

beforeAll(async () => {
  loadCrypto();
  server = new TestServer();
  await server.start();
  web = streamable();
  alice = new TestApp("alice");
  alice.web = web;
  await alice.open();
  await alice.register(server.setupLink, "alice");
  bob = await new TestApp("bob").open();
  await bob.register(await alice.session.createInvite(0, 0), "bob");
  await waitFor(() => alice.session.getUsers().length === 2, "alice to see bob");
  toBob = `user:${bob.userId}`;
});

afterAll(async () => {
  for (const app of [alice, bob]) app?.client.stop();
  await server?.stop();
});

describe("a link's video", () => {
  it("goes as a file of the message above its preview, which keeps the link but not its picture, and plays from the server", async () => {
    const text = `look ${LINK}`;
    const image = { data: "data:image/jpeg;base64,AAAA", width: 1, height: 1 };
    alice.session.sendMessage(toBob, { text, preview: { url: LINK, title: "Watch Puppy! | Streamable", siteName: "Streamable", image } }, { linkVideo: true });
    const message = await arrived(text);
    expect(message.preview).toEqual({ url: LINK, title: "Watch Puppy! | Streamable", siteName: "Streamable" });
    expect(message.attachments).toHaveLength(1);
    expect(message.attachments[0]).toMatchObject({ name: "Puppy!.mp4", mime: "video/mp4", size: video.length, width: 848, height: 480, duration: 5.78 });
    const blob = await bob.session.downloadFile(message.attachments[0]!);
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(video);
    // Alice's own copy showed the video on its way, before it had gone up.
    const shown = alice.events.filter((event): event is Extract<CoreEvent, { type: "message" }> => event.type === "message" && event.message.text === text).map((event) => event.message);
    expect(shown.some((view) => view.status === "sending" && view.attachments[0]?.fileId === "" && view.attachments[0]?.mime === "video/mp4" && view.preview?.url === LINK && !view.preview.image)).toBe(true);
    expect(latest(alice, text)!.attachments[0]!.fileId).toBe(message.attachments[0]!.fileId);
  });

  it("is found for a link whose preview was still being made as it was sent", async () => {
    const text = `and again ${LINK}`;
    const before = web.downloaded.length;
    alice.session.sendMessage(toBob, { text }, { previewUrl: LINK, linkVideo: true });
    const message = await arrived(text);
    expect(web.downloaded.length).toBe(before + 1);
    expect(message.attachments[0]).toMatchObject({ mime: "video/mp4", size: video.length });
    // With no preview yet, the card under it is made from what Streamable said.
    expect(message.preview).toEqual({ url: LINK, siteName: "Streamable", title: "Puppy!" });
  });

  it("leaves the message with its preview when the video can't be had or is over the server's limit", async () => {
    web.files.delete(MP4);
    const gone = `gone ${LINK}`;
    alice.session.sendMessage(toBob, { text: gone, preview: { url: LINK, title: "Gone" } }, { linkVideo: true });
    const plain = await arrived(gone);
    expect(plain.attachments).toEqual([]);
    expect(plain.preview).toMatchObject({ url: LINK, title: "Gone" });
    expect(latest(alice, gone)!.preview).toMatchObject({ title: "Gone" });

    web.files.set(MP4, video);
    (web.answer.files as { mp4: { size: number } }).mp4.size = 101 << 20;
    const big = `too big ${LINK}`;
    const before = web.downloaded.length;
    alice.session.sendMessage(toBob, { text: big, preview: { url: LINK, title: "Big" } }, { linkVideo: true });
    expect((await arrived(big)).preview).toMatchObject({ title: "Big" });
    expect(web.downloaded.length).toBe(before);
    (web.answer.files as { mp4: { size: number } }).mp4.size = video.length;
  });

  it("isn't looked for with the setting off, without a preview, which is the person's say that the link is fetched, or from the share extension", async () => {
    const before = web.fetched.length;
    const off = `setting off ${LINK}`;
    alice.session.sendMessage(toBob, { text: off, preview: { url: LINK, title: "Off" } });
    expect((await arrived(off)).preview).toMatchObject({ title: "Off" });
    const bare = `no preview ${LINK}`;
    alice.session.sendMessage(toBob, { text: bare }, { linkVideo: true });
    expect((await arrived(bare)).attachments).toEqual([]);
    const shared = `shared ${LINK}`;
    await alice.session.sendNow(toBob, [], { text: shared, preview: { url: LINK, title: "Shared" } });
    expect((await arrived(shared)).preview).toMatchObject({ title: "Shared" });
    expect(web.fetched.length).toBe(before);
  });
});
