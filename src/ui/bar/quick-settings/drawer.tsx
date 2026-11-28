import { css, cx } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import * as Pango from "@gtkx/gi/pango";
import { GtkBox, GtkButton, GtkImage, GtkLabel, GtkRevealer } from "@gtkx/jsx/gtk";
import type { ReactNode } from "react";
import { theme } from "../../theme.ts";

// GNOME's raised, borderless menu card that opens inside Quick Settings, below the row that owns it.
const card = css`
  padding: 14px;
  border-radius: 24px;
  background-color: alpha(${theme.cardFg}, 0.08);
`;

const badge = css`
  min-width: 40px;
  min-height: 40px;
  border-radius: 999px;
  background-color: alpha(${theme.cardFg}, 0.12);
`;

const activeBadge = css`
  background-color: var(--accent-bg-color);
  color: var(--accent-fg-color);
`;

const title = css`
  font-size: 1.25em;
  font-weight: bold;
`;

const row = css`
  min-height: 0;
  padding: 7px 12px;
  border-radius: 12px;
  font-weight: normal;

  &:hover,
  &:focus-visible {
    background-color: ${theme.rowHoverBg};
  }
`;

const message = css`
  padding: 7px 12px;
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
 * above its rows. The badge takes the accent color while the feature is on.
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
        <GtkBox spacing={12} marginBottom={8}>
          <GtkImage
            iconName={props.iconName}
            pixelSize={20}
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
 * One choice in a drawer. The in-use one, like the connected network, shows a checkmark right
 * after its label, so every row's icon and label still line up.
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
      cssClasses={["flat", row]}
      accessibleLabel={props.label}
      sensitive={props.sensitive ?? true}
      onClicked={props.onClicked}
    >
      <GtkBox spacing={12}>
        {props.iconName !== undefined && <GtkImage iconName={props.iconName} />}
        <GtkBox spacing={6} hexpand>
          <GtkLabel label={props.label} xalign={0} ellipsize={Pango.EllipsizeMode.END} />
          {props.checked === true && <GtkImage iconName="object-select-symbolic" />}
        </GtkBox>
        {props.trailing}
      </GtkBox>
    </GtkButton>
  );
}

/** Quiet text in place of a drawer's rows, such as when Wi-Fi is off. */
export function DrawerMessage(props: { label: string }) {
  return <GtkLabel label={props.label} xalign={0} wrap cssClasses={[message]} />;
}
