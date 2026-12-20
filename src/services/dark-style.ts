import * as Gio from "@gtkx/gi/gio";
import { Cause, Context, Effect, Layer, Queue, Schema, Stream } from "effect";
import { connectScoped } from "./gobject.ts";

/** GNOME's desktop settings couldn't be opened. */
class DarkStyleUnavailable extends Schema.TaggedError<
  DarkStyleUnavailable,
  { readonly brand: unique symbol }
>()("DarkStyleUnavailable", {
  cause: Schema.Defect(),
}) {}

// xdg-desktop-portal-gnome reads this key and tells apps which style to use.
const INTERFACE_SCHEMA = "org.gnome.desktop.interface";
const COLOR_SCHEME_KEY = "color-scheme";

/** Whether apps are asked to use their dark style. */
export type DarkStyleState = {
  /** False without GNOME's desktop settings installed, so the dark style toggle hides. */
  readonly available: boolean;
  /** True while the color scheme prefers dark. */
  readonly enabled: boolean;
};

/** GSettings refused the change, or GNOME's desktop settings aren't installed. */
export class DarkStyleCallFailed extends Schema.TaggedError<
  DarkStyleCallFailed,
  { readonly brand: unique symbol }
>()("DarkStyleCallFailed", {
  message: Schema.String,
}) {}

const unavailableState: DarkStyleState = { available: false, enabled: false };

/**
 * The dark style preference, from GNOME's `color-scheme` setting. Without its schema installed
 * the state reports `available: false` and turning it on or off fails, so the service never
 * fails to start.
 */
export class DarkStyle extends Context.Service<
  DarkStyle,
  {
    /** The current dark style state, then the new state after every change. */
    readonly changes: Stream.Stream<DarkStyleState>;
    /** Asks apps to prefer their dark style, or to use their default one. */
    readonly setEnabled: (enabled: boolean) => Effect.Effect<void, DarkStyleCallFailed>;
  }
>()("hydatos-desktop/services/dark-style/DarkStyle") {
  static readonly layer = Layer.effect(
    DarkStyle,
    Effect.gen(function* () {
      // Opens the settings on first use. Opening a schema that isn't installed aborts the
      // process, so it's looked up first.
      const getSettings = yield* Effect.cached(
        Effect.try({
          try: () => {
            const schema =
              Gio.SettingsSchemaSource.getDefault()?.lookup(INTERFACE_SCHEMA, true) ?? null;
            return schema !== null && schema.hasKey(COLOR_SCHEME_KEY)
              ? Gio.Settings.new(INTERFACE_SCHEMA)
              : null;
          },
          catch: (cause) => new DarkStyleUnavailable({ cause }),
        }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("The dark style setting is unavailable", Cause.fail(error)).pipe(
              Effect.as(null),
            ),
          ),
        ),
      );

      return DarkStyle.of({
        changes: Stream.unwrap(
          Effect.map(getSettings, (settings) => {
            if (settings === null) {
              return Stream.succeed(unavailableState);
            }

            return watchColorScheme(settings).pipe(
              // Reads after the signal that ticked has finished, never inside it.
              Stream.mapEffect(() =>
                Effect.yieldNow.pipe(
                  Effect.andThen(
                    Effect.sync(() => ({
                      available: true,
                      enabled: settings.getString(COLOR_SCHEME_KEY) === "prefer-dark",
                    })),
                  ),
                ),
              ),
              Stream.changes,
            );
          }),
        ),

        setEnabled: Effect.fn("DarkStyle.setEnabled")(function* (enabled: boolean) {
          const settings = yield* getSettings;

          if (settings === null) {
            return yield* new DarkStyleCallFailed({
              message: `The ${INTERFACE_SCHEMA} settings aren't installed`,
            });
          }

          const written = settings.setString(COLOR_SCHEME_KEY, enabled ? "prefer-dark" : "default");

          if (!written) {
            return yield* new DarkStyleCallFailed({
              message: `${INTERFACE_SCHEMA} ${COLOR_SCHEME_KEY} isn't writable`,
            });
          }
        }),
      });
    }),
  );
}

/** Ticks now and after every change to the color scheme. */
function watchColorScheme(settings: Gio.Settings): Stream.Stream<void> {
  return Stream.callback<void>(
    (queue) =>
      Effect.gen(function* () {
        const tick = () => {
          Queue.offerUnsafe(queue, undefined);
        };

        yield* connectScoped(settings, () =>
          settings.connect(`changed::${COLOR_SCHEME_KEY}`, tick),
        );

        // The read this tick starts also turns on change signals, since GSettings only sends
        // them for a key that's been read while a handler was connected.
        tick();
      }),
    { bufferSize: 1, strategy: "sliding" },
  );
}
