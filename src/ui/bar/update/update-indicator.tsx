import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import { GtkButton } from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { requestPowerAction } from "../../../state/power.ts";
import { systemUpdateReady } from "../../../state/system-update.ts";
import { ROW_HOVER_TRANSITION } from "../../motion.ts";

// A pill tinted with the accent, with the bar's 14px icon, lighter while hovered and pressed. A
// little shorter than the bar's other buttons, like the privacy pill, so both read as badges. It
// sits right after the command menu's button, so its left margin keeps them apart. The extra
// class outranks Adwaita's flat button rules.
const pill = css`
  &.hydatos-update-indicator {
    min-width: 0;
    min-height: 22px;
    margin: 4px 0 4px 2px;
    padding: 0 8px;
    border-radius: 999px;
    background-color: alpha(var(--accent-bg-color), 0.22);
    color: var(--accent-color);
    -gtk-icon-size: 14px;
    transition: ${ROW_HOVER_TRANSITION};
  }

  &.hydatos-update-indicator:hover {
    background-color: alpha(var(--accent-bg-color), 0.34);
  }

  &.hydatos-update-indicator:active {
    background-color: alpha(var(--accent-bg-color), 0.42);
  }
`;

/**
 * The bar's update pill: shown while a staged OS update waits for a restart, hidden otherwise.
 * Clicking it asks to restart, like the power menu's Restart….
 */
export function UpdateIndicator() {
  const ready = AsyncResult.getOrElse(useAtomValue(systemUpdateReady), () => false);
  const requestPower = useAtomSet(requestPowerAction);

  if (!ready) {
    return null;
  }

  return (
    <GtkButton
      iconName="software-update-available-symbolic"
      hasFrame={false}
      tooltipText="System update ready — click to restart"
      accessibleLabel="System update ready"
      cssClasses={["hydatos-update-indicator", pill]}
      onClicked={() => requestPower("restart")}
    />
  );
}
