import * as Gio from "@gtkx/gi/gio";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { watchStates } from "../../tests/fixtures/streams.ts";
import { DarkStyle } from "./dark-style.ts";

// The `ui` project keeps GSettings in memory, so this never changes the session's own style.
it.live("turns the dark style on and off, and follows another app changing it", () =>
  Effect.gen(function* () {
    const darkStyle = yield* DarkStyle;
    const interfaceSettings = Gio.Settings.new("org.gnome.desktop.interface");
    interfaceSettings.setString("color-scheme", "default");
    const nextState = yield* watchStates(darkStyle.changes);

    const before = yield* nextState(() => true);

    yield* darkStyle.setEnabled(true);
    const turnedOn = yield* nextState((state) => state.enabled);
    const written = interfaceSettings.getString("color-scheme");

    interfaceSettings.setString("color-scheme", "prefer-light");
    const changedElsewhere = yield* nextState((state) => !state.enabled);

    expect(before).toEqual({ available: true, enabled: false });
    expect(turnedOn).toEqual({ available: true, enabled: true });
    expect(written).toBe("prefer-dark");
    expect(changedElsewhere).toEqual({ available: true, enabled: false });
  }).pipe(Effect.provide(DarkStyle.layer)),
);
