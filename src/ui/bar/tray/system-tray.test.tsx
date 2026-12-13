import { RegistryProvider } from "@effect/atom-react";
import * as Gdk from "@gtkx/gi/gdk";
import * as Gtk from "@gtkx/gi/gtk";
import { render, screen, userEvent, waitFor } from "@gtkx/testing";
import { Effect, Layer, Stream, SubscriptionRef } from "effect";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { Tray, TrayCallFailed } from "../../../services/tray/tray.ts";
import type { TrayItem, TrayMenuItem } from "../../../services/tray/tray.ts";
import { shellRuntime } from "../../../state/runtime.ts";
import { SystemTray } from "./system-tray.tsx";

// Opaque squares as ARGB32 in network byte order, sized like the pixmaps apps send.
const smallSquare = argbSquare(16, [255, 255, 0, 0]);
const midSquare = argbSquare(22, [255, 0, 255, 0]);
const sharpSquare = argbSquare(32, [255, 0, 0, 255]);
const hugeSquare = argbSquare(64, [255, 255, 255, 0]);
// A 1px PNG, as apps send for menu entries without an icon name.
const pngIcon = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
  ),
  (char) => char.charCodeAt(0),
);

const chat = trayItem({
  key: ":1.10/StatusNotifierItem",
  id: "chat",
  title: "Chat",
  tooltipTitle: "Chat",
  tooltipDescription: "2 unread messages",
  iconName: "mail-unread-symbolic",
});

const player = trayItem({
  key: ":1.11/StatusNotifierItem",
  id: "player",
  title: "Player",
  iconName: "not-an-icon-anywhere",
  iconPixmaps: [hugeSquare, smallSquare, sharpSquare],
});

const clock = trayItem({
  key: ":1.14/StatusNotifierItem",
  id: "clock",
  title: "Clock",
  iconPixmaps: [smallSquare, midSquare],
});

const updates = trayItem({
  key: ":1.12/StatusNotifierItem",
  id: "updates",
  title: "Updates",
  itemIsMenu: true,
});

const hidden = trayItem({ key: ":1.13/StatusNotifierItem", id: "hidden", status: "passive" });

const menu: ReadonlyArray<TrayMenuItem> = [
  menuItem({ id: 1, label: "Open Chat", iconName: "mail-unread-symbolic" }),
  menuItem({ id: 2, label: "Do Not Disturb", toggleType: "checkmark", toggleState: "on" }),
  menuItem({ id: 3, label: "Sync", toggleType: "checkmark", toggleState: "indeterminate" }),
  menuItem({ id: 4, kind: "separator" }),
  menuItem({
    id: 5,
    label: "Status",
    hasSubmenu: true,
    children: [
      menuItem({
        id: 51,
        label: "Online",
        iconData: pngIcon,
        toggleType: "radio",
        toggleState: "on",
      }),
      menuItem({ id: 52, label: "Away", toggleType: "radio", toggleState: "off" }),
    ],
  }),
  menuItem({ id: 6, label: "Accounts", hasSubmenu: true }),
  menuItem({ id: 7, label: "Signed out", enabled: false }),
];

const accounts: ReadonlyArray<TrayMenuItem> = [menuItem({ id: 61, label: "Work" })];

let directory: string | undefined;

afterEach(async () => {
  if (directory !== undefined) {
    await rm(directory, { recursive: true });
    directory = undefined;
  }
});

// Tray stands in because a menu that fails to read or opens a lazy submenu needs an app that
// misbehaves on cue. Tray's own test covers reading real items and menus over D-Bus.
async function renderTray(
  items: ReadonlyArray<TrayItem>,
  overrides: Partial<Tray["Service"]> = {},
) {
  const tray = {
    activate: vi.fn<Tray["Service"]["activate"]>(() => Effect.void),
    secondaryActivate: vi.fn<Tray["Service"]["secondaryActivate"]>(() => Effect.void),
    readMenu: vi.fn<Tray["Service"]["readMenu"]>(() => Effect.succeed(menu)),
    openSubmenu: vi.fn<Tray["Service"]["openSubmenu"]>(() => Effect.succeed(accounts)),
    triggerMenuItem: vi.fn<Tray["Service"]["triggerMenuItem"]>(() => Effect.void),
    ...overrides,
  };
  const trayLayer = Layer.succeed(
    Tray,
    Tray.of({ items: Stream.make(items).pipe(Stream.concat(Stream.never)), ...tray }),
  );

  await render(
    <RegistryProvider initialValues={[[shellRuntime.layer, trayLayer]]}>
      <SystemTray />
    </RegistryProvider>,
  );

  return tray;
}

