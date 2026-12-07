import { useAtomSet, useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { powerProfilesState, setPowerProfile } from "../../../state/power-profiles.ts";
import type { PowerProfile } from "../../../state/power-profiles.ts";
import { DrawerRow } from "./drawer.tsx";
import type { QuickToggleTile } from "./quick-toggle.tsx";

const profileDetails = {
  "power-saver": { label: "Power Saver", iconName: "power-profile-power-saver-symbolic" },
  balanced: { label: "Balanced", iconName: "power-profile-balanced-symbolic" },
  performance: { label: "Performance", iconName: "power-profile-performance-symbolic" },
} satisfies Record<PowerProfile, { label: string; iconName: string }>;

/**
 * The power mode quick toggle, with the machine's profiles in its drawer. There's nothing to turn
 * off, so the whole pill opens the drawer, and it lights up away from Balanced, like GNOME's.
 * Hidden without power-profiles-daemon.
 */
export function usePowerModeToggle(): QuickToggleTile | null {
  const result = useAtomValue(powerProfilesState);
  const setProfile = useAtomSet(setPowerProfile);

  if (!AsyncResult.isSuccess(result) || result.value.activeProfile === null) {
    return null;
  }

  const { activeProfile, profiles } = result.value;
  const active = profileDetails[activeProfile];

  return {
    id: "power-mode",
    label: "Power Mode",
    subtitle: active.label,
    iconName: active.iconName,
    active: activeProfile !== "balanced",
    onToggle: null,
    drawerTitle: "Power Mode",
    drawer: profiles.map((profile) => (
      <DrawerRow
        key={profile}
        label={profileDetails[profile].label}
        iconName={profileDetails[profile].iconName}
        checked={profile === activeProfile}
        onClicked={() => setProfile(profile)}
      />
    )),
  };
}
