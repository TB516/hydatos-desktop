import * as GLib from "@gtkx/gi/glib";
import {
  Clock,
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Path,
  Schema,
  SynchronizedRef,
} from "effect";

const HALF_LIFE_MS = Duration.toMillis(Duration.days(14));

// Below this, an app hasn't been launched in months and its entry is dropped from the file.
const FORGOTTEN_SCORE = 0.01;

/** How often an app was launched, as of `lastUsedAt` (milliseconds since the epoch). */
type UsageEntry = {
  readonly score: number;
  readonly lastUsedAt: number;
};

const UsageFile = Schema.Struct({
  apps: Schema.Array(
    Schema.Struct({
      appId: Schema.String,
      score: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
      lastUsedAt: Schema.Finite,
    }),
  ),
});

const UsageJson = Schema.fromJsonString(UsageFile, { space: 2 });

/** App usage, `$XDG_STATE_HOME/hydatos-shell/app-usage.json` unless XDG says otherwise. */
export const appUsagePath = GLib.buildFilenamev([
  GLib.getUserStateDir(),
  "hydatos-shell",
  "app-usage.json",
]);

/**
 * An entry's score at `now`: it halves every 14 days since the app was last launched, so apps
 * used often and lately rank above apps used a lot long ago.
 */
export function decayedScore(entry: UsageEntry, now: number): number {
  const elapsed = Math.max(0, now - entry.lastUsedAt);

  return entry.score * 0.5 ** (elapsed / HALF_LIFE_MS);
}

/**
 * Remembers which apps were launched and how lately (frecency), so the launcher can list them
 * first. A missing or broken file starts over empty, and a file that can't be written is logged,
 * so usage never fails the shell.
 */
export class AppUsage extends Context.Service<
  AppUsage,
  {
    /** Each launched app's decayed score right now, keyed by desktop ID. */
    readonly scores: Effect.Effect<ReadonlyMap<string, number>>;
    /** Counts a launch of `appId`: its decayed score plus one, as of now. */
    readonly record: (appId: string) => Effect.Effect<void>;
  }
>()("hydatos-desktop/services/launcher/usage/AppUsage") {
  /** Keeps usage in the file at `path`, which tests point at a temporary folder. */
  static layerAt(path: string) {
    return Layer.effect(
      AppUsage,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const paths = yield* Path.Path;

        const load = Effect.gen(function* () {
          if (!(yield* fs.exists(path))) {
            return new Map<string, UsageEntry>();
          }

          const file = yield* fs
            .readFileString(path)
            .pipe(Effect.flatMap(Schema.decodeEffect(UsageJson)));

          return new Map(
            file.apps.map((app) => [app.appId, { score: app.score, lastUsedAt: app.lastUsedAt }]),
          );
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("App usage is unreadable, starting over", cause).pipe(
              Effect.as(new Map<string, UsageEntry>()),
            ),
          ),
        );

        // Writes a temporary file and renames it over the old one, so a crash mid-write never
        // leaves a half-written file behind.
        const save = Effect.fnUntraced(
          function* (entries: ReadonlyMap<string, UsageEntry>) {
            const json = yield* Schema.encodeEffect(UsageJson)({
              apps: Array.from(entries, ([appId, entry]) => ({ appId, ...entry })),
            });
            const temporary = `${path}.tmp`;

            yield* fs.makeDirectory(paths.dirname(path), { recursive: true });
            yield* fs.writeFileString(temporary, `${json}\n`);
            yield* fs.rename(temporary, path);
          },
          Effect.catchCause((cause) => Effect.logWarning("Could not save app usage", cause)),
        );

        // Read on first use rather than at startup, so building the shell's services never waits
        // on the disk.
        const entries = yield* SynchronizedRef.make<ReadonlyMap<string, UsageEntry> | null>(null);
        const loaded = (current: ReadonlyMap<string, UsageEntry> | null) =>
          current === null ? load : Effect.succeed(current);

        return AppUsage.of({
          scores: Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const current = yield* SynchronizedRef.modifyEffect(entries, (stored) =>
              Effect.map(loaded(stored), (map) => [map, map] as const),
            );

            return new Map(
              Array.from(current, ([appId, entry]) => [appId, decayedScore(entry, now)]),
            );
          }),

          record: Effect.fn("AppUsage.record")(function* (appId: string) {
            yield* SynchronizedRef.updateEffect(entries, (stored) =>
              Effect.gen(function* () {
                const current = yield* loaded(stored);
                const now = yield* Clock.currentTimeMillis;
                const next = new Map<string, UsageEntry>();

                for (const [id, entry] of current) {
                  if (decayedScore(entry, now) >= FORGOTTEN_SCORE) {
                    next.set(id, entry);
                  }
                }

                const previous = current.get(appId);
                const score = previous === undefined ? 0 : decayedScore(previous, now);
                next.set(appId, { score: score + 1, lastUsedAt: now });

                yield* save(next);

                return next;
              }),
            );
          }),
        });
      }),
    );
  }

  static readonly layer = AppUsage.layerAt(appUsagePath);
}
