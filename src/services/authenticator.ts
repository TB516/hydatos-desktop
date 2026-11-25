import { Context, Effect, Layer } from "effect";

/** Verifies a local user's password for unlocking the session via PAM. */
export class Authenticator extends Context.Service<
  Authenticator,
  {
    /** Returns true when `password` authenticates `username` via PAM. */
    readonly authenticate: (username: string, password: string) => Effect.Effect<boolean>;
  }
>()("hydatos-shell/Authenticator") {
  // Placeholder until PAM authentication is wired up.
  static readonly layer = Layer.succeed(
    Authenticator,
    Authenticator.of({
      authenticate: (username) =>
        Effect.logWarning("PAM authentication backend is not wired up yet", {
          username,
        }).pipe(Effect.as(false)),
    }),
  );
}
