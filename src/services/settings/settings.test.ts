import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Context, Effect, FileSystem, Layer, Queue, Stream } from "effect";
import { watchStates } from "../../../tests/fixtures/streams.ts";
import { Settings } from "./settings.ts";
import type { SettingsError } from "./settings.ts";

/**
 * Starts settings on files in a temporary folder, following `changes` first and then `errors`,
 * like the shell does. The OS's file holds `osText`, if any, and the user's folder doesn't exist
 * until the test makes it, like a fresh `~/.config`.
 */
const startSettings = Effect.fnUntraced(function* (options: { readonly osText?: string } = {}) {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped();
  const osPath = `${root}/etc/xdg/hydatos-shell/settings.jsonc`;
  const userDirectory = `${root}/config/hydatos-shell`;
  const userPath = `${userDirectory}/settings.jsonc`;

  if (options.osText !== undefined) {
    yield* fs.makeDirectory(`${root}/etc/xdg/hydatos-shell`, { recursive: true });
    yield* fs.writeFileString(osPath, options.osText);
  }

  const context = yield* Layer.build(
    Settings.layerAt({
      userPath,
      systemPaths: [`${root}/usr/etc/xdg/hydatos-shell/settings.jsonc`, osPath],
    }),
  );
  const settings = Context.get(context, Settings);
  const nextSettings = yield* watchStates(settings.changes);
  const errors = yield* Queue.unbounded<SettingsError>();
  yield* settings.errors.pipe(
    Stream.runForEach((error) => Queue.offer(errors, error)),
    Effect.forkScoped,
  );

  /** Saves the user's file the way most editors do: written elsewhere, then renamed over it. */
  const saveAtomically = (text: string) =>
    Effect.gen(function* () {
      yield* fs.writeFileString(`${userDirectory}/.settings.jsonc.tmp`, text);
      yield* fs.rename(`${userDirectory}/.settings.jsonc.tmp`, userPath);
    });

  return { fs, osPath, userDirectory, userPath, nextSettings, errors, saveAtomically };
});

it.live(
  "follows the user's file as it's created, edited, saved by renaming and deleted, over the OS's",
  () =>
    Effect.gen(function* () {
      const { fs, userDirectory, userPath, nextSettings, saveAtomically } = yield* startSettings({
        osText: `{ "bar": { "edge": "bottom" } }`,
      });

      yield* nextSettings((settings) => settings.bar.edge === "bottom");

      yield* fs.makeDirectory(userDirectory, { recursive: true });
      yield* fs.writeFileString(userPath, `{ "bar": { "monitors": "all" } }`);
      const created = yield* nextSettings((settings) => settings.bar.monitors === "all");
      expect(created.bar.edge).toBe("bottom");

      yield* fs.writeFileString(userPath, `{ "audio": { "volumeStep": 10 } }`);
      const edited = yield* nextSettings((settings) => settings.audio.volumeStep === 10);
      expect(edited.bar.monitors).toBe("first");

      yield* saveAtomically(`{ "audio": { "volumeStep": 20 } }`);
      yield* nextSettings((settings) => settings.audio.volumeStep === 20);

      yield* fs.remove(userPath);
      const deleted = yield* nextSettings((settings) => settings.audio.volumeStep === 5);
      expect(deleted.bar.edge).toBe("bottom");
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("finds the user's file again after its folder is deleted and made again", () =>
  Effect.gen(function* () {
    const { fs, userDirectory, userPath, nextSettings } = yield* startSettings();

    yield* fs.makeDirectory(userDirectory, { recursive: true });
    yield* fs.writeFileString(userPath, `{ "bar": { "edge": "bottom" } }`);
    yield* nextSettings((settings) => settings.bar.edge === "bottom");

    yield* fs.remove(userDirectory, { recursive: true });
    yield* nextSettings((settings) => settings.bar.edge === "top");

    yield* fs.makeDirectory(userDirectory, { recursive: true });
    yield* fs.writeFileString(userPath, `{ "bar": { "edge": "bottom" } }`);
    yield* nextSettings((settings) => settings.bar.edge === "bottom");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("keeps the last working settings through a broken save, and reports it once", () =>
  Effect.gen(function* () {
    const { fs, userDirectory, userPath, nextSettings, errors, saveAtomically } =
      yield* startSettings();

    yield* fs.makeDirectory(userDirectory, { recursive: true });
    yield* fs.writeFileString(userPath, `{ "audio": { "volumeStep": 10 } }`);
    yield* nextSettings((settings) => settings.audio.volumeStep === 10);

    yield* saveAtomically(`{\n  "audio": { "volumeStep": 15 },\n}`);
    const error = yield* Queue.take(errors).pipe(Effect.timeout("5 seconds"));
    expect(error).toMatchObject({
      path: userPath,
      message: "Invalid JSONC at line 3, column 1",
    });

    yield* saveAtomically(`{ "audio": { "volumeStep": 15 } }`);
    yield* nextSettings((settings) => settings.audio.volumeStep === 15);
    expect(yield* Queue.size(errors)).toBe(0);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("starts on the built-in defaults when the OS's file is broken, and reports it", () =>
  Effect.gen(function* () {
    const { osPath, nextSettings, errors } = yield* startSettings({
      osText: `{ "bar": { "edge": "left" } }`,
    });

    yield* nextSettings((settings) => settings.bar.edge === "top");
    const error = yield* Queue.take(errors).pipe(Effect.timeout("5 seconds"));
    expect(error).toMatchObject({ path: osPath, message: 'bar.edge: Expected "top" | "bottom"' });
  }).pipe(Effect.provide(NodeServices.layer)),
);
