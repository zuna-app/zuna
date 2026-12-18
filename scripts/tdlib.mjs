// Builds TDLib, Telegram's own client library, which zuna-telegram links (docs/TELEGRAM_PLAN.md),
// from a pinned commit, with the OpenSSL, zlib and gperf it needs, each from a source checked
// against its SHA-256. All of it as static libraries, with the C runtime linked statically on
// Windows, as the app's is (apps/desktop/.cargo/config.toml). Move a pin and its hash together:
// the build runs again whenever one changes.
//
// Windows needs a native Perl for OpenSSL's build, and NASM for its assembly. A Perl on PATH that
// is Windows' own, as GitHub's runners have, is used, and otherwise Strawberry Perl's portable
// build is fetched, of which only Perl itself is unpacked. Visual Studio's build tools give the
// compiler, CMake and Ninja.
//
//   node scripts/tdlib.mjs     builds it into apps/desktop/.deps/tdlib, where zuna-telegram's build
//                              looks (apps/desktop/telegram/build.rs), as the app's scripts do first.
//                              The first build takes a while, and TDLib's largest files take a
//                              couple of gigabytes of memory each to compile.
//   node scripts/tdlib.mjs --ios
//                              on a Mac, builds it for the iPhone app instead, which links it
//                              (apps/ios/telegram.yml), into apps/ios/.deps/tdlib: `iphoneos` and
//                              `iphonesimulator`, for arm64, each with `include` and `lib`, and
//                              each built again only when it changes, as an archive builds
//                              `iphoneos` alone. For the app's own deployment target, with typed
//                              allocation, stack variables set to zero and libc++'s checks
//                              (`HARDENING_C`). zlib is the system's. With Zuna's patch
//                              (apps/ios/patches/tdlib.patch), which lets an ordinary push be
//                              encrypted, as a call's is, and gives the app the keys for the
//                              notification extension to read them by, where TDLib can't run.
//   node scripts/tdlib.mjs [--ios] --stamp
//                              says what a build here is stamped with, building nothing: what CI
//                              finds its saved build by (.github/actions/tdlib), so that a change
//                              to this script that changes nothing built keeps it.
//   node scripts/tdlib.mjs [--ios] --digest
//                              says the SHA-256 of what's built here, every file by its path, for
//                              `BUILT` below, which tdlib.yml prints once it's built one.
//   node scripts/tdlib.mjs --check-built <windows|linux|macos|ios>
//                              fails unless what's built here is the build `BUILT` names for this
//                              stamp, which is how a release takes a saved build (ZUNA-08).
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, freemem, homedir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { nativeAppDeps } from "./ffmpeg.mjs";

/** TDLib at a commit of its master branch: 1.8.70, of 2026-11-09. */
const TDLIB_COMMIT = "c8828d50f5eac2fc7089ce1089d7ce9095c61b5e";

const sources = {
  tdlib: {
    url: `https://github.com/tdlib/td/archive/${TDLIB_COMMIT}.tar.gz`,
    sha256: "ebaaa9686e8756630dce1862189ddeb9dce0ea7c20fcb806a3f0c9fac56f0923",
  },
  // The long-term release, supported until 2030. Its hash is the one OpenSSL publishes beside it.
  openssl: {
    url: "https://github.com/openssl/openssl/releases/download/openssl-3.5.9/openssl-3.5.9.tar.gz",
    sha256: "603f5602e2eef00d77fbd429d34dcd5822bb301757a1bc9cdb24c670f1eb859a",
  },
  zlib: {
    url: "https://github.com/madler/zlib/releases/download/v1.3.2/zlib-1.3.2.tar.gz",
    sha256: "bb329a0a2cd0274d05519d61c667c062e06990d72e125ee2dfa8de64f0119d16",
  },
  // Which writes TDLib's tables of file types as it builds, and nothing that ships. 3.1 is plain
  // C++, built here with a CMakeLists of ours on every system; the newer ones need gnulib's build.
  gperf: {
    url: "https://ftp.gnu.org/gnu/gperf/gperf-3.1.tar.gz",
    sha256: "588546b945bba4b70b6a3a616e80b4ab466e3f33024a352fc2198112cdbb3ae2",
  },
};

const windowsTools = {
  nasm: {
    url: "https://www.nasm.us/pub/nasm/releasebuilds/3.02/win64/nasm-3.02-win64.zip",
    sha256: "161d0bfaff53c2f9e9f3e69fd0672323ebabafd1268976a5cec11be92a19aee7",
  },
  perl: {
    url: "https://github.com/StrawberryPerl/Perl-Dist-Strawberry/releases/download/SP_54231_64bit/strawberry-perl-5.42.3.1-64bit-portable.zip",
    sha256: "6a081a811781c30aca51dbc036afd93092af91e3297901f02c17043795a10690",
  },
};

