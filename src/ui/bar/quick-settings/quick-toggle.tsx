import { css, cx } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkButton, GtkImage } from "@gtkx/jsx/gtk";
import type { ReactNode } from "react";
import { theme } from "../../theme.ts";
import { FittedLabel } from "../../components/fitted-label.tsx";
import { DimmableControl } from "./drawer.tsx";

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
} & (
  | {
      /** Turns the feature on or off, or null when the whole pill opens the drawer instead. */
      readonly onToggle: (() => void) | null;
      /** Runs as the drawer opens, such as to look for Wi-Fi networks. */
      readonly onExpand?: () => void;
      readonly drawerTitle: string;
      readonly drawer: ReactNode;
    }
  | {
      /** A tile without a drawer is one whole pill that only turns the feature on or off. */
      readonly onToggle: () => void;
      readonly onExpand?: never;
      readonly drawerTitle?: never;
      readonly drawer?: never;
    }
);

// GNOME's full-round split pill. The two halves meet without a divider, and each lights up on
// its own when hovered. A tile without a drawer is one round button.
const pill = css`
  border-radius: 999px;
  background-color: alpha(${theme.cardFg}, 0.1);
  transition:
    background-color 150ms,
    color 150ms;

  & > button {
    min-height: 48px;
    padding: 0 12px;
    border-radius: 0;
    background-color: transparent;
    box-shadow: none;
    font-weight: normal;
    transition:
      background-color 150ms,
      color 150ms;
  }

  /* Snug around the label and the arrow, so titles like "Power Mode" fit in half the panel. */
  & > button:first-child {
    padding-left: 14px;
    padding-right: 4px;
    border-radius: 999px 0 0 999px;
  }

  & > button:last-child {
    min-width: 0;
    padding: 0 10px 0 8px;
    border-radius: 0 999px 999px 0;
  }

  & > button:only-child {
    padding: 0 16px 0 14px;
    border-radius: 999px;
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
 * A quick toggle pill: the left part turns the feature on or off, the arrow opens its drawer. A
 * tile without a drawer has no arrow. It fades while another control's drawer is open, and a click
 * on it then closes that drawer.
 */
export function QuickToggle(props: {
  tile: QuickToggleTile;
  expanded: boolean;
  dimmed: boolean;
  onToggleDrawer: () => void;
  onCloseDrawer: () => void;
}) {
  const { tile } = props;

  const hasDrawer = tile.drawerTitle !== undefined;

  const toggleDrawer = () => {
    if (!props.expanded) {
      tile.onExpand?.();
    }

    props.onToggleDrawer();
  };

  return (
    <DimmableControl dimmed={props.dimmed} onCloseDrawer={props.onCloseDrawer}>
      <GtkBox
        cssClasses={cx(
          "hydatos-quick-toggle",
          pill,
          tile.active && "active",
          tile.active && activePill,
        )}
      >
        <GtkButton hexpand accessibleLabel={tile.label} onClicked={tile.onToggle ?? toggleDrawer}>
          <GtkBox spacing={10}>
            <GtkImage iconName={tile.iconName} />
            {/* Fitted, so a long subtitle can't widen the row of two equal tiles, and the panel. */}
            <GtkBox orientation={Gtk.Orientation.VERTICAL} valign={Gtk.Align.CENTER} hexpand>
              <FittedLabel label={tile.label} cssClasses={[tileTitle]} />
              {tile.subtitle !== null && (
                <FittedLabel label={tile.subtitle} cssClasses={[tileSubtitle]} />
              )}
            </GtkBox>
          </GtkBox>
        </GtkButton>
        {hasDrawer && (
          <GtkButton
            iconName="go-next-symbolic"
            accessibleLabel={`${tile.label} menu`}
            onClicked={toggleDrawer}
          />
        )}
      </GtkBox>
    </DimmableControl>
  );
}
