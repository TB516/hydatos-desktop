import { Cause, Effect, Layer, Stream } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { Greetd } from "../services/greeter/greetd.ts";
import type { GreetdResponse } from "../services/greeter/greetd.ts";
import { LastSessionStore } from "../services/greeter/last-session.ts";
import { WaylandSessions } from "../services/greeter/sessions.ts";
import type { WaylandSession } from "../services/greeter/sessions.ts";
import { UserAccounts } from "../services/greeter/users.ts";
import type { GreeterUser } from "../services/greeter/users.ts";
import { Logind } from "../services/logind.ts";
import { Monitors } from "../services/monitors.ts";
import { Settings } from "../services/settings/settings.ts";
import { TimeZone } from "../services/timezone.ts";
import { zonedTime } from "./clock.ts";
import { nodePlatformLayer } from "./runtime.ts";

export type { GreeterUser, WaylandSession };

/** What the greeter asks for: hidden text like a password, or visible text like a code. */
export type AuthPrompt = {
  readonly kind: "secret" | "visible";
  /** PAM's prompt, like "Password:". */
  readonly message: string;
};

/**
 * Where the greeter is: the user picker, typing a username, logging a user in (with greetd's
 * prompt, or null while waiting on greetd), or done once the session is starting.
 */
export type GreeterStep =
  | { readonly step: "loading" }
  | { readonly step: "picker" }
  | { readonly step: "username" }
  | { readonly step: "auth"; readonly username: string; readonly prompt: AuthPrompt | null }
  | { readonly step: "started" };

/** The greeter's power actions. Restart and Power Off ask first. */
export type GreeterPowerAction = "suspend" | "restart" | "power-off";

const WRONG_PASSWORD = "Sorry, that didn't work. Please try again.";
const UNREACHABLE = "Can't reach the login service. Please try again.";

/**
 * The login screen's services only: greetd, the users and sessions to pick from and the session
 * each user last started, the OS's settings for the wallpaper, the clock, logind for power, and the monitors. None of the
 * session's own daemons (notifications, tray, media, idle, polkit, the lock screen) run here.
 */
const greeterLayer = Layer.mergeAll(
  Greetd.layer,
  UserAccounts.layer,
  WaylandSessions.layer,
  LastSessionStore.layer,
  Settings.layer,
  TimeZone.layer,
  Logind.layer,
  Monitors.layer,
).pipe(Layer.provideMerge(nodePlatformLayer));

/** The one runtime the greeter's atoms run on. Lasts until the greeter exits. */
export const greeterRuntime = Atom.runtime(greeterLayer).pipe(Atom.keepAlive);

/** The current time, like the lock screen's. */
export const greeterTime = greeterRuntime.atom(zonedTime);

/** The settings, which the greeter only reads for the OS's wallpaper. */
export const greeterSettings = greeterRuntime
  .atom(Stream.unwrap(Settings.useSync((settings) => settings.changes)))
  .pipe(Atom.keepAlive);

/** The monitors attached, each of which gets a greeter surface. */
export const greeterMonitors = greeterRuntime.atom(
  Stream.unwrap(Monitors.useSync((service) => service.changes)),
);

/** Everyone who can log in, found once at startup. */
export const greeterUsers = greeterRuntime
  .atom(
    Effect.gen(function* () {
      const accounts = yield* UserAccounts;
      return yield* accounts.list;
    }),
  )
  .pipe(Atom.keepAlive);

/** The desktop sessions installed, found once at startup. */
export const greeterSessions = greeterRuntime
  .atom(
    Effect.gen(function* () {
      const sessions = yield* WaylandSessions;
      return yield* sessions.list;
    }),
  )
  .pipe(Atom.keepAlive);

/** The sessions last started, read once at startup. */
export const lastSessions = greeterRuntime
  .atom(
    Effect.gen(function* () {
      const store = yield* LastSessionStore;
      return yield* store.load;
    }),
  )
  .pipe(Atom.keepAlive);

