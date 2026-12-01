import * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Context, Effect, Layer, Schema } from "effect";

const SHELL_APP_ID = "io.github.TB516.HydatosShell";
const SHELL_OBJECT_PATH = "/io/github/TB516/HydatosShell";
const GTK_ACTIONS_INTERFACE = "org.gtk.Actions";

/** Action names exposed by the running shell over `org.gtk.Actions`. */
export type ShellActionName =
  | "lock"
  | "launcher-toggle"
  | "brightness-up"
  | "brightness-down"
  | "volume-up"
  | "volume-down"
  | "volume-mute"
  | "mic-mute"
  | "media-play-pause"
  | "media-next"
  | "media-previous";

/** Exhaustive handlers registered on the running shell's `GApplication`. */
export type ShellActionHandlers = Readonly<Record<ShellActionName, () => void>>;

/** Failed to deliver a remote action to the running shell over D-Bus. */
export class ShellActionError extends Schema.TaggedError<
  ShellActionError,
  { readonly brand: unique symbol }
>()("ShellActionError", {
  message: Schema.String,
}) {}

/** Registers `Gio.SimpleAction` entries on the running `GApplication` for remote activation. */
export function bindShellActions(
  application: Gio.Application,
  handlers: ShellActionHandlers,
): void {
  for (const [name, handler] of Object.entries(handlers)) {
    const action = Gio.SimpleAction.new(name, null);
    action.connect("activate", () => {
      handler();
    });
    application.addAction(action);
  }
}

/** Invokes remote `GApplication` actions on the already-running shell over session D-Bus. */
export class ShellActions extends Context.Service<
  ShellActions,
  {
    /** Activates `name` on the running shell instance. */
    readonly invoke: (name: ShellActionName) => Effect.Effect<void, ShellActionError>;
  }
>()("hydatos-shell/ShellActions") {
  static readonly layer = Layer.succeed(
    ShellActions,
    ShellActions.of({
      invoke: Effect.fn("ShellActions.invoke")(function* (name: ShellActionName) {
        yield* Effect.tryPromise({
          try: async () => {
            const bus = Gio.busGetSync(Gio.BusType.SESSION, null);
            const parameters = GLib.Variant.newTuple([
              GLib.Variant.newString(name),
              GLib.Variant.newArray(new GLib.VariantType("v"), []),
              GLib.Variant.newArray(new GLib.VariantType("{sv}"), []),
            ]);

            await bus.call(
              SHELL_APP_ID,
              SHELL_OBJECT_PATH,
              GTK_ACTIONS_INTERFACE,
              "Activate",
              parameters,
              null,
              Gio.DBusCallFlags.NO_AUTO_START,
              5_000,
            );
          },
          catch: (error) =>
            new ShellActionError({
              message: error instanceof Error ? error.message : String(error),
            }),
        });
      }),
    }),
  );
}
