import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { css } from "@gtkx/css";
import * as Adw from "@gtkx/gi/adw";
import * as Gdk from "@gtkx/gi/gdk";
import * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import * as Pango from "@gtkx/gi/pango";
import {
  GtkBox,
  GtkButton,
  GtkEventControllerKey,
  GtkGestureClick,
  GtkGrid,
  GtkGridLayoutChild,
  GtkImage,
  GtkLabel,
  GtkRevealer,
  GtkScrolledWindow,
  GtkSearchEntry,
  GtkViewport,
  GtkWindow,
} from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type AppMatch,
  closeLauncher,
  launchDesktopApp,
  launcherCatalog,
  launcherOpen,
  searchApps,
} from "../../state/launcher.ts";
import { isThemedIcon } from "../bar/tray/tray-icon.tsx";
import { FittedLabel } from "../components/fitted-label.tsx";
import { theme } from "../theme.ts";

const CARD_WIDTH = 560;
const LIST_MAX_HEIGHT = 420;
// The card hangs from the bottom of the first of five equal rows, 20% down the screen, so the
// search entry stays put as the results change. On a short screen, the list shrinks to fit.
const SCREEN_ROWS = 5;
const SCREEN_GAP = 24;
const ICON_SIZE = 32;
const FALLBACK_ICON = "application-x-executable-symbolic";

const transparentWindow = css`
  background-color: transparent;
`;

const card = css`
  padding: 12px;
  border-radius: 18px;
  border: 1px solid ${theme.cardBorder};
  background-color: ${theme.cardBg};
  color: ${theme.cardFg};
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.38);
`;

const searchEntry = css`
  min-height: 40px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid ${theme.cardBorder};
  background-color: alpha(${theme.cardFg}, 0.08);
  color: ${theme.cardFg};

  &:focus-within {
    border-color: var(--accent-bg-color);
    outline-color: alpha(var(--accent-bg-color), 0.35);
  }
`;

// GNOME's menu rows: rounded, lit on hover and when selected with the keyboard.
const row = css`
  min-height: 0;
  padding: 8px 10px;
  border-radius: 12px;
  font-weight: normal;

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

const emptyState = css`
  padding: 18px 0 12px;
  color: ${theme.dimFg};
