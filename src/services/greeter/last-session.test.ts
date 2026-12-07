import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { LastSessionStore } from "./last-session.ts";

function withStore(path: string) {
  return Effect.provide(LastSessionStore.layerAt(path).pipe(Layer.provide(NodeServices.layer)));
}

it.effect("remembers each user's last session and the last one anyone started", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const path = `${dir}/state/hydatos-shell/greeter.json`;

    yield* Effect.gen(function* () {
      const store = yield* LastSessionStore;

      expect(yield* store.load).toEqual({ lastSession: null, byUser: new Map() });
      yield* store.remember("ada", "sway");
      yield* store.remember("bob", "niri");
      yield* store.remember("ada", "gnome");
    }).pipe(withStore(path));

    // A fresh store, as after a reboot, reads back what was saved.
    const reloaded = yield* Effect.gen(function* () {
      const store = yield* LastSessionStore;
      return yield* store.load;
    }).pipe(withStore(path));

    expect(reloaded).toEqual({
      lastSession: "gnome",
      byUser: new Map([
        ["ada", "gnome"],
        ["bob", "niri"],
      ]),
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("treats a broken file as nothing remembered, and never fails to remember", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(`${dir}/greeter.json`, "{ not json");
    // A file where the state folder should be, so nothing can be written under it.
    yield* fs.writeFileString(`${dir}/read-only`, "");

    const broken = yield* Effect.gen(function* () {
      const store = yield* LastSessionStore;
      return yield* store.load;
    }).pipe(withStore(`${dir}/greeter.json`));

    yield* Effect.gen(function* () {
      const store = yield* LastSessionStore;
      yield* store.remember("ada", "sway");
      expect(yield* store.load).toEqual({ lastSession: null, byUser: new Map() });
    }).pipe(withStore(`${dir}/read-only/greeter.json`));

    expect(broken).toEqual({ lastSession: null, byUser: new Map() });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
