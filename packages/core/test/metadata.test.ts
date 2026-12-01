// Metadata taken out of files before they're sent. The fixtures are tiny pictures,
// films and drawings made with ffmpeg, sips, cwebp and AVFoundation, then given
// metadata with exiftool: a place, a camera, a serial number, dates, a program,
// XMP, IPTC and comments, every value starting "ZunaTest". timed.mov has a track
// of places, one a frame, as cameras write. drawing.svg and illustrator.svg are
// written as Inkscape and Illustrator write them.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { withoutMetadata, type ByteSource } from "../src/metadata";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/metadata/${name}`, import.meta.url)));

const memory = (bytes: Uint8Array): ByteSource => ({ size: bytes.length, read: async (start, end) => bytes.subarray(start, end) });

const MIMES: Record<string, string> = {
  jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", heic: "image/heic", avif: "image/avif",
  mp4: "video/mp4", mov: "video/quicktime", "3gp": "video/3gpp", mkv: "video/x-matroska", webm: "video/webm", svg: "image/svg+xml",
};

async function clean(name: string, mime = MIMES[name.split(".").pop()!]!): Promise<{ before: Uint8Array; after: Uint8Array }> {
  const before = fixture(name);
  const cleaned = await withoutMetadata(memory(before), mime, name);
  return { before, after: await cleaned.read(0, cleaned.size) };
}

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");
const has = (bytes: Uint8Array, needle: string | number[]) => Buffer.from(bytes).includes(typeof needle === "string" ? Buffer.from(needle, "latin1") : Buffer.from(needle));

/** Exif that says only that the picture is turned a quarter right, as written in its place. */
const TURNED = [0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6];

