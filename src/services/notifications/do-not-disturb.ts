import * as Gio from "@gtkx/gi/gio";
import { Cause, Context, Effect, Layer, Queue, Stream, SubscriptionRef } from "effect";
import { connectScoped } from "../gobject.ts";

// GNOME Shell's own Do Not Disturb switch, which GNOME's settings and apps read too.
const NOTIFICATIONS_SCHEMA = "org.gnome.desktop.notifications";
const SHOW_BANNERS_KEY = "show-banners";

/**
 * Do Not Disturb, kept in GNOME's `show-banners` setting, which it turns off. Without GNOME's
 * desktop settings installed it lives in memory instead, off at each start, so the switch still
 * works for the session.
 */
export class DoNotDisturb extends Context.Service<
  DoNotDisturb,
  {
    /** Whether Do Not Disturb is on, then the new value after every change. */
    readonly changes: Stream.Stream<boolean>;
    /** Turns Do Not Disturb on or off. */
    readonly setEnabled: (enabled: boolean) => Effect.Effect<void>;
  }
>()("hydatos-shell/DoNotDisturb") {
  static readonly layer = Layer.effect(
    DoNotDisturb,
    Effect.gen(function* () {
      const inMemory = yield* SubscriptionRef.make(false);

      // Opens the settings on first use. Opening a schema that isn't installed aborts the
      // process, so it's looked up first.
      const getSettings = yield* Effect.cached(
        Effect.sync(() => {
          const schema =
            Gio.SettingsSchemaSource.getDefault()?.lookup(NOTIFICATIONS_SCHEMA, true) ?? null;
          return schema !== null && schema.hasKey(SHOW_BANNERS_KEY)
            ? Gio.Settings.new(NOTIFICATIONS_SCHEMA)
            : null;
        }).pipe(
          // A GTKX binding that throws is a defect, which would otherwise stay cached.
          Effect.catchDefect((defect) =>
            Effect.logWarning(
              "The Do Not Disturb setting is unavailable, so it's kept in memory",
              Cause.die(defect),
            ).pipe(Effect.as(null)),
          ),
        ),
      );

      return DoNotDisturb.of({
        changes: Stream.unwrap(
          Effect.map(getSettings, (settings) => {
            if (settings === null) {
              return SubscriptionRef.changes(inMemory).pipe(Stream.changes);
            }

            return watchShowBanners(settings).pipe(
              // Reads after the signal that ticked has finished, never inside it.
              Stream.mapEffect(() =>
                Effect.yieldNow.pipe(
                  Effect.andThen(Effect.sync(() => !settings.getBoolean(SHOW_BANNERS_KEY))),
                ),
              ),
              Stream.changes,
            );
          }),
        ),

        setEnabled: Effect.fn("DoNotDisturb.setEnabled")(function* (enabled: boolean) {
          const settings = yield* getSettings;

          if (settings === null) {
            return yield* SubscriptionRef.set(inMemory, enabled);
          }

          if (!settings.setBoolean(SHOW_BANNERS_KEY, !enabled)) {
            yield* Effect.logWarning(`${NOTIFICATIONS_SCHEMA} ${SHOW_BANNERS_KEY} isn't writable`);
          }
        }),
      });
    }),
  );
}

/** Ticks now and after every change to `show-banners`. */
function watchShowBanners(settings: Gio.Settings): Stream.Stream<void> {
  return Stream.callback<void>(
    (queue) =>
      Effect.gen(function* () {
        const tick = () => {
          Queue.offerUnsafe(queue, undefined);
        };

        yield* connectScoped(settings, () =>
          settings.connect(`changed::${SHOW_BANNERS_KEY}`, tick),
        );

        // The read this tick starts also turns on change signals, since GSettings only sends
        // them for a key that's been read while a handler was connected.
        tick();
      }),
    { bufferSize: 1, strategy: "sliding" },
  );
}