/** Changed by hand when how it's built changes, so that a build made the old way is made again. */
const RECIPE = 1;

/** Changed by hand when how the iPhone's is built changes. */
const IOS_RECIPE = 2;

/** Where zuna-telegram's build finds TDLib: `include` and `lib`, with OpenSSL's and zlib's. */
export const tdlibDir = join(nativeAppDeps, "tdlib");

/** Where the iPhone app finds TDLib (apps/ios/telegram.yml): one folder for each SDK. */
export const iosDeps = resolve(import.meta.dirname, "..", "apps", "ios", ".deps");

/**
 * Zuna's patch to the iPhone's TDLib: `encrypt` on `deviceTokenApplePush`, as on the VoIP token,
 * and `getPushEncryptionKeys`, which hands the app the keys. Telegram then sends every push as an
 * alert, a chat read elsewhere included, which only reaches the notification extension that way,
 * and Apple reads none of them (docs/TELEGRAM_PLAN.md, Notifications).
 */
const IOS_PATCH = resolve(import.meta.dirname, "..", "apps", "ios", "patches", "tdlib.patch");

/**
 * The iOS TDLib is built for: the app's own deployment target, read from apps/ios/project.yml so
 * that the two stay the same, as what the app links has to run wherever the app does.
 */
export const IOS_TELEGRAM_MINIMUM = (() => {
  const spec = readFileSync(resolve(import.meta.dirname, "..", "apps", "ios", "project.yml"), "utf8");
  const found = /^\s*deploymentTarget:\s*\n\s*iOS:\s*"([\d.]+)"/m.exec(spec);
  if (!found) throw new Error("apps/ios/project.yml names no deployment target for iOS.");
  return found[1];
})();

/**
 * The app's `api_id` and `api_hash` from Telegram (docs/TELEGRAM_PLAN.md, The api_id), which are
 * never in the repository: `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` in the environment, as the
 * release environment's secrets give them, or for development `~/.zuna/telegram.json`, holding
 * `{ "apiId": …, "apiHash": "…" }`. The app's build takes them in, and without them it has no
 * Telegram, and no engine is built.
 */
export function telegramCredentials() {
  let id = process.env.TELEGRAM_API_ID;
  let hash = process.env.TELEGRAM_API_HASH;
  if (!id || !hash) {
    const file = join(homedir(), ".zuna", "telegram.json");
    if (existsSync(file)) {
      const saved = JSON.parse(readFileSync(file, "utf8"));
      id = String(saved.apiId ?? "");
      hash = String(saved.apiHash ?? "");
    }
  }
  if (!id || !hash) return null;
  if (!/^\d+$/.test(id) || !/^[0-9a-f]{32}$/i.test(hash)) throw new Error("TELEGRAM_API_ID is a number and TELEGRAM_API_HASH 32 hexadecimal digits.");
  return { TELEGRAM_API_ID: id, TELEGRAM_API_HASH: hash };
}

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

const stampOf = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** What a build for this system is made from: the sources, and on Windows the tools it fetches. */
const desktopPins = () => ({ ...sources, ...(process.platform === "win32" ? windowsTools : {}) });

/**
 * The builds tdlib.yml saved on main that a release takes from the cache, by system: the stamp each
 * was made for and the SHA-256 of what it holds (`--digest`). Any job on main can save a cache under
 * any key, so a release takes a saved build only if it's this one, and builds it from source otherwise.
 * Put a system's here from what tdlib.yml prints, once it has built for a new stamp.
 */
const BUILT = {
  // tdlib.yml's runs 44751625116 and, for Linux, 44753566679, of 2026-11-20.
  windows: { stamp: "900f305490475265fe97fbb7be70b98b55a3b1db764b9ec22ee423220d76ce73", digest: "cbcb140462fdbf8cfea4d33887d93825568cadc56ffc9a1a82fcd8348b251f62" },
  linux: { stamp: "2db4509d6d1195602705b4c800cab42fe422174f410fc7a5d5d3c8711ced2b31", digest: "262009b7dcfbeb8fc1bd5aead98fc6519cb0a577d7ab34e4299cbd2c48ed6258" },
  macos: { stamp: "2db4509d6d1195602705b4c800cab42fe422174f410fc7a5d5d3c8711ced2b31", digest: "8677f58be5c34b6ae2286df6b5575e65f966e3791a6244e7c66555f6354c1aa7" },
  ios: { stamp: "891ad88633c80d6cf348a59074503e17e283ea3ea5c2cf243d3887191d09042b", digest: "8728872fa11ffc48b75ffbf3e10a8d219b125f36f8cfced5321c3d308f6c2134" },
};

