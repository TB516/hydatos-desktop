import { useAtomSet, useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { darkStyleState, setDarkStyleEnabled } from "../../../state/dark-style.ts";
import type { QuickToggleTile } from "./quick-toggle.tsx";

/** The dark style quick toggle. Hidden without GNOME's desktop settings installed. */
export function useDarkStyleToggle(): QuickToggleTile | null {
  const result = useAtomValue(darkStyleState);
  const setEnabled = useAtomSet(setDarkStyleEnabled);

  if (!AsyncResult.isSuccess(result) || !result.value.available) {
    return null;
  }

  const { enabled } = result.value;

  return {
    id: "dark-style",
    label: "Dark Style",
    subtitle: null,
    iconName: "weather-clear-night-symbolic",
    active: enabled,
    onToggle: () => setEnabled(!enabled),
  };
}
