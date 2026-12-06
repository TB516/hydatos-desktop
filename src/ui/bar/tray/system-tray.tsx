import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { css, cx } from "@gtkx/css";
import * as Gdk from "@gtkx/gi/gdk";
import { GtkBox, GtkButton, GtkGestureClick } from "@gtkx/jsx/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useState } from "react";
import { activateTrayItem, secondaryActivateTrayItem, trayItems } from "../../../state/tray.ts";
import type { TrayItem } from "../../../state/tray.ts";
import { BarDropdown } from "../../components/bar-dropdown.tsx";
import { TrayIcon } from "./tray-icon.tsx";
import { TrayMenu } from "./tray-menu.tsx";

// The bar styles tray buttons like its own, lit while their menu is open. They're narrower around
// the small icons, so each is a 24px circle and icons sit 10px apart. The extra class outranks the
// bar's rule.
const tray = css`
  &.hydatos-tray > button {
    padding: 0 5px;
  }
`;

/** The bar's tray: every app's tray icon that wants to be seen, hidden while there are none. */
export function SystemTray() {
  const items = AsyncResult.getOrElse(useAtomValue(trayItems), () => []);
  const visible = items.filter((item) => item.status !== "passive");

  if (visible.length === 0) {
    return null;
  }

  return (
    <GtkBox spacing={0} cssClasses={["hydatos-tray", tray]}>
      {visible.map((item) => (
        <TrayButton key={item.key} item={item} />
      ))}
    </GtkBox>
  );
}

/**
 * One tray icon. Left-click activates the app, or opens its menu when the item is only a menu,
 * right-click opens its menu, and middle-click is the app's secondary action.
 */
function TrayButton(props: { item: TrayItem }) {
  const { item } = props;
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const activate = useAtomSet(activateTrayItem);
  const secondaryActivate = useAtomSet(secondaryActivateTrayItem);
  const hasMenu = item.menuPath !== null;
  // Wayland doesn't tell the shell where its windows are on screen, so apps get the origin.
  const position = { key: item.key, x: 0, y: 0 };

  return (
    <GtkButton
      hasFrame={false}
      tooltipText={tooltipOf(item)}
      accessibleLabel={item.title || item.id}
      cssClasses={cx("hydatos-tray-item", isMenuOpen && "open")}
      onClicked={() => {
        if (item.itemIsMenu && hasMenu) {
          setIsMenuOpen(true);
          return;
        }

        activate(position);
      }}
      controllers={[
        <GtkGestureClick
          key="menu"
          button={Gdk.BUTTON_SECONDARY}
          // On release, like a left click, so the bar has taken the keyboard by the time it opens.
          onReleased={(_nPress, x, y, gesture) => {
            if (hasMenu && gesture.getWidget()?.contains(x, y) === true) {
              setIsMenuOpen(true);
            }
          }}
        />,
        <GtkGestureClick
          key="secondary"
          button={Gdk.BUTTON_MIDDLE}
          onPressed={() => secondaryActivate(position)}
        />,
      ]}
    >
      <TrayIcon item={item} />
      {hasMenu && (
        <BarDropdown
          size="menu"
          name="hydatos-tray-menu"
          open={isMenuOpen}
          onClosed={() => setIsMenuOpen(false)}
        >
          {isMenuOpen && (
            <TrayMenu key={item.key} item={item} onDone={() => setIsMenuOpen(false)} />
          )}
        </BarDropdown>
      )}
    </GtkButton>
  );
}

/** The app's tooltip title, with its description on a second line, or else the item's title. */
function tooltipOf(item: TrayItem): string {
  const heading = item.tooltipTitle ?? item.title;

  if (item.tooltipDescription === null) {
    return heading;
  }

  return `${heading}\n${item.tooltipDescription}`;
}
