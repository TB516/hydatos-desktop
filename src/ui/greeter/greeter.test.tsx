import { RegistryProvider } from "@effect/atom-react";
import { NodeServices } from "@effect/platform-node";
import * as Gtk from "@gtkx/gi/gtk";
import { act, render, screen, userEvent, waitFor } from "@gtkx/testing";
import { Effect, Exit, FileSystem, Layer, Scope, Stream } from "effect";
import type { Duration } from "effect";
import { useState } from "react";
import { assert, expect, onTestFinished, test, vi } from "vitest";
import { fakeGreetd } from "../../../tests/fixtures/greetd.ts";
import { defaultSettingsLayer } from "../../../tests/fixtures/settings.ts";
import { addMonitor } from "../../../tests/fixtures/sway.ts";
import { Greetd } from "../../services/greeter/greetd.ts";
import { LastSessionStore } from "../../services/greeter/last-session.ts";
import { WaylandSessions } from "../../services/greeter/sessions.ts";
import { UserAccounts } from "../../services/greeter/users.ts";
import { Logind } from "../../services/logind.ts";
import { Monitors } from "../../services/monitors.ts";
import { TimeZone } from "../../services/timezone.ts";
import { greeterRuntime } from "../../state/greeter.ts";
import { GreeterWindows } from "./greeter.tsx";

const wrongPassword = "Sorry, that didn't work. Please try again.";

const users = {
  ada: "ada:x:1000:1000:Ada Lovelace:/home/ada:/bin/bash",
  bob: "bob:x:1001:1001:Bob:/home/bob:/bin/bash",
};

const sessions = {
  niri: ["Name=Niri", "Exec=niri-session", "DesktopNames=niri"],
  sway: ["Name=Sway", "Exec=sway"],
};

/** Waits for the session picker's gear to name `name` as the chosen session in its tooltip. */
async function expectChosenSession(name: string) {
  await waitFor(() =>
    expect(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Session" }).getTooltipText()).toBe(
      `Session: ${name}`,
    ),
  );
}

