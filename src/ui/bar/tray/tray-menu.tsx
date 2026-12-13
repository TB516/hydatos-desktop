import { useAtomSet } from "@effect/atom-react";
import { css, cx } from "@gtkx/css";
import * as Gdk from "@gtkx/gi/gdk";
import * as GLib from "@gtkx/gi/glib";
import * as Gtk from "@gtkx/gi/gtk";
import { GtkBox, GtkButton, GtkImage, GtkLabel, GtkSeparator } from "@gtkx/jsx/gtk";
import type { Exit } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useRef, useState } from "react";
import { openTraySubmenu, readTrayMenu, triggerTrayMenuItem } from "../../../state/tray.ts";
import type { TrayItem, TrayMenuItem } from "../../../state/tray.ts";
import { menuRow } from "../../components/bar-dropdown.tsx";
import { FittedLabel } from "../../components/fitted-label.tsx";
import { theme } from "../../theme.ts";
import { isThemedIcon } from "./tray-icon.tsx";

// GNOME's menu rows, like the command menu's: regular weight, rounded, lit on hover and focus.
const backRow = css`
  font-weight: bold;
`;

const separator = css`
  margin: 4px 12px;
  background-color: alpha(${theme.cardFg}, 0.1);
`;

const message = css`
  padding: 9px 12px;
  color: ${theme.dimFg};
`;

const disabledEntry = css`
  opacity: 0.45;
`;

// Only whether a read failed is shown; the state's controls log why.
type MenuEntries = AsyncResult.AsyncResult<ReadonlyArray<TrayMenuItem>, unknown>;

/** One level of the menu: the top level, or the submenu of `parent`. */
type MenuLevel = {
  readonly parent: TrayMenuItem | null;
  readonly entries: MenuEntries;
};

const loading: MenuEntries = AsyncResult.initial(true);

// A row's PNG icon is decoded once, and one that won't decode is left out.
const iconTextures = new WeakMap<Uint8Array, Gdk.Texture | null>();

/**
 * A tray item's menu, read when it mounts. Submenus open in place of their parent with a back
 * row at the top, and the menu starts again from the top each time it mounts.
 */
export function TrayMenu(props: { item: TrayItem; onDone: () => void }) {
  const readMenu = useAtomSet(readTrayMenu, { mode: "promiseExit" });
  const openSubmenu = useAtomSet(openTraySubmenu, { mode: "promiseExit" });
  const trigger = useAtomSet(triggerTrayMenuItem);
  const [levels, setLevels] = useState<ReadonlyArray<MenuLevel>>([
    { parent: null, entries: loading },
  ]);
  // Counts every move between levels, so a read that finishes after the menu moved on is dropped.
  const moves = useRef(0);
  const key = props.item.key;

  const fill = (depth: number, read: Promise<Exit.Exit<ReadonlyArray<TrayMenuItem>, unknown>>) => {
    const move = moves.current;

    void read.then((exit) => {
      if (moves.current !== move) {
        return;
      }

      setLevels((current) =>
        current.map((level, index) =>
          index === depth ? { ...level, entries: AsyncResult.fromExit(exit) } : level,
        ),
      );
    });
  };

  useEffect(() => {
    moves.current++;
    fill(0, readMenu(key));
  }, [key, readMenu]);

  const level = levels.at(-1) ?? { parent: null, entries: loading };

  const openEntry = (entry: TrayMenuItem) => {
    if (!entry.hasSubmenu) {
      trigger({ key, menuItemId: entry.id });
      props.onDone();
      return;
    }

    moves.current++;
    const depth = levels.length;

    if (entry.children.length > 0) {
      setLevels([...levels, { parent: entry, entries: AsyncResult.success(entry.children) }]);
      return;
    }

    setLevels([...levels, { parent: entry, entries: loading }]);
    fill(depth, openSubmenu({ key, menuItemId: entry.id }));
  };

  const goBack = () => {
    moves.current++;
    setLevels(levels.slice(0, -1));
  };

  return (
    <GtkBox orientation={Gtk.Orientation.VERTICAL} widthRequest={230}>
      {level.parent !== null && (
        <>
          <GtkButton
            cssClasses={cx("flat", menuRow, backRow)}
            accessibleLabel="Back"
            onClicked={goBack}
          >
            <GtkBox spacing={10}>
              <GtkImage iconName="go-previous-symbolic" pixelSize={16} />
              <FittedLabel label={level.parent.label} hexpand />
            </GtkBox>
          </GtkButton>
          <GtkSeparator cssClasses={[separator]} />
        </>
      )}
      <MenuEntryList entries={level.entries} onOpen={openEntry} />
    </GtkBox>
  );
}