function trayButton(name: string) {
  return screen.findByRole(Gtk.AccessibleRole.BUTTON, { name });
}

function buttonImage(button: Gtk.Widget) {
  const [image] = images(button);
  expect(image).toBeInstanceOf(Gtk.Image);

  return image;
}

/** The name of the icon a button shows from an app's own icon folder. */
function appIconName(button: Gtk.Widget) {
  const paintable = buttonImage(button)?.getPaintable();

  return paintable instanceof Gtk.IconPaintable ? paintable.getIconName() : null;
}

/** Right-clicks an item and waits for its menu's first entry. */
async function openMenu(name: string) {
  await userEvent.pointer(await trayButton(name), "[MouseRight]");
  await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Open Chat" });
}

function menuRow(name: string) {
  return screen.getByRole(Gtk.AccessibleRole.BUTTON, { name });
}

test("shows each visible item's icon and leaves out passive ones", async () => {
  await renderTray([chat, player, clock, updates, hidden]);

  const themed = buttonImage(await trayButton("Chat"));
  expect(themed?.getIconName()).toBe("mail-unread-symbolic");
  expect(themed?.getPixelSize()).toBe(14);
  expect((await trayButton("Chat")).getTooltipText()).toBe("Chat\n2 unread messages");

  // Its icon name isn't in the theme, so the smallest pixmap that's sharp at 2× shows instead.
  const pixmap = buttonImage(await trayButton("Player"))?.getPaintable();
  expect(pixmap).toBeInstanceOf(Gdk.MemoryTexture);
  expect(pixmap?.getIntrinsicWidth()).toBe(32);

  // Without one that big, the largest it has shows.
  expect(
    buttonImage(await trayButton("Clock"))
      ?.getPaintable()
      ?.getIntrinsicWidth(),
  ).toBe(22);

  expect(buttonImage(await trayButton("Updates"))?.getIconName()).toBe(
    "application-x-executable-symbolic",
  );
  expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "hidden" })).toBeNull();
});

test("finds icons in the app's own icon folder, including ones it adds later", async () => {
  directory = await mkdtemp(join(tmpdir(), "hydatos-tray-icons-"));
  await writeFile(join(directory, "app-idle.png"), pngIcon);
  const app = trayItem({
    key: ":1.15/StatusNotifierItem",
    id: "app",
    title: "App",
    iconName: "app-idle",
    iconThemePath: directory,
  });
  const items = Effect.runSync(SubscriptionRef.make<ReadonlyArray<TrayItem>>([app]));
  await renderTray([], { items: SubscriptionRef.changes(items) });

  expect(appIconName(await trayButton("App"))).toBe("app-idle");

  // Apps write a new icon into the folder before sending `NewIcon` with its name.
  await writeFile(join(directory, "app-busy.png"), pngIcon);
  Effect.runSync(SubscriptionRef.set(items, [{ ...app, iconName: "app-busy" }]));

  await waitFor(async () => expect(appIconName(await trayButton("App"))).toBe("app-busy"));
});

test("shows nothing without visible items", async () => {
  await renderTray([hidden]);

  expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON)).toBeNull();
});

test("left-click activates an item, or opens the menu of one that's only a menu", async () => {
  const tray = await renderTray([chat, updates]);

  await userEvent.click(await trayButton("Chat"));
  expect(tray.activate).toHaveBeenCalledExactlyOnceWith(chat.key, 0, 0);

  await userEvent.click(await trayButton("Updates"));
  expect(await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Open Chat" })).toBeVisible();
  expect(tray.readMenu).toHaveBeenCalledExactlyOnceWith(updates.key);
  expect(tray.activate).toHaveBeenCalledOnce();
});

test("middle-click runs the item's secondary action", async () => {
  const tray = await renderTray([chat]);

  await userEvent.pointer(await trayButton("Chat"), "[MouseMiddle]");

  expect(tray.secondaryActivate).toHaveBeenCalledExactlyOnceWith(chat.key, 0, 0);
  expect(tray.activate).not.toHaveBeenCalled();
});

test("right-click opens the menu, and clicking an entry triggers it and closes the menu", async () => {
  const tray = await renderTray([chat]);

  await openMenu("Chat");
  expect(tray.readMenu).toHaveBeenCalledExactlyOnceWith(chat.key);
  expect((await trayButton("Chat")).hasCssClass("open")).toBe(true);

  expect(screen.getAllByRole(Gtk.AccessibleRole.SEPARATOR)).toHaveLength(1);
  const signedOut = menuRow("Signed out");
  expect(signedOut).toHaveAccessibleState(Gtk.AccessibleState.DISABLED, true);
  expect(signedOut.getCanTarget()).toBe(false);
  expect(signedOut.getFocusable()).toBe(false);
  expect(rowIcons(menuRow("Open Chat"))).toEqual(["mail-unread-symbolic"]);
  expect(rowIcons(menuRow("Do Not Disturb"))).toEqual(["object-select-symbolic"]);
  expect(rowIcons(menuRow("Sync"))).toEqual(["list-remove-symbolic"]);
  expect(rowIcons(menuRow("Status"))).toEqual(["go-next-symbolic"]);

  await userEvent.click(menuRow("Do Not Disturb"));

  await waitFor(() => expect(tray.triggerMenuItem).toHaveBeenCalledExactlyOnceWith(chat.key, 2));
  await waitFor(() =>
    expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "Open Chat" })).toBeNull(),
  );
  expect((await trayButton("Chat")).hasCssClass("open")).toBe(false);
});

