import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Deferred, Effect, FileSystem, Layer, Path, Schema, Stream } from "effect";
import { DoNotDisturb } from "./do-not-disturb.ts";

const UnknownJson = Schema.fromJsonString(Schema.Unknown);
const decodeJson = Schema.decodeEffect(UnknownJson);
const encodeJson = Schema.encodeEffect(UnknownJson);
const encodePrettyJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown, { space: 2 }));

/** Starts Do Not Disturb on the file at `path`, as a shell starting up would. */
function withDoNotDisturb<A, E>(
  path: string,
  use: (doNotDisturb: DoNotDisturb["Service"]) => Effect.Effect<A, E>,
) {
  return DoNotDisturb.use(use).pipe(Effect.provide(DoNotDisturb.layerAt(path)));
}

/** Whether Do Not Disturb is on right now. */
const current = (doNotDisturb: DoNotDisturb["Service"]) =>
  doNotDisturb.changes.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption));

const statePath = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped();

  // A folder that doesn't exist yet, like a fresh `$XDG_STATE_HOME/hydatos-shell`.
  return `${root}/hydatos-shell/do-not-disturb.json`;
});

it.effect("starts off without a state file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* statePath;

    expect(yield* withDoNotDisturb(path, current)).toBe(false);
    expect(yield* fs.exists(path)).toBe(false);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps Do Not Disturb across restarts in its JSON file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* statePath;

    yield* withDoNotDisturb(path, (doNotDisturb) => doNotDisturb.setEnabled(true));

    expect(yield* withDoNotDisturb(path, current)).toBe(true);
    expect(yield* fs.readFileString(path)).toBe(`${yield* encodePrettyJson({ enabled: true })}\n`);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("starts off from a corrupt file, and the next change replaces it", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const path = yield* statePath;
    yield* fs.makeDirectory(paths.dirname(path), { recursive: true });

    for (const corrupt of ["{not json", yield* encodeJson({ enabled: "yes" })]) {
      yield* fs.writeFileString(path, corrupt);

      const before = yield* withDoNotDisturb(path, (doNotDisturb) =>
        Effect.gen(function* () {
          const value = yield* current(doNotDisturb);
          yield* doNotDisturb.setEnabled(true);
          return value;
        }),
      );

      expect(before).toBe(false);
      expect(yield* withDoNotDisturb(path, current)).toBe(true);
      yield* fs.remove(path);
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("updates state immediately without waiting on disk writes, and flushes on close", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* statePath;
    const allowWrite = yield* Deferred.make<void>();

    const slowFs = Layer.succeed(FileSystem.FileSystem, {
      ...fs,
      writeFileString: (target, data, options) =>
        Deferred.await(allowWrite).pipe(Effect.andThen(fs.writeFileString(target, data, options))),
    });

    yield* DoNotDisturb.use((doNotDisturb) =>
      Effect.gen(function* () {
        yield* doNotDisturb.setEnabled(true);
        // State is already updated in memory while the disk write is still blocked.
        expect(yield* current(doNotDisturb)).toBe(true);
        expect(yield* fs.exists(path)).toBe(false);

        yield* Deferred.succeed(allowWrite, undefined);
      }),
    ).pipe(Effect.provide(DoNotDisturb.layerAt(path).pipe(Layer.provide(slowFs))));

    expect(yield* decodeJson(yield* fs.readFileString(path))).toEqual({ enabled: true });
  }).pipe(Effect.provide(NodeServices.layer)),
);