function MenuEntryList(props: { entries: MenuEntries; onOpen: (entry: TrayMenuItem) => void }) {
  if (AsyncResult.isFailure(props.entries)) {
    return <MenuMessage label="Menu unavailable" />;
  }

  if (!AsyncResult.isSuccess(props.entries)) {
    return <MenuMessage label="Loading…" />;
  }

  if (props.entries.value.length === 0) {
    return <MenuMessage label="No menu items" />;
  }

  // Labels line up when any entry has an icon, so the others keep its room empty.
  const hasIcons = props.entries.value.some(
    (entry) => entry.iconName !== null || entry.iconData !== null,
  );

  return props.entries.value.map((entry) => {
    if (entry.kind === "separator") {
      return <GtkSeparator key={entry.id} cssClasses={[separator]} />;
    }

    return (
      <MenuEntryRow
        key={entry.id}
        entry={entry}
        iconRoom={hasIcons}
        onOpen={() => props.onOpen(entry)}
      />
    );
  });
}

function MenuEntryRow(props: { entry: TrayMenuItem; iconRoom: boolean; onOpen: () => void }) {
  const { entry } = props;

  return (
    // Stays sensitive and toggles focusable/canTarget instead so disabled entries inside the
    // popover never eject keyboard focus and break Escape.
    <GtkButton
      cssClasses={cx("flat", menuRow, !entry.enabled && disabledEntry)}
      accessibleLabel={entry.label}
      accessibleDisabled={!entry.enabled}
      focusable={entry.enabled}
      canTarget={entry.enabled}
      onClicked={() => {
        if (entry.enabled) {
          props.onOpen();
        }
      }}
    >
      <GtkBox spacing={10}>
        <EntryIcon entry={entry} iconRoom={props.iconRoom} />
        <FittedLabel label={entry.label} hexpand />
        <ToggleMark entry={entry} />
        {entry.hasSubmenu && <GtkImage iconName="go-next-symbolic" pixelSize={16} />}
      </GtkBox>
    </GtkButton>
  );
}

/**
 * The entry's icon from the icon theme, else from its PNG bytes, or an empty 16px space with
 * `iconRoom` when it has neither. A name the theme lacks is skipped so GTK's broken-image icon
 * never shows.
 */
function EntryIcon(props: { entry: TrayMenuItem; iconRoom: boolean }) {
  if (props.entry.iconName !== null && isThemedIcon(props.entry.iconName)) {
    return <GtkImage iconName={props.entry.iconName} pixelSize={16} />;
  }

  const texture = props.entry.iconData === null ? null : iconTexture(props.entry.iconData);

  if (texture !== null) {
    return <GtkImage paintable={texture} pixelSize={16} />;
  }

  if (props.iconRoom) {
    return <GtkImage pixelSize={16} />;
  }

  return null;
}

/** A checkmark for a checkbox or radio entry that's on, and a dash for one that's mixed. */
function ToggleMark(props: { entry: TrayMenuItem }) {
  if (props.entry.toggleType === null) {
    return null;
  }

  if (props.entry.toggleState === "on") {
    return <GtkImage iconName="object-select-symbolic" pixelSize={16} />;
  }

  if (props.entry.toggleState === "indeterminate") {
    return <GtkImage iconName="list-remove-symbolic" pixelSize={16} />;
  }

  return null;
}

function MenuMessage(props: { label: string }) {
  return <GtkLabel label={props.label} xalign={0} cssClasses={[message]} />;
}

function iconTexture(png: Uint8Array): Gdk.Texture | null {
  const cached = iconTextures.get(png);

  if (cached !== undefined) {
    return cached;
  }

  let texture: Gdk.Texture | null = null;

  try {
    texture = Gdk.Texture.newFromBytes(new GLib.Bytes(png));
  } catch {
    // An app sent bytes that aren't an image GTK can read, so the entry goes without an icon.
  }

  iconTextures.set(png, texture);

  return texture;
}