/** The ID of the session picked in the session picker, or null when none has been picked. */
export const selectedSessionId = Atom.make<string | null>(null);

/** Where the greeter is. */
export const greeterStep = Atom.make<GreeterStep>({ step: "loading" });

/**
 * The session a login starts, or null when none is installed: the one picked in the session
 * picker, else the one the user logging in last started, else the one anyone last started, else
 * the first. Remembered sessions that are no longer installed are skipped.
 */
export const chosenSession = Atom.make((get): WaylandSession | null => {
  const sessions = AsyncResult.getOrElse(get(greeterSessions), () => []);
  const last = AsyncResult.getOrElse(get(lastSessions), () => null);
  const step = get(greeterStep);
  const preferred = [
    get(selectedSessionId),
    step.step === "auth" ? last?.byUser.get(step.username) : undefined,
    last?.lastSession,
  ];

  for (const id of preferred) {
    const session = sessions.find((candidate) => candidate.id === id);

    if (session !== undefined) {
      return session;
    }
  }

  return sessions[0] ?? null;
});

/** The inline error, like a wrong password, or null. */
export const greeterError = Atom.make<string | null>(null);

/** PAM's last `info` message, like a fingerprint reader's hint, or null. */
export const greeterNotice = Atom.make<string | null>(null);

/** True while waiting on greetd. */
export const greeterPending = Atom.make(false);

// Bumped on every new login step or cancel, so an interrupted run's finalizer never clears a
// newer run's `greeterPending`.
const greeterPendingRun = Atom.make(0).pipe(Atom.keepAlive);

// True once greetd has accepted `start_session`, so Escape or Switch user can't cancel while the
// last session is being saved right before exit.
const greeterFinishing = Atom.make(false).pipe(Atom.keepAlive);

/** The text typed so far, shared by whichever monitor shows the prompt. */
export const greeterResponse = Atom.make("");

/** The power action waiting in the confirmation dialog, or null. */
export const greeterPowerConfirmation = Atom.make<Exclude<GreeterPowerAction, "suspend"> | null>(
  null,
);

/**
 * Where the greeter goes when no login is in progress: the picker whenever there are users, even
 * just one, so "Not listed?" stays in reach, else typing a name.
 */
function idleStep(get: Atom.FnContext): GreeterStep {
  const users = AsyncResult.getOrElse(get(greeterUsers), () => []);

  return users.length > 0 ? { step: "picker" } : { step: "username" };
}

function clearPrompt(get: Atom.FnContext) {
  get.set(greeterResponse, "");
  get.set(greeterNotice, null);
}

/** The environment a session starts with, as GDM sets it from the session's entry. */
function sessionEnvironment(session: WaylandSession): ReadonlyArray<string> {
  const environment = ["XDG_SESSION_TYPE=wayland", `XDG_SESSION_DESKTOP=${session.id}`];

  if (session.desktopNames.length > 0) {
    environment.push(`XDG_CURRENT_DESKTOP=${session.desktopNames.join(":")}`);
  }

  return environment;
}

/**
 * Follows greetd's answers for `username`'s login until it needs the user again: shows a prompt,
 * answers `info` and `error` messages on its own, starts the picked session once logged in, and
 * starts over after a wrong password. `fromCreate` says `reply` answers `create_session`, after
 * which an error gives up rather than starting over again.
 */
