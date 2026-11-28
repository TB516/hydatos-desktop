import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { Authenticator } from "./authenticator.ts";

// Real PAM needs a real account's password, which the test sandbox doesn't have, so a stand-in
// helper accepts only alice with "correct horse", passed on stdin exactly, without a newline.
// The trailing `.` keeps `$(...)` from dropping a stray trailing newline.
const standInHelper = `#!/bin/sh
[ "$1" = alice ] && [ "$(cat; printf .)" = "correct horse." ]
`;

/** Authenticates through the helper file `helperName` in a temporary folder with the stand-in. */
function authenticateWith(helperName: string, username: string, password: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(`${dir}/helper`, standInHelper, { mode: 0o755 });

    return yield* Authenticator.use((authenticator) =>
      authenticator.authenticate(username, password),
    ).pipe(Effect.provide(Authenticator.layerAt(`${dir}/${helperName}`)));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));
}

it.effect("unlocks only when the helper accepts the user and password sent on stdin", () =>
  Effect.gen(function* () {
    expect(yield* authenticateWith("helper", "alice", "correct horse")).toBe(true);
    expect(yield* authenticateWith("helper", "alice", "wrong")).toBe(false);
    expect(yield* authenticateWith("helper", "bob", "correct horse")).toBe(false);
  }),
);

it.effect("refuses to unlock without failing when the helper is missing", () =>
  Effect.gen(function* () {
    expect(yield* authenticateWith("missing", "alice", "correct horse")).toBe(false);
  }),
);