/** The SHA-256 of every file under a folder, each by its path from there, in order, and a link by where it points. */
export function builtDigest(dir) {
  const hash = createHash("sha256");
  const walk = (relative) => {
    for (const name of readdirSync(join(dir, relative)).sort()) {
      const path = relative ? `${relative}/${name}` : name;
      const full = join(dir, path);
      const info = lstatSync(full);
      if (info.isDirectory()) walk(path);
      else {
        const data = info.isSymbolicLink() ? Buffer.from(`link:${readlinkSync(full)}`) : readFileSync(full);
        hash.update(`${path}\0${data.length}\0`);
        hash.update(data);
      }
    }
  };
  walk("");
  return hash.digest("hex");
}

/** Whether what's built for a system is the build `BUILT` names for its stamp now. */
function checkBuilt(system) {
  const pinned = BUILT[system];
  const dir = system === "ios" ? join(iosDeps, "tdlib") : tdlibDir;
  const stamp = system === "ios" ? tdlibIosStamp() : tdlibStamp();
  if (!pinned || pinned.stamp !== stamp) return `No build of TDLib for ${system} is pinned for stamp ${stamp}.`;
  if (!existsSync(dir)) return `There's no TDLib for ${system} in ${dir}.`;
  const digest = builtDigest(dir);
  return digest === pinned.digest ? null : `TDLib for ${system} is ${digest}, not the pinned ${pinned.digest}.`;
}

/** What a build for this system is stamped with, which changes with what it's made from and how. */
export function tdlibStamp() {
  return stampOf({ RECIPE, pins: Object.values(desktopPins()).map((pin) => pin.sha256) });
}

// Tried a few times, waiting longer each time, as scripts/ffmpeg.mjs does. Read whole before it's
// written: streamed to a runner's slow disk, Node's fetch pauses, and a server that closes the
// connection as it ends, as nasm.us does, then fails an assertion in it that ends the process
// outside this try, as it did twice on 2026-11-14 on Windows. The largest, Strawberry Perl's
// 300 MB, fetched only where no Perl is installed, fits in memory.
async function download(url, file) {
  const partial = `${file}.partial`;
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      writeFileSync(partial, Buffer.from(await response.arrayBuffer()));
      renameSync(partial, file);
      return;
    } catch (error) {
      const why = error.cause?.message ?? error.message;
      if (attempt === 5) throw new Error(`${url} couldn't be fetched: ${why}`);
      console.log(`${url}: ${why}, trying again`);
      await new Promise((done) => setTimeout(done, attempt * 5000));
    }
  }
}

/** Fetches one pinned file into `dir`, checked against its hash, and says where it is. */
async function fetchPinned(dir, { url, sha256: expected }) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, url.split("/").pop());
  if (existsSync(file) && sha256(file) === expected) return file;
  console.log(`Downloading ${url}`);
  await download(url, file);
  const actual = sha256(file);
  if (actual !== expected) {
    rmSync(file);
    throw new Error(`${file} has SHA-256 ${actual}, expected ${expected}`);
  }
  return file;
}

// Windows' own tar reads zip files, and the one Git Bash puts first on PATH doesn't.
const tar = process.platform === "win32" ? join(process.env.SystemRoot, "System32", "tar.exe") : "tar";

/** Unpacks an archive into `dir`, emptied first, and says where its one top folder went. */
function unpack(archive, dir, ...members) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const done = spawnSync(tar, ["-xf", archive, "-C", dir, ...members], { stdio: "inherit" });
  if (done.status !== 0) throw new Error(`Unpacking ${archive} failed`);
  const entries = readdirSync(dir);
  return entries.length === 1 ? join(dir, entries[0]) : dir;
}

function runIn(cwd, environment, program, args) {
  console.log(`> ${program} ${args.join(" ")}`);
  const done = spawnSync(program, args, { cwd, env: environment, stdio: "inherit" });
  if (done.error) throw new Error(`${program} couldn't be started: ${done.error.message}`);
  if (done.status !== 0) throw new Error(`${program} ${args.join(" ")} failed in ${cwd}`);
}

/**
 * The environment Visual Studio's x64 command prompt has: cl, link, nmake, and the CMake and
 * Ninja that come with its build tools.
 */
function visualStudioEnvironment() {
  const vswhere = join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft Visual Studio", "Installer", "vswhere.exe");
  const found = spawnSync(vswhere, ["-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"], { encoding: "utf8" });
  const installation = found.stdout?.trim().split(/\r?\n/)[0];
  if (!installation) throw new Error("Building TDLib needs Visual Studio's C++ build tools.");
  const vcvars = join(installation, "VC", "Auxiliary", "Build", "vcvars64.bat");
  const dump = spawnSync("cmd.exe", ["/d", "/s", "/c", `"call "${vcvars}" >nul && set"`], { encoding: "utf8", windowsVerbatimArguments: true });
  if (dump.status !== 0) throw new Error(`${vcvars} failed`);
  const environment = {};
  for (const line of dump.stdout.split(/\r?\n/)) {
    const at = line.indexOf("=");
    if (at > 0) environment[line.slice(0, at)] = line.slice(at + 1);
  }
  return environment;
}