const followLogin = Effect.fnUntraced(function* (
  username: string,
  first: GreetdResponse,
  fromCreate: boolean,
  get: Atom.FnContext,
) {
  const greetd = yield* Greetd;
  let reply = first;
  let afterCreate = fromCreate;
  // The error PAM last showed, which goes stale once PAM moves on to another message.
  let pamError: string | null = null;

  while (true) {
    if (reply.type === "auth_message") {
      const { auth_message_type: kind, auth_message: message } = reply;

      if (kind === "secret" || kind === "visible") {
        get.set(greeterStep, { step: "auth", username, prompt: { kind, message } });
        return;
      }

      // Messages that only show, like "Place your finger on the reader", are answered with
      // nothing, which moves PAM on to its next step.
      if (kind === "info" && pamError !== null && get(greeterError) === pamError) {
        get.set(greeterError, null);
      }

      if (kind === "info") {
        get.set(greeterNotice, message);
      } else {
        get.set(greeterError, message);
        get.set(greeterNotice, null);
        pamError = message;
      }

      reply = yield* greetd.request({ type: "post_auth_message_response", response: null });
      afterCreate = false;
      continue;
    }

    if (reply.type === "error") {
      yield* greetd.request({ type: "cancel_session" }).pipe(Effect.ignore);
      get.set(greeterError, reply.error_type === "auth_error" ? WRONG_PASSWORD : reply.description);
      get.set(greeterNotice, null);

      if (afterCreate) {
        get.set(greeterStep, idleStep(get));
        return;
      }

      // A fresh login for the same user, so the next try gets PAM's first prompt again.
      reply = yield* greetd.request({ type: "create_session", username });
      afterCreate = true;
      continue;
    }

    // Logged in: start the picked session, which greetd runs once the greeter exits.
    const session = get(chosenSession);

    if (session === null) {
      yield* greetd.request({ type: "cancel_session" }).pipe(Effect.ignore);
      get.set(greeterError, "No desktop sessions are installed.");
      get.set(greeterStep, idleStep(get));
      return;
    }

    const started = yield* greetd.request({
      type: "start_session",
      cmd: session.command,
      env: sessionEnvironment(session),
    });

    if (started.type === "success") {
      get.set(greeterFinishing, true);
      yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const store = yield* LastSessionStore;
          yield* store.remember(username, session.id);
          get.set(greeterStep, { step: "started" });
        }),
      );
      return;
    }

    yield* greetd.request({ type: "cancel_session" }).pipe(Effect.ignore);
    get.set(greeterError, started.type === "error" ? started.description : UNREACHABLE);
    get.set(greeterStep, idleStep(get));
    return;
  }
});

/** Runs one step of a login, which `whileIdle` marked busy, ending up idle if greetd fails. */
function withGreetd<E, R>(
  get: Atom.FnContext,
  effect: Effect.Effect<void, E, R>,
): Effect.Effect<void, never, R> {
  const runId = get(greeterPendingRun);

  return effect.pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        yield* Effect.logError("Login failed", Cause.fail(error));
        get.set(greeterError, UNREACHABLE);
        get.set(greeterStep, idleStep(get));
      }),
    ),
    // Only clear `greeterPending` if no cancel or newer login took over while this one was
    // winding down on interrupt.
    Effect.ensuring(
      Effect.sync(() => {
        if (get(greeterPendingRun) === runId) {
          get.set(greeterPending, false);
        }
      }),
    ),
  );
}

/**
 * Runs a login step, `run`, only while the greeter isn't waiting on greetd and `canRun` agrees,
 * marking it busy first. Writing to a fn atom interrupts its run in progress, so a second Enter
 * before the screen catches up would otherwise abandon greetd's answer mid-request.
 */
function whileIdle<Arg, E>(
  run: Atom.AtomResultFn<Arg, void, E>,
  canRun: (get: <A>(atom: Atom.Atom<A>) => A, arg: Arg) => boolean,
) {
  return Atom.writable(
    (get) => get(run),
    (ctx, arg: Arg) => {
      const get = <A>(atom: Atom.Atom<A>) => ctx.get(atom);

      if (get(greeterPending) || get(greeterFinishing) || !canRun(get, arg)) {
        return;
      }

      ctx.set(greeterPendingRun, get(greeterPendingRun) + 1);
      ctx.set(greeterPending, true);
      ctx.set(run, arg);
    },
  ).pipe(Atom.keepAlive);
}

