// Checks that the app updates itself on macOS, from releases served by this machine and signed
// with keys made for the run: a build is put in a folder of the run's own, finds a newer one,
// and pressing Update quits it, puts the new bundle in its place and starts that. Then that
// everything an update must pass is held to: a manifest nobody signed, one signed with Ed25519
// alone or with another's ML-DSA-65 key, one the other channel's key signed, a nightly for an app
// on stable, an older build, a file that was changed, and a bundle signed otherwise than the app
// are each refused. That with automatic updates off nothing is looked for until it's asked for,
// and nothing is installed as the app quits. And that an update nobody pressed is installed as
// the app quits, and one that didn't take is said so.
//
//   node apps/desktop/test/mac-update-check.mjs [--keep] [--built]
//
// It builds the app twice with the `update-check` feature (`node scripts/macos-app.mjs build
// --update-check`), as builds 1000 and 1001, signed with this Mac's Apple Development identity,
// as the update has to be signed as the app it replaces: only such a build reads its keys and
// the releases' address from the environment, updates wherever it was put, writes where its
// updater stands to updates/status.json in its data, and keeps its window hidden. Its bundle has
// an identifier of its own and is started by its program's path, so an installed Zuna is left
// alone. --built uses the builds of an earlier run, and --keep leaves the run's folder.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { macosZip, manifestOf, newKey, newPqKey, pqSignWith, signWith, tagOf } from "../../../scripts/release.mjs";

if (process.platform !== "darwin") {
  console.error("This checks the app's updates on macOS.");
  process.exit(1);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const dist = join(root, "dist", "macos-update-check");
const [OLD, NEW] = [1000, 1001];
const releaseOf = (build, channel = "nightly") => ({ version, channel, build });
const zipOf = (build) => join(dist, macosZip(releaseOf(build)));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let failures = 0;
function check(what, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || !detail ? "" : `: ${detail}`}`);
  if (!ok) failures++;
}

// --- The two builds ---

if (!process.argv.includes("--built")) {
  for (const build of [OLD, NEW]) {
    const built = spawnSync(process.execPath, [join(root, "scripts", "macos-app.mjs"), "build", "--update-check"], { stdio: "inherit", cwd: root, env: { ...process.env, ZUNA_BUILD: String(build), ZUNA_CHANNEL: "nightly" } });
    if (built.status !== 0) process.exit(built.status ?? 1);
  }
}
for (const build of [OLD, NEW]) {
  if (!existsSync(zipOf(build))) {
    console.error(`${zipOf(build)} isn't there. Run this without --built.`);
    process.exit(1);
  }
}

const work = mkdtempSync(join(tmpdir(), "zuna-update-check-"));
const run = (program, args) => {
  const done = spawnSync(program, args, { stdio: ["ignore", "ignore", "inherit"] });
  if (done.status !== 0) throw new Error(`${program} ${args.join(" ")} failed`);
};

// The new build signed ad hoc, zipped as a release is: a bundle whose files are all the
// release's but whose signature isn't the app's.
const stranger = join(work, "stranger");
mkdirSync(stranger, { recursive: true });
run("/usr/bin/ditto", ["-x", "-k", zipOf(NEW), stranger]);
run("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", join(stranger, "Zuna.app")]);
run("/usr/bin/ditto", ["-c", "-k", "--keepParent", join(stranger, "Zuna.app"), join(stranger, "Zuna.zip")]);

// --- Releases, served from here ---

// Each signs with Ed25519, update.json.sig, and with ML-DSA-65, update.json.sig2, as a release is.
const signer = () => ({ ...newKey(), pq: newPqKey() });
const keys = { stable: signer(), nightly: signer(), stranger: signer() };
const zip = readFileSync(zipOf(NEW));
const strangerZip = readFileSync(join(stranger, "Zuna.zip"));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** What the feed offers right now: releases by tag, each with its files, and which is "latest". */
let feed = { releases: {}, latest: null };

/**
 * A release of the new build's zip, or of whatever `file` is, signed with `signer`, and its
 * second signature with `signer2`'s ML-DSA-65 key, or none when that's null. `named` is the
 * file the manifest names, which is `file` itself unless the file was changed after.
 */
function release({ build = NEW, channel = "nightly", signer = keys[channel], signer2 = signer, file = zip, named = file }) {
  const described = releaseOf(build, channel);
  const name = macosZip(described);
  const manifest = Buffer.from(manifestOf({ ...described, commit: "0".repeat(40), files: { "macos-aarch64": { name, size: named.length, sha256: sha256(named) } } }));
  const second = signer2 ? { "update.json.sig2": Buffer.from(`${pqSignWith(signer2.pq.secret, manifest).signature}\n`) } : {};
  return { tag: tagOf(described), files: { "update.json": manifest, "update.json.sig": Buffer.from(`${signWith(signer.secret, manifest).signature}\n`), ...second, [name]: file } };
}

function offer(...releases) {
  feed = { releases: Object.fromEntries(releases.map((entry) => [entry.tag, entry.files])), latest: releases[0]?.tag ?? null };
}

