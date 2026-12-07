import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { WaylandSessions } from "./sessions.ts";

function listSessions(directory: string) {
  return Effect.gen(function* () {
    const sessions = yield* WaylandSessions;
    return yield* sessions.list;
  }).pipe(
    Effect.provide(WaylandSessions.layerAt(directory).pipe(Layer.provide(NodeServices.layer))),
  );
}

it.effect(
  "reads installed sessions by name, skipping hidden, undisplayed, uninstalled and broken ones",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const entry = (lines: ReadonlyArray<string>) =>
        ["[Desktop Entry]", "Type=Application", ...lines, ""].join("\n");

      yield* fs.writeFileString(
        `${dir}/niri.desktop`,
        entry(["Name=Niri", "Exec=niri-session", "DesktopNames=niri"]),
      );
      yield* fs.writeFileString(
        `${dir}/sway.desktop`,
        entry([
          "Name=Sway",
          'Exec=sway --config "/etc/sway/my  config" --rate=100%% --open=%f %U',
          "TryExec=sh",
        ]),
      );
      yield* fs.writeFileString(
        `${dir}/uninstalled.desktop`,
        entry(["Name=Uninstalled", "Exec=x", "TryExec=hydatos-no-such-program"]),
      );
      yield* fs.writeFileString(
        `${dir}/not-executable.desktop`,
        entry(["Name=Not executable", "Exec=x", `TryExec=${dir}/notes.txt`]),
      );
      yield* fs.writeFileString(
        `${dir}/hidden.desktop`,
        entry(["Name=Hidden", "Exec=x", "Hidden=true"]),
      );
      yield* fs.writeFileString(
        `${dir}/undisplayed.desktop`,
        entry(["Name=Undisplayed", "Exec=x", "NoDisplay=true"]),
      );
      yield* fs.writeFileString(`${dir}/broken.desktop`, "not a desktop entry");
      yield* fs.writeFileString(`${dir}/notes.txt`, entry(["Name=Notes", "Exec=x"]));

      expect(yield* listSessions(dir)).toEqual([
        { id: "niri", name: "Niri", command: ["niri-session"], desktopNames: ["niri"] },
        {
          id: "sway",
          name: "Sway",
          command: ["sway", "--config", "/etc/sway/my  config", "--rate=100%", "--open="],
          desktopNames: [],
        },
      ]);
      expect(yield* listSessions(`${dir}/missing`)).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
