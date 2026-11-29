import { css, cx } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import * as Pango from "@gtkx/gi/pango";
import { GtkBox, GtkButton, GtkImage, GtkLabel, GtkRevealer } from "@gtkx/jsx/gtk";
import type { ReactNode } from "react";
import { theme } from "../../theme.ts";

// GNOME's raised, borderless menu card that opens inside Quick Settings, below the row that owns it.
const card = css`
  padding: 12px;
  border-radius: 24px;
  background-color: alpha(${theme.cardFg}, 0.08);
`;

const badge = css`
  min-width: 36px;
  min-height: 36px;
  border-radius: 999px;
  background-color: alpha(${theme.cardFg}, 0.12);
`;

const activeBadge = css`
  background-color: var(--accent-bg-color);
  color: var(--accent-fg-color);
`;

const title = css`
  font-size: 1.05em;
  font-weight: bold;
`;

/**
 * The padding and rounding of a drawer's rows, which also lines up rows that aren't buttons, like
 * the batteries, with the rest.
 */
export const drawerItem = css`
  min-height: 0;
  padding: 7px 10px;
  border-radius: 10px;
  font-weight: normal;
`;

const row = css`
  &:hover,
  &:focus-visible {
    background-color: ${theme.rowHoverBg};
  }
`;

// GNOME's faint pill behind the choice in use, like the connected network.
const checkedRow = css`
  background-color: alpha(${theme.cardFg}, 0.07);
`;

const message = css`
  padding: 7px 10px;
  color: ${theme.dimFg};
`;

/**
 * Fades a control while another control's drawer is open, so the open drawer stands out, like
 * GNOME's.
 */
export const dimmed = css`
  opacity: 0.65;
`;

/**
 * A card that slides open below its row in Quick Settings, with a round icon badge and a title
 * above its rows. Like GNOME's, the badge only takes the accent color while the toggle pill that
 * opens it is on, so drawers under sliders and other controls keep it gray.
 */
export function Drawer(props: {
  open: boolean;
  title: string;
  iconName: string;
  active: boolean;
  children: ReactNode;
}) {
  return (
    <GtkRevealer revealChild={props.open} transitionType={Gtk.RevealerTransitionType.SLIDE_DOWN}>
      <GtkBox
        orientation={Gtk.Orientation.VERTICAL}
        spacing={2}
        marginTop={12}
        cssClasses={["hydatos-quick-settings-drawer", card]}
      >
        <GtkBox spacing={10} marginBottom={6}>
          <GtkImage
            iconName={props.iconName}
            pixelSize={18}
            cssClasses={cx(badge, props.active && activeBadge)}
          />
          <GtkLabel label={props.title} cssClasses={[title]} />
        </GtkBox>
        {props.children}
      </GtkBox>
    </GtkRevealer>
  );
}

/**
 * One choice in a drawer. The in-use one, like the connected network, sits on a faint pill with
 * a checkmark at its right end, before `trailing`.
 */
export function DrawerRow(props: {
  label: string;
  onClicked: () => void;
  iconName?: string;
  checked?: boolean;
  trailing?: ReactNode;
  sensitive?: boolean;
}) {
  return (
    <GtkButton
      cssClasses={cx("flat", drawerItem, row, props.checked === true && checkedRow)}
      accessibleLabel={props.label}
      sensitive={props.sensitive ?? true}
      onClicked={props.onClicked}
    >
      <GtkBox spacing={10}>
        {props.iconName !== undefined && <GtkImage iconName={props.iconName} />}
        <FittedLabel label={props.label} hexpand />
        {props.checked === true && <GtkImage iconName="object-select-symbolic" />}
        {props.trailing}
      </GtkBox>
    </GtkButton>
  );
}

/**
 * A one-line label that ellipsizes to fit the room it's given. An ellipsizing label still asks for
 * the width of its whole text, which would widen Quick Settings past its width, even from a closed
 * drawer, so this one asks for almost none and takes the room it gets with `hexpand`.
 */
export function FittedLabel(props: { label: string; hexpand?: boolean; cssClasses?: string[] }) {
  return (
    <GtkLabel
      label={props.label}
      xalign={0}
      hexpand={props.hexpand ?? false}
      ellipsize={Pango.EllipsizeMode.END}
      maxWidthChars={1}
      cssClasses={props.cssClasses ?? []}
    />
  );
}

/** Quiet text in place of a drawer's rows, such as when Wi-Fi is off. */
export function DrawerMessage(props: { label: string }) {
  return <GtkLabel label={props.label} xalign={0} wrap cssClasses={[message]} />;
}
