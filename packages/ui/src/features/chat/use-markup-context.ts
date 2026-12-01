import { useMemo } from "react";
import { useActiveField } from "@/state/store";

const EMPTY = new Map<string, string>();

/**
 * What message rendering needs to know about the current server. Everything here
 * is stable across presence updates, so visible messages don't re-render for them.
 */
export function useMarkupContext() {
  const serverUrl = useActiveField((server) => server.entry.url, "");
  const selfId = useActiveField((server) => server.self?.userId, undefined) ?? "";
  const mentionable = useActiveField((server) => server.mentionable, EMPTY);
  return useMemo(() => ({ serverUrl, mentionable, selfId }), [serverUrl, mentionable, selfId]);
}
