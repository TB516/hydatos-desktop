import { useAtom } from "@effect/atom-react";
import { keepAwake } from "../../../state/idle.ts";
import type { QuickToggleTile } from "./quick-toggle.tsx";

/** The Keep Awake quick toggle, which holds off dimming, locking and suspending while it's on. */
export function useKeepAwakeToggle(): QuickToggleTile {
  const [awake, setAwake] = useAtom(keepAwake);

  return {
    id: "keep-awake",
    label: "Keep Awake",
    subtitle: null,
    iconName: "video-display-symbolic",
    active: awake,
    onToggle: () => setAwake(!awake),
  };
}
