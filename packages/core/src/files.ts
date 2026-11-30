// How the core reads files it uploads and hands back files it downloads. The web
// app and the tests use Blobs. The native desktop app and the iOS app pass
// references to files on disk instead, as their JavaScript engines, QuickJS and
// JavaScriptCore, have no Blobs that can hold bytes.

export interface FileAdapter {
  size(source: Blob): number;
  type(source: Blob): string;
  read(source: Blob, start: number, end: number): Promise<Uint8Array>;
  assemble(parts: Uint8Array[], mime: string): Promise<Blob>;
  /**
   * A new file in the app's protected cache, written a part at a time, for what's too large to
   * hold at once, as a backup is. A host without one, as the web app, makes no backups.
   */
  sink?(extension: string, mime: string): Promise<FileSink>;
}

/** A file being written, a part at a time. */
export interface FileSink {
  append(bytes: Uint8Array): Promise<void>;
  /** The file as written, for the app to move where the person chose. */
  finish(): Promise<Blob>;
  /** Removes what was written. */
  abort(): Promise<void>;
}

export const blobFiles: FileAdapter = {
  size: (source) => source.size,
  type: (source) => source.type,
  read: async (source, start, end) => new Uint8Array(await source.slice(start, end).arrayBuffer()),
  assemble: async (parts, mime) => new Blob(parts as BlobPart[], { type: mime }),
};
