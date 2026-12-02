// A fuzzer for what the core reads from others, with nothing but a seeded random number
// generator: each seed is changed at random, again and again, and handed to a parser, which
// must answer as its comment says it does, and quickly. It isn't guided by coverage, as Go's
// and cargo-fuzz's are, so its seeds should be whole and real, for the changes to reach far.
//
// `npm test` makes RUNS changes for each parser, the same ones each time. ZUNA_FUZZ_RUNS makes
// more, and ZUNA_FUZZ_SEED other ones: `ZUNA_FUZZ_RUNS=200000 ZUNA_FUZZ_SEED=$RANDOM npx vitest
// run test/fuzz-parsers.test.ts` in packages/core. A failure names the seed and run it came from.

import { toHex } from "../src/encoding";

export const RUNS = Number(process.env.ZUNA_FUZZ_RUNS ?? 1000);
export const SEED = Number(process.env.ZUNA_FUZZ_SEED ?? 1);
/** Longer than this for one input is a parser that takes time out of proportion to what it read. */
const SLOW_MS = Number(process.env.ZUNA_FUZZ_SLOW_MS ?? 250);

export interface Random {
  /** A whole number from 0 up to n, not including it. */
  int(n: number): number;
  chance(p: number): boolean;
  pick<T>(items: readonly T[]): T;
}

/** mulberry32, so that a seed makes the same changes on every machine. */
export function random(seed: number): Random {
  let state = seed | 0;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (n) => Math.floor(next() * n),
    chance: (p) => next() < p,
    pick: (items) => items[Math.floor(next() * items.length)]!,
  };
}

const EDGE_BYTES = [0, 1, 0x7f, 0x80, 0xfe, 0xff];
const EDGE_NUMBERS = [0, 1, 2, 0x7f, 0x80, 0xff, 0x100, 0x7fff, 0x8000, 0xffff, 0x10000, 0x7fffffff, 0x80000000, 0xffffffff];

