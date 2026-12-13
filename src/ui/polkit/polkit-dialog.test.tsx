import { RegistryProvider } from "@effect/atom-react";
import * as Gtk from "@gtkx/gi/gtk";
import { render, screen, userEvent, waitFor } from "@gtkx/testing";
import { Effect, Layer, Queue, Stream } from "effect";
import { expect, test, vi } from "vitest";
import { Polkit } from "../../services/polkit/polkit.ts";
import type { PolkitPrompt } from "../../services/polkit/queue.ts";
import { shellRuntime } from "../../state/runtime.ts";
import { userDisplayName } from "../components/user-avatar.tsx";
import { PolkitDialog } from "./polkit-dialog.tsx";

const samplePrompt: PolkitPrompt = {
  cookie: "cookie-1",
  message: "Authentication is required to run a privileged command",
  identities: [{ uid: 1000, name: "thomas" }],
  error: null,
  authenticating: false,
};

// Temporary stand-in because polkitd's suid authentication helper requires real PAM/root
// credentials unavailable inside headless sway workers.
async function renderPolkit(options: {
  initialPrompt: PolkitPrompt | null;
  submit?: Polkit["Service"]["submit"];
  cancel?: Polkit["Service"]["cancel"];
}) {
  let pushPrompt: ((prompt: PolkitPrompt | null) => void) | undefined;

  const promptStream = Stream.callback<PolkitPrompt | null>((queue) =>
    Effect.sync(() => {
      Queue.offerUnsafe(queue, options.initialPrompt);
      pushPrompt = (prompt) => {
        Queue.offerUnsafe(queue, prompt);
      };
    }),
  );

  const polkitLayer = Layer.succeed(
    Polkit,
    Polkit.of({
      runAgent: Effect.void,
      prompt: promptStream,
      submit: options.submit ?? (() => Effect.void),
      cancel: options.cancel ?? (() => Effect.void),
    }),
  );

  await render(
    <RegistryProvider initialValues={[[shellRuntime.layer, polkitLayer]]}>
      <PolkitDialog />
    </RegistryProvider>,
  );

  return {
    push: (prompt: PolkitPrompt | null) => pushPrompt?.(prompt),
  };
}

test("displays the polkit prompt, submits the password, and shows retry errors", async () => {
  const submit = vi.fn(() => Effect.void);
  const { push } = await renderPolkit({ initialPrompt: samplePrompt, submit });

  expect(await screen.findByText("Authentication Required")).toBeVisible();
  expect(screen.getByText(samplePrompt.message)).toBeVisible();
  expect(screen.getByText(userDisplayName("thomas"))).toBeVisible();

  const passwordInput = screen.getByPlaceholderText("Password");
  await userEvent.type(passwordInput, "secret123");
  await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Authenticate" }));

  expect(submit).toHaveBeenCalledExactlyOnceWith("cookie-1", 1000, "secret123");

  // Checking disables the password box; failing re-enables it and puts focus back in it.
  push({ ...samplePrompt, authenticating: true });
  await waitFor(() => expect(passwordInput).toBeDisabled());

  push({
    ...samplePrompt,
    authenticating: false,
    error: "Sorry, that didn't work. Please try again.",
  });
  expect(await screen.findByText("Sorry, that didn't work. Please try again.")).toBeVisible();
  expect(passwordInput).toHaveFocus();
});

test("cancels the active prompt when Cancel is clicked", async () => {
  const cancel = vi.fn(() => Effect.void);
  await renderPolkit({ initialPrompt: samplePrompt, cancel });

  await screen.findByText("Authentication Required");
  await userEvent.click(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Cancel" }));

  expect(cancel).toHaveBeenCalledExactlyOnceWith("cookie-1");
});

test("a queued prompt replaces the current one in place, and the dialog closes after the last", async () => {
  const { push } = await renderPolkit({ initialPrompt: samplePrompt });

  await screen.findByText(samplePrompt.message);
  await userEvent.type(screen.getByPlaceholderText("Password"), "half-typed");

  push({ ...samplePrompt, cookie: "cookie-2", message: "Authentication is required to mount" });
  expect(await screen.findByText("Authentication is required to mount")).toBeVisible();
  expect(screen.queryByText(samplePrompt.message)).toBeNull();
  expect(screen.getByPlaceholderText("Password")).toHaveFocus();
  // The new prompt starts with an empty password, so there's nothing to submit yet.
  expect(screen.getByRole(Gtk.AccessibleRole.BUTTON, { name: "Authenticate" })).toBeDisabled();

  push(null);
  await waitFor(() => expect(screen.queryByText("Authentication Required")).toBeNull());
});