// greetd is a stand-in speaking its real protocol, since the real one runs as root and starts
// sessions. The users come from a passwd file and the sessions from a folder of desktop entries,
// through the real services, and the last sessions from a file in the same temporary folder. Logind is a stand-in, so nothing ever suspends or powers off.
async function renderGreeter(options: {
  users: ReadonlyArray<keyof typeof users>;
  sessions: ReadonlyArray<keyof typeof sessions>;
  /** The last sessions file's contents, or none. */
  lastSessions?: string;
  /** How long greetd takes to answer, like a slow PAM module. */
  answerDelay?: Duration.Input;
  /** Answers a wrong password like `systemd-homed`, asking again in the same login. */
  retryInSession?: boolean;
  areAnimationsEnabled?: boolean;
}) {
  const scope = Scope.makeUnsafe();
  onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));

  const { greetd, dir } = await Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();

      yield* fs.writeFileString(
        `${dir}/passwd`,
        options.users.map((user) => `${users[user]}\n`).join(""),
      );
      yield* fs.makeDirectory(`${dir}/sessions`);

      if (options.lastSessions !== undefined) {
        yield* fs.writeFileString(`${dir}/greeter.json`, options.lastSessions);
      }

      for (const session of options.sessions) {
        yield* fs.writeFileString(
          `${dir}/sessions/${session}.desktop`,
          ["[Desktop Entry]", ...sessions[session], ""].join("\n"),
        );
      }

      const greetd = yield* fakeGreetd({
        passwords: new Map([
          ["ada", "ada-pw"],
          ["bob", "bob-pw"],
          ["carol", "carol-pw"],
        ]),
        answerDelay: options.answerDelay,
        retryInSession: options.retryInSession,
      });

      return { greetd, dir };
    }).pipe(Scope.provide(scope), Effect.provide(NodeServices.layer)),
  );

  const logind = {
    suspend: vi.fn(() => Effect.void),
    reboot: vi.fn(() => Effect.void),
    powerOff: vi.fn(() => Effect.void),
  };
  const logindLayer = Layer.succeed(
    Logind,
    Logind.of({
      session: Effect.succeed(null),
      lockEvents: Stream.empty,
      lockedHint: Effect.succeed(false),
      setLockedHint: () => Effect.void,
      sleepInhibited: Stream.make(false),
      setBrightness: () => Effect.void,
      suspend: Effect.suspend(logind.suspend),
      reboot: Effect.suspend(logind.reboot),
      powerOff: Effect.suspend(logind.powerOff),
      logout: Effect.void,
    }),
  );

  // Mounts the greeter once render()'s harness window has settled, so its exclusive overlay layer
  // window never steals activation from the harness window and races settleWindow (like bar.test).
  let showGreeter = () => {};
  const sessionStarted = vi.fn();

  function GreeterOnCue() {
    const [isShown, setIsShown] = useState(false);
    showGreeter = () => setIsShown(true);
    return isShown ? <GreeterWindows onSessionStarted={sessionStarted} /> : null;
  }

  await render(
    <RegistryProvider
      initialValues={[
        [
          greeterRuntime.layer,
          Layer.mergeAll(
            Greetd.layerAt(greetd.path),
            UserAccounts.layerAt({ bus: Effect.succeed(null), passwdPath: `${dir}/passwd` }),
            // Sessions start as they are, with or without systemd-cat on this machine.
            WaylandSessions.layerAt(`${dir}/sessions`, null),
            LastSessionStore.layerAt(`${dir}/greeter.json`),
            defaultSettingsLayer,
            TimeZone.layer,
            Monitors.layer,
            logindLayer,
          ).pipe(Layer.provideMerge(NodeServices.layer)),
        ],
      ]}
    >
      <GreeterOnCue />
    </RegistryProvider>,
    { areAnimationsEnabled: options.areAnimationsEnabled ?? false },
  );
  await act(() => showGreeter());

  const readLastSessions = () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* LastSessionStore;
        return yield* store.load;
      }).pipe(
        Effect.provide(
          LastSessionStore.layerAt(`${dir}/greeter.json`).pipe(Layer.provide(NodeServices.layer)),
        ),
      ),
    );

  return { greetd, logind, readLastSessions, sessionStarted };
}

test("goes straight to the only user's password, and starts their session once it's right", async () => {
  const { greetd, sessionStarted } = await renderGreeter({ users: ["ada"], sessions: ["niri"] });

  const entry = await screen.findByPlaceholderText("Password");
  expect(screen.getByText("Ada Lovelace")).toBeVisible();
  expect(screen.queryByText("Not listed?")).toBeNull();
  await waitFor(() => expect(entry).toBeEnabled());
  expect(entry).toHaveFocus();

  expect(sessionStarted).not.toHaveBeenCalled();
  await userEvent.type(entry, "ada-pw{Enter}");

  await waitFor(() =>
    expect(greetd.requests.at(-1)).toEqual({
      type: "start_session",
      cmd: ["niri-session"],
      env: ["XDG_SESSION_TYPE=wayland", "XDG_SESSION_DESKTOP=niri", "XDG_CURRENT_DESKTOP=niri"],
    }),
  );
  expect(greetd.requests[0]).toEqual({ type: "create_session", username: "ada" });
  // With animations off, the greeter exits without waiting on its fade-out.
  await waitFor(() => expect(sessionStarted).toHaveBeenCalledOnce());
});

test("hands over to the session once its fade-out finishes when animations are on", async () => {
  const { greetd, sessionStarted } = await renderGreeter({
    users: ["ada"],
    sessions: ["niri"],
    areAnimationsEnabled: true,
  });

  const entry = await screen.findByPlaceholderText("Password");
  await waitFor(() => expect(entry).toBeEnabled());
  await userEvent.type(entry, "ada-pw{Enter}");

  await waitFor(() => expect(greetd.requests.at(-1)?.type).toBe("start_session"));
  // Still fading out.
  expect(sessionStarted).not.toHaveBeenCalled();
  await waitFor(() => expect(sessionStarted).toHaveBeenCalledOnce());
});

