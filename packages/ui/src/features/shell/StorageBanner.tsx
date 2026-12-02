import { HardDrive } from "lucide-react";
import { formatBytes } from "@/lib/format";
import { t } from "@/lib/i18n";
import { useActiveField } from "@/state/store";

/**
 * Where the server's disk stands, which the core holds for its admins alone, while it's
 * running out or full. It stays until there's room again: there's nothing to put it away with.
 */
export function StorageBanner() {
  const storage = useActiveField((server) => server.storage, null);
  if (!storage || storage.level === "ok") return null;
  const full = storage.level === "full";
  const sizes = { free: formatBytes(storage.free), total: formatBytes(storage.total) };
  return (
    <div className={`storage-banner${full ? " is-full" : ""}`} role="status">
      <HardDrive size={16} aria-hidden />
      <div className="storage-banner-text">
        <b>{full ? t("servers.storage.fullTitle") : t("servers.storage.lowTitle")}</b>
        <span>{full ? t("servers.storage.fullBody", sizes) : t("servers.storage.lowBody", sizes)}</span>
      </div>
    </div>
  );
}