`;

/**
 * The app launcher: a search card on the focused monitor, opened with `hydatos-shell launcher
 * toggle`. It fades in and out, and keeps showing its last results while it fades out.
 */
export function LauncherWindow() {
  const open = useAtomValue(launcherOpen);
  const [shown, setShown] = useState(open);
  const [wasOpen, setWasOpen] = useState(open);
  // Each opening gets a fresh card, so the search starts empty even when it reopens mid-fade.
  const [opening, setOpening] = useState(0);
  const hide = useCallback(() => setShown(false), []);

  if (open !== wasOpen) {
    setWasOpen(open);

    if (open) {
      setShown(true);
      setOpening((count) => count + 1);
    }
  }

  if (!shown) {
    return null;
  }

  return <LauncherSurface opening={opening} visible={open} onHidden={hide} />;
}

function LauncherSurface(props: { opening: number; visible: boolean; onHidden: () => void }) {
  const close = useAtomSet(closeLauncher);
  const [isLayerSurface, setIsLayerSurface] = useState(false);
  // A revealer that's revealed before it maps skips its animation, so it waits for that to fade in.
  const [isMapped, setIsMapped] = useState(false);
  const windowRef = useRef<Gtk.Window | null>(null);
  const reveal = props.visible && isMapped;
  const { onHidden } = props;

  // If it closes before the window maps, the revealer never runs a fade-out to call onHidden.
  useEffect(() => {
    if (!props.visible && !isMapped) {
      onHidden();
    }
  }, [props.visible, isMapped, onHidden]);

  // While it fades out, the keyboard goes straight back to the windows under it.
  useEffect(() => {
    if (windowRef.current !== null) {
      LayerShell.setKeyboardMode(
        windowRef.current,
        props.visible ? LayerShell.KeyboardMode.EXCLUSIVE : LayerShell.KeyboardMode.NONE,
      );
    }
  }, [props.visible]);

  // No output is set, so the compositor opens it on the focused monitor.
  const makeOverlaySurface = useCallback((window: Gtk.Window | null) => {
    windowRef.current = window;

    if (window === null) {
      return;
    }

    if (!LayerShell.isLayerWindow(window)) {
      LayerShell.initForWindow(window);
      LayerShell.setNamespace(window, "hydatos-launcher");
      LayerShell.setLayer(window, LayerShell.Layer.OVERLAY);
      LayerShell.setKeyboardMode(window, LayerShell.KeyboardMode.EXCLUSIVE);
      LayerShell.setAnchor(window, LayerShell.Edge.TOP, true);
      LayerShell.setAnchor(window, LayerShell.Edge.BOTTOM, true);
      LayerShell.setAnchor(window, LayerShell.Edge.LEFT, true);
      LayerShell.setAnchor(window, LayerShell.Edge.RIGHT, true);
    }

    setIsLayerSurface(true);
  }, []);

  return (
    <GtkWindow
      ref={makeOverlaySurface}
      visible={isLayerSurface}
      decorated={false}
      // Ignores clicks while it fades out. Its surface still covers the screen until it's gone, so
      // they don't reach the windows under it for that moment, unlike the keyboard.
      canTarget={props.visible}
      cssClasses={[transparentWindow]}
      onCloseRequest={() => {
        close();
        return true;
      }}
    >
      <GtkRevealer
        transitionType={Gtk.RevealerTransitionType.CROSSFADE}
        transitionDuration={100}
        revealChild={reveal}
        onMap={() => setIsMapped(true)}
        // Only a finished fade-out hides the launcher. Reopening mid-fade turns it back around.
        onNotifyChildRevealed={(revealed, revealer) => {
          if (!revealed && !revealer.getRevealChild()) {
            props.onHidden();
          }
        }}
      >
        <LauncherCard key={props.opening} onClose={() => close()} />
      </GtkRevealer>
    </GtkWindow>
  );
}

function LauncherCard(props: { onClose: () => void }) {
  const catalog = AsyncResult.getOrElse(useAtomValue(launcherCatalog), () => null);
  const launch = useAtomSet(launchDesktopApp);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const cardRef = useRef<Gtk.Box | null>(null);
  const viewportRef = useRef<Gtk.Viewport | null>(null);
  const listRef = useRef<Gtk.Box | null>(null);

  const results = useMemo(
    () => (catalog === null ? [] : searchApps(catalog.apps, query, catalog.scores)),
    [catalog, query],
  );
  const selectedIndex = Math.min(selected, results.length - 1);
  const highlight = useMemo(accentHex, []);

  const focusEntry = useCallback((entry: Gtk.SearchEntry | null) => {
    if (entry !== null) {
      entry.grabFocus();
    }
  }, []);

  // Rows are reused across searches, so until the next layout they keep their old places. Moving
  // keeps the list and its layout, so the row's place is current; typing goes back to the top.
  const move = (step: number) => {
    if (results.length === 0) {
      return;
    }

    const next = (selectedIndex + step + results.length) % results.length;
    const row = listRef.current === null ? null : nthChild(listRef.current, next);
    setSelected(next);

    if (row !== null) {
      viewportRef.current?.scrollTo(row, null);
    }
  };

  const launchSelected = () => {
    const match = results[selectedIndex];

    if (match !== undefined) {
      launch(match.app);
    }
  };

  return (
    <GtkGrid
      rowHomogeneous
      hexpand
      vexpand
      controllers={[
        <GtkEventControllerKey
          key="keys"
          // Sees the keys before the search entry does, so focus never leaves it.
          propagationPhase={Gtk.PropagationPhase.CAPTURE}
          onKeyPressed={(keyval, _keycode, state) => {
            const step = selectionStep(keyval, state);

            if (step !== 0) {
              move(step);
              return true;
            }

            if (keyval === Gdk.KEY_Escape) {
              props.onClose();
              return true;
            }

            return false;
          }}
        />,
        <GtkGestureClick
          key="click"
          // Any mouse button outside the card dismisses the launcher.
          button={0}
          onPressed={(_nPress, x, y, gesture) => {
            const picked = gesture.getWidget()?.pick(x, y, Gtk.PickFlags.DEFAULT) ?? null;
            const card = cardRef.current;

            if (card === null || picked === null) {
              return;
            }

            if (picked !== card && !picked.isAncestor(card)) {
              props.onClose();
            }
          }}
        />,
      ]}
    >
      <GtkGridLayoutChild row={0}>
        <GtkBox />
      </GtkGridLayoutChild>
      <GtkGridLayoutChild row={1} rowSpan={SCREEN_ROWS - 1}>
        <GtkBox
          ref={cardRef}
          orientation={Gtk.Orientation.VERTICAL}
          halign={Gtk.Align.CENTER}
          valign={Gtk.Align.START}
          marginBottom={SCREEN_GAP}
          widthRequest={CARD_WIDTH}
          spacing={8}
          cssClasses={["hydatos-launcher", card]}
        >
          <GtkSearchEntry
            ref={focusEntry}
            placeholderText="Search apps…"
            cssClasses={["hydatos-launcher-entry", searchEntry]}
            // Filters on every keystroke, rather than after the entry's search-changed delay.
            onChanged={(entry) => {
              setQuery(entry.getText());
              setSelected(0);
              viewportRef.current?.getVadjustment()?.setValue(0);
            }}
            onActivate={launchSelected}
          />

          {results.length > 0 && (
            <GtkScrolledWindow
              hscrollbarPolicy={Gtk.PolicyType.NEVER}
              propagateNaturalHeight
              maxContentHeight={LIST_MAX_HEIGHT}
            >
              <GtkViewport ref={viewportRef}>
                <GtkBox ref={listRef} orientation={Gtk.Orientation.VERTICAL} spacing={2}>
                  {results.map((match, index) => (
                    <AppRow
                      key={match.app.appId}
                      match={match}
                      selected={index === selectedIndex}
                      highlight={highlight}
                      onLaunch={() => launch(match.app)}
                    />
                  ))}
                </GtkBox>
              </GtkViewport>
            </GtkScrolledWindow>
          )}

          {results.length === 0 && query.trim() !== "" && (
            <GtkLabel label="No matching apps" cssClasses={[emptyState]} />
          )}
        </GtkBox>
      </GtkGridLayoutChild>
    </GtkGrid>
  );
}

function AppRow(props: {
  match: AppMatch;
  selected: boolean;
  highlight: string;
  onLaunch: () => void;
}) {
  const { app, nameIndexes } = props.match;
  const classes = ["flat", "hydatos-launcher-row", row];

  return (
    <GtkButton
      // Clicking a row launches it without taking focus from the search entry.
      focusable={false}
      cssClasses={props.selected ? [...classes, "selected"] : classes}
      accessibleLabel={app.name}
      onClicked={props.onLaunch}
    >
      <GtkBox spacing={12}>
        <AppIcon icon={app.icon} />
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

function AppIcon(props: { icon: string | null }) {
  const { icon } = props;
  const fileIcon = useMemo(
    () => (icon?.startsWith("/") ? Gio.FileIcon.new(Gio.File.newForPath(icon)) : null),
    [icon],
  );

  if (fileIcon !== null) {
    return <GtkImage gicon={fileIcon} pixelSize={ICON_SIZE} />;
  }

  const iconName = icon !== null && isThemedIcon(icon) ? icon : FALLBACK_ICON;

  return <GtkImage iconName={iconName} pixelSize={ICON_SIZE} />;
}

/**
 * How far a key moves the selection: down for ↓, Tab and Ctrl+N, up for ↑, Shift+Tab and Ctrl+P.
 */
function selectionStep(keyval: number, state: Gdk.ModifierType): number {
  const control = (state & Gdk.ModifierType.CONTROL_MASK) !== 0;
  const shift = (state & Gdk.ModifierType.SHIFT_MASK) !== 0;

  if (keyval === Gdk.KEY_Tab) {
    return shift ? -1 : 1;
  }

  if (
    keyval === Gdk.KEY_Down ||
    keyval === Gdk.KEY_KP_Down ||
    (control && (keyval === Gdk.KEY_n || keyval === Gdk.KEY_N))
  ) {
    return 1;
  }

  if (
    keyval === Gdk.KEY_Up ||
    keyval === Gdk.KEY_KP_Up ||
    keyval === Gdk.KEY_ISO_Left_Tab ||
    (control && (keyval === Gdk.KEY_p || keyval === Gdk.KEY_P))
  ) {
    return -1;
  }

  return 0;
}

function nthChild(parent: Gtk.Widget, index: number): Gtk.Widget | null {
  let child = parent.getFirstChild();

  for (let position = 0; position < index && child !== null; position++) {
    child = child.getNextSibling();
  }

  return child;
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
function accentHex(): string {
  const accent = Adw.StyleManager.getDefault().getAccentColor();
  const rgba = Adw.accentColorToStandaloneRgba(accent, true);
  const channels = [rgba.red, rgba.green, rgba.blue].map((channel) =>
    Math.round(channel * 255)
      .toString(16)
      .padStart(2, "0"),
  );

  return `#${channels.join("")}`;
}