const server = createServer((request, response) => {
  const url = new URL(request.url, "http://localhost");
  const send = (status, body, type = "application/json") => {
    response.writeHead(status, { "Content-Type": type, "Content-Length": body.length });
    response.end(body);
  };
  if (url.pathname === "/api/releases/latest") {
    return feed.latest ? send(200, Buffer.from(JSON.stringify({ tag_name: feed.latest }))) : send(404, Buffer.from("{}"));
  }
  if (url.pathname === "/api/releases") {
    return send(200, Buffer.from(JSON.stringify(Object.keys(feed.releases).map((tag) => ({ tag_name: tag, prerelease: tag.includes("-nightly."), draft: false })))));
  }
  const [, area, tag, name] = url.pathname.split("/").map(decodeURIComponent);
  const file = area === "download" ? feed.releases[tag]?.[name] : undefined;
  return file ? send(200, file, "application/octet-stream") : send(404, Buffer.from("{}"));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = `http://127.0.0.1:${server.address().port}`;

// --- The app, in a folder of the run's own ---

const home = join(work, "Applications");
const data = join(work, "data");
const app = join(home, "Zuna.app");
const exe = join(app, "Contents", "MacOS", "zuna");
const status = join(data, "updates", "status.json");
const env = { ...process.env, ZUNA_DATA_DIR: data, ZUNA_UPDATE_FEED: address, ZUNA_UPDATE_STABLE_KEYS: keys.stable.public, ZUNA_UPDATE_NIGHTLY_KEYS: keys.nightly.public, ZUNA_UPDATE_STABLE_PQ_KEYS: keys.stable.pq.public, ZUNA_UPDATE_NIGHTLY_PQ_KEYS: keys.nightly.pq.public, RUST_LOG: "info" };
mkdirSync(join(data, "updates"), { recursive: true });

/** Puts a build in the run's folder, as dragging it out of the DMG does. */
function install(build) {
  rmSync(app, { recursive: true, force: true });
  mkdirSync(home, { recursive: true });
  run("/usr/bin/ditto", ["-x", "-k", zipOf(build), home]);
}

/** The build the bundle in place says it is. */
function installedBuild() {
  const found = spawnSync("/usr/bin/plutil", ["-extract", "CFBundleVersion", "raw", join(app, "Contents", "Info.plist")], { encoding: "utf8" });
  return Number(found.stdout?.trim());
}

/** Whether the bundle in place is whole and signed as it was. */
function intact() {
  return spawnSync("/usr/bin/codesign", ["--verify", "--strict", "--deep", app], { stdio: "ignore" }).status === 0;
}

/** The IDs of the run's own copies that are running. */
function running() {
  const found = spawnSync("/usr/bin/pgrep", ["-f", exe], { encoding: "utf8" });
  return (found.stdout ?? "").split("\n").filter(Boolean).map(Number);
}

async function until(test, seconds, what) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const found = test();
    if (found) return found;
    await sleep(250);
  }
  check(what, false, `not within ${seconds} seconds`);
  return null;
}

const readStatus = () => {
  try {
    return JSON.parse(readFileSync(status, "utf8"));
  } catch {
    return null;
  }
};

/** Starts the app in place and, unless `looks` is false, waits for its updater's first look to end. */
async function start(what, looks = true) {
  rmSync(status, { force: true });
  const log = openSync(join(work, "app.log"), "a");
  spawn(exe, [], { env, detached: true, stdio: ["ignore", log, log] }).unref();
  if (!looks) return await until(() => readStatus()?.enabled && running().length > 0, 60, `${what}: the app starts`);
  return await until(() => {
    const found = readStatus();
    return found && found.activity === "idle" && (found.checked || found.problem) ? found : null;
  }, 90, `${what}: the app looks for an update`);
}

async function quit() {
  spawnSync(exe, ["--quit"], { env, stdio: "ignore" });
  await until(() => running().length === 0, 30, "the app quits");
}

/** The app's settings, in English whatever this Mac's language, as the reasons are matched by their words. */
const settle = (settings = {}) => writeFileSync(join(data, "settings.json"), JSON.stringify({ language: "en", ...settings }));

async function refuses(what, releases, expected, setting) {
  settle(setting ? { updateChannel: setting } : {});
  offer(...releases);
  const found = await start(what);
  if (found) {
    check(`${what}: nothing is ready to install`, found.ready === null, JSON.stringify(found.ready));
    check(`${what}: ${expected ? `because ${expected}` : "without a word, as nothing's wrong"}`, expected ? `${found.refused ?? ""} ${found.problem ?? ""}`.includes(expected) : found.refused === null && found.problem === null, `refused: ${found.refused}, problem: ${found.problem}`);
  }
  await quit();
}

