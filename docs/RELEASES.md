# Releasing the native app

How the native app gets from a push to `main` to an Update button in someone's title bar, with nobody deciding a version number or clicking through a release by hand.

Only the native app is released: its Windows installer, its Linux packages and its macOS DMG, on [GitHub Releases](https://github.com/zuna-app/zuna/releases). The iPhone app goes to TestFlight with the nightlies, for the team's own testers, and to App Store Connect with stable releases, for the [App Store](https://apps.apple.com/app/id6766357402), as [below](#the-iphone-app-on-testflight-and-the-app-store). The server, `zuna-web`, the bot and the images aren't on releases yet either (`docs/ROADMAP.md`).

## What happens

- **Claude picks the version.** Every change is read and counted as minor, patch or build.
- **A nightly when someone asks for one.** Built and published as a prerelease, with a changelog of every commit since the last release, whichever session pushed it. Claude asks once its work is pushed, and never cuts one unasked. It's tested on the machine the session ran on, not on CI.
- **The iPhone app on TestFlight with each nightly that changes it.** Signed and uploaded by CI, for the team's own testers.
- **The iPhone app on App Store Connect with each stable release.** Signed and uploaded by CI, ready to be submitted for review there.
- **A stable release on "release a new stable version".** Published only after CI has run its tests.
- **Work goes on `main`, and so does every release.** A line's first stable release, `0.2.0`, makes its branch, `release/0.2`, at the commit it tags, which GitHub keeps from ever moving, so what went out stays as it was, [below](#release-lines). The line's patches are released from `main` too.
- **Servers on stable build stable releases.** `deploy/update.sh` builds the newest stable release's tag on a server's stable channel, the installers' default, and `main`'s newest commit on nightly ([LINUX.md](LINUX.md#updating)). So a fix to the server reaches servers on stable only with the next stable release, which is cut only when an app changed too.
- **Each push to `main` is checked.** `.github/workflows/main.yml` runs `ci.yml`'s `test` job: the type checks, the tests of the crypto core, the server, the core, the release script, the languages and the plugin SDK, and the web app's build. A push that only changes docs starts nothing. `codeql.yml` scans the same pushes for GitHub's code scanning, whose alerts stop none of them.
- **The app updates itself on Windows and macOS.** A channel switch in Settings, stable or nightly, and a switch to turn automatic updates off. When a newer build is out, an Update button shows beside the window's buttons. Pressing it closes the app, installs the update and starts the app again.

## Versions

A version is `MAJOR.MINOR.PATCH` and a build number.

- **The build number is how many commits the commit released has behind it** (`git rev-list --count`). No branch is ever force-pushed, so along `main` it only goes up, needs no file to keep it, and is the same on every machine. The updater compares build numbers and nothing else, so every release has a build above every release before it, of either channel. When one would have no build of its own, as a stable release cut where the last nightly was would, which TestFlight refuses as it takes each build of a version once, the script gives it one with a commit.
- **The three-part number is what the next stable release will be called.** It lives in the root `package.json`, with every other file that says it kept the same by the release script: each workspace's `package.json`, `package-lock.json`, the crates' `Cargo.toml` and `Cargo.lock`, and iOS's `MARKETING_VERSION` in `apps/ios/project.yml`, which App Store Connect takes no more builds of once that version is out. The iPhone app's build number is the same commit count, set as it's archived.
- **A nightly is `0.1.1-nightly.1150`,** tagged `v0.1.1-nightly.1150`. **A stable release is `0.1.0`,** tagged `v0.1.0`, with its build number in its manifest. Both carry it as the fourth part of the exe's Windows version.

What each change counts as:

| Level | What it is | Examples |
|---|---|---|
| minor | Something new a person can see or do in the app | A feature, a new setting, a platform gaining what another had |
| patch | A change to what's already there that someone could notice | A fix, a security or privacy fix, a speed-up, new wording, a dependency update that reaches the app |
| build | Nothing anyone using the app would notice | Refactors, tests, docs, CI, scripts, and anything that isn't in the native app: server, web, iOS, site, bot |
| major | Only on a person's word | 1.0.0 |

The next version is the last stable's, raised once by the highest level among the commits since it, and at least a patch. After `0.11.0`: a refactor gives `0.11.1-nightly.1110`, a fix after it `0.11.1-nightly.1112` (only the build moves), a feature `0.12.0-nightly.1115`, another feature `0.12.0-nightly.1120`. The files remember the highest level so far, so a later nightly of fixes alone doesn't take the number back down. Until the first stable release the number stays `0.1.0`, which becomes that release.

The level comes from reading each commit's diff, not just its subject, and the decision is written down as the changelog: every commit since the last release under **New**, **Fixed and changed** or **Under the hood**. The script works the level out from those headings, so the changelog and the version can't disagree.

A commit's tag says where a change is, not how big it is: a `desktop:` commit can be any of the three levels, and a `core:` one can reach the app or not. What reaches the app is decided by the paths a commit touched: `APP_PATHS` in `scripts/release.mjs` lists what the app is built from. A commit that touches none of it can only go under the hood. `IOS_PATHS` beside it lists what the iPhone app is built from: a commit that touches it makes a nightly owed too, but stays under the hood unless it reaches the native app as well, as the version is the native app's.

## Release lines

A line is a minor version and its patches: `0.2` is `0.2.0`, `0.2.1` and on. Its branch, `release/0.2`, is made at the line's first release and never moves, as what went out doesn't change.

- **A line's first stable release makes its branch,** at the commit it tags, pushed with the tag in one atomic push, so neither goes out without the other. The line's patches leave it where it is.
- **GitHub keeps it there,** by three rulesets on `release/*`, [below](#the-release-workflow): only the repository's admins make a line's branch, and nobody pushes to one or deletes one, admins included.
- **A fix to what's out is released from `main`,** with whatever else `main` has by then, as a patch or as the next line. Nothing releases a fix alone while `main` holds what isn't ready.
- **Nightlies come from `main`** too, and the hook asks about `main`'s commits alone.

## `scripts/release.mjs`

One script, with no dependency beyond git, Node and, for the keys, the cleanup and the deployments `plan` reads, `gh`.

| Command | What it does |
|---|---|
| `npm run release:pending` | Lists the commits since the last release of each channel, with the files each touched, and says whether any reach the native app. For a stable release it also says which heading each commit was under in a nightly |
| `npm run release:nightly -- <notes file>` | Cuts a nightly from `origin/main` |
| `npm run release:stable -- <notes file>` | Cuts a stable release from `main`. `--major` makes it the next major one |
| `node scripts/release.mjs owed` | For the hook below: fails when pushed app commits have no nightly |
| `node scripts/release.mjs keygen <stable\|nightly> --out <folder> [--spare] [--pq]` | Makes an update signing key, Ed25519's, or with `--pq` ML-DSA-65's. The private half goes straight into its environment's secret, `UPDATE_SIGNING_KEY` or `UPDATE_SIGNING_KEY_PQ`, and into a file in the folder, and is never shown. A spare only goes into the file |
| `node scripts/release.mjs plan`, `manifest`, `prune` | What the workflow calls, below |

`--dry-run` after either of the two says what would be released and pushes nothing. `npm run test:release` runs the script's own tests, which `npm test` does too.

The notes file:

```markdown
## New
- 1a2b3c4 desktop: added an update button

## Fixed and changed
- 5d6e7f8 desktop: fixed a crash on quitting

## Under the hood
- 9a8b7c6 docs: said how releases work
```

Cutting a release:

1. Refuses unless this is `main`, with nothing uncommitted or unpushed and `HEAD` at its `origin`.
2. Refuses unless the notes name every commit since the last release exactly once, by its short hash, under one of the three headings, and nothing that doesn't reach the app is above Under the hood. The last release is the newest stable one for a stable release, and the newest of either kind for a nightly. Only what follows the hash on a line is ignored: the published changelog takes each commit's subject as it stands.
3. Stops, saying so, when no commit touches what the app is built from, nor what the iPhone app is. A session that only changed the server or the site cuts no nightly, as its build would be the last one again.
4. Works out the version and the build, [above](#versions). If the files don't say the version yet, sets it in all of them and commits `release: numbered the next release 0.12.0`, and when the build would be no higher than a release's before it, commits `release: gave a build of its own to 0.12.0`, then pushes. Neither commit needs a line in any notes.
5. Makes an annotated tag whose message is the changelog, and pushes it, for a line's first stable release with the line's branch made at it, in one atomic push. CI takes it from there. A tag is never moved or deleted by hand.

If the branch moved while it ran, it undoes its commits and says to pull and run it again, as the new commits aren't in the notes.

## The release workflow

`.github/workflows/release.yml` runs for every `v*` tag.

| Job | Runs for | What it does |
|---|---|---|
| `plan` | every tag | Reads the channel, version and build from the tag. Fails unless the tag is annotated, its commit is on `main`, `package.json` agrees with it, and a nightly's number is the commit count. Says which apps to build, below |
| `checks` | stable only | `ci.yml`'s `test`, `advisories` and `desktop` jobs. The iPhone's and PostgreSQL's don't hold a desktop release back |
| `windows` | the native app changed | `npm run dist:windows` on `windows-latest`, with the version, build and channel stamped in, and with the repository's `TELEGRAM_API_ID` and `TELEGRAM_API_HASH`, when they're set, the Telegram engine built from TDLib, which `tdlib.yml` saved on main, and put in the installer beside the app. Holds no other secret: those two are in every installer anyway, for anyone to read |
| `linux` | the native app changed | `npm run dist:linux` in a Debian 12 container, so the program runs wherever glibc is that old or newer: a .deb, an .rpm, a pacman package, an AppImage and a .tar.gz. `scripts/linux-build-deps.sh` installs what it needs, with clang 21 from LLVM's own packages, as LiveKit's libwebrtc ships a libc++ that Debian's clang 14 can't read. With `TELEGRAM_API_ID` and `TELEGRAM_API_HASH`, as for `windows`, the Telegram engine is built from TDLib, which `tdlib.yml` saved on main, linked whole, and put in every package beside the app. Holds no other secret |
| `macos` | the native app changed | `node scripts/macos-app.mjs release` on `xcode-27`: the release build in its bundle, with FFmpeg built from its source, signed ad hoc, and the DMG's backgrounds drawn beside it. With `TELEGRAM_API_ID` and `TELEGRAM_API_HASH`, as for `windows`, the Telegram engine is built from TDLib, which `tdlib.yml` saved on main, and put in the bundle beside the program, where `notarize` signs it as code of its own. Holds no other secret |
| `notarize` | after `macos` | Runs in the `macos` environment. Signs the app with the Developer ID, has Apple notarize it, then its DMG, [below](#the-app-on-macos). Builds nothing |
| `publish` | the native app changed | Runs in the channel's environment. Writes and signs the manifest, then publishes the release: the installer, the Linux packages, the DMG, the macOS app's zip, `update.json`, `update.json.sig`, `update.json.sig2`, `SHA256SUMS`, and the tag's message as the notes. Waits for every system, so a release that's out has all three. A nightly is marked a prerelease, and only a stable release becomes "latest". Builds nothing |
| `ios` | a stable release, or the iPhone app changed | The archive App Store Connect gets, on `xcode-27`, signed ad hoc alone, so that the export keeps each bundle's entitlements. Holds no secret |
| `testflight` | after `ios`, and for a stable release `checks` | Runs in the `testflight` environment. Signs the archive, checks it and uploads it, a nightly's for the team's own testers and a stable release's for the App Store. Builds nothing |

**Which apps a tag builds.** A stable release always builds the native app and the iPhone app. A nightly builds each app only if something it's built from changed since it last shipped, which `plan` reads from the deployments GitHub records for each job that runs in an environment: `nightly` and `release` for the native app, `testflight` for the iPhone app. So a nightly that only changed the iPhone app publishes no GitHub release and its tag stays without one, one that only changed the native app sends nothing to TestFlight, and an app whose run was cancelled or failed is built by the next tag, whatever that one changed. When GitHub can't say, the app is built.

- **Environments.** `release` for stable and `nightly` for nightlies, each holding only its own keys, as `UPDATE_SIGNING_KEY` and `UPDATE_SIGNING_KEY_PQ`. `testflight` holds what signs and uploads the iPhone app, and `macos` what signs and notarizes the macOS app. None has a reviewer, so a stable release waits for nobody's click. `nightly` only runs for `v*-nightly.*` tags, and `release`, `macos` and `testflight` for `v*` tags.
- **Tags.** Three rulesets: only the repository's admins create `v*` tags, nobody moves one, and nobody deletes a stable one. Nightly tags can be deleted, which is how the workflow's cleanup removes them.
- **Release lines.** Three rulesets on `release/*` branches, as for tags: only the repository's admins make one, nobody moves one and nobody deletes one, admins included, so a line's branch stays at its first release for good.
- **A nightly that's overtaken is cancelled.** Two sessions ending close together leave one build, the newer.
- **A failed build publishes nothing.** The next nightly carries its commits. A failed stable release is fixed and released under the next patch number, so its tag is never reused.
- **The 30 newest nightlies are kept.** `publish` deletes older nightly releases and their tags. Stable releases stay for good.
- **`ci.yml`'s `desktop` job** builds TDLib, or takes it from its cache, then the release build with its installer, then the app's tests and the screen share's in a debug build, as the interface's tests click by the ids GPUI keeps only with debug assertions, the Telegram engine's, and `windows-update-check.mjs`. `gh workflow run ci.yml -f jobs=desktop` runs it by hand, as a push to `main` runs the `test` job alone, and `-f jobs=linux` builds the Linux packages the same way, as `-f jobs=macos` does the macOS app's bundle.

On a runner with nothing cached the Windows build takes about 11 minutes and the installer one more, and the Linux build about 10 with its packages. Each Linux package is about 110 MB. TDLib takes about 40 minutes more, 922 MB built. Only Cargo's registry and git checkouts on Windows and macOS, FFmpeg's source on macOS, and TDLib are cached, and a tag's run reads `main`'s caches and never another tag's. Any job on `main` can save a cache under any key, so a release takes only what it can check: no Cargo cache, as Cargo builds unpacked sources without checking them against `Cargo.lock`, FFmpeg's source, which `scripts/ffmpeg.mjs` checks against its hash, and TDLib only if it's the build `BUILT` in `scripts/tdlib.mjs` pins for its stamp (`--check-built`), and otherwise built in the job. `tdlib.yml` builds TDLib on `main` for Windows, Linux, macOS and the iPhone whenever `scripts/tdlib.mjs` changes, or by hand with `gh workflow run tdlib.yml`, and prints each build's stamp and digest, which go in `BUILT` by hand: until they do, a release builds TDLib itself. Each is found by the stamp of what it's built from and how (`node scripts/tdlib.mjs [--ios] --stamp`, `.github/actions/tdlib`), so a change to the script that changes nothing built keeps it, and a release cut before `tdlib.yml` is done builds TDLib itself, the iPhone's for phones alone. The build's own folder is 3.6 GB, and fetching it would take as long as building. Windows Server has no Opus decoder, so the tests don't decode the fixtures' sound there (`ZUNA_TEST_NO_OPUS`).

## What an update is trusted by

The app carries the public keys its updates must be signed with, as Telegram's does. No certificate is involved.

- **Each release has a manifest,** `update.json`: version, build, channel, tag, commit, and for each system that updates itself the name, size and SHA-256 of the file it updates from: `windows-x86_64` the installer, `macos-aarch64` the app's zip. `update.json.sig` is an Ed25519 signature of its bytes, in base64, and `update.json.sig2` an ML-DSA-65 one (FIPS 204, empty context), which a quantum computer doesn't forge as it would Ed25519 ([POST_QUANTUM.md](POST_QUANTUM.md)), both made in `publish` with Node's own `crypto`, Node 24's OpenSSL for ML-DSA. An ML-DSA-65 key is kept as the 32-byte seed it's made from, and `crypto/src/testdata/ml-dsa-node.json` holds Node's signing to what the app checks.
- **Two pairs of keys, one for each channel.** The stable keys are secrets of the `release` environment and the nightly keys of `nightly`. Their public halves are compiled into the app (`STABLE_KEYS`, `NIGHTLY_KEYS`, `STABLE_PQ_KEYS` and `NIGHTLY_PQ_KEYS` in `apps/desktop/src/platform/updates.rs`). `publish` refuses to sign with a key the app at that commit doesn't carry.
- **Builds from before `update.json.sig2` check the first signature alone,** as they always did, and update to a build that checks both. A build that checks both takes no release without the second, so every release from then on carries it.
- **An app on stable only takes a manifest the stable key signed.** One on nightly takes either. A manifest that says stable and was signed with the nightly key reaches nobody.
- **The app checks, in order:** both signatures, by keys of one channel, with the Ed25519 and ML-DSA the crypto core already has, before anything in the manifest is read; that the manifest's channel is the one its key may sign, and one this app follows; that its build is higher than the app's own, so an old release can't be replayed as a downgrade; that the tag and the file's name are what a release's are, as they become part of an address and a path; then the downloaded file's size and SHA-256, and again right before the installer is started. Only then is the update ready.
- **Authenticode stays as a second lock on Windows.** If the running app is signed, the update must be signed by the same publisher too. No build is signed yet: a certificate remains on the roadmap, for the SmartScreen warning on a first download. Updates the app downloads itself don't meet SmartScreen.
- **The code signature is a second lock on macOS.** The bundle unpacked from the zip must satisfy the running app's own designated requirement, its bundle identifier signed by the same team through Apple's certificates, which a release's Developer ID gives it, with all of it and what's nested in it checked, and no link leading out of it. A copy signed ad hoc can't be held to that, so it doesn't update itself.
- **A lost key strands every installed app,** so each private key also has a copy kept offline, and the app carries a spare public key for each channel, whose private half was never on GitHub, to move to if one leaks.

No test or environment variable can swap the keys or the releases' address in a build anyone uses. Only a build made with the `update-check` feature reads them from the environment, which is what the check below installs.

What this doesn't protect against: both maintainers can push a `v*` tag, and the workflow file is read from the tagged commit, so either account alone can sign and ship a release on either channel. A required reviewer on the `release` environment would take a second person for a stable release, and was decided against, to keep releases hands-off.

## The app on Windows

The updater is the same on [macOS](#the-app-on-macos), but for how an update is put in place.

**Finding an update.** At start, every hour, and on Check now, the app asks GitHub for the repository's releases: the latest one on stable, or the newest nightly and the newest stable release on nightly, whichever has the higher build. With automatic updates off, only on Check now, or on picking a channel. It fetches that release's manifest and checks it. Without a sign-in GitHub allows 60 such requests an hour for an address, which an hourly check stays far inside. A newer build is downloaded in the background to `updates` in the app's own data, so the button only shows once pressing it is instant.

**The button.** In the title bar, left of minimize: a small filled pill reading "Update", with the version in its tooltip. Pressing it starts the installer with `/S /relaunch` and quits as Quit in the tray does. In a call it first says the call will end. An update that's ready and never pressed is still installed as the app quits, so nobody stays behind, unless automatic updates are off.

**The installer.** `apps/desktop/installer/zuna.nsi` installs for one person and needs no administrator, so an update never shows a UAC prompt. `/S` installs quietly, and then waits up to 15 seconds for the app to leave by itself before force-closing it. `/relaunch` starts the app once it's installed. If it couldn't replace the program it starts the old one again, which sees its build didn't change and says so in Settings rather than leaving someone with no app.

**Settings, in About.** The version line reads "Version 0.1.1 nightly 1150 for Windows", or "Version 0.1.0 for Windows" for a stable release. Under it:

- **Updates:** Stable or Nightly. "Nightly builds get new changes first, but are tested less."
- **Update automatically,** on unless it's turned off, kept as `autoUpdate` in `settings.json`. Off, the app looks for an update only on Check now, and installs one only when Update is pressed.
- A status line, "Up to date, checked 12 minutes ago" or "Downloading 0.2.0", with Check now, or Update and restart once one is ready, and What's new, which opens the release's page.

**Channels.** A build starts on the channel it was made for, until the person picks one, kept as `updateChannel` in `settings.json`. Going to nightly checks at once. Going back to stable never installs an older build, as the app's data has already moved on: the app stays where it is until a stable release passes it, and the switch says so.

**Which copies update.** Only an installed release build. A development build or a copy run from elsewhere never does, and About says so. `npm run install:windows` makes a nightly of the checkout, so the copy it installs updates itself from releases once one has a higher build.

**Code.** What's the same on every system, the releases, the manifest's checks, channels, looking, downloading and the state the interface reads, is in `apps/desktop/src/platform/updates.rs`. The installer and Authenticode are in `platform/windows/updates.rs`, and the bundle's signature and swapping it in in `platform/macos/updates.rs`. The button is in `title_bar` (`ui/rail.rs`), the settings in `ui/settings/mod.rs`, and the question in a call in `ui/overlays/mod.rs`. `build.rs` and `platform/mod.rs` take `ZUNA_BUILD` and `ZUNA_CHANNEL`, which `appStamp` in `scripts/lib.mjs` gives every release build.

**Linux** shows the same version line and installs nothing itself, as updates there come with the system's packages or a new AppImage. A release build looks for releases as Windows does, at start, every hour and on Check now, on its channel, and holds the manifest to the same checks, its signatures, channel, build and tag, but needs no file in it for Linux and downloads nothing. A release that passes puts a New version pill in the title bar, where Update is on Windows, whose tooltip names the version and which opens the release's page, and Settings' About says it's available, with Download. A switch there, Check for updates, on by default and kept as `checkUpdates` in `settings.json`, turns all of it off, and nothing is asked of GitHub until it's on again. A development build doesn't look.

**Its check.** `node apps/desktop/test/windows-update-check.mjs` builds the app twice with the `update-check` feature, as two builds, installs the older into a folder of its own, and serves releases from this machine signed with keys made for the run. It expects the newer build to be found, downloaded and ready, then pressing Update to quit the app, install the new build and start it. Then that a manifest nobody signed, one the other channel's key signed, a nightly for an app on stable, an older build and a changed file are each refused, that an update nobody pressed is installed as the app quits, and that one that didn't take is said so. Its installers make no shortcuts and write nothing to the registry, and its app keeps its window hidden, so it runs beside an installed Zuna.

## The app on macOS

Each release carries `Zuna-<label>-arm64.dmg`: the app for Apple silicon, from macOS 14.2, signed with the Developer ID under the hardened runtime, notarized by Apple and stapled, so that it opens without asking Apple, offline too. Beside it is `Zuna-<label>-arm64.zip`, the same app zipped by `ditto`, which an installed copy updates itself from.

**Updating.** As on [Windows](#the-app-on-windows): looked for at start, every hour and on Check now, unless automatic updates are off, the same manifest and keys, the same button, settings and channels, in a copy in Applications, the computer's or the person's. The zip is downloaded to `updates` in the app's data and checked against the manifest, then unpacked with `ditto` beside it, and the bundle in it kept only if its signature holds and meets the running app's designated requirement. Pressing Update checks the bundle again and swaps it with the one running in one step, `renamex_np` with `RENAME_SWAP`, so there's never half an app in Applications, and then quits; a shell the app leaves behind waits for it to be gone and opens the new one. The running program carries on from the files it has open. Where the app's data and the app are on different volumes, the bundle is copied beside the app first and swapped from there. An update nobody pressed is swapped in as the app quits. What it came from, with the bundle it replaced, is removed when the new build starts. Swapping needs the person to be able to write to Applications, which an administrator can, and otherwise the update says it couldn't start and stays ready. macOS keeps the app's permissions and keychain items across the swap, as they go by the bundle's identifier and team.

**Its check.** `node apps/desktop/test/mac-update-check.mjs` does what Windows's does, on two builds signed with this Mac's Apple Development identity under an identifier of their own (`node scripts/macos-app.mjs build --update-check`), the older put in a folder of the run's own and started by its program's path, so an installed Zuna is left alone. It also expects a zip whose bundle is signed ad hoc to be refused, and that with automatic updates off nothing is looked for until Check now, and nothing is installed as the app quits. Swapping from another volume isn't in it.

**Built with no secret.** The `macos` job runs `node scripts/macos-app.mjs release`: the app in Release, with FFmpeg built from its pinned source, in its bundle with the build number as the bundle's version, signed ad hoc, and the DMG's backgrounds drawn beside it.

**Signed with nothing built.** The `notarize` job runs only Apple's tools and `node scripts/macos-dist.mjs sign`, which needs no npm install. It imports the Developer ID into a keychain of its own and signs FFmpeg's libraries, the media library, the Telegram engine and then the app with it, timestamped, under the hardened runtime with the app's entitlements. Apple notarizes a zip of the app, and the ticket is stapled to it. Then dmgbuild, pinned by its hash, makes the DMG, which is signed, notarized and stapled too, and Gatekeeper is asked about both as it would be about a download. `npm run dist:macos` does the same on a Mac, with the keychain's Developer ID and the notary credentials saved there as `zuna-notary`, and adds the zip, as `sign` in the workflow does.

**The `macos` environment's secrets.**

| Secret | What it is |
|---|---|
| `MACOS_DEVELOPER_ID_P12`, `MACOS_DEVELOPER_ID_P12_PASSWORD` | The Developer ID Application certificate with its private key, as .p12 in base64, and its password |
| `NOTARY_KEY`, `NOTARY_KEY_ID`, `NOTARY_ISSUER_ID` | A team key for App Store Connect's API with Developer access, which notarizes: its .p8, its ID and its issuer's ID |

Whoever took them could sign and notarize programs as this team's, which Gatekeeper would open, until the certificate is revoked on the developer site and the key in App Store Connect. Only the Account Holder makes a Developer ID, so its .p12 stays kept offline as well as in the environment. The key is replaced as the iPhone app's is.

**Setting it up.** Once, and again when the certificate runs out, five years after it was made:

1. Export the Developer ID from Keychain Access: the login keychain, My Certificates, "Developer ID Application: …", Export, as .p12 with a password, into a folder outside the checkout and outside iCloud Drive. Or take the .p12 kept offline.
2. In App Store Connect, under Users and Access, Integrations, App Store Connect API: a new team key with Developer access. Download its `AuthKey_<ID>.p8` into the folder, and note the Issuer ID above the list.
3. `node scripts/macos-dist.mjs secrets <folder> --issuer <issuer ID>` asks for the certificate's password, checks that it opens a Developer ID Application certificate with its key, and asks Apple's notary service whether the key may notarize. Only then does it set the five secrets with `gh`, showing none of them, making the environment if it isn't there and holding it to `v*` tags.
4. Delete the exported .p12 and the .p8 from the folder.

## The iPhone app on TestFlight and the App Store

Each nightly that changes the iPhone app sends it to TestFlight, marked for internal testing only: the team's own testers get it once App Store Connect has processed it, and it can't go to outside testers or the App Store. Each stable release sends it to App Store Connect unmarked: it's on TestFlight too, and it's the build to choose for the App Store version of its number, which someone then submits for review in App Store Connect and releases once Apple approves it. Nothing in CI submits it, as the upload's key has the Developer role, which can't. `scripts/ios-dist.mjs` does both halves, and `ZUNA_CHANNEL=stable` makes its export the App Store's.

**Its numbers.** The version is `MARKETING_VERSION` in `apps/ios/project.yml`, which the release script sets with the rest, and the build number is the commit count, the same as the release's: TestFlight's 0.1.0 (1150) is `v0.1.0-nightly.1150`. App Store Connect takes no build of a version once it's out on the App Store, so the nightlies after a stable release are the next version's, as everything else is. `CURRENT_PROJECT_VERSION` there only numbers development builds. TestFlight refuses a build number it already has, so a build uploaded by hand would take a nightly's number and that nightly's upload would fail: nobody uploads one.

**Built with no secret.** The `ios` job runs `npm run build:ios`, then `node scripts/ios-dist.mjs archive`: a Release archive with signing turned off and the build number set, each bundle in it then signed ad hoc by `codesign` with its entitlements file from `apps/ios`, the team's prefix filled in, and the app checked for test-only code as `npm run test:ios:release` does. With the repository's `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` the app links TDLib and has Telegram (`apps/ios/telegram.yml`), with TDLib for iOS from the cache `tdlib.yml` saves on main, or built in the job for phones alone, which takes a while. That adds nothing to sign. The ad hoc signature is there for the entitlements. Xcode refuses to sign an iPhone app ad hoc itself, and an export takes each bundle's entitlements from its signature: on 2026-11-11 an archive with no signature at all came out of an export that said it succeeded with no push, app group or shared keychain.

**Signed with nothing built.** The `testflight` job runs only Xcode and `node scripts/ios-dist.mjs upload`, which needs no npm install. It imports the distribution certificate into a keychain of its own, puts the four App Store profiles where Xcode looks, and exports the archive for App Store Connect with them. Then it checks every bundle of what it made: signed with an Apple Distribution certificate, the archive's build, the entitlements its file asks for, with push on Apple's production service, not debuggable, and marked for TestFlight, and a privacy manifest. A nightly's must be marked for the team's own testers and a stable release's mustn't. A stable release's waits for `checks`, as publishing does. Only then does `xcrun altool --upload-package` send it, with the App Store Connect key.

**The `testflight` environment's secrets.**

| Secret | What it is |
|---|---|
| `IOS_DISTRIBUTION_P12`, `IOS_DISTRIBUTION_P12_PASSWORD` | An Apple Distribution certificate with its private key, as .p12 in base64, and its password |
| `IOS_PROFILE_APP`, `IOS_PROFILE_NOTIFICATIONS`, `IOS_PROFILE_BROADCAST`, `IOS_PROFILE_SHARE` | The App Store profiles of `chat.zuna.mobile` and its three extensions, made with that certificate, in base64 |
| `APP_STORE_CONNECT_KEY`, `APP_STORE_CONNECT_KEY_ID`, `APP_STORE_CONNECT_ISSUER_ID` | A team key for App Store Connect's API with the Developer role, which uploads builds: its .p8, its ID and its issuer's ID |

Whoever took them could sign this team's apps and upload builds of them to App Store Connect, for its testers, but not submit one to the App Store, which takes an App Manager. Revoking the certificate on the developer site and the key in App Store Connect ends both, and nothing installed depends on either, as Apple signs what TestFlight installs again. So they're kept nowhere but in the environment, and one that's lost is replaced, not recovered.

**Setting it up.** Once, and again each year, as the certificate and the profiles made with it last a year:

1. In Xcode: Settings, Accounts, the team, Manage Certificates, then **+** and Apple Distribution. Right-click the new certificate, Export Certificate, with a password, into a folder outside the checkout and outside iCloud Drive.
2. On the developer site, under Certificates, Identifiers & Profiles: a new profile of the App Store Connect kind for each of `chat.zuna.mobile`, `chat.zuna.mobile.notifications`, `chat.zuna.mobile.broadcast` and `chat.zuna.mobile.share`, choosing that certificate. Download them into the same folder.
3. In App Store Connect, under Users and Access, Integrations, App Store Connect API: a new team key with Developer access. Download its `AuthKey_<ID>.p8` into the folder, which can only be done once, and note the Issuer ID above the list.
4. `node scripts/ios-dist.mjs secrets <folder> --issuer <issuer ID>` asks for the certificate's password and checks that it opens a certificate with its key, and that each profile is an App Store one of its bundle, of the team, unexpired and made with that certificate. Only then does it set the nine secrets with `gh`, showing none of them. It makes the environment if it isn't there, and holds it to `v*` tags either way, as GitHub makes one with no rule by itself the first time a job names it.
5. Delete the .p12 and the .p8.

**Locally.** `npm run dist:ios` builds, archives and exports as a nightly does, signed with Xcode's own account instead, and checks the result the same way, or as a stable release does with `ZUNA_CHANNEL=stable`. It keeps the IPA in `dist/ios` and uploads nothing.

## An installed build must always be able to update

That's the one exception to "no backward compatibility until the first stable release". From the first nightly on, these only change in ways the oldest build still installed can follow:

- The manifest: `update.json`, `update.json.sig` and `update.json.sig2`, their names, and the fields read from them. An app ignores fields it doesn't know.
- The keys. A new key is compiled into the app first, and only signs once every build that should follow it carries it.
- The installer's flags, `/S` and `/relaunch`, and the installer's name, which the app takes from the manifest.
- On macOS, the zip's name, also taken from the manifest, and that it holds the bundle alone, at its top, signed by the same team with the same identifier.
- Where releases are: the repository's releases on GitHub, and the `releases/latest` and `releases` API calls.

## The rules Claude follows, and the hook

CLAUDE.md has the rules: ask whether to cut a nightly once a session's work is pushed, and cut one only on a yes, what "release a new stable version" means, that Claude picks version numbers, and the levels, under "Releases".

A question can be forgotten at the end of a long session, so `.claude/settings.json`, checked in, has a Stop hook that runs `node scripts/release.mjs owed --hook`. When this checkout has pushed app commits with no nightly, it keeps Claude from ending its turn once, to ask: a turn that's already going on because of the hook ends. It holds a turn only for commits it hasn't held one for before, which it writes down in `.git/zuna-nightly-asked`, so commits waiting for someone's word don't hold every turn after. It fires at the end of a turn, not of a session, so a long session can ask more than once, and cut more than one nightly. The workflow cancels the one overtaken.

## What was set up once

- The `nightly` and `release` environments, with their tag rules, and the three tag rulesets.
- The three rulesets for the lines' branches, on 2026-11-20, with `release/0.1` at `v0.1.0`.
- The `testflight` environment and its secrets, by `node scripts/ios-dist.mjs secrets`, [above](#the-iphone-app-on-testflight-and-the-app-store).
- The `macos` environment and its secrets, by `node scripts/macos-dist.mjs secrets`, [above](#the-app-on-macos).
- Four keys from `keygen`: the stable and the nightly one, each in its environment's secret and in a file kept offline, and a spare of each, which is only in a file kept offline. And four more with `--pq`, for `update.json.sig2`, the same way.
- `TELEGRAM_API_ID` and `TELEGRAM_API_HASH`, the app's from my.telegram.org, as the repository's Actions secrets, which only its owner sets ([TELEGRAM_PLAN.md](TELEGRAM_PLAN.md), "The api_id"). Both are set, so every release carries Telegram. A build without them has none.
- `gh`, signed in, on each machine Claude releases from, so it can watch a run and read why one failed.
- Two plugin signing keys, made with `node packages/plugin-sdk/cli/zuna-plugin.mjs keygen` on 2026-11-12, lasting hybrid keys (Ed25519 and ML-DSA-65 from one seed), apart from the update keys: the one in use, in the `publish` environment of `zuna-app/plugins` as `PLUGIN_SIGNING_KEY` and in a file kept offline, and a spare only in a file kept offline. Their public halves are `PLUGIN_KEYS` in `apps/desktop/src/plugins/trust.rs`. They sign verified plugins and the marketplace's index, nothing else ([PLUGINS.md](PLUGINS.md), "Plugins" in [SECURITY_DETAILS.md](SECURITY_DETAILS.md)).

To replace a key: make the new one with `keygen --spare`, add its public half to the app, release, and only once the builds that matter carry it, set it as the environment's secret. A plugin key the same way, with `zuna-plugin keygen`; the marketplace's next index must then be made with `--previous` left out, as `zuna-plugin index` checks the last one against the key it signs with.

## What hasn't been checked

- **A real update between two published releases,** on an installed copy: the check serves its releases from the machine it runs on. The first build that can update itself is `0.1.0-nightly.1135`.
- **The Linux packages a release carries:** they're built on CI and were never installed or run from there. `linux-check.mjs` and `linux-package-check.mjs` run on a developer's machine, on packages built there.
- **Whether Windows Defender or SmartScreen leaves the unsigned installer alone** when it's downloaded in a browser.
- **The Authenticode lock,** as no build is signed.
- **The macOS DMG a release carries.** Nightly 1156 was built on a runner, in 21 minutes with nothing cached, signed with the Developer ID imported there from the environment, notarized with the key and stapled, and Gatekeeper accepted the app and its DMG on that runner. Opening a DMG downloaded from a release, with the quarantine a browser gives it, hasn't been seen.
- **The iPhone app for the App Store from CI.** Nightlies archived, signed, checked and uploaded on CI reach the team's iPhones from TestFlight, as 1559 and 1601 did. A stable release's upload, unmarked for the App Store, hasn't run.
- **The lines' rulesets refusing a push.** GitHub lists them as the rules of `release/0.1`, but no push, force-push or deletion was tried, and no line's first release has made its branch under them yet. Creation is the admins' alone, as for `v*` tags, which the release script has pushed under all along.
- **Two maintainers' sessions cutting a release at the same moment.** The script refuses when `main` moved, and the workflow cancels a nightly that's overtaken, but neither has been seen happening.

## Later, each its own piece of work

- **An update button on Linux** isn't planned: updates there come with the system's packages or a new AppImage, and the app only says a release is out. A package repository would be the way.
- **An Authenticode certificate,** for the first download's warning.
- **The changelog as TestFlight's What to Test,** set through App Store Connect's API once a build is processed.
- **The server and `zuna-web` back on releases,** when they're ready to be.
