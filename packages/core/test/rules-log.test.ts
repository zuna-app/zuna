// The rules log, asked what someone could do at a time (docs/PERMISSIONS_PLAN.md, "The rules, as they were").

import { describe, expect, it } from "vitest";
import { parseRulesEntry, RULES_MARGIN_MS, RulesLog, type RulesEntry } from "../src/permissions";

const member = ["channel.view", "messages.send", "messages.files", "messages.react", "messages.pin"] as const;

function log(...entries: RulesEntry[]): RulesLog {
  const rules = new RulesLog();
  rules.add([{ seq: 1, at: 0, kind: "role", role: "member", permissions: [...member] }, ...entries]);
  return rules;
}

describe("the rules log", () => {
  it("judges by the rules of the time, never today's", () => {
    const rules = log(
      { seq: 2, at: 1000, kind: "role", role: "mods", permissions: [...member, "messages.moderate"] },
      { seq: 3, at: 2000, kind: "user", user: "bob", role: "mods" },
      { seq: 4, at: 50_000, kind: "user", user: "bob", role: "member" },
    );
    expect(rules.allowed("bob", false, "messages.moderate", "c", 1500)).toBe(false);
    expect(rules.allowed("bob", false, "messages.moderate", "c", 10_000)).toBe(true);
    expect(rules.allowed("bob", false, "messages.moderate", "c", 60_000)).toBe(false);
    // Owner and Admin may everything.
    rules.add([{ seq: 5, at: 70_000, kind: "user", user: "bob", role: "admin" }]);
    expect(rules.allowed("bob", false, "voice.moderate", "c", 80_000)).toBe(true);
  });

  it("lets through what was allowed within the margin before", () => {
    const rules = log({ seq: 2, at: 10_000, kind: "role", role: "member", permissions: ["channel.view"] });
    expect(rules.allowed("bob", false, "messages.send", "c", 10_000 + RULES_MARGIN_MS - 1)).toBe(true);
    expect(rules.allowed("bob", false, "messages.send", "c", 10_000 + RULES_MARGIN_MS + 1)).toBe(false);
  });

  it("takes what a channel says of a role over what the role holds", () => {
    const rules = log(
      { seq: 2, at: 1000, kind: "channel", channel: "news", role: "member", allowed: [], refused: ["messages.send"] },
      { seq: 3, at: 9000, kind: "channel", channel: "news", role: "member", allowed: [], refused: [] },
    );
    expect(rules.allowed("bob", false, "messages.send", "news", 5000)).toBe(false);
    expect(rules.allowed("bob", false, "messages.send", "other", 5000)).toBe(true);
    expect(rules.allowed("bob", false, "messages.send", "news", 20_000)).toBe(true);
  });

  it("makes a deleted role's people members, and lets a bot write where it was given", () => {
    const rules = log(
      { seq: 2, at: 1000, kind: "role", role: "staff", permissions: ["channel.view", "messages.moderate"] },
      { seq: 3, at: 1000, kind: "user", user: "carol", role: "staff" },
      { seq: 4, at: 5000, kind: "role_gone", role: "staff" },
      { seq: 5, at: 1000, kind: "channel", channel: "news", role: "member", allowed: [], refused: ["messages.send"] },
      { seq: 6, at: 6000, kind: "bot", channel: "news", bot: "robot", given: true },
    );
    expect(rules.allowed("carol", false, "messages.moderate", null, 3000)).toBe(true);
    expect(rules.allowed("carol", false, "messages.moderate", null, 9000)).toBe(false);
    expect(rules.allowed("carol", false, "messages.send", null, 9000)).toBe(true);
    expect(rules.allowed("robot", true, "messages.send", "news", 3500)).toBe(false);
    expect(rules.allowed("robot", true, "messages.send", "news", 9000)).toBe(true);
    expect(rules.allowed("robot", true, "messages.moderate", "news", 9000)).toBe(false);
  });

  it("keeps a channel's slow mode by time, and each entry once, in any order", () => {
    const rules = new RulesLog();
    rules.add([
      { seq: 3, at: 3000, kind: "slow", channel: "c", seconds: 0 },
      { seq: 2, at: 1000, kind: "slow", channel: "c", seconds: 30 },
      { seq: 2, at: 1000, kind: "slow", channel: "c", seconds: 30 },
    ]);
    expect([rules.slowAt("c", 500), rules.slowAt("c", 2000), rules.slowAt("c", 4000)]).toEqual([0, 30, 0]);
  });

  it("takes only what's shaped as an entry", () => {
    expect(parseRulesEntry({ seq: 1, at: 0, kind: "role", role: "member", permissions: ["messages.send"] })).not.toBeNull();
    for (const bad of [
      { seq: 1, at: 0, kind: "role", role: "member", permissions: ["flying"] },
      { seq: 0, at: 0, kind: "user", user: "a", role: "b" },
      { seq: 1, at: -1, kind: "user", user: "a", role: "b" },
      { seq: 1, at: 0, kind: "channel", channel: "c", role: "member", allowed: ["server.manage"], refused: [] },
      { seq: 1, at: 0, kind: "channel", channel: "c", role: "member", allowed: ["messages.send"], refused: ["messages.send"] },
      { seq: 1, at: 0, kind: "teleport" },
    ]) {
      expect(parseRulesEntry(bad)).toBeNull();
    }
  });
});
