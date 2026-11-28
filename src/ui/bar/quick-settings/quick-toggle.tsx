import { css, cx } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import * as Pango from "@gtkx/gi/pango";
import { GtkBox, GtkButton, GtkImage, GtkLabel } from "@gtkx/jsx/gtk";
import type { ReactNode } from "react";
import { theme } from "../../theme.ts";
import { dimmed } from "./drawer.tsx";

/**
 * What every quick toggle provides, so the panel can lay out any of them in its grid. A tile's
 * hook returns null while its hardware or service is missing, which hides it.
 */
export type QuickToggleTile = {
  /** Stable id, which also names the tile's drawer. */
  readonly id: string;
  readonly label: string;
  /** A short status, like the connected network, or null for none. */
  readonly subtitle: string | null;
  readonly iconName: string;
  /** Whether the feature is on, which lights the pill in the accent color. */
  readonly active: boolean;
  /** Turns the feature on or off, or null when the whole pill opens the drawer instead. */
  readonly onToggle: (() => void) | null;
  /** Runs as the drawer opens, such as to look for Wi-Fi networks. */
  readonly onExpand?: () => void;
  readonly drawerTitle: string;
  readonly drawer: ReactNode;
};

// GNOME's full-round split pill. The two halves meet without a divider, and each lights up on
// its own when hovered.
const pill = css`
  border-radius: 999px;
  background-color: alpha(${theme.cardFg}, 0.1);

  & > button {
    min-height: 48px;
    padding: 0 12px;
    border-radius: 0;
    background-color: transparent;
    box-shadow: none;
    font-weight: normal;
  }

  & > button:first-child {
    padding-left: 16px;
    border-radius: 999px 0 0 999px;
  }

  & > button:last-child {
    border-radius: 0 999px 999px 0;
  }

  & > button:hover {
    background-color: alpha(currentColor, 0.08);
  }

  & > button:active {
    background-color: alpha(currentColor, 0.16);
  }
`;

const activePill = css`
  background-color: var(--accent-bg-color);
  color: var(--accent-fg-color);
`;

const tileTitle = css`
  font-weight: bold;
`;

const tileSubtitle = css`
  font-size: 0.9em;
`;

/**
 * A quick toggle pill: the left part turns the feature on or off, the arrow opens its drawer. It
 * fades while another control's drawer is open.
 */
export function QuickToggle(props: {
  tile: QuickToggleTile;
  expanded: boolean;
  dimmed: boolean;
  onToggleDrawer: () => void;
}) {
  const { tile } = props;

  const toggleDrawer = () => {
    if (!props.expanded) {
      tile.onExpand?.();
    }

    props.onToggleDrawer();
  };

  return (
    <GtkBox
      cssClasses={cx(
        "hydatos-quick-toggle",
        pill,
        tile.active && "active",
        tile.active && activePill,
        props.dimmed && dimmed,
      )}
    >
      <GtkButton hexpand accessibleLabel={tile.label} onClicked={tile.onToggle ?? toggleDrawer}>
        <GtkBox spacing={12}>
          <GtkImage iconName={tile.iconName} />
          <GtkBox orientation={Gtk.Orientation.VERTICAL} valign={Gtk.Align.CENTER}>
            <GtkLabel
              label={tile.label}
              xalign={0}
              ellipsize={Pango.EllipsizeMode.END}
              cssClasses={[tileTitle]}
            />
            {tile.subtitle !== null && (
              <GtkLabel
                label={tile.subtitle}
                xalign={0}
                ellipsize={Pango.EllipsizeMode.END}
                cssClasses={[tileSubtitle]}
              />
            )}
          </GtkBox>
        </GtkBox>
      </GtkButton>
      <GtkButton
        iconName="go-next-symbolic"
        accessibleLabel={`${tile.label} menu`}
        onClicked={toggleDrawer}
      />
    </GtkBox>
  );
}
