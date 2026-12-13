import { css, cx } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkButton, GtkImage, GtkLabel, GtkRevealer } from "@gtkx/jsx/gtk";
import type { ReactNode } from "react";
import { FittedLabel } from "../../components/fitted-label.tsx";
import { ROW_HOVER_TRANSITION, SLIDE_MS } from "../../motion.ts";
import { theme } from "../../theme.ts";

// GNOME's raised, borderless menu card that opens inside Quick Settings, below the row that owns it.
// The revealer itself is the card and clips to its rounded corners, so all four stay round as it
// slides shut, while the rows inside fade out faster than it closes and fade in as it opens. Its
// background fades out before it's fully shut too, so its last pixel of height doesn't linger as a
// sliver. Its gap above closes with it, so a closed drawer takes no room.
const card = css`
  margin-top: 12px;
  border-radius: ${theme.radiusDrawer};
  background-color: alpha(${theme.cardFg}, 0.08);
  transition:
    margin-top ${SLIDE_MS}ms ease-out,
    background-color 180ms ease-out;
`;

const closedCard = css`
  margin-top: 0;
  background-color: transparent;
  transition:
    margin-top ${SLIDE_MS}ms ease-out,
    background-color 150ms ease-in;
`;

const contents = css`
  padding: 12px;
  opacity: 1;
  transition: opacity 190ms ease-out;
`;

const closedContents = css`
  opacity: 0;
  transition: opacity 130ms ease-in;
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
  border-radius: ${theme.radiusRow};
  font-weight: normal;
`;

const row = css`
  transition: ${ROW_HOVER_TRANSITION};

  &:hover,
  &:focus-visible {
    background-color: ${theme.rowHoverBg};
  }
`;

const disabledRow = css`
  opacity: 0.45;
`;

// GNOME's faint pill behind the choice in use, like the connected network.
const checkedRow = css`
  background-color: alpha(${theme.cardFg}, 0.07);
`;

const message = css`
  padding: 7px 10px;
  color: ${theme.dimFg};
`;

const rowSubtitle = css`
  font-size: 0.85em;
  color: ${theme.dimFg};
`;

// Animates dimming both ways, so a control brightens back as smoothly as it fades.
const dimmable = css`
  transition: opacity 200ms;
`;

const dimmed = css`
  opacity: 0.65;
`;

// Marks active (non-dimmed) controls and any open drawer — the parts of Quick Settings where a
// press leaves the open drawer alone. It's internal, so it leaves out the `hydatos-` prefix.
const inUse = "drawer-in-use";

/**
 * Holds a control that fades while another control's drawer is open, so the open drawer stands
 * out, like GNOME's. As in GNOME, the faded control can't be used then: GTK's pointer passes
 * through it, so a click or drag on it only closes the open drawer (see `closesDrawer`), and it
 * can't lock the screen or change the volume by accident. Tab skips it too.
 */
export function DimmableControl(props: {
  dimmed: boolean;
  marginTop?: number;
  children: ReactNode;
}) {
  return (
    <GtkBox
      marginTop={props.marginTop}
      canFocus={!props.dimmed}
      cssClasses={cx(dimmable, props.dimmed ? dimmed : inUse)}
    >
      <GtkBox canTarget={!props.dimmed}>{props.children}</GtkBox>
    </GtkBox>
  );
}

/**
 * Whether a press on `target`, which GTK picked inside the Quick Settings popover `popover`, closes
 * the open drawer: it lands in the panel, on empty space, its padding or a faded control, rather
 * than on the open drawer, the control that owns it, or outside the panel's card, where the
 * popover's own closing takes over.
 */
export function closesDrawer(target: Gtk.Widget | null, popover: Gtk.Widget): boolean {
  if (target === popover) {
    return false;
  }

  for (let widget: Gtk.Widget | null = target; widget !== null; widget = widget.getParent()) {
    if (widget === popover) {
      return true;
    }

    if (widget.hasCssClass(inUse)) {
      return false;
    }
  }

  return false;
}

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
    <GtkRevealer
      revealChild={props.open}
      canTarget={props.open}
      transitionType={Gtk.RevealerTransitionType.SLIDE_DOWN}
      transitionDuration={SLIDE_MS}
      overflow={Gtk.Overflow.HIDDEN}
      cssClasses={cx("hydatos-quick-settings-drawer", card, props.open ? inUse : closedCard)}
    >
      <GtkBox
        orientation={Gtk.Orientation.VERTICAL}
        spacing={2}
        cssClasses={cx(contents, !props.open && closedContents)}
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
  subtitle?: string | undefined;
  iconName?: string | undefined;
  checked?: boolean;
  trailing?: ReactNode;
  sensitive?: boolean;
}) {
  const enabled = props.sensitive ?? true;

  return (
    // Stays sensitive and toggles focusable/canTarget instead, so a row becoming unavailable while
    // focused never ejects keyboard focus from the Quick Settings popover and breaks Escape.
    <GtkButton
      cssClasses={cx(
        "flat",
        drawerItem,
        enabled ? row : disabledRow,
        props.checked === true && checkedRow,
      )}
      accessibleLabel={props.label}
      accessibleDisabled={!enabled}
      focusable={enabled}
      canTarget={enabled}
      onClicked={() => {
        if (enabled) {
          props.onClicked();
        }
      }}
    >
      <GtkBox spacing={10}>
        {props.iconName !== undefined && <GtkImage iconName={props.iconName} />}
        {props.subtitle === undefined ? (
          <FittedLabel label={props.label} hexpand />
        ) : (
          <GtkBox orientation={Gtk.Orientation.VERTICAL} hexpand spacing={1}>
            <FittedLabel label={props.label} />
            <FittedLabel label={props.subtitle} cssClasses={[rowSubtitle]} />
          </GtkBox>
        )}
        {props.checked === true && <GtkImage iconName="object-select-symbolic" />}
        {props.trailing}
      </GtkBox>
    </GtkButton>
  );
}

/** Quiet text in place of a drawer's rows, such as when Wi-Fi is off. */
export function DrawerMessage(props: { label: string }) {
  return <GtkLabel label={props.label} xalign={0} wrap cssClasses={[message]} />;
}