test("goes back from the only user's password to a picker with them and Not listed?", async () => {
  const { greetd } = await renderGreeter({ users: ["ada"], sessions: ["niri"] });

  await waitFor(() => expect(screen.getByPlaceholderText("Password")).toBeEnabled());
  await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Switch user" }));
  await userEvent.click(
    await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Not listed?" }),
  );

  await screen.findByPlaceholderText("Username");
  await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Switch user" }));
  expect(await screen.findByText("Not listed?")).toBeVisible();

  await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Ada Lovelace" }));
  const entry = await screen.findByPlaceholderText("Password");
  await waitFor(() => expect(entry).toBeEnabled());
  await userEvent.keyboard(entry, "{Escape}");
  expect(
    await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Ada Lovelace" }),
  ).toBeVisible();
  await waitFor(() => expect(greetd.requests.at(-1)).toEqual({ type: "cancel_session" }));
  expect(screen.queryByPlaceholderText("Username")).toBeNull();
});

test("shows an error after a wrong password and lets the user try again", async () => {
  const { greetd } = await renderGreeter({ users: ["ada"], sessions: ["niri"] });

  const entry = await screen.findByPlaceholderText("Password");
  await waitFor(() => expect(entry).toBeEnabled());
  await userEvent.type(entry, "wrong{Enter}");

  expect(await screen.findByText(wrongPassword)).toBeVisible();
  // A fresh login for the same user, ready for the next try.
  await waitFor(() => expect(screen.getByPlaceholderText("Password")).toBeEnabled());
  expect(screen.getByPlaceholderText("Password")).toHaveValue("");
  expect(greetd.requests.filter((request) => request.type === "create_session")).toHaveLength(2);

  await userEvent.type(screen.getByPlaceholderText("Password"), "ada-pw{Enter}");

  await waitFor(() => expect(greetd.requests.at(-1)?.type).toBe("start_session"));
});

test("wraps a long PAM error to the prompt's width when homed asks again", async () => {
  await renderGreeter({ users: ["ada"], sessions: ["niri"], retryInSession: true });

  const entry = await screen.findByPlaceholderText("Password");
  await waitFor(() => expect(entry).toBeEnabled());
  const width = entry.getWidth();
  await userEvent.type(entry, "wrong{Enter}");

  const retry = await screen.findByPlaceholderText("Sorry, try again");
  await waitFor(() => expect(retry).toBeEnabled());
  const error = screen.getByText(
    "Password incorrect or not sufficient for authentication of user ada.",
  );
  // Once the error is laid out, the prompt is as wide as before.
  await waitFor(() => expect(error.getWidth()).toBeGreaterThan(0));
  expect(retry.getWidth()).toBe(width);
});

test("picks between several users, goes back with Escape or Switch user, and takes an unlisted name", async () => {
  const { greetd } = await renderGreeter({ users: ["ada", "bob"], sessions: ["niri"] });

  await userEvent.click(await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Bob" }));
  const entry = await screen.findByPlaceholderText("Password");
  expect(screen.getByText("Bob")).toBeVisible();
  await waitFor(() => expect(entry).toBeEnabled());

  await userEvent.keyboard(entry, "{Escape}");
  expect(await screen.findByText("Not listed?")).toBeVisible();
  await waitFor(() => expect(greetd.requests.at(-1)).toEqual({ type: "cancel_session" }));

  await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Ada Lovelace" }));
  await waitFor(() => expect(screen.getByPlaceholderText("Password")).toBeEnabled());
  await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Switch user" }));
  await userEvent.click(
    await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Not listed?" }),
  );

  await userEvent.type(await screen.findByPlaceholderText("Username"), "carol{Enter}");
  const carolEntry = await screen.findByPlaceholderText("Password");
  expect(screen.getByText("carol")).toBeVisible();
  await waitFor(() => expect(carolEntry).toBeEnabled());
  await userEvent.type(carolEntry, "carol-pw{Enter}");

  await waitFor(() => expect(greetd.requests.at(-1)?.type).toBe("start_session"));
});

test("hides the session picker with one session", async () => {
  await renderGreeter({ users: ["ada"], sessions: ["niri"] });

  await screen.findByPlaceholderText("Password");

  expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "Session" })).toBeNull();
});

