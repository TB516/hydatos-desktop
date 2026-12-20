import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path, Schema } from "effect";
import { TestClock } from "effect/testing";
import { AppUsage } from "./usage.ts";

const FIREFOX = "org.mozilla.firefox.desktop";
const FILES = "org.gnome.Nautilus.desktop";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const encodePrettyJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown, { space: 2 }));

/** Starts usage on the file at `path`, as a shell starting up would. */
function withUsage<A, E>(path: string, use: (usage: AppUsage["Service"]) => Effect.Effect<A, E>) {
  return AppUsage.use(use).pipe(Effect.provide(AppUsage.layerAt(path)));
}

const usagePath = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped();

  // A folder that doesn't exist yet, like a fresh `$XDG_STATE_HOME/hydatos-shell`.
  return `${root}/hydatos-shell/app-usage.json`;
});

it.effect("counts each launch as one, halving every 14 days, on top of what's left", () =>
  Effect.gen(function* () {
    const path = yield* usagePath;

    const scores = yield* withUsage(path, (usage) =>
      Effect.gen(function* () {
        yield* usage.record(FIREFOX);
        const fresh = yield* usage.scores;

        yield* TestClock.adjust("14 days");
        const afterTwoWeeks = yield* usage.scores;

        yield* usage.record(FIREFOX);
        yield* usage.record(FILES);
        yield* TestClock.adjust("28 days");
        const afterSixWeeks = yield* usage.scores;

        return { fresh, afterTwoWeeks, afterSixWeeks };
      }),
    );

    expect(scores.fresh).toEqual(new Map([[FIREFOX, 1]]));
    expect(scores.afterTwoWeeks.get(FIREFOX)).toBeCloseTo(0.5);
    expect(scores.afterSixWeeks.get(FIREFOX)).toBeCloseTo(1.5 / 4);
    expect(scores.afterSixWeeks.get(FILES)).toBeCloseTo(1 / 4);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps usage across restarts in its JSON file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* usagePath;

    yield* withUsage(path, (usage) => usage.record(FIREFOX));
    yield* TestClock.adjust("7 days");
    const restarted = yield* withUsage(path, (usage) => usage.scores);

    expect(restarted.get(FIREFOX)).toBeCloseTo(Math.SQRT1_2);
    expect(yield* fs.readFileString(path)).toBe(
      `${yield* encodePrettyJson({ apps: [{ appId: FIREFOX, score: 1, lastUsedAt: 0 }] })}\n`,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("starts over from a corrupt file, and the next launch replaces it", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const path = yield* usagePath;
    yield* fs.makeDirectory(paths.dirname(path), { recursive: true });

    for (const corrupt of ["{not json", yield* encodeJson({ apps: [{ appId: FIREFOX }] })]) {
      yield* fs.writeFileString(path, corrupt);

      const scores = yield* withUsage(path, (usage) =>
        Effect.gen(function* () {
          const before = yield* usage.scores;
          yield* usage.record(FILES);
          return before;
        }),
      );

      expect(scores).toEqual(new Map());
      expect(yield* withUsage(path, (usage) => usage.scores)).toEqual(new Map([[FILES, 1]]));
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);