/** A Perl that's Windows' own, with the modules OpenSSL's Configure takes, or None. */
function nativePerl() {
  const check = spawnSync("perl", ["-MIPC::Cmd", "-MLocale::Maketext::Simple", "-e", "print $^O"], { encoding: "utf8" });
  return check.status === 0 && check.stdout.trim() === "MSWin32" ? "perl" : null;
}

/**
 * How many compilers run at once: no more than memory allows for each at TDLib's largest file, and
 * at least one. That's about two gigabytes in MSVC, and in Apple's clang 1.6, for `Requests.cpp`
 * for iOS on 2026-11-14, with every file but four under one. macOS counts what it would hand back
 * at once as taken, and compresses and swaps before it ends a process, so there it's what the Mac
 * has but two gigabytes: by what was free, GitHub's runners for macOS ran one compiler at a time.
 */
function jobs() {
  const gigabyte = 1024 ** 3;
  const [memory, each] = process.platform === "darwin"
    ? [totalmem() - 2 * gigabyte, 1.6 * gigabyte]
    : [Math.max(freemem(), totalmem() / 2), 2.5 * gigabyte];
  return Math.max(1, Math.min(availableParallelism(), Math.floor(memory / each)));
}

// gperf 3.1's own build is autotools. This builds the same program from its sources anywhere CMake
// runs, with the configuration its configure would write for a compiler without variable arrays.
const GPERF_CMAKE = `cmake_minimum_required(VERSION 3.10)
project(gperf CXX C)
# Its sources keep \`register\`, which C++17 refused, and which clang 21 takes as its default.
set(CMAKE_CXX_STANDARD 14)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
add_library(gperflib STATIC lib/getline.cc lib/getopt.c lib/getopt1.c lib/hash.cc)
target_include_directories(gperflib PUBLIC lib)
file(GLOB GPERF_SOURCES src/*.cc)
add_executable(gperf \${GPERF_SOURCES})
target_include_directories(gperf PRIVATE src \${CMAKE_CURRENT_BINARY_DIR})
target_link_libraries(gperf gperflib)
`;
const GPERF_CONFIG = `#define PACKAGE_BUGREPORT "bug-gperf@gnu.org"
#define PACKAGE_NAME "GNU gperf"
#define PACKAGE_STRING "GNU gperf 3.1"
#define PACKAGE_TARNAME "gperf"
#define PACKAGE_URL "https://www.gnu.org/software/gperf/"
#define PACKAGE_VERSION "3.1"
`;

/** Builds gperf for this machine, for TDLib's build alone, and says where it is. */
function buildGperf(archive, unpacked, built, cmake, generator, parallel) {
  const source = unpack(archive, join(unpacked, "gperf"));
  writeFileSync(join(source, "CMakeLists.txt"), GPERF_CMAKE);
  mkdirSync(join(built, "gperf"), { recursive: true });
  writeFileSync(join(built, "gperf", "config.h"), GPERF_CONFIG);
  cmake(join(built, "gperf"), [...cmakeCommon(generator), source]);
  cmake(join(built, "gperf"), ["--build", ".", "--parallel", parallel]);
  return join(built, "gperf", process.platform === "win32" ? "gperf.exe" : "gperf");
}

/** What a CMake project is configured with here: a release, static, with the static C runtime on Windows. */
function cmakeCommon(generator) {
  return [
    ...(generator ? ["-G", generator] : []),
    "-DCMAKE_BUILD_TYPE=Release",
    "-DCMAKE_POLICY_DEFAULT_CMP0091=NEW",
    "-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded",
    "-DCMAKE_POSITION_INDEPENDENT_CODE=ON",
    ...(process.platform === "darwin" ? ["-DCMAKE_OSX_DEPLOYMENT_TARGET=14.2"] : []),
  ];
}

