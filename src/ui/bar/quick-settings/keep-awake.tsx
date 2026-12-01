import { useAtom, useAtomValue } from "@effect/atom-react";
import { keepAwake } from "../../../state/idle.ts";
import { moduleEnabled } from "../../../state/settings.ts";
import type { QuickToggleTile } from "./quick-toggle.tsx";

/**
 * The Keep Awake quick toggle, which holds off dimming, locking and suspending while it's on.
 * Hidden while the idle module is off.
 */
export function useKeepAwakeToggle(): QuickToggleTile | null {
  const [awake, setAwake] = useAtom(keepAwake);
  const idle = useAtomValue(moduleEnabled("idle"));

  if (!idle) {
    return null;
  }

  return {
    id: "keep-awake",
    label: "Keep Awake",
    subtitle: null,
    iconName: "video-display-symbolic",
    active: awake,
    onToggle: () => setAwake(!awake),
  };
}