test("submenus open in place, go back to their parent, and start from the top again", async () => {
  const tray = await renderTray([chat]);

  await openMenu("Chat");
  await userEvent.click(menuRow("Status"));

  const online = await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Online" });
  const [onlineIcon] = images(online);
  expect(onlineIcon?.getPaintable()).toBeInstanceOf(Gdk.Texture);
  expect(rowIcons(online)).toEqual(["object-select-symbolic"]);
  expect(screen.getByText("Status")).toBeVisible();
  expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "Open Chat" })).toBeNull();
  expect(tray.openSubmenu).not.toHaveBeenCalled();

  await userEvent.click(menuRow("Back"));
  await userEvent.click(await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Accounts" }));

  expect(await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Work" })).toBeVisible();
  expect(tray.openSubmenu).toHaveBeenCalledExactlyOnceWith(chat.key, 6);

  await userEvent.keyboard(
    screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Work" }),
    "{Escape}",
  );
  await waitFor(() =>
    expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "Work" })).toBeNull(),
  );

  await openMenu("Chat");
  expect(menuRow("Status")).toBeVisible();
  expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "Back" })).toBeNull();
});

test("a lazy submenu that fails to load says so", async () => {
  await renderTray([chat], {
    openSubmenu: () => Effect.fail(new TrayCallFailed({ message: "no reply" })),
  });

  await openMenu("Chat");
  await userEvent.click(menuRow("Accounts"));

  expect(await screen.findByText("Menu unavailable")).toBeVisible();
  expect(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Back" })).toBeVisible();
});

test("a menu that fails to read says so", async () => {
  await renderTray([chat], {
    readMenu: () => Effect.fail(new TrayCallFailed({ message: "no reply" })),
  });

  await userEvent.pointer(await trayButton("Chat"), "[MouseRight]");

  expect(await screen.findByText("Menu unavailable")).toBeVisible();
});

/** The icon names in a row, leaving out images drawn from pixels. */
function rowIcons(row: Gtk.Widget): ReadonlyArray<string> {
  return images(row).flatMap((image) => image.getIconName() ?? []);
}

function images(widget: Gtk.Widget): ReadonlyArray<Gtk.Image> {
  const found: Array<Gtk.Image> = [];

  for (let child = widget.getFirstChild(); child !== null; child = child.getNextSibling()) {
    if (child instanceof Gtk.Image) {
      found.push(child);
    }

    found.push(...images(child));
  }

  return found;
}

function argbSquare(size: number, pixel: ReadonlyArray<number>) {
  return {
    width: size,
    height: size,
    bytes: Uint8Array.from({ length: size * size * 4 }, (_, index) => pixel[index % 4] ?? 0),
  };
}

function trayItem(fields: Partial<TrayItem> & Pick<TrayItem, "key" | "id">): TrayItem {
  return {
    busName: fields.key.split("/")[0] ?? "",
    objectPath: "/StatusNotifierItem",
    title: fields.id,
    tooltipTitle: null,
    tooltipDescription: null,
    status: "active",
    itemIsMenu: false,
    iconName: null,
    iconThemePath: null,
    iconPixmaps: [],
    menuPath: "/MenuBar",
    ...fields,
  };
}

function menuItem(fields: Partial<TrayMenuItem> & Pick<TrayMenuItem, "id">): TrayMenuItem {
  return {
    kind: "standard",
    label: "",
    enabled: true,
    iconName: null,
    iconData: null,
    toggleType: null,
    toggleState: null,
    hasSubmenu: false,
    children: [],
    ...fields,
  };
}