/** Makes sure TDLib is built in `<depsDir>/tdlib`, and says where that is. */
export async function ensureTdlib(depsDir = nativeAppDeps) {
  const windows = process.platform === "win32";
  const pins = desktopPins();
  const stamp = tdlibStamp();
  const prefix = join(depsDir, "tdlib");
  const stampFile = join(prefix, ".stamp");
  if (existsSync(stampFile) && readFileSync(stampFile, "utf8") === stamp) return prefix;

  const work = join(depsDir, "tdlib-build");
  const archives = {};
  for (const [name, pin] of Object.entries(pins)) {
    if (name === "perl" && nativePerl()) continue;
    archives[name] = await fetchPinned(work, pin);
  }

  const started = Date.now();
  const environment = windows ? visualStudioEnvironment() : { ...process.env };
  const generator = windows ? "Ninja" : null;
  const parallel = String(jobs());
  console.log(`Building TDLib and what it needs, at ${parallel} compilers at once, which only happens once...`);
  const cmake = (cwd, args) => runIn(cwd, environment, "cmake", args);

  rmSync(prefix, { recursive: true, force: true });
  const staging = `${prefix}.building`;
  rmSync(staging, { recursive: true, force: true });
  const unpacked = join(work, "src");
  const built = join(work, "build");
  rmSync(built, { recursive: true, force: true });

  // gperf, for TDLib's build alone.
  const gperf = buildGperf(archives.gperf, unpacked, built, cmake, generator, parallel);

  // zlib, static.
  const zlibSource = unpack(archives.zlib, join(unpacked, "zlib"));
  mkdirSync(join(built, "zlib"), { recursive: true });
  cmake(join(built, "zlib"), [
    ...cmakeCommon(generator),
    `-DCMAKE_INSTALL_PREFIX=${staging}`,
    "-DZLIB_BUILD_SHARED=OFF",
    "-DZLIB_BUILD_STATIC=ON",
    "-DZLIB_BUILD_TESTING=OFF",
    zlibSource,
  ]);
  cmake(join(built, "zlib"), ["--build", ".", "--parallel", parallel]);
  cmake(join(built, "zlib"), ["--install", "."]);
  const zlibLibrary = join(staging, "lib", readdirSync(join(staging, "lib")).find((file) => /^(libz\.a|zs\.lib|zlibstatic\.lib)$/.test(file)) ?? "");
  if (!existsSync(zlibLibrary)) throw new Error(`No static zlib in ${join(staging, "lib")}`);

  // OpenSSL, static, without its programs, tests or loadable modules.
  const opensslSource = unpack(archives.openssl, join(unpacked, "openssl"));
  const opensslOptions = ["no-shared", "no-apps", "no-tests", "no-docs", "no-module", `--prefix=${staging}`, `--openssldir=${join(staging, "ssl")}`, "--libdir=lib"];
  if (windows) {
    let perl = nativePerl();
    if (!perl) {
      // Only its `perl` folder, which unpack names, as the one folder there.
      perl = join(unpack(archives.perl, join(work, "perl"), "perl"), "bin", "perl.exe");
    }
    const nasmDir = unpack(archives.nasm, join(work, "nasm"));
    const opensslEnvironment = { ...environment, PATH: `${nasmDir};${environment.PATH ?? environment.Path}` };
    delete opensslEnvironment.Path;
    runIn(opensslSource, opensslEnvironment, perl, ["Configure", "VC-WIN64A", ...opensslOptions]);
    runIn(opensslSource, opensslEnvironment, "nmake", ["/nologo", "build_sw"]);
    runIn(opensslSource, opensslEnvironment, "nmake", ["/nologo", "install_sw"]);
  } else {
    runIn(opensslSource, environment, "./Configure", opensslOptions);
    runIn(opensslSource, environment, "make", [`-j${parallel}`, "build_sw"]);
    runIn(opensslSource, environment, "make", ["install_sw"]);
  }
  const [cryptoLibrary, sslLibrary] = windows ? ["libcrypto.lib", "libssl.lib"] : ["libcrypto.a", "libssl.a"];

  // TDLib, as static libraries, without its tests, benchmarks or shared library.
  const tdlibSource = unpack(archives.tdlib, join(unpacked, "tdlib"));
  mkdirSync(join(built, "tdlib"), { recursive: true });
  cmake(join(built, "tdlib"), [
    ...cmakeCommon(generator),
    `-DCMAKE_INSTALL_PREFIX=${staging}`,
    "-DTD_INSTALL_SHARED_LIBRARIES=OFF",
    "-DTD_INSTALL_STATIC_LIBRARIES=ON",
    "-DTD_ENABLE_JNI=OFF",
    "-DBUILD_TESTING=OFF",
    `-DGPERF_EXECUTABLE=${gperf}`,
    `-DOPENSSL_ROOT_DIR=${staging}`,
    "-DOPENSSL_USE_STATIC_LIBS=TRUE",
    `-DOPENSSL_INCLUDE_DIR=${join(staging, "include")}`,
    `-DOPENSSL_CRYPTO_LIBRARY=${join(staging, "lib", cryptoLibrary)}`,
    `-DOPENSSL_SSL_LIBRARY=${join(staging, "lib", sslLibrary)}`,
    `-DZLIB_INCLUDE_DIR=${join(staging, "include")}`,
    `-DZLIB_LIBRARY=${zlibLibrary}`,
    tdlibSource,
  ]);
  cmake(join(built, "tdlib"), ["--build", ".", "--target", "tdjson_static", "--parallel", parallel]);
  cmake(join(built, "tdlib"), ["--install", "."]);

  writeFileSync(join(staging, "VERSION"), `TDLib ${TDLIB_COMMIT}\n`);
  writeFileSync(join(staging, ".stamp"), stamp);
  renameSync(staging, prefix);
  // What it was built from stays for the next build, and the build itself goes.
  rmSync(built, { recursive: true, force: true });
  rmSync(unpacked, { recursive: true, force: true });
  console.log(`TDLib built in ${Math.round((Date.now() - started) / 60000)} minutes.`);
  return prefix;
}

