import { REPO } from "./pages";

export const RELEASES_PAGE = `${REPO}/releases/latest`;
/** GitHub's latest release leaves nightlies out, so this is always the newest stable one. */
const LATEST = "https://api.github.com/repos/zuna-app/zuna/releases/latest";

export type System = "windows" | "mac" | "linux" | "ios" | "android";

export interface Download {
  label: string;
  match: RegExp;
}

/** The iPhone and iPad app's page on the App Store, which sends each visitor to their own country's store. */
export const APP_STORE = "https://apps.apple.com/app/id6766357402";

/**
 * What a release carries (docs/RELEASES.md), by the names the native app's scripts give them
 * (scripts/windows-app.mjs, linux-app.mjs and macos-dist.mjs).
 */
const FILES: Record<"windows" | "linux" | "mac", Download[]> = {
  windows: [{ label: "Installer (.exe)", match: /^Zuna-Native-Setup-.*\.exe$/ }],
  mac: [{ label: "Disk image (.dmg)", match: /^Zuna-.*-arm64\.dmg$/ }],
  linux: [
    { label: "AppImage", match: /\.AppImage$/ },
    { label: "Debian, Ubuntu (.deb)", match: /\.deb$/ },
    { label: "Fedora, openSUSE (.rpm)", match: /\.rpm$/ },
    { label: "Arch (.pkg.tar.zst)", match: /\.pkg\.tar\.zst$/ },
    { label: "Anywhere (.tar.gz)", match: /\.tar\.gz$/ },
  ],
};

export function downloadsFor(system: "windows" | "linux" | "mac"): Download[] {
  return FILES[system];
}

/**
 * A download link's click: asks GitHub only then for the latest release, and goes to its file, so
 * the site never needs building again for a release and nobody who doesn't download contacts
 * GitHub. The link itself leads to the releases page, which is where a click without script, or
 * one GitHub doesn't answer, ends up. A click that opens a tab or a menu is left alone.
 */
export function startDownload(download: Download) {
  return (event: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; preventDefault(): void }) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void latestFile(download.match).then((url) => window.location.assign(url ?? RELEASES_PAGE));
  };
}

async function latestFile(match: RegExp): Promise<string | null> {
  try {
    const response = await fetch(LATEST, { credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(5_000) });
    if (!response.ok) return null;
    const body = (await response.json()) as { assets?: { name?: unknown; browser_download_url?: unknown }[] };
    const asset = body.assets?.find((a) => typeof a.name === "string" && match.test(a.name));
    const url = asset?.browser_download_url;
    // Only ever a file of this repository's releases, whatever the answer says.
    return typeof url === "string" && url.startsWith(`${REPO}/releases/download/`) ? url : null;
  } catch {
    return null;
  }
}

export const SYSTEM_NAMES: Record<System, string> = {
  windows: "Windows",
  mac: "macOS",
  linux: "Linux",
  ios: "iPhone",
  android: "Android",
};

export function detectSystem(): System | null {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "ios";
  if (/Android/.test(ua)) return "android";
  if (/Windows/.test(ua)) return "windows";
  if (/Macintosh|Mac OS X/.test(ua)) return "mac";
  if (/Linux|X11|CrOS/.test(ua)) return "linux";
  return null;
}
