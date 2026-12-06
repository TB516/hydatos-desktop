import { RegistryProvider } from "@effect/atom-react";
import * as Gtk from "@gtkx/gi/gtk";
import { render, screen, userEvent, waitFor } from "@gtkx/testing";
import { Effect, Layer, SubscriptionRef } from "effect";
import { expect, test } from "vitest";
import { Audio } from "../../../services/audio/audio.ts";
import type { AudioState } from "../../../services/audio/audio.ts";
import type { PrivacyUse } from "../../../services/audio/privacy.ts";
import { shellRuntime } from "../../../state/runtime.ts";
import { PrivacyIndicator } from "./privacy-indicator.tsx";

// Audio is a stand-in because neither test tier can run a camera or a compositor's screencast.
// Audio's own test covers finding a real app using the microphone in PipeWire.
test("lists each capturing app with what it uses, and hides once nothing is capturing", async () => {
  const audio = Effect.runSync(
    SubscriptionRef.make(
      audioWith([
        { kind: "microphone", appName: "Firefox" },
        { kind: "camera", appName: "Firefox" },
        { kind: "screen-share", appName: "OBS Studio" },
      ]),
    ),
  );
  const audioLayer = Layer.succeed(
    Audio,
    Audio.of({
      changes: SubscriptionRef.changes(audio),
      setVolume: () => Effect.succeed(null),
      capVolume: () => Effect.succeed(null),
      stepVolume: () => Effect.succeed(null),
      toggleMute: Effect.succeed(null),
      toggleMicMute: Effect.succeed(null),
      setMicVolume: () => Effect.succeed(null),
      setDefaultOutput: () => Effect.void,
      setDefaultInput: () => Effect.void,
    }),
  );

  await render(
    <RegistryProvider initialValues={[[shellRuntime.layer, audioLayer]]}>
      <PrivacyIndicator />
    </RegistryProvider>,
  );

  await userEvent.click(await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Privacy" }));

  expect(await screen.findByText("Firefox")).toBeVisible();
  expect(screen.getByText("Microphone, Camera")).toBeVisible();
  expect(screen.getByText("OBS Studio")).toBeVisible();
  expect(screen.getByText("Screen sharing")).toBeVisible();

  Effect.runSync(SubscriptionRef.set(audio, audioWith([])));

  await waitFor(() =>
    expect(screen.queryByRole(Gtk.AccessibleRole.BUTTON, { name: "Privacy" })).toBeNull(),
  );
});

function audioWith(privacy: ReadonlyArray<PrivacyUse>): AudioState {
  return { available: true, speaker: null, outputs: [], microphone: null, inputs: [], privacy };
}