/**
 * What a build of the iPhone app needs for Telegram, where it's given the app's api_id
 * (`telegramCredentials`): TDLib built for it, and an environment for XcodeGen and Xcode with
 * `ZUNA_TELEGRAM`, which takes in apps/ios/telegram.yml and the settings that link TDLib into the
 * app, and the api_id, which
 * Xcode reads as build settings into the app's Info.plist, off any command line a log would show.
 * Without one, or with `ZUNA_TELEGRAM=0`, none of it: that build has no Telegram and needs no
 * TDLib, as the desktop's builds without its engine. `sdks` are the SDKs it's built for, both
 * unless it's only for phones.
 */
export async function iosTelegram({ sdks } = {}) {
  const credentials = process.env.ZUNA_TELEGRAM === "0" ? null : telegramCredentials();
  if (!credentials) return { ZUNA_TELEGRAM: "" };
  await ensureTdlibIos(iosDeps, sdks);
  return { ZUNA_TELEGRAM: "YES", ...credentials };
}

/**
 * Hardening of TDLib's own code, which runs in the app's process: typed allocation of what C
 * allocates (`malloc_type_*`, which Apple's headers bring back to iOS 17), stack variables set to
 * zero, and libc++'s cheap checks of bounds. Not C++'s typed `new` and `delete`
 * (`-ftyped-cxx-new-delete`): the compiler calls libc++'s typed operators for them whatever the
 * deployment target, nothing says which iOS first has those, and one the app's oldest iOS lacks
 * would keep the whole app from starting there.
 */
const HARDENING_C = ["-ftyped-memory-operations", "-ftrivial-auto-var-init=zero"];
const HARDENING_CXX = [...HARDENING_C, "-D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_FAST"];

/** The slices it's built in, as Xcode builds the app: arm64 for phones and for the simulator. */
const IOS_SLICES = [
  { sdk: "iphoneos", arch: "arm64" },
  { sdk: "iphonesimulator", arch: "arm64" },
];

/** The SDKs it's built for, each in a folder of its own, which Xcode finds by `$(PLATFORM_NAME)`. */
const IOS_SDKS = [...new Set(IOS_SLICES.map((slice) => slice.sdk))];

const IOS_PINS = { tdlib: sources.tdlib, openssl: sources.openssl, gperf: sources.gperf };

/** What one SDK's build is stamped with: its slices, what they're made from, and how. */
function iosStamp(sdk) {
  return stampOf({
    IOS_RECIPE,
    minimum: IOS_TELEGRAM_MINIMUM,
    slices: IOS_SLICES.filter((slice) => slice.sdk === sdk),
    pins: Object.values(IOS_PINS).map((pin) => pin.sha256),
    patch: sha256(IOS_PATCH),
  });
}

/** What a build for every SDK is stamped with, as CI saves them together. */
export function tdlibIosStamp() {
  return stampOf(IOS_SDKS.map(iosStamp));
}

const minimumFlag = (sdk) => `-m${sdk === "iphonesimulator" ? "ios-simulator" : "ios"}-version-min=${IOS_TELEGRAM_MINIMUM}`;

// OpenSSL's own iOS targets each name one architecture and an old iOS: this one takes both, and
// the hardening, from the environment of each build. Configure reads every file in its
// Configurations folder, after 15-ios.conf, which has `ios-common`.
const OPENSSL_IOS_CONFIG = `my %targets = (
    "zuna-ios" => {
        inherit_from => [ "ios-common" ],
        CC => "xcrun -sdk $ENV{ZUNA_SDK} cc",
        cflags => add("-arch $ENV{ZUNA_ARCH} $ENV{ZUNA_MINIMUM} -fno-common $ENV{ZUNA_HARDENING}"),
        bn_ops => "SIXTY_FOUR_BIT_LONG RC4_CHAR",
    },
);
`;

