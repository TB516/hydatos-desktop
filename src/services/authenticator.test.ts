import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem } from "effect";
import { expect, test } from "vitest";
import { Authenticator } from "./authenticator.ts";

// Real PAM needs a real account's password, which the test sandbox doesn't have, so a stand-in
// helper accepts only alice with "correct horse", passed on stdin exactly, without a newline.
// The trailing `.` keeps `$(...)` from dropping a stray trailing newline.
const standInHelper = `#!/bin/sh
[ "$1" = alice ] && [ "$(cat; printf .)" = "correct horse." ]
`;

/** Authenticates through the helper file `helperName` in a temporary folder with the stand-in. */
function authenticateWith(helperName: string, username: string, password: string) {
  const program = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(`${dir}/helper`, standInHelper, { mode: 0o755 });

    return yield* Authenticator.use((authenticator) =>
      authenticator.authenticate(username, password),
    ).pipe(Effect.provide(Authenticator.layerAt(`${dir}/${helperName}`)));
  });

  return Effect.runPromise(program.pipe(Effect.scoped, Effect.provide(NodeServices.layer)));
}

test("unlocks only when the helper accepts the user and password sent on stdin", async () => {
  expect(await authenticateWith("helper", "alice", "correct horse")).toBe(true);
  expect(await authenticateWith("helper", "alice", "wrong")).toBe(false);
  expect(await authenticateWith("helper", "bob", "correct horse")).toBe(false);
});

test("refuses to unlock without failing when the helper is missing", async () => {
  expect(await authenticateWith("missing", "alice", "correct horse")).toBe(false);
});