/** One to four changes of bytes: bits, edge values, numbers of 16 and 32 bits either way round, bytes put in, taken out, repeated, cut, and pieces of other seeds. */
export function mutateBytes(r: Random, seed: Uint8Array, pool: readonly Uint8Array[]): Uint8Array {
  let bytes: Uint8Array = seed.slice();
  const at = () => r.int(bytes.length + 1);
  for (let n = 1 + r.int(4); n > 0; n--) {
    const op = bytes.length === 0 ? 3 : r.int(9);
    switch (op) {
      case 0:
        bytes[r.int(bytes.length)]! ^= 1 << r.int(8);
        break;
      case 1:
        bytes[r.int(bytes.length)] = r.pick(EDGE_BYTES);
        break;
      case 2:
        bytes[r.int(bytes.length)] = r.int(256);
        break;
      case 3: {
        const where = at();
        const added = Uint8Array.from({ length: 1 + r.int(16) }, () => (r.chance(0.5) ? r.pick(EDGE_BYTES) : r.int(256)));
        bytes = concatBytes(bytes.subarray(0, where), added, bytes.subarray(where));
        break;
      }
      case 4: {
        const from = r.int(bytes.length);
        bytes = concatBytes(bytes.subarray(0, from), bytes.subarray(from + 1 + r.int(Math.min(64, bytes.length - from))));
        break;
      }
      case 5: {
        const from = r.int(bytes.length);
        const piece = bytes.subarray(from, from + 1 + r.int(32));
        const where = at();
        bytes = concatBytes(bytes.subarray(0, where), piece, bytes.subarray(where));
        break;
      }
      case 6: {
        if (bytes.length < 4) break;
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const value = r.pick(EDGE_NUMBERS) + (r.chance(0.3) ? r.int(3) - 1 : 0);
        const where = r.int(bytes.length - 3);
        if (r.chance(0.5)) view.setUint16(where, value & 0xffff, r.chance(0.5));
        else view.setUint32(where, value >>> 0, r.chance(0.5));
        break;
      }
      case 7:
        bytes = bytes.slice(0, r.int(bytes.length));
        break;
      default: {
        const other = r.pick(pool);
        const where = at();
        bytes = concatBytes(bytes.subarray(0, where), other.subarray(r.int(other.length + 1)));
      }
    }
  }
  return bytes;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** What text parsers trip over: separators, escapes, broken and unusual characters, edge numbers. */
const TOKENS = [
  "", "\0", "\n", "\r\n", "\r", " ", "\t", '"', "'", "`", "\\", "<", ">", "&", "&amp;", "&#0;", "&#x110000;", "%", "%00", "%zz", "%2F",
  "/", "//", ":", "::", "@", "#", "?", "=", ";", ",", ".", "..", "[", "]", "{", "}", "(", ")", "*", "+", "-", "_", "|",
  "‮", "​", "\ud800", "\udc00", "﻿", "\u0085", " ", "é", "\u{1F600}", "\u{10FFFF}", "İ", "ß",
  "-1", "0", "00", "-0", "1e309", "9007199254740993", "NaN", "Infinity", "0x10", "1.5", "4294967296",
  "<!--", "-->", "<script>", "]]>", "<![CDATA[", "<meta", "content=", "property=", "http://", "https://", "javascript:", "data:", "file:",
  "localhost", "127.0.0.1", "[::1]", "::ffff:127.0.0.1", "0x7f.1", "2130706433", "xn--", "a=", "m=", "c=IN IP4 ", "candidate:",
];

/** One to three changes of text: tokens put in or in place of a character, pieces taken out or repeated, sometimes many times, and pieces of other seeds. */
export function mutateText(r: Random, seed: string, pool: readonly string[]): string {
  let text = seed;
  const at = () => r.int(text.length + 1);
  for (let n = 1 + r.int(3); n > 0; n--) {
    switch (text.length === 0 ? 0 : r.int(7)) {
      case 0: {
        const where = at();
        text = text.slice(0, where) + r.pick(TOKENS) + text.slice(where);
        break;
      }
      case 1: {
        const where = r.int(text.length);
        text = text.slice(0, where) + r.pick(TOKENS) + text.slice(where + 1);
        break;
      }
      case 2: {
        const from = r.int(text.length);
        text = text.slice(0, from) + text.slice(from + 1 + r.int(32));
        break;
      }
      case 3: {
        // Many times over, for patterns whose time grows faster than what they read.
        const from = r.int(text.length);
        const piece = text.slice(from, from + 1 + r.int(8));
        const where = at();
        text = text.slice(0, where) + piece.repeat(r.chance(0.2) ? 2000 + r.int(8000) : 2 + r.int(8)) + text.slice(where);
        break;
      }
      case 4:
        text = text.slice(0, r.int(text.length));
        break;
      case 5: {
        const where = r.int(text.length);
        text = text.slice(0, where) + String.fromCharCode(r.int(0x10000)) + text.slice(where + 1);
        break;
      }
      default: {
        const other = r.pick(pool);
        const where = at();
        text = text.slice(0, where) + other.slice(r.int(other.length + 1));
      }
    }
  }
  return text;
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const EDGE_VALUES: Json[] = [null, true, false, 0, -0, 1, -1, 0.5, 2 ** 31, 2 ** 53, 2 ** 53 + 2, -(2 ** 53), 1e308, -1e308, 5e-324, "", " ", "x".repeat(70_000), [], {}, [null], { "": null }];
const KEYS = ["__proto__", "constructor", "prototype", "toString", "", "0", "length", "type", "kind", "id", "v", "t"];

/** One to three changes of a JSON value: a part in another's place, of another kind or at an edge, keys taken out or put in, text changed as text is, and parts of other seeds. */
export function mutateJson(r: Random, seed: unknown, pool: readonly unknown[]): unknown {
  const root = { value: structuredClone(seed) as Json };
  for (let n = 1 + r.int(3); n > 0; n--) {
    // A place in the value: its parent and the key in it, picked by walking down at random.
    let parent: Record<string, Json> | Json[] = root as unknown as Record<string, Json>;
    let key: string | number = "value";
    for (let depth = 0; depth < 12; depth++) {
      const here: Json | undefined = (parent as Record<string | number, Json>)[key];
      const children: (string | number)[] = Array.isArray(here) ? here.map((_, i) => i) : here && typeof here === "object" ? Object.keys(here) : [];
      if (children.length === 0 || r.chance(0.3)) break;
      parent = here as Record<string, Json> | Json[];
      key = r.pick(children);
    }
    const place = parent as Record<string | number, Json>;
    const here = place[key];
    switch (r.int(8)) {
      case 0:
        place[key] = structuredClone(r.pick(EDGE_VALUES));
        break;
      case 1:
        place[key] = typeof here === "string" ? mutateText(r, here, TOKENS) : typeof here === "number" ? r.pick([here + 1, here - 1, -here, here * 2 ** 32, String(here)]) as Json : structuredClone(r.pick(EDGE_VALUES));
        break;
      case 2:
        if (Array.isArray(place)) place.splice(key as number, 1);
        else delete place[key];
        break;
      case 3:
        if (here && typeof here === "object" && !Array.isArray(here)) Object.defineProperty(here, r.chance(0.5) ? r.pick(KEYS) : `k${r.int(9)}`, { value: structuredClone(r.pick(EDGE_VALUES)), enumerable: true, writable: true, configurable: true });
        else if (Array.isArray(here)) here.push(here.length > 0 && r.chance(0.6) ? structuredClone(r.pick(here)) : structuredClone(r.pick(EDGE_VALUES)));
        break;
      case 4:
        place[key] = r.chance(0.5) ? [here as Json] : { [r.pick(KEYS)]: here as Json };
        break;
      case 5:
        if (Array.isArray(here) && here.length > 0) {
          const extra = Array.from({ length: r.chance(0.2) ? 3000 : 1 + r.int(4) }, () => here[r.int(here.length)]!);
          place[key] = [...here, ...structuredClone(extra)];
        } else place[key] = structuredClone(r.pick(EDGE_VALUES));
        break;
      default: {
        // A part of another seed, of the same name where there's one.
        const other = structuredClone(r.pick(pool)) as Json;
        const found = typeof key === "string" && other && typeof other === "object" && !Array.isArray(other) && key in other ? other[key]! : other;
        place[key] = found;
      }
    }
  }
  return root.value;
}

/** What failed, shortly, for the message: bytes as hex, anything else as JSON. */
export function describe(input: unknown): string {
  let text: string | undefined;
  try {
    text =
      input instanceof Uint8Array
        ? `bytes ${toHex(input)}`
        : JSON.stringify(input, (_, value) => (value instanceof Uint8Array ? `<bytes ${toHex(value)}>` : value));
  } catch (error) {
    text = `something JSON can't write (${String(error)})`;
  }
  return text && text.length > 4000 ? `${text.slice(0, 4000)}… (${text.length} characters)` : String(text);
}

function failed(run: number, input: unknown, error: unknown): Error {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return new Error(`${message}\nZUNA_FUZZ_SEED=${SEED}, run ${run}, on ${describe(input)}`, { cause: error });
}

/** Each seed as it is, then RUNS changes of them, to check, each of which must pass and take little time. */
export function fuzz<T>(seeds: readonly T[], mutate: (r: Random, seed: T, pool: readonly T[]) => T, check: (input: T) => void, runs = RUNS): void {
  const r = random(SEED);
  for (let run = -seeds.length; run < runs; run++) {
    const input = run < 0 ? seeds[run + seeds.length]! : mutate(r, r.pick(seeds), seeds);
    const started = performance.now();
    try {
      check(input);
    } catch (error) {
      throw failed(run, input, error);
    }
    const took = performance.now() - started;
    if (took > SLOW_MS) throw failed(run, input, new Error(`took ${Math.round(took)} ms`));
  }
}

/** As fuzz, for a check that waits. */
export async function fuzzAsync<T>(seeds: readonly T[], mutate: (r: Random, seed: T, pool: readonly T[]) => T, check: (input: T) => Promise<void>, runs = RUNS): Promise<void> {
  const r = random(SEED);
  for (let run = -seeds.length; run < runs; run++) {
    const input = run < 0 ? seeds[run + seeds.length]! : mutate(r, r.pick(seeds), seeds);
    const started = performance.now();
    try {
      await check(input);
    } catch (error) {
      throw failed(run, input, error);
    }
    const took = performance.now() - started;
    if (took > SLOW_MS) throw failed(run, input, new Error(`took ${Math.round(took)} ms`));
  }
}

/** A JSON value as it comes back from being sent: what a parser lets through, it must let through again, unchanged. */
export const resent = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
