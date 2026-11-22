import { RegistryProvider } from "@effect/atom-react";
import * as Gtk from "@gtkx/gi/gtk";
import { render, screen, userEvent } from "@gtkx/testing";
import { Effect, Layer } from "effect";
import { expect, test, vi } from "vitest";
import { CommandFailed, CommandRunner } from "../../../services/command-runner.ts";
import { commands } from "../../../state/commands.ts";
import { shellRuntime } from "../../../state/runtime.ts";
import { CommandMenu } from "./command-menu.tsx";

// Temporary stand-in until the system test tier provides a real systemd user manager.
async function renderWithRunner(run: CommandRunner["Service"]["run"]) {
  await render(
    <RegistryProvider
      initialValues={[
        [shellRuntime.layer, Layer.succeed(CommandRunner, CommandRunner.of({ run }))],
      ]}
    >
      <CommandMenu />
    </RegistryProvider>,
  );
}

function openMenu() {
  return userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Commands" }));
}

test("lists every command and runs the one clicked", async () => {
  const run = vi.fn(() => Effect.void);
  await renderWithRunner(run);

  await openMenu();

  for (const command of commands.values()) {
    expect(
      await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: command.label }),
    ).toBeVisible();
  }

  await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Files" }));

  expect(run).toHaveBeenCalledExactlyOnceWith(commands.get("files")?.argv);
});

test("shows why a command failed", async () => {
  await renderWithRunner(() => Effect.fail(new CommandFailed({ message: "exit code 1" })));

  await openMenu();
  await userEvent.click(await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Terminal" }));
  await openMenu();

  expect(await screen.findByText("Terminal failed: exit code 1")).toBeVisible();
});
