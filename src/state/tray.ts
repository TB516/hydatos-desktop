import { Cause, Effect, Stream } from "effect";
import { Tray } from "../services/tray/tray.ts";
import type {
  TrayCallFailed,
  TrayItem,
  TrayItemStatus,
  TrayMenuItem,
  TrayPixmap,
} from "../services/tray/tray.ts";
import { shellRuntime } from "./runtime.ts";

export type { TrayItem, TrayItemStatus, TrayMenuItem, TrayPixmap };

/** Every app's tray icon, updated as apps come, go and change them. */
export const trayItems = shellRuntime.atom(Stream.unwrap(Tray.useSync((tray) => tray.items)));

/** Sends a failed control to the journal, as the controls show nothing of their own. */
const logFailure = { log: "Error", message: "A tray app didn't respond" } as const;

function logError(error: TrayCallFailed) {
  return Effect.logError(logFailure.message, Cause.fail(error));
}

// Each click runs to the end, so a click on one item doesn't cancel another's.

/** Clicks a tray icon at screen position `x`, `y`. Failures go to the journal. */
export const activateTrayItem = shellRuntime.fn(
  Effect.fn("activateTrayItem")(function* (input: {
    readonly key: string;
    readonly x: number;
    readonly y: number;
  }) {
    const tray = yield* Tray;
    yield* tray.activate(input.key, input.x, input.y).pipe(Effect.ignore(logFailure));
  }),
  { concurrent: true },
);

/** Middle-clicks a tray icon at screen position `x`, `y`. Failures go to the journal. */
export const secondaryActivateTrayItem = shellRuntime.fn(
  Effect.fn("secondaryActivateTrayItem")(function* (input: {
    readonly key: string;
    readonly x: number;
    readonly y: number;
  }) {
    const tray = yield* Tray;
    yield* tray.secondaryActivate(input.key, input.x, input.y).pipe(Effect.ignore(logFailure));
  }),
  { concurrent: true },
);

// A menu read is interrupted by the next one, so switching icons or submenus shows the latest.

/** Reads a tray icon's menu. Failures go to the journal and stay in the result. */
export const readTrayMenu = shellRuntime.fn(
  Effect.fn("readTrayMenu")(function* (key: string) {
    const tray = yield* Tray;
    return yield* tray.readMenu(key).pipe(Effect.tapError(logError));
  }),
);

/** Reads one submenu of a tray icon's menu. Failures go to the journal and stay in the result. */
export const openTraySubmenu = shellRuntime.fn(
  Effect.fn("openTraySubmenu")(function* (input: {
    readonly key: string;
    readonly menuItemId: number;
  }) {
    const tray = yield* Tray;
    return yield* tray.openSubmenu(input.key, input.menuItemId).pipe(Effect.tapError(logError));
  }),
);

/** Clicks an entry in a tray icon's menu. Failures go to the journal. */
export const triggerTrayMenuItem = shellRuntime.fn(
  Effect.fn("triggerTrayMenuItem")(function* (input: {
    readonly key: string;
    readonly menuItemId: number;
  }) {
    const tray = yield* Tray;
    yield* tray.triggerMenuItem(input.key, input.menuItemId).pipe(Effect.ignore(logFailure));
  }),
  { concurrent: true },
);
