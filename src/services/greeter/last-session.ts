import * as GLib from "@gtkx/gi/glib";
import { Context, Effect, FileSystem, Layer, Path, Schema } from "effect";

/** The sessions last started, so the greeter can pick them again. */
export type LastSessions = {
  /** The session anyone last started, by ID, for users who haven't started one yet. */
  readonly lastSession: string | null;
  /** Each user's last session, by username. */
  readonly byUser: ReadonlyMap<string, string>;
};

const LastSessionsFile = Schema.Struct({
  lastSession: Schema.NullOr(Schema.String),
  users: Schema.Array(Schema.Struct({ username: Schema.String, session: Schema.String })),
});

const LastSessionsJson = Schema.fromJsonString(LastSessionsFile, { space: 2 });

const NONE: LastSessions = { lastSession: null, byUser: new Map() };

/** The greeter's state, `$XDG_STATE_HOME/hydatos-shell/greeter.json` unless XDG says otherwise. */
export const lastSessionsPath = GLib.buildFilenamev([
  GLib.getUserStateDir(),
  "hydatos-shell",
  "greeter.json",
]);

/**
 * Remembers the session each user last started. A missing or broken file reads as nothing
 * remembered, and a file that can't be written (like a read-only state folder) is logged, so it
 * never stops anyone logging in.
 */
export class LastSessionStore extends Context.Service<
  LastSessionStore,
  {
    /** The sessions remembered so far. */
    readonly load: Effect.Effect<LastSessions>;
    /** Remembers that `username` just started the session with ID `session`. */
    readonly remember: (username: string, session: string) => Effect.Effect<void>;
  }
>()("hydatos-desktop/services/greeter/last-session/LastSessionStore") {
  /** Keeps the sessions in the file at `path`, which tests point at a temporary folder. */
  static layerAt(path: string) {
    return Layer.effect(
      LastSessionStore,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const paths = yield* Path.Path;

        const load = Effect.gen(function* () {
          if (!(yield* fs.exists(path))) {
            return NONE;
          }

          const file = yield* fs
            .readFileString(path)
            .pipe(Effect.flatMap(Schema.decodeEffect(LastSessionsJson)));

          return {
            lastSession: file.lastSession,
            byUser: new Map(file.users.map((user) => [user.username, user.session])),
          };
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("The last sessions are unreadable, starting over", cause).pipe(
              Effect.as(NONE),
            ),
          ),
          Effect.annotateLogs({ path }),
        );

        // Writes a temporary file and renames it over the old one, so a crash mid-write never
        // leaves a half-written file behind.
        const remember = Effect.fn("LastSessionStore.remember")(
          function* (username: string, session: string) {
            const { byUser } = yield* load;
            const users = new Map(byUser).set(username, session);
            const json = yield* Schema.encodeEffect(LastSessionsJson)({
              lastSession: session,
              users: Array.from(users, ([name, id]) => ({ username: name, session: id })),
            });
            const temporary = `${path}.tmp`;

            yield* fs.makeDirectory(paths.dirname(path), { recursive: true });
            yield* fs.writeFileString(temporary, `${json}\n`);
            yield* fs.rename(temporary, path);
          },
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not save the last session", cause).pipe(
              Effect.annotateLogs({ path }),
            ),
          ),
        );

        return LastSessionStore.of({ load, remember });
      }),
    );
  }

  static readonly layer = LastSessionStore.layerAt(lastSessionsPath);
}
