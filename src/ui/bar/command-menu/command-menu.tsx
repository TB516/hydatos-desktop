import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkButton, GtkImage, GtkLabel, GtkMenuButton } from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useState } from "react";
import { launchMenuEntry, menuEntries, type MenuEntry } from "../../../state/commands.ts";
import { AppIcon } from "../../components/app-icon.tsx";
import { BarDropdown } from "../../components/bar-dropdown.tsx";
import { theme } from "../../theme.ts";

const ICON_SIZE = 16;

// GNOME's menu rows: regular weight, rounded, lit on hover and keyboard focus.
const row = css`
  min-height: 0;
  padding: 9px 12px;
  border-radius: ${theme.radiusRow};
  font-weight: normal;

  &:hover,
  &:focus-visible {
    background-color: ${theme.rowHoverBg};
  }
`;

/** The bar's command menu: a button that drops down a list of apps and commands. */
export function CommandMenu() {
  const entries = AsyncResult.getOrElse(useAtomValue(menuEntries), () => []);
  const launch = useAtomSet(launchMenuEntry);
  const [isOpen, setIsOpen] = useState(false);

  return (
    <GtkMenuButton
      iconName="view-app-grid-symbolic"
      tooltipText="Commands"
      accessibleLabel="Commands"
      hasFrame={false}
      active={isOpen}
      onNotifyActive={setIsOpen}
      popover={
        <BarDropdown size="menu" name="hydatos-command-menu">
          <GtkBox orientation={Gtk.Orientation.VERTICAL} widthRequest={220}>
            {entries.map((entry) => (
              <CommandItem
                key={entry.id}
                entry={entry}
                onRun={() => {
                  launch(entry);
                  setIsOpen(false);
                }}
              />
            ))}
          </GtkBox>
        </BarDropdown>
      }
    />
  );
}

function CommandItem(props: { entry: MenuEntry; onRun: () => void }) {
  return (
    <GtkButton
      cssClasses={["flat", "hydatos-command", row]}
      accessibleLabel={props.entry.label}
      onClicked={props.onRun}
    >
      <GtkBox spacing={10}>
        {props.entry.kind === "app" ? (
          <AppIcon icon={props.entry.iconName} pixelSize={ICON_SIZE} />
        ) : (
          <GtkImage iconName={props.entry.iconName} pixelSize={ICON_SIZE} />
        )}
        <GtkLabel label={props.entry.label} xalign={0} />
      </GtkBox>
    </GtkButton>
  );
}
