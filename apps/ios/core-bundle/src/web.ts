// Link previews on the phone and in the native desktop app. The host fetches pages
// natively, without cookies (WebBridge.swift, web.rs), shrinks pictures, and downloads
// a link's video into a file of its protected cache.

import type { WebAdapter } from "@zuna/core";
import { NativeFile } from "./files";

const g = globalThis as any;
const pending = new Map<number, { resolve: (page: { url: string; type: string; body: Uint8Array }) => void; reject: (error: Error) => void }>();
let nextFetch = 1;

g.__zunaWebDone = (id: number, url: string, type: string, body: Uint8Array | null, error: string | null) => {
  const fetch = pending.get(id);
  if (!fetch) return;
  pending.delete(id);
  if (error || !body) fetch.reject(new Error(error ?? "The page isn't available."));
  else fetch.resolve({ url, type, body });
};

const downloads = new Map<number, { resolve: (download: { url: string; type: string; file: Blob }) => void; reject: (error: Error) => void }>();

g.__zunaWebSaved = (id: number, url: string, type: string, path: string | null, error: string | null) => {
  const download = downloads.get(id);
  if (!download) return;
  downloads.delete(id);
  if (error || !path) download.reject(new Error(error ?? "The file isn't available."));
  else download.resolve({ url, type, file: new NativeFile(path, type.split(";")[0]!.trim()) as unknown as Blob });
};

export const nativeWeb: WebAdapter = {
  fetch: (url, maxBytes) =>
    new Promise((resolve, reject) => {
      const id = nextFetch++;
      pending.set(id, { resolve, reject });
      __zunaHost.webFetch(id, url, maxBytes);
    }),
  shrinkImage: async (body, maxSize) => __zunaHost.imageShrink(body, maxSize),
  download: (url, maxBytes) =>
    new Promise((resolve, reject) => {
      const id = nextFetch++;
      downloads.set(id, { resolve, reject });
      __zunaHost.webDownload(id, url, maxBytes);
    }),
};
