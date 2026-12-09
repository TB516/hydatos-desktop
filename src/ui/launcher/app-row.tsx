import { css } from "@gtkx/css";
import * as Adw from "@gtkx/gi/adw";
import type * as Gdk from "@gtkx/gi/gdk";
import * as GLib from "@gtkx/gi/glib";
import * as Gtk from "@gtkx/gi/gtk";
import * as Pango from "@gtkx/gi/pango";
import { GtkBox, GtkButton, GtkLabel } from "@gtkx/jsx/gtk";
import type { AppMatch } from "../../state/launcher.ts";
import { AppIcon } from "../components/app-icon.tsx";
import { FittedLabel } from "../components/fitted-label.tsx";
import { ROW_HOVER_TRANSITION } from "../motion.ts";
import { theme } from "../theme.ts";

const ICON_SIZE = 32;

// GNOME's menu rows: rounded, lit on hover and when selected with the keyboard.
const row = css`
  min-height: 0;
  padding: 8px 10px;
  border-radius: ${theme.radiusRow};
  font-weight: normal;
  transition: ${ROW_HOVER_TRANSITION};

  &:hover,
  &.selected {
    background-color: ${theme.rowHoverBg};
  }
`;

const appName = css`
  font-weight: bold;
`;

const appDescription = css`
  color: ${theme.dimFg};
  font-size: 0.9em;
`;

/**
 * One app in the launcher's list: its icon, its name with the characters the search matched in
 * `highlight`, and its description. Clicking it launches the app without taking focus from the
 * search entry.
 */
export function AppRow(props: {
  match: AppMatch;
  selected: boolean;
  highlight: string;
  cursor: Gdk.Cursor | null;
  onLaunch: () => void;
}) {
  const { app, nameIndexes } = props.match;
  const classes = ["flat", "hydatos-launcher-row", row];

  return (
    <GtkButton
      // Clicking a row launches it without taking focus from the search entry.
      focusable={false}
      cursor={props.cursor}
      cssClasses={props.selected ? [...classes, "selected"] : classes}
      accessibleLabel={app.name}
      onClicked={props.onLaunch}
    >
      <GtkBox spacing={12}>
        <AppIcon icon={app.icon} pixelSize={ICON_SIZE} />
        <GtkBox orientation={Gtk.Orientation.VERTICAL} valign={Gtk.Align.CENTER} hexpand>
          <GtkLabel
            label={highlightedMarkup(app.name, nameIndexes, props.highlight)}
            useMarkup
            xalign={0}
            hexpand
            ellipsize={Pango.EllipsizeMode.END}
            maxWidthChars={1}
            cssClasses={[appName]}
          />
          {app.description !== null && (
            <FittedLabel label={app.description} hexpand cssClasses={[appDescription]} />
          )}
        </GtkBox>
      </GtkBox>
    </GtkButton>
  );
}

/**
 * Pango markup for `text` with the characters at `indexes` in `color`. Each piece is escaped, so
 * an app name can't inject markup.
 */
function highlightedMarkup(text: string, indexes: ReadonlyArray<number>, color: string): string {
  const matched = new Set(indexes);
  let markup = "";
  let start = 0;

  while (start < text.length) {
    const isMatch = matched.has(start);
    let end = start + 1;

    while (end < text.length && matched.has(end) === isMatch) {
      end++;
    }

    const piece = GLib.markupEscapeText(text.slice(start, end), -1);
    markup += isMatch ? `<span foreground="${color}">${piece}</span>` : piece;
    start = end;
  }

  return markup;
}

/**
 * The system accent as a hex color for Pango markup, which can't read CSS variables. It's the
 * standalone variant on dark backgrounds, the one Adwaita's `--accent-color` uses for text.
 */
export function accentHex(): string {
  const accent = Adw.StyleManager.getDefault().getAccentColor();
  const rgba = Adw.accentColorToStandaloneRgba(accent, true);
  const channels = [rgba.red, rgba.green, rgba.blue].map((channel) =>
    Math.round(channel * 255)
      .toString(16)
      .padStart(2, "0"),
  );

  return `#${channels.join("")}`;
}