describe("taking metadata out of a file", () => {
  it.each(["photo.jpg", "photo.png", "photo.webp", "photo.gif", "photo.heic", "photo.avif", "video.mp4", "video.mov", "video.3gp", "video.mkv", "video.webm", "timed.mov", "drawing.svg", "illustrator.svg"])(
    "leaves nothing of it in %s",
    async (name) => {
      const { before, after } = await clean(name);
      expect(has(before, "ZunaTest")).toBe(name !== "timed.mov" || has(before, "ZunaTestMake"));
      expect(has(after, "ZunaTest")).toBe(false);
      expect(after.length).toBeLessThanOrEqual(before.length);
    },
  );

  it("keeps a photo's picture, colors and which way up it is, and drops what follows it", async () => {
    const { before, after } = await clean("photo.jpg");
    // From the scan header to the end of the picture, byte for byte. The thumbnail in the Exif has one of its own first.
    const scan = (bytes: Uint8Array) => {
      const start = Buffer.from(bytes).lastIndexOf(Buffer.from([0xff, 0xda]));
      const end = Buffer.from(bytes).lastIndexOf(Buffer.from([0xff, 0xd9]));
      return Buffer.from(bytes.subarray(start, end + 2));
    };
    expect(scan(after).equals(scan(before))).toBe(true);
    expect(text(before).endsWith("ZunaTestTrailer")).toBe(true);
    expect([...after.subarray(-2)]).toEqual([0xff, 0xd9]);
    expect(has(after, "ICC_PROFILE\0")).toBe(true);
    expect(has(after, [...Buffer.from("Exif\0\0", "latin1"), ...TURNED])).toBe(true);
    // The JFIF header stays, without room for a thumbnail.
    expect([...after.subarray(0, 6)]).toEqual([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    // Exif with its embedded thumbnail, XMP, IPTC and the comment all went.
    for (const gone of ["http://ns.adobe.com/xap/1.0/", "Photoshop 3.0", "ZunaTestComment"]) expect(has(after, gone)).toBe(false);
  });

  it("keeps a PNG's picture and turns it the same way", async () => {
    const { before, after } = await clean("photo.png");
    const chunks = (bytes: Uint8Array) => {
      const found: string[] = [];
      for (let at = 8; at < bytes.length; ) {
        const length = Buffer.from(bytes).readUInt32BE(at);
        found.push(text(bytes.subarray(at + 4, at + 8)));
        at += 12 + length;
      }
      return found;
    };
    expect(chunks(before)).toContain("tEXt");
    expect(chunks(after)).toEqual(["IHDR", "pHYs", "eXIf", "IDAT", "IEND"]);
    const idat = (bytes: Uint8Array) => Buffer.from(bytes).subarray(Buffer.from(bytes).indexOf("IDAT") - 4);
    expect(idat(after).equals(idat(before))).toBe(true);
    expect(has(after, TURNED)).toBe(true);
  });

  it("rewrites a WebP's header to say what's left", async () => {
    const { after } = await clean("photo.webp");
    const view = Buffer.from(after);
    expect(view.readUInt32LE(4)).toBe(after.length - 8);
    expect(text(after.subarray(12, 16))).toBe("VP8X");
    // Exif is still there, as only which way up the picture is; XMP isn't.
    expect(after[20]! & 0x0c).toBe(0x08);
    expect(has(after, TURNED)).toBe(true);
    expect(has(after, "XMP ")).toBe(false);
  });

  it("writes over a HEIF picture's Exif and XMP in place", async () => {
    for (const name of ["photo.heic", "photo.avif"]) {
      const { before, after } = await clean(name);
      expect(after.length).toBe(before.length);
      expect(has(after, [0, 0, 0, 0, ...TURNED])).toBe(true);
      expect(has(after, '<x:xmpmeta xmlns:x="adobe:ns:meta/"/>')).toBe(true);
    }
  });

  it("empties a film's metadata boxes and dates without moving anything", async () => {
    for (const name of ["video.mp4", "video.mov", "video.3gp"]) {
      const { before, after } = await clean(name);
      expect(after.length).toBe(before.length);
      // Every byte that changed is a zero, or the name of a box turned into padding.
      let changed = 0;
      for (let i = 0; i < before.length; i++) {
        if (after[i] === before[i]) continue;
        changed++;
        if (after[i] !== 0) expect(text(after.subarray(i - 3, i + 4))).toMatch(/free/);
      }
      expect(changed).toBeGreaterThan(0);
      expect(has(after, "ZunaTest")).toBe(false);
      // ISO 6709, as the place is written.
      expect(has(after, "+52.2297")).toBe(false);
    }
  });

  it("takes out a track of where the camera was, sample by sample", async () => {
    const { before, after } = await clean("timed.mov");
    expect(has(before, "+52.2247+021.0122")).toBe(true);
    expect(has(after, "+52.22")).toBe(false);
    expect(has(after, "mebx")).toBe(false);
    expect(after.length).toBe(before.length);
  });

  it("makes Matroska's tags, title and date Void", async () => {
    for (const name of ["video.mkv", "video.webm"]) {
      const { before, after } = await clean(name);
      expect(after.length).toBe(before.length);
      expect(has(after, "+52.2297")).toBe(false);
      expect(has(after, "Lavf")).toBe(true);
    }
  });

  it("keeps a drawing as drawn, with its pictures cleaned too", async () => {
    const { after } = await clean("drawing.svg");
    const svg = new TextDecoder().decode(after);
    for (const gone of ["<!--", "sodipodi:namedview", "inkscape:label", "sodipodi:docname", "<metadata", "/Users/zunatest"]) expect(svg).not.toContain(gone);
    for (const kept of ['<rect style="fill:#3366cc"', "<title>A drawing</title>", "<![CDATA[ .a > .b { fill: #c00 } ]]>", "Hello &amp; welcome", 'xmlns:inkscape="']) expect(svg).toContain(kept);
    const picture = /data:image\/jpeg;base64,([^"]+)/.exec(svg)![1]!;
    const inside = Buffer.from(picture, "base64");
    expect(inside.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))).toBe(true);
    expect(inside.includes("ZunaTest")).toBe(false);

    const illustrator = new TextDecoder().decode((await clean("illustrator.svg")).after);
    expect(illustrator).not.toContain("i:pgf");
    expect(illustrator).not.toContain("i:extraneous");
    expect(illustrator).toContain('<circle cx="16" cy="16" r="8" fill="#e33"/>');
    expect(illustrator).toContain("<!ENTITY ns_ai");
  });

  it("reads the same in pieces as at once", async () => {
    const before = fixture("photo.jpg");
    const cleaned = await withoutMetadata(memory(before), "image/jpeg", "photo.jpg");
    const whole = await cleaned.read(0, cleaned.size);
    const pieces: Uint8Array[] = [];
    for (let at = 0; at < cleaned.size; at += 777) pieces.push(await cleaned.read(at, Math.min(at + 777, cleaned.size)));
    expect(Buffer.concat(pieces).equals(Buffer.from(whole))).toBe(true);
  });

  it("sends other files, and ones that don't read as their kind should, as they are", async () => {
    const plain = memory(new TextEncoder().encode("ZunaTest notes"));
    expect(await withoutMetadata(plain, "text/plain", "notes.txt")).toBe(plain);
    // A film only when it's named or typed as one, so music keeps its tags.
    const song = memory(fixture("video.mp4"));
    expect(await withoutMetadata(song, "audio/mp4", "song.m4a")).toBe(song);
    const cut = memory(fixture("photo.png").subarray(0, 400));
    expect(await withoutMetadata(cut, "image/png", "cut.png")).toBe(cut);
    const broken = memory(new TextEncoder().encode("<svg><g>unclosed <!-- comment"));
    expect(await withoutMetadata(broken, "image/svg+xml", "broken.svg")).toBe(broken);
  });

  it("passes on a failure to read the file", async () => {
    const failing: ByteSource = { size: 100, read: async () => Promise.reject(new Error("disk gone")) };
    await expect(withoutMetadata(failing, "image/jpeg", "photo.jpg")).rejects.toThrow("disk gone");
  });
});

// Files made to the shape of one this reads, a few bytes at a time, as a crafted file is.
const u16 = (value: number) => [(value >> 8) & 255, value & 255];
const u32 = (value: number) => [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
const latin = (value: string) => [...Buffer.from(value, "latin1")];
const box = (type: string, body: number[]) => [...u32(8 + body.length), ...latin(type), ...body];
const full = (type: string, body: number[]) => box(type, [0, 0, 0, 0, ...body]);
const all = async (source: ByteSource) => source.read(0, source.size);

/** A JPEG with Exif saying where it was, around a scan of these bytes. */
const jpegAround = (scan: number[]) =>
  Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, ...u16(2 + 6 + 20), ...latin("Exif\0\0II*\0ZunaTestGPS52.2N"), 0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0, ...scan, 0xff, 0xd9]);

/** A HEIF picture whose Exif item is at the end, in its own box, with `extra` in its meta box. */
function heifWith(extra: number[] = [], iloc?: number[]): Uint8Array {
  const ftyp = box("ftyp", [...latin("heic"), 0, 0, 0, 0, ...latin("mif1heic")]);
  const exif = [...u32(0), ...latin("II*\0ZunaTestGPS52.2N")];
  const iinf = full("iinf", [...u16(1), ...box("infe", [2, 0, 0, 0, ...u16(1), ...u16(0), ...latin("Exif"), 0])]);
  const hdlr = full("hdlr", [0, 0, 0, 0, ...latin("pict"), ...new Array(13).fill(0)]);
  const meta = (offset: number) => box("meta", [0, 0, 0, 0, ...hdlr, ...extra, ...iinf, ...box("iloc", iloc ?? [0, 0, 0, 0, 0x44, 0x00, ...u16(1), ...u16(1), ...u16(0), ...u16(1), ...u32(offset), ...u32(exif.length)])]);
  const offset = ftyp.length + meta(0).length + 8;
  return Uint8Array.from([...ftyp, ...meta(offset), ...box("mdat", exif)]);
}

describe("taking metadata out of a file made to trip it", () => {
  it("keeps a scan's fill bytes before a restart marker, and cleans the picture", async () => {
    // T.81 allows any number of FF before a marker, and decoders take FF FF 00 as data too.
    for (const scan of [[1, 2, 0xff, 0xff, 0xd0, 4, 5], [1, 2, 0xff, 0xff, 0x00, 4], [1, 0xff, 0xff, 0xff, 0xd3, 2]]) {
      const before = jpegAround(scan);
      const after = await all(await withoutMetadata(memory(before), "image/jpeg", "a.jpg"));
      expect(has(after, "ZunaTest")).toBe(false);
      expect(has(after, [0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0, ...scan, 0xff, 0xd9])).toBe(true);
    }
  });

  // A byte and an await at a time took 20 seconds on a Mac, and a window at a time a tenth of a second there, but up to
  // three on GitHub's runners under the Coverage workflow, whose counting slows a loop over every byte tenfold.
  it("goes through long runs of fill bytes a window at a time", { timeout: 10_000 }, async () => {
    // Before a marker, and inside a scan: each a file it can't read, sent as it is.
    const fill = new Uint8Array(48 << 20).fill(0xff);
    fill.set([0xff, 0xd8]);
    expect(await withoutMetadata(memory(fill), "image/jpeg", "a.jpg")).toBeDefined();
    const scan = new Uint8Array(48 << 20).fill(0xff);
    scan.set([0xff, 0xd8, 0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0, 1, 2]);
    expect(await withoutMetadata(memory(scan), "image/jpeg", "a.jpg")).toBeDefined();
  });

  it("reads a box inside a HEIF picture's meta with a 64-bit size", async () => {
    for (const extra of [[...u32(1), ...latin("free"), 0, 0, 0, 0, ...u32(16)], [...u32(1), ...latin("free"), 0, 0, 0, 0, ...u32(20), 1, 2, 3, 4]]) {
      const before = heifWith(extra);
      const after = await all(await withoutMetadata(memory(before), "image/heic", "a.heic"));
      expect(after.length).toBe(before.length);
      expect(has(after, "ZunaTest")).toBe(false);
    }
  });

  it("spends no time on a HEIF picture's extents that take no bytes", { timeout: 3000 }, async () => {
    // Every size nothing, so each of an item's 65,535 extents is read from nowhere.
    const items = 20_000;
    const iloc = [0, 0, 0, 0, 0x00, 0x00, ...u16(items)];
    for (let item = 0; item < items; item++) iloc.push(...u16(item === 0 ? 1 : 2), ...u16(0), ...u16(0xffff));
    const before = heifWith([], iloc);
    expect((await withoutMetadata(memory(before), "image/heic", "a.heic")).size).toBe(before.length);
  });

  it("counts a track's samples of one size at once", { timeout: 3000 }, async () => {
    // A track of timed metadata saying it has four billion samples of a byte, all in one chunk.
    const stbl = box("stbl", [...full("stsc", [...u32(1), ...u32(1), ...u32(0xffffffff), ...u32(1)]), ...full("stsz", [...u32(1), ...u32(0xffffffff)]), ...full("stco", [...u32(1), ...u32(0)])]);
    const mdia = box("mdia", [...full("hdlr", [0, 0, 0, 0, ...latin("meta"), ...new Array(13).fill(0)]), ...box("minf", stbl)]);
    const before = Uint8Array.from([...box("ftyp", [...latin("isom"), 0, 0, 0, 0]), ...box("moov", box("trak", mdia))]);
    const after = await all(await withoutMetadata(memory(before), "video/mp4", "a.mp4"));
    expect(after.length).toBe(before.length);
    expect(has(after, "trak")).toBe(false);
  });

  it("cleans a drawing's pictures however their type is written", async () => {
    const picture = Buffer.from(jpegAround([1, 2])).toString("base64");
    const before = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image xlink:href="data:image/jpg;base64,${picture}"/><image href="DATA:Image/JPEG;base64,${picture}"/><image href="data:image/jpeg;base64,${picture}"/></svg>`;
    const after = new TextDecoder().decode(await all(await withoutMetadata(memory(new TextEncoder().encode(before)), "image/svg+xml", "a.svg")));
    expect(after).not.toContain(picture);
    expect(after.match(/<image /g)).toHaveLength(3);
    for (const [, base64] of after.matchAll(/base64,([^"]+)/g)) expect(Buffer.from(base64!, "base64").includes("ZunaTest")).toBe(false);
  });

  it("empties a Matroska file's names of files in place", async () => {
    const element = (id: number[], body: number[]) => [...id, 0x80 | body.length, ...body];
    const info = element([0x15, 0x49, 0xa9, 0x66], [...element([0x73, 0x84], latin("C:/Users/zunatest/secret.mkv")), ...element([0x3c, 0x83, 0xab], latin("ZunaTestBefore.mkv")), ...element([0x3e, 0x83, 0xbb], latin("ZunaTestAfter.mkv")), ...element([0x4d, 0x80], latin("Lavf63"))]);
    const before = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0x80, 0x18, 0x53, 0x80, 0x67, 0x80 | info.length, ...info]);
    const after = await all(await withoutMetadata(memory(before), "video/x-matroska", "a.mkv"));
    expect(after.length).toBe(before.length);
    for (const gone of ["zunatest", "ZunaTest"]) expect(has(after, gone)).toBe(false);
    // Each is still there, empty, and nothing else moved.
    expect(has(after, [0x73, 0x84, 0x80 | 28, ...new Array(28).fill(0)])).toBe(true);
    expect(has(after, "Lavf63")).toBe(true);
  });
});
