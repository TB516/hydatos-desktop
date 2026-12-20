import { Cause, Context, Effect, Layer, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

// Where the OS installs the helper next to the shell. Development points
// HYDATOS_SHELL_PAM_HELPER at the copy in .cache/pam instead, through mise.toml.
const INSTALLED_HELPER = "/usr/lib/hydatos-shell/hydatos-shell-pam";

/** Verifies a local user's password for unlocking the session via PAM. */
export class Authenticator extends Context.Service<
  Authenticator,
  {
    /**
     * Returns true when `password` authenticates `username` via PAM. A wrong password and a
     * broken PAM setup both return false; only the latter logs a warning.
     */
    readonly authenticate: (username: string, password: string) => Effect.Effect<boolean>;
  }
>()("hydatos-desktop/services/authenticator") {
  /**
   * Checks passwords by running the PAM helper at `helperPath` with the password on stdin.
   * A missing or broken helper only fails each check, never the layer.
   */
  static layerAt(helperPath: string) {
    return Layer.effect(
      Authenticator,
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

        const authenticate = Effect.fn("Authenticator.authenticate")(
          function* (username: string, password: string) {
            const handle = yield* spawner.spawn(
              ChildProcess.make(helperPath, [username], {
                stdin: Stream.make(new TextEncoder().encode(password)),
                stdout: "ignore",
              }),
            );
            const [reason, exitCode] = yield* Effect.all(
              [handle.stderr.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode],
              { concurrency: "unbounded" },
            );

            if (exitCode === 0) {
              return true;
            }

            // The helper exits 1 for a wrong password and 2 when PAM itself couldn't check it.
            if (exitCode === 1) {
              yield* Effect.logDebug("Unlock password was refused", reason.trim());
              return false;
            }

            yield* Effect.logWarning("PAM couldn't check the unlock password", reason.trim());
            return false;
          },
          Effect.scoped,
          Effect.catchTag("PlatformError", (error) =>
            Effect.logError("PAM helper failed to run", Cause.fail(error)).pipe(Effect.as(false)),
          ),
          Effect.annotateLogs({ helperPath }),
        );

        return Authenticator.of({ authenticate });
      }),
    );
  }

  static readonly layer = Authenticator.layerAt(
    process.env.HYDATOS_SHELL_PAM_HELPER ?? INSTALLED_HELPER,
  );
}