test("starts the session picked from several", async () => {
  const { greetd } = await renderGreeter({ users: ["ada"], sessions: ["sway", "niri"] });

  const picker = await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Session" });
  await expectChosenSession("Niri");

  await userEvent.click(picker);
  await userEvent.click(await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Sway" }));
  await expectChosenSession("Sway");

  const entry = screen.getByPlaceholderText("Password");
  await waitFor(() => expect(entry).toBeEnabled());
  await userEvent.type(entry, "ada-pw{Enter}");

  await waitFor(() =>
    expect(greetd.requests.at(-1)).toMatchObject({ type: "start_session", cmd: ["sway"] }),
  );
});

test("picks each user's last session, else the last anyone started, and remembers the new one", async () => {
  const { greetd, readLastSessions, sessionStarted } = await renderGreeter({
    users: ["ada", "bob"],
    sessions: ["niri", "sway"],
    // Bob's last session is no longer installed.
    lastSessions: JSON.stringify({
      lastSession: "sway",
      users: [
        { username: "ada", session: "niri" },
        { username: "bob", session: "gnome" },
      ],
    }),
  });

  await expectChosenSession("Sway");

  await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Ada Lovelace" }));
  await expectChosenSession("Niri");

  await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Switch user" }));
  await userEvent.click(await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Bob" }));
  await expectChosenSession("Sway");

  const entry = await screen.findByPlaceholderText("Password");
  await waitFor(() => expect(entry).toBeEnabled());
  await userEvent.type(entry, "bob-pw{Enter}");

  await waitFor(() =>
    expect(greetd.requests.at(-1)).toMatchObject({ type: "start_session", cmd: ["sway"] }),
  );
  // The greeter saves the last session after greetd starts it, and reports it started once saved.
  await waitFor(() => expect(sessionStarted).toHaveBeenCalledOnce());
  expect(await readLastSessions()).toEqual({
    lastSession: "sway",
    byUser: new Map([
      ["ada", "niri"],
      ["bob", "sway"],
    ]),
  });
});

test("cancels a slow login, and ignores a second Enter while greetd is answering", async () => {
  const { greetd } = await renderGreeter({
    users: ["ada", "bob"],
    sessions: ["niri"],
    answerDelay: "150 millis",
  });

  // Switch user works while greetd hasn't asked for Bob's password yet.
  await userEvent.click(await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Bob" }));
  await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Switch user" }));
  expect(await screen.findByText("Not listed?")).toBeVisible();

  await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Ada Lovelace" }));
  const entry = await screen.findByPlaceholderText("Password");
  await waitFor(() => expect(entry).toBeEnabled());
  await userEvent.type(entry, "ada-pw");
  assert(entry instanceof Gtk.PasswordEntry);
  // Both before the screen catches up, as with a quick double Enter.
  await act(() => {
    entry.emit("activate");
    entry.emit("activate");
  });

  await waitFor(() => expect(greetd.requests.at(-1)?.type).toBe("start_session"));
  expect(greetd.requests.map((request) => request.type)).toEqual([
    "create_session",
    "cancel_session",
    "create_session",
    "post_auth_message_response",
    "start_session",
  ]);
});

test("suspends straight away, and asks before restarting", async () => {
  const { logind } = await renderGreeter({ users: ["ada"], sessions: ["niri"] });
  const power = await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Power" });

  await userEvent.click(power);
  await userEvent.click(await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Suspend" }));
  await waitFor(() => expect(logind.suspend).toHaveBeenCalledOnce());

  await userEvent.click(power);
  await userEvent.click(await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Restart…" }));
  expect(await screen.findByText("Restart the computer?")).toBeVisible();

  await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByText("Restart the computer?")).toBeNull());
  expect(logind.reboot).not.toHaveBeenCalled();
});

test("shows the login on one monitor only, with the backdrop on the rest", async () => {
  await addMonitor();
  await renderGreeter({ users: ["ada", "bob"], sessions: ["niri"] });

  expect(await screen.findAllByText("Not listed?")).toHaveLength(1);
  expect(screen.getAllByRole(Gtk.AccessibleRole.BUTTON, { name: "Power" })).toHaveLength(1);
});