let failed;
try {
  install(OLD);
  check("the old build is put in the run's own folder", existsSync(exe) && installedBuild() === OLD, `build ${installedBuild()}`);

  // --- Everything an update must pass ---
  await refuses("a manifest nobody signed", [release({ signer: keys.stranger })], "isn't signed with one of Zuna's keys");
  await refuses("a manifest signed with Ed25519 alone, as releases from before were", [release({ signer2: null })], null);
  await refuses("a manifest whose ML-DSA-65 signature is someone else's", [release({ signer2: keys.stranger })], "isn't signed with one of Zuna's keys");
  await refuses("a manifest whose ML-DSA-65 signature is the other channel's", [release({ signer2: keys.stable })], "isn't signed with one of Zuna's keys");
  await refuses("a stable release the nightly key signed", [release({ channel: "stable", signer: keys.nightly })], "signed for the other update channel");
  await refuses("a nightly, for an app on stable", [release({})], "this nightly build is unavailable on the stable update channel", "stable");
  await refuses("an older build", [release({ build: OLD - 1 })], null);
  await refuses("this build again", [release({ build: OLD })], null);
  const changed = Buffer.from(zip);
  changed[changed.length >> 1] ^= 1;
  await refuses("a file that was changed", [release({ file: changed, named: zip })], "the file doesn't match the manifest");
  await refuses("a file larger than its manifest says", [release({ file: Buffer.concat([zip, Buffer.alloc(1)]), named: zip })], "is larger than its manifest says");
  await refuses("a bundle the manifest names but that isn't signed as the app is", [release({ file: strangerZip })], "the update isn't signed as this app is");
  check("none of that changed what's in place", installedBuild() === OLD && intact(), `build ${installedBuild()}`);

  // --- An update that didn't take is said so ---
  settle();
  writeFileSync(join(data, "updates", "installing.json"), JSON.stringify({ build: 9999, version: "9.9.9" }));
  offer();
  const told = await start("after an update that didn't take");
  check("the app says the update couldn't be installed", told?.not_installed === "9.9.9", JSON.stringify(told));
  await quit();

  // --- With automatic updates off, nothing is looked for until it's asked for ---
  settle({ autoUpdate: false });
  offer(release({}));
  const manual = await start("with automatic updates off", false);
  await sleep(5000);
  const idle = readStatus();
  check("with automatic updates off, the app doesn't look by itself", manual && idle?.automatic === false && idle.checked === null && idle.ready === null, JSON.stringify(idle));
  // Check now, which the hidden window has no pointer for.
  spawnSync(exe, ["--check-updates"], { env, stdio: "ignore" });
  const asked = await until(() => readStatus()?.ready ?? null, 90, "Check now finds the update");
  check("Check now finds the newer build and has it ready", asked?.build === NEW, JSON.stringify(asked));
  await quit();
  await sleep(3000);
  check("and quitting doesn't install it, as automatic updates are off", installedBuild() === OLD && intact(), `build ${installedBuild()}`);
  settle();

  // --- The button ---
  offer(release({}));
  const ready = await start("a newer build");
  check("the newer build is downloaded, checked and ready, which is when the button shows", ready?.ready?.build === NEW && ready.ready.channel === "nightly", JSON.stringify(ready));
  const before = running();
  rmSync(status, { force: true });
  // Pressing Update, which the hidden window has no pointer for.
  spawnSync(exe, ["--update"], { env, stdio: "ignore" });
  await until(() => before.every((id) => !running().includes(id)), 30, "the app quits to update");
  await until(() => installedBuild() === NEW, 60, "the new build is in place");
  check("the new build is in place, whole and signed", installedBuild() === NEW && intact(), `build ${installedBuild()}`);
  const again = await until(() => (running().length > 0 ? running() : null), 60, "the app starts again");
  check("the app started again by itself", !!again);
  const after = await until(() => {
    const found = readStatus();
    return found && found.activity === "idle" && found.checked ? found : null;
  }, 90, "the new build looks for an update");
  check("the new build is up to date, with nothing more to install", after?.ready === null && after?.not_installed === null && after?.problem === null, JSON.stringify(after));
  await quit();
  check("what it was installed from, and the bundle it replaced, are gone once it started", !existsSync(join(data, "updates", macosZip(releaseOf(NEW)))) && !existsSync(join(data, "updates", `${macosZip(releaseOf(NEW))}.unpacked`)));

  // --- An update nobody pressed is installed as the app quits ---
  install(OLD);
  check("the old build is back, for the next part", installedBuild() === OLD, `build ${installedBuild()}`);
  const waiting = await start("a newer build, again");
  check("the newer build is ready again", waiting?.ready?.build === NEW, JSON.stringify(waiting));
  await quit();
  await until(() => installedBuild() === NEW, 60, "quitting installs the update");
  check("quitting installed the update", installedBuild() === NEW && intact(), `build ${installedBuild()}`);
  await sleep(3000);
  check("and didn't start the app again", running().length === 0);
} catch (error) {
  failed = error;
} finally {
  for (const id of running()) spawnSync("/bin/kill", ["-9", String(id)], { stdio: "ignore" });
  server.close();
  if (process.argv.includes("--keep") || failed || failures) console.log(`> the run's folder, with the app's log, is ${work}`);
  else rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
if (failed) {
  console.error(failed);
  process.exit(1);
}
console.log(failures ? `\n${failures} failed.` : "\nThe app updates itself, and refuses what it should.");
process.exit(failures ? 1 : 0);
