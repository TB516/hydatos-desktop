import * as GLib from "@gtkx/gi/glib";
import type { Cause } from "effect";
import {
  Context,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Path,
  Queue,
  Schema,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";

const DoNotDisturbJson = Schema.fromJsonString(Schema.Struct({ enabled: Schema.Boolean }), {
  space: 2,
});

/** Do Not Disturb, `$XDG_STATE_HOME/hydatos-shell/do-not-disturb.json` unless XDG says otherwise. */
export const doNotDisturbPath = GLib.buildFilenamev([
  GLib.getUserStateDir(),
  "hydatos-shell",
  "do-not-disturb.json",
]);

/**
 * Do Not Disturb, kept on across restarts in a small state file. A missing or broken file starts
 * it off, and a file that can't be written is logged, so the switch never fails the shell.
 */
export class DoNotDisturb extends Context.Service<
  DoNotDisturb,
  {
    /** Whether Do Not Disturb is on, then the new value after every change. */
    readonly changes: Stream.Stream<boolean>;
    /** Turns Do Not Disturb on or off. */
    readonly setEnabled: (enabled: boolean) => Effect.Effect<void>;
  }
>()("hydatos-desktop/services/notifications/do-not-disturb/DoNotDisturb") {
  /** Keeps Do Not Disturb in the file at `path`, which tests point at a temporary folder. */
  static layerAt(path: string) {
    return Layer.effect(
      DoNotDisturb,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const paths = yield* Path.Path;
        const scope = yield* Scope.Scope;
        const enabled = yield* SubscriptionRef.make(false);

        const load = Effect.gen(function* () {
          if (!(yield* fs.exists(path))) {
            return false;
          }

          const file = yield* fs
            .readFileString(path)
            .pipe(Effect.flatMap(Schema.decodeEffect(DoNotDisturbJson)));

          return file.enabled;
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Do Not Disturb's state is unreadable, so it starts off", cause).pipe(
              Effect.as(false),
            ),
          ),
        );

        // Writes a temporary file and renames it over the old one, so a crash mid-write never
        // leaves a half-written file behind.
        const save = Effect.fnUntraced(
          function* (value: boolean) {
            const json = yield* Schema.encodeEffect(DoNotDisturbJson)({ enabled: value });
            const temporary = `${path}.tmp`;

            yield* fs.makeDirectory(paths.dirname(path), { recursive: true });
            yield* fs.writeFileString(temporary, `${json}\n`);
            yield* fs.rename(temporary, path);
          },
          Effect.catchCause((cause) => Effect.logWarning("Could not save Do Not Disturb", cause)),
        );

        // Serializes disk writes in the background and keeps only the latest pending value, so
        // toggling updates the UI immediately without racing on the temporary file.
        const writes = yield* Queue.sliding<boolean, Cause.Done>(1);
        const writer = yield* Stream.fromQueue(writes).pipe(
          Stream.runForEach(save),
          Effect.forkIn(scope),
        );

        // Drain any in-flight or queued write before shutdown, so restarts never lose a toggle.
        yield* Effect.addFinalizer(() =>
          Queue.end(writes).pipe(Effect.andThen(Fiber.await(writer))),
        );

        // Read on first use rather than at startup, so building the shell's services never waits
        // on the disk.
        const loaded = yield* Effect.cached(
          Effect.flatMap(load, (value) => SubscriptionRef.set(enabled, value)),
        );

        return DoNotDisturb.of({
          changes: Stream.unwrap(Effect.as(loaded, SubscriptionRef.changes(enabled))).pipe(
            Stream.changes,
          ),

          setEnabled: Effect.fn("DoNotDisturb.setEnabled")(function* (value: boolean) {
            yield* loaded;
            yield* SubscriptionRef.set(enabled, value);
            yield* Queue.offer(writes, value);
          }),
        });
      }),
    );
  }

  static readonly layer = DoNotDisturb.layerAt(doNotDisturbPath);
}