/**
 * Makes sure TDLib is built for the iPhone app in `<depsDir>/tdlib`, and says where that is: a
 * folder for each of `sdks`, `iphoneos` and `iphonesimulator` unless it names fewer, each with
 * `include`, `lib`, every library holding the SDK's slices, and a stamp of its own, so that one is
 * built without the other. OpenSSL goes without its assembly, as it has since it was first built
 * for a slice whose signed pointers that assembly isn't written for: arm64 alone could take it,
 * which hasn't been tried. TDLib's sources are written once by a build for this Mac, as a cross
 * build needs.
 */
export async function ensureTdlibIos(depsDir = iosDeps, sdks = IOS_SDKS) {
  if (process.platform !== "darwin") throw new Error("TDLib for the iPhone builds on a Mac.");
  const unknown = sdks.filter((sdk) => !IOS_SDKS.includes(sdk));
  if (unknown.length > 0) throw new Error(`TDLib for the iPhone isn't built for ${unknown.join(", ")}.`);
  const prefix = join(depsDir, "tdlib");
  const stale = IOS_SDKS.filter((sdk) => {
    if (!sdks.includes(sdk)) return false;
    const stampFile = join(prefix, sdk, ".stamp");
    return !existsSync(stampFile) || readFileSync(stampFile, "utf8") !== iosStamp(sdk);
  });
  if (stale.length === 0) return prefix;

  const work = join(depsDir, "tdlib-build");
  const archives = {};
  for (const [name, pin] of Object.entries(IOS_PINS)) archives[name] = await fetchPinned(work, pin);

  const started = Date.now();
  const environment = { ...process.env };
  const parallel = String(jobs());
  console.log(`Building TDLib for the iPhone, for ${stale.join(" and ")}, at ${parallel} compilers at once, which only happens once...`);
  const cmake = (cwd, args) => runIn(cwd, environment, "cmake", args);
  const sdkPath = (sdk) => spawnSync("xcrun", ["--sdk", sdk, "--show-sdk-path"], { encoding: "utf8" }).stdout.trim();

  mkdirSync(prefix, { recursive: true });
  const unpacked = join(work, "src");
  const built = join(work, "build");
  rmSync(built, { recursive: true, force: true });

  const gperf = buildGperf(archives.gperf, unpacked, built, cmake, null, parallel);

  // TDLib's generated sources, written into its source by a build for this Mac, patched first, as
  // the patch changes its API. git apply works outside a repository, as a plain patch. Inside one,
  // as .deps is, it would take the patch's paths from the repository's top and skip them without
  // a word, so it's kept from looking past TDLib's folder for one.
  const tdlibSource = unpack(archives.tdlib, join(unpacked, "tdlib"));
  const gitEnvironment = { ...environment, GIT_CEILING_DIRECTORIES: resolve(unpacked) };
  delete gitEnvironment.GIT_DIR;
  delete gitEnvironment.GIT_WORK_TREE;
  runIn(tdlibSource, gitEnvironment, "git", ["-c", "core.autocrlf=false", "apply", "--whitespace=nowarn", IOS_PATCH]);
  if (!readFileSync(join(tdlibSource, "td", "generate", "scheme", "td_api.tl"), "utf8").includes("getPushEncryptionKeys")) {
    throw new Error(`${IOS_PATCH} didn't reach TDLib`);
  }
  mkdirSync(join(built, "tdlib-generate"), { recursive: true });
  cmake(join(built, "tdlib-generate"), [...cmakeCommon(null), "-DTD_GENERATE_SOURCE_FILES=ON", `-DGPERF_EXECUTABLE=${gperf}`, tdlibSource]);
  cmake(join(built, "tdlib-generate"), ["--build", ".", "--parallel", parallel]);

  const opensslSource = unpack(archives.openssl, join(unpacked, "openssl"));
  writeFileSync(join(opensslSource, "Configurations", "60-zuna-ios.conf"), OPENSSL_IOS_CONFIG);

  const installs = [];
  for (const slice of IOS_SLICES.filter((slice) => stale.includes(slice.sdk))) {
    const name = `${slice.sdk}-${slice.arch}`;
    const install = join(built, `install-${name}`);
    installs.push({ ...slice, install });

    // OpenSSL, static, without its assembly, programs, tests or loadable modules, built out of its source.
    const openssl = join(built, `openssl-${name}`);
    mkdirSync(openssl, { recursive: true });
    const opensslEnvironment = { ...environment, ZUNA_SDK: slice.sdk, ZUNA_ARCH: slice.arch, ZUNA_MINIMUM: minimumFlag(slice.sdk), ZUNA_HARDENING: HARDENING_C.join(" ") };
    runIn(openssl, opensslEnvironment, "perl", [join(opensslSource, "Configure"), "zuna-ios", "no-asm", "no-shared", "no-apps", "no-tests", "no-docs", "no-module", `--prefix=${install}`, `--openssldir=${join(install, "ssl")}`, "--libdir=lib"]);
    runIn(openssl, opensslEnvironment, "make", [`-j${parallel}`, "build_sw"]);
    runIn(openssl, opensslEnvironment, "make", ["install_sw"]);

    // TDLib, against it and the SDK's zlib.
    const tdlib = join(built, `tdlib-${name}`);
    mkdirSync(tdlib, { recursive: true });
    const sdk = sdkPath(slice.sdk);
    cmake(tdlib, [
      "-DCMAKE_BUILD_TYPE=Release",
      "-DCMAKE_SYSTEM_NAME=iOS",
      `-DCMAKE_OSX_SYSROOT=${slice.sdk}`,
      `-DCMAKE_OSX_ARCHITECTURES=${slice.arch}`,
      `-DCMAKE_OSX_DEPLOYMENT_TARGET=${IOS_TELEGRAM_MINIMUM}`,
      `-DCMAKE_C_FLAGS=${HARDENING_C.join(" ")}`,
      `-DCMAKE_CXX_FLAGS=${HARDENING_CXX.join(" ")}`,
      "-DCMAKE_POSITION_INDEPENDENT_CODE=ON",
      `-DCMAKE_INSTALL_PREFIX=${install}`,
      "-DTD_INSTALL_SHARED_LIBRARIES=OFF",
      "-DTD_INSTALL_STATIC_LIBRARIES=ON",
      "-DTD_ENABLE_JNI=OFF",
      "-DBUILD_TESTING=OFF",
      "-DOPENSSL_FOUND=1",
      `-DOPENSSL_INCLUDE_DIR=${join(install, "include")}`,
      `-DOPENSSL_CRYPTO_LIBRARY=${join(install, "lib", "libcrypto.a")}`,
      `-DOPENSSL_SSL_LIBRARY=${join(install, "lib", "libssl.a")}`,
      `-DOPENSSL_LIBRARIES=${join(install, "lib", "libcrypto.a")};${join(install, "lib", "libssl.a")}`,
      `-DZLIB_INCLUDE_DIR=${join(sdk, "usr", "include")}`,
      `-DZLIB_LIBRARY=${join(sdk, "usr", "lib", "libz.tbd")}`,
      tdlibSource,
    ]);
    cmake(tdlib, ["--build", ".", "--target", "tdjson_static", "--parallel", parallel]);
    cmake(tdlib, ["--install", "."]);
  }

  // One folder for each SDK, every library holding that SDK's slices, put in place whole.
  for (const sdk of stale) {
    const slices = installs.filter((slice) => slice.sdk === sdk);
    const out = join(prefix, sdk);
    const staging = `${out}.building`;
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(join(staging, "lib"), { recursive: true });
    runIn(built, environment, "cp", ["-R", join(slices[0].install, "include"), join(staging, "include")]);
    for (const library of readdirSync(join(slices[0].install, "lib")).filter((file) => file.endsWith(".a"))) {
      runIn(built, environment, "lipo", ["-create", ...slices.map((slice) => join(slice.install, "lib", library)), "-output", join(staging, "lib", library)]);
    }
    writeFileSync(join(staging, "VERSION"), `TDLib ${TDLIB_COMMIT}, for iOS ${IOS_TELEGRAM_MINIMUM}, ${slices.map((slice) => slice.arch).join(" and ")}\n`);
    writeFileSync(join(staging, ".stamp"), iosStamp(sdk));
    rmSync(out, { recursive: true, force: true });
    renameSync(staging, out);
  }

  rmSync(built, { recursive: true, force: true });
  rmSync(unpacked, { recursive: true, force: true });
  console.log(`TDLib for the iPhone built in ${Math.round((Date.now() - started) / 60000)} minutes.`);
  return prefix;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const ios = process.argv.includes("--ios");
    const check = process.argv.indexOf("--check-built");
    if (check > 0) {
      const problem = checkBuilt(process.argv[check + 1]);
      if (problem) throw new Error(problem);
      console.log("TDLib is the pinned build.");
    } else if (process.argv.includes("--digest")) console.log(`stamp ${ios ? tdlibIosStamp() : tdlibStamp()}, digest ${builtDigest(ios ? join(iosDeps, "tdlib") : tdlibDir)}`);
    else if (process.argv.includes("--stamp")) console.log(ios ? tdlibIosStamp() : tdlibStamp());
    else if (ios) console.log(`TDLib for the iPhone is in ${await ensureTdlibIos(iosDeps)}`);
    else console.log(`TDLib is in ${await ensureTdlib(nativeAppDeps)}`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
