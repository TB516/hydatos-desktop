import { NodeServices } from "@effect/platform-node";
import { expect, it, vi } from "@effect/vitest";
import { Effect, FileSystem, Layer, Logger } from "effect";
import { Authenticator } from "./authenticator.ts";

// Real PAM needs a real account's password, which the test sandbox doesn't have, so a stand-in
// helper accepts only alice with "correct horse", passed on stdin exactly, without a newline,
// and exits like the real one: 1 for a wrong password, 2 when PAM is broken (here, for mallory).
// The trailing `.` keeps `$(...)` from dropping a stray trailing newline.
const standInHelper = `#!/bin/sh
if [ "$1" = mallory ]; then echo "login: Module is unknown" >&2; exit 2; fi
[ "$1" = alice ] && [ "$(cat; printf .)" = "correct horse." ] || exit 1
`;

/**
 * Authenticates through the helper file `helperName` in a temporary folder with the stand-in,
 * sending logs to `log`.
 */
function authenticateWith(
  helperName: string,
  username: string,
  password: string,
  log: (options: Logger.Options<unknown>) => void = () => {},
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(`${dir}/helper`, standInHelper, { mode: 0o755 });

    return yield* Authenticator.use((authenticator) =>
      authenticator.authenticate(username, password),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          Authenticator.layerAt(`${dir}/${helperName}`),
          Logger.layer([Logger.make(log)]),
        ),
      ),
    );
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

it.effect("warns with PAM's reason only when PAM is broken, not for a wrong password", () =>
  Effect.gen(function* () {
    const log = vi.fn();
    const warning = expect.objectContaining({
      logLevel: "Warn",
      message: ["PAM couldn't check the unlock password", "login: Module is unknown"],
    });

    expect(yield* authenticateWith("helper", "alice", "wrong", log)).toBe(false);
    expect(log).not.toHaveBeenCalledWith(expect.objectContaining({ logLevel: "Warn" }));

    expect(yield* authenticateWith("helper", "mallory", "correct horse", log)).toBe(false);
    expect(log).toHaveBeenCalledWith(warning);
  }),
);