const beginLoginRun = greeterRuntime
  .fn(
    Effect.fn("beginLogin")(function* (username: string, get: Atom.FnContext) {
      clearPrompt(get);
      get.set(greeterError, null);
      get.set(greeterStep, { step: "auth", username, prompt: null });

      yield* withGreetd(
        get,
        Effect.gen(function* () {
          const greetd = yield* Greetd;
          const reply = yield* greetd.request({ type: "create_session", username });
          yield* followLogin(username, reply, true, get);
        }),
      );
    }),
  )
  .pipe(Atom.keepAlive);

/**
 * Starts logging `username` in, showing their prompt once greetd asks for it. Does nothing while
 * waiting on greetd. Kept alive, since the picker that starts it goes away straight after.
 */
export const beginLogin = whileIdle(beginLoginRun, (_get, username) => username.trim() !== "");

const submitGreeterResponseRun = greeterRuntime
  .fn(
    Effect.fn("submitGreeterResponse")(function* (_: void, get: Atom.FnContext) {
      yield* withGreetd(
        get,
        Effect.gen(function* () {
          const step = get(greeterStep);

          if (step.step !== "auth") {
            return;
          }

          // Read here rather than passed in, so the fn atom never holds on to the password.
          const response = get(greeterResponse);
          get.set(greeterResponse, "");
          get.set(greeterError, null);

          const greetd = yield* Greetd;
          const reply = yield* greetd.request({ type: "post_auth_message_response", response });
          yield* followLogin(step.username, reply, false, get);
        }),
      );
    }),
  )
  .pipe(Atom.keepAlive);

/** Answers greetd's prompt with the text typed in `greeterResponse`. Does nothing while waiting on greetd. */
export const submitGreeterResponse = whileIdle(submitGreeterResponseRun, (get) => {
  const step = get(greeterStep);
  return step.step === "auth" && step.prompt !== null;
});

/**
 * Drops the login in progress and goes back to the user picker, or to typing a username when
 * there's no picker. Works while waiting on greetd too, like on a slow PAM prompt: interrupting
 * that request closes greetd's connection, which drops the login.
 */
export const cancelLogin = greeterRuntime
  .fn(
    Effect.fn("cancelLogin")(function* (_: void, get: Atom.FnContext) {
      if (get(greeterFinishing)) {
        return;
      }

      get.set(greeterPendingRun, get(greeterPendingRun) + 1);
      get.set(beginLoginRun, Atom.Interrupt);
      get.set(submitGreeterResponseRun, Atom.Interrupt);
      get.set(greeterPending, false);
      clearPrompt(get);
      get.set(greeterError, null);
      get.set(greeterStep, idleStep(get));

      const greetd = yield* Greetd;
      yield* greetd.request({ type: "cancel_session" }).pipe(Effect.ignore);
    }),
  )
  .pipe(Atom.keepAlive);

/**
 * Picks where the greeter starts, once the users are found: straight to the password for the
 * only user, the picker for several, or typing a username for none. Mounted by the greeter.
 */
export const greeterStartup = greeterRuntime.atom((get) =>
  Effect.gen(function* () {
    const users = yield* get.result(greeterUsers);
    const [only] = users;

    if (users.length === 1 && only !== undefined) {
      // Mounted first, so the login runs even before the prompt that uses it is on screen.
      get.mount(beginLogin);
      get.set(beginLogin, only.username);
      return;
    }

    get.set(greeterStep, users.length > 1 ? { step: "picker" } : { step: "username" });
  }),
);

/** Suspends, restarts or powers off through logind. Failures go to the journal. */
export const runGreeterPowerAction = greeterRuntime
  .fn(
    Effect.fn("runGreeterPowerAction")(function* (action: GreeterPowerAction) {
      const logind = yield* Logind;
      const call = {
        suspend: logind.suspend,
        restart: logind.reboot,
        "power-off": logind.powerOff,
      } satisfies Record<GreeterPowerAction, Logind["Service"]["suspend"]>;

      yield* call[action].pipe(
        Effect.ignore({ log: "Error", message: "Power action failed" }),
        Effect.annotateLogs({ action }),
      );
    }),
  )
  .pipe(Atom.keepAlive);
