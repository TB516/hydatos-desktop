import { RegistryProvider } from "@effect/atom-react";
import * as Gtk from "@gtkx/gi/gtk";
import { render, screen, userEvent, waitFor } from "@gtkx/testing";
import { Effect, Layer, Stream } from "effect";
import { expect, test, vi } from "vitest";
import { Network, WifiPasswordRejected } from "../../services/network/network.ts";
import type { NetworkCallFailed, WifiCredentialsRequired } from "../../services/network/network.ts";
import { wifiPasswordPrompt } from "../../state/network.ts";
import { shellRuntime } from "../../state/runtime.ts";
import { WifiPasswordDialog } from "./wifi-password-dialog.tsx";

type JoinResult = Effect.Effect<
  void,
  NetworkCallFailed | WifiCredentialsRequired | WifiPasswordRejected
>;

// NetworkManager can't run privately in the local tier, and joining a real network would change
// the machine's Wi-Fi, so the service is a stand-in that records the passwords it's sent.
async function renderDialog(join: (ssid: string, password: string) => JoinResult) {
  const connectWifiWithPassword = vi.fn(join);
  const networkLayer = Layer.succeed(
    Network,
    Network.of({
      changes: Stream.empty,
      setWifiEnabled: () => Effect.void,
      connectWifi: () => Effect.void,
      connectWifiWithPassword,
      disconnectWifi: Effect.void,
      requestScan: Effect.void,
      setWiredEnabled: () => Effect.void,
      setVpnActive: () => Effect.void,
    }),
  );

  await render(
    <RegistryProvider
      initialValues={[
        [shellRuntime.layer, networkLayer],
        [wifiPasswordPrompt, { ssid: "Neighbour", connecting: false, error: null }],
      ]}
    >
      <WifiPasswordDialog />
    </RegistryProvider>,
  );

  return connectWifiWithPassword;
}

function button(name: string) {
  return screen.getByRole(Gtk.AccessibleRole.BUTTON, { name });
}

async function expectClosed() {
  await waitFor(() => expect(screen.queryByText("Connect to Wi-Fi")).toBeNull());
}

test("asks for the network's password and closes once connected", async () => {
  const join = await renderDialog(() => Effect.void);

  expect(await screen.findByText("Connect to Wi-Fi")).toBeVisible();
  expect(screen.getByText("Enter password for Neighbour")).toBeVisible();
  const password = screen.getByPlaceholderText("Password");
  expect(password).toHaveFocus();
  // There's nothing to send until a password is typed.
  expect(button("Connect")).toBeDisabled();

  await userEvent.type(password, "hunter22");
  await userEvent.keyboard("{Enter}");

  expect(join).toHaveBeenCalledExactlyOnceWith("Neighbour", "hunter22");
  await expectClosed();
});

test("shows why a password didn't work, for another try", async () => {
  const join = await renderDialog((ssid, password) =>
    password === "right-one" ? Effect.void : Effect.fail(new WifiPasswordRejected({ ssid })),
  );

  await userEvent.type(await screen.findByPlaceholderText("Password"), "wrong-one");
  await userEvent.click(button("Connect"));

  expect(await screen.findByText("That password didn't work. Try again.")).toBeVisible();
  expect(screen.getByPlaceholderText("Password")).toHaveFocus();

  await userEvent.clear(screen.getByPlaceholderText("Password"));
  await userEvent.type(screen.getByPlaceholderText("Password"), "right-one");
  await userEvent.click(button("Connect"));

  expect(join).toHaveBeenLastCalledWith("Neighbour", "right-one");
  await expectClosed();
});

test("Cancel stops connecting and closes the dialog", async () => {
  let interrupted = false;
  await renderDialog(() =>
    Effect.never.pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          interrupted = true;
        }),
      ),
    ),
  );

  await userEvent.type(await screen.findByPlaceholderText("Password"), "hunter22");
  await userEvent.click(button("Connect"));
  expect(
    await screen.findByRole(Gtk.AccessibleRole.BUTTON, { name: "Connecting…" }),
  ).toBeDisabled();

  await userEvent.click(button("Cancel"));

  await expectClosed();
  await waitFor(() => expect(interrupted).toBe(true));
});

test("Escape closes the dialog without connecting", async () => {
  const join = await renderDialog(() => Effect.void);

  await screen.findByText("Connect to Wi-Fi");
  await userEvent.keyboard("{Escape}");

  await expectClosed();
  expect(join).not.toHaveBeenCalled();
});
