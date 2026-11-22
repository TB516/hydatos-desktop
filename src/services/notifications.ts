import * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Context, Effect, Layer } from "effect";

const NOTIFICATIONS_BUS_NAME = "org.freedesktop.Notifications";
const NOTIFICATIONS_OBJECT_PATH = "/org/freedesktop/Notifications";
const NOTIFICATIONS_INTERFACE = "org.freedesktop.Notifications";
const SHELL_APP_ID = "io.github.TB516.HydatosShell";

/** A desktop notification sent by the shell. */
export type DesktopNotification = {
  readonly summary: string;
  readonly body?: string | undefined;
  readonly iconName?: string | undefined;
};

/** Sends desktop notifications over the standard freedesktop D-Bus interface. */
export class Notifications extends Context.Service<
  Notifications,
  {
    /** Sends a notification, logging a warning instead of failing if no daemon is running. */
    readonly send: (notification: DesktopNotification) => Effect.Effect<void>;
  }
>()("hydatos-shell/Notifications") {
  static readonly layer = Layer.succeed(
    Notifications,
    Notifications.of({
      send: (notification) =>
        Effect.tryPromise(() => sendFdoNotification(notification)).pipe(
          Effect.asVoid,
          Effect.catch((error) => Effect.logWarning("Failed to send desktop notification", error)),
        ),
    }),
  );
}

async function sendFdoNotification(notification: DesktopNotification): Promise<GLib.Variant> {
  const bus = Gio.busGetSync(Gio.BusType.SESSION, null);
  const hints = GLib.Variant.newArray(new GLib.VariantType("{sv}"), [
    GLib.Variant.newDictEntry(
      GLib.Variant.newString("desktop-entry"),
      GLib.Variant.newVariant(GLib.Variant.newString(SHELL_APP_ID)),
    ),
  ]);
  const parameters = GLib.Variant.newTuple([
    GLib.Variant.newString("Hydatos Shell"),
    GLib.Variant.newUint32(0),
    GLib.Variant.newString(notification.iconName ?? ""),
    GLib.Variant.newString(notification.summary),
    GLib.Variant.newString(notification.body ?? ""),
    GLib.Variant.newStrv([]),
    hints,
    GLib.Variant.newInt32(-1),
  ]);

  return bus.call(
    NOTIFICATIONS_BUS_NAME,
    NOTIFICATIONS_OBJECT_PATH,
    NOTIFICATIONS_INTERFACE,
    "Notify",
    parameters,
    new GLib.VariantType("(u)"),
    Gio.DBusCallFlags.NONE,
    5_000,
  );
}
