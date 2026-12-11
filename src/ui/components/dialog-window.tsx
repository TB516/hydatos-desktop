import { css } from "@gtkx/css";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox } from "@gtkx/jsx/gtk";
import type { ReactNode } from "react";
import { scrimBg, surfaceFill, theme } from "../theme.ts";
import { OverlayWindow } from "./overlay-window.tsx";

const backdrop = css`
  background-color: ${scrimBg};
`;

const card = css`
  padding: 24px;
  border-radius: ${theme.radiusCard};
  border: 1px solid ${theme.cardBorder};
  background-color: ${theme.cardBg};
  color: ${theme.cardFg};
  box-shadow: ${theme.shadowDialog};
`;

/** Styles for what goes inside a `DialogWindow`, so every dialog reads the same. */
export const dialogStyles = {
  /** The dialog's card itself, for a dialog drawn inside another full-screen window. */
  card,
  heading: css`
    font-size: 1.25em;
    font-weight: 800;
  `,
  message: css`
    color: alpha(${theme.cardFg}, 0.85);
  `,
  error: css`
    color: ${theme.errorFg};
  `,
  passwordEntry: css`
    min-height: 38px;
    padding: 0 6px;
    border-radius: ${theme.radiusRow};
    border: 1px solid ${theme.cardBorder};
    background-color: alpha(${theme.cardFg}, 0.08);
    color: ${theme.cardFg};

    &:focus-within {
      border-color: var(--accent-bg-color);
      outline-color: alpha(var(--accent-bg-color), 0.35);
    }
  `,
  /**
   * Every button along the bottom, alongside `suggested-action` or `neutralButton`. Like GNOME's,
   * these wide buttons fill the dialog's row, so they round by the row radius; only small
   * text-sized buttons (notification actions, "Clear all", "Not listed?") stay pills.
   */
  button: css`
    min-height: 38px;
    padding: 0 20px;
    border-radius: ${theme.radiusRow};
    font-weight: bold;
  `,
  /** A button with no color of its own, like Cancel. */
  neutralButton: css`
    background-color: ${surfaceFill.idle};
    color: ${theme.cardFg};

    &:hover {
      background-color: ${theme.rowHoverBg};
    }
  `,
};

/**
 * A GNOME-style dialog: a card centered over every window, with the screen dimmed behind it, that
 * fades in and out. Escape asks to cancel, through `onCancel`. `name` is both the layer-shell
 * namespace and the card's style class, like `hydatos-power-dialog`.
 */
export function DialogWindow(props: {
  name: string;
  visible: boolean;
  onHidden: () => void;
  onCancel: () => void;
  width?: number;
  children: ReactNode;
}) {
  return (
    <OverlayWindow
      namespace={props.name}
      visible={props.visible}
      onHidden={props.onHidden}
      onClose={props.onCancel}
    >
      <GtkBox cssClasses={[backdrop]}>
        <GtkBox
          orientation={Gtk.Orientation.VERTICAL}
          halign={Gtk.Align.CENTER}
          valign={Gtk.Align.CENTER}
          hexpand
          vexpand
          widthRequest={props.width ?? 340}
          spacing={12}
          cssClasses={[props.name, card]}
        >
          {props.children}
        </GtkBox>
      </GtkBox>
    </OverlayWindow>
  );
}
