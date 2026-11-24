import { Context, Effect, Layer } from "effect";

/** Verifies a local user's password for unlocking the session (backed by AstalAuth PAM). */
export class Authenticator extends Context.Service<
  Authenticator,
  {
    /** Returns true when `password` authenticates `username` via PAM. */
    readonly authenticate: (username: string, password: string) => Effect.Effect<boolean>;
  }
>()("hydatos-shell/Authenticator") {
  // Placeholder until AstalAuth is added to the Hydatos image in milestone 2.
  static readonly layer = Layer.succeed(
    Authenticator,
    Authenticator.of({
      authenticate: (username) =>
        Effect.logWarning("PAM authentication backend (AstalAuth) is not installed yet", {
          username,
        }).pipe(Effect.as(false)),
    }),
  );
}
