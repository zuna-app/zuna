// The camera's and the screen's switches, which the voice panel in the sidebar and the stage both show.

import type { ChannelPermission } from "@zuna/core";
import { Camera, CameraOff, MonitorOff, MonitorUp } from "lucide-react";
import { Tooltip } from "@/components/ui";
import { t, translate } from "@/lib/i18n";
import { useApp } from "@/state/store";
import { useVoice } from "@/voice/store";

/** Whether this person may do something in the voice channel this device is in, by their role there. Anything goes in a call. */
export function useRoomMay(permission: ChannelPermission): boolean {
  const serverId = useVoice((state) => state.serverId);
  const channelId = useVoice((state) => state.channelId);
  return useApp((state) => {
    const channel = serverId ? state.servers[serverId]?.channels.find((item) => item.id === channelId) : undefined;
    return !channel || channel.may.includes(permission);
  });
}

interface ToggleLook {
  /** The button's own class, which " is-on" is added to while it's on. */
  className: string;
  /** The icon's size. */
  size: number;
}

/** Turns this device's camera on or off. */
export function CameraToggle({ className, size }: ToggleLook) {
  const camera = useVoice((state) => state.camera);
  const toggleCamera = useVoice((state) => state.toggleCamera);
  // Where this person's role may not use a camera, it can't go on, and the media server takes none.
  const may = useRoomMay("voice.camera");
  const label = camera ? t("voice.controls.cameraOff") : may ? t("voice.controls.cameraOn") : t("voice.controls.roleNoCamera");
  return (
    <Tooltip text={label} side="top">
      <button className={`${className}${camera ? " is-on" : ""}`} disabled={!camera && !may} onClick={() => void toggleCamera()} aria-label={label} aria-pressed={camera}>
        {camera ? <Camera size={size} /> : <CameraOff size={size} />}
      </button>
    </Tooltip>
  );
}

/** Shares a screen, or stops sharing it. `refusal` is why this person can't share one here, if they can't. */
export function ScreenToggle({ className, size, refusal }: ToggleLook & { refusal: string | null }) {
  const screen = useVoice((state) => state.screen);
  const startScreen = useVoice((state) => state.startScreen);
  const stopScreen = useVoice((state) => state.stopScreen);
  // The browser asks what to share, and offers its sound when this asks for that.
  const shareSound = useVoice((state) => state.settings.screenSoundByDefault);
  return (
    <Tooltip text={screen ? t("voice.controls.stopSharing") : refusal ? translate(refusal) : t("voice.controls.shareScreen")} side="top">
      <button className={`${className}${screen ? " is-on" : ""}`} disabled={!screen && !!refusal} onClick={() => (screen ? void stopScreen() : void startScreen({ audio: shareSound }))} aria-label={screen ? t("voice.controls.stopSharing") : t("voice.controls.shareScreen")} aria-pressed={!!screen}>
        {screen ? <MonitorOff size={size} /> : <MonitorUp size={size} />}
      </button>
    </Tooltip>
  );
}
