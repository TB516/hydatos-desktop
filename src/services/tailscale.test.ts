import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Queue, Stream } from "effect";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fakeTailscaled,
  fullTailnet,
  homeTailnet,
  mullvadDallas,
  nas,
  phone,
  workProfile,
} from "../../tests/fixtures/tailscale.ts";
import type { FakeTailnet } from "../../tests/fixtures/tailscale.ts";
import { Tailscale } from "./tailscale.ts";
import type { TailscaleState } from "./tailscale.ts";

/**
 * Starts the stand-in tailscaled with `tailnet` and follows the service's state, returning the
 * stand-in, the service, and a way to wait for a state that passes `check`.
 */
const followTailscale = Effect.fn("followTailscale")(function* (tailnet: FakeTailnet) {
  const daemon = yield* fakeTailscaled(tailnet);
  const tailscale = Context.get(
    // Run as a regular user even in root CI containers so operator checks stay deterministic.
    yield* Layer.build(Tailscale.layerAt(daemon.socketPath, { isRoot: false })),
    Tailscale,
  );
  const states = yield* Queue.unbounded<TailscaleState>();

  yield* tailscale.changes.pipe(
    Stream.runForEach((state) => Queue.offer(states, state)),
    Effect.forkScoped,
  );

  const waitFor = (check: (state: TailscaleState) => boolean) =>
    Queue.take(states).pipe(
      Effect.repeat({ until: check }),
      Effect.timeout("5 seconds"),
      Effect.orDie,
    );

  return { daemon, tailscale, waitFor };
});

it.live("reads status, prefs and profiles from the LocalAPI", () =>
  Effect.gen(function* () {
    const { waitFor } = yield* followTailscale(fullTailnet());

    const state = yield* waitFor((state) => state.available);

    expect(state).toMatchObject({
      backendState: "Running",
      running: true,
      self: { name: "framework", ipv4: "100.64.0.1", os: "linux" },
      tailnetName: "Home Tailnet",
      exitNodeId: null,
      allowLanAccess: false,
      currentProfileId: "a1b2",
      operatorRequired: false,
    });
    expect(state.profiles).toEqual([
      { id: "a1b2", name: "Home Tailnet", account: "alex@example.com" },
      { id: "c3d4", name: "Work", account: "alex@work.example" },
    ]);
    expect(state.peers.find((peer) => peer.id === nas.ID)).toEqual({
      id: nas.ID,
      name: "nas",
      ipv4: "100.64.0.2",
      // tailscaled leaves `OS` out for some nodes.
      os: "",
      online: true,
      exitNodeOption: true,
      location: null,
    });
    expect(state.peers.find((peer) => peer.id === phone.ID)?.os).toBe("android");
    expect(state.peers.find((peer) => peer.id === mullvadDallas.ID)?.location).toEqual({
      country: "USA",
      countryCode: "US",
      city: "Dallas",
      priority: 90,
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("follows changes announced on the IPN bus", () =>
  Effect.gen(function* () {
    const { daemon, waitFor } = yield* followTailscale(homeTailnet());
    yield* waitFor((state) => state.available);

    daemon.tailnet.peers = daemon.tailnet.peers.map((peer) => ({ ...peer, Online: true }));
    yield* daemon.notify;

    const state = yield* waitFor((state) => state.peers.every((peer) => peer.online));
    expect(state.peers.map((peer) => peer.name)).toEqual(["desktop", "pixel-9"]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("brings Tailscale down and up with WantRunning", () =>
  Effect.gen(function* () {
    const { daemon, tailscale, waitFor } = yield* followTailscale(homeTailnet());
    yield* waitFor((state) => state.available);

    yield* tailscale.setRunning(false);
    yield* waitFor((state) => !state.running && state.backendState === "Stopped");
    yield* tailscale.setRunning(true);
    yield* waitFor((state) => state.running && state.backendState === "Running");

    expect(daemon.requests).toEqual([
      { method: "PATCH", path: "/prefs", body: { WantRunning: false, WantRunningSet: true } },
      { method: "PATCH", path: "/prefs", body: { WantRunning: true, WantRunningSet: true } },
    ]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("picks and clears an exit node, and allows LAN access through it", () =>
  Effect.gen(function* () {
    const { daemon, tailscale, waitFor } = yield* followTailscale(fullTailnet());
    yield* waitFor((state) => state.available);

    yield* tailscale.setExitNode(nas.ID);
    yield* waitFor((state) => state.exitNodeId === nas.ID);
    yield* tailscale.setAllowLanAccess(true);
    yield* waitFor((state) => state.allowLanAccess);
    yield* tailscale.setExitNode(null);
    yield* waitFor((state) => state.exitNodeId === null);

    expect(daemon.requests.map((request) => "body" in request && request.body)).toEqual([
      { ExitNodeID: nas.ID, ExitNodeIDSet: true, ExitNodeIP: "", ExitNodeIPSet: true },
      { ExitNodeAllowLANAccess: true, ExitNodeAllowLANAccessSet: true },
      { ExitNodeID: "", ExitNodeIDSet: true, ExitNodeIP: "", ExitNodeIPSet: true },
    ]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("switches to another profile", () =>
  Effect.gen(function* () {
    const { daemon, tailscale, waitFor } = yield* followTailscale(fullTailnet());
    yield* waitFor((state) => state.available);

    yield* tailscale.switchProfile(workProfile.ID);

    const state = yield* waitFor((state) => state.currentProfileId === workProfile.ID);
    expect(state.tailnetName).toBe("Work");
    expect(daemon.requests).toEqual([{ method: "POST", path: `/profiles/${workProfile.ID}` }]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("asks for the operator after tailscaled refuses a change, or names someone else", () =>
  Effect.gen(function* () {
    const { daemon, tailscale, waitFor } = yield* followTailscale(homeTailnet());
    yield* waitFor((state) => state.available);

    daemon.control.denyChanges = true;
    const error = yield* tailscale.setRunning(false).pipe(Effect.flip);

    expect(error._tag).toBe("TailscaleAccessDenied");
    yield* waitFor((state) => state.operatorRequired && state.running);

    daemon.control.denyChanges = false;
    yield* tailscale.setRunning(true);
    yield* waitFor((state) => !state.operatorRequired);

    daemon.tailnet.operatorUser = "";
    yield* daemon.notify;
    yield* waitFor((state) => state.operatorRequired);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("reports unavailable without tailscaled, and reconnects when it starts again", () =>
  Effect.gen(function* () {
    const { daemon, waitFor } = yield* followTailscale(homeTailnet());
    yield* waitFor((state) => state.available);

    yield* daemon.stop;
    yield* waitFor((state) => !state.available);

    daemon.tailnet.backendState = "Stopped";
    yield* daemon.start;
    const state = yield* waitFor((state) => state.available);
    expect(state.backendState).toBe("Stopped");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("starts without a socket, reporting unavailable", () =>
  Effect.gen(function* () {
    const layer = Tailscale.layerAt(join(tmpdir(), `no-tailscaled-${process.pid}.sock`));
    const tailscale = Context.get(yield* Layer.build(layer), Tailscale);

    const state = yield* tailscale.changes.pipe(Stream.runHead);
    expect(state).toMatchObject({ _tag: "Some", value: { available: false } });
  }).pipe(Effect.scoped),
);
