// A stand-in tailscaled on a private Unix socket, since the real one runs as root and changing it
// would change the machine's networking. It serves the LocalAPI endpoints the shell uses, with the
// real JSON field names, applies `MaskedPrefs` patches and profile switches to a made-up tailnet,
// and streams a message on the IPN bus after each change.

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { Effect, Exit, FileSystem, PubSub, Schema, Scope, Stream } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { createServer } from "node:http";
import { userInfo } from "node:os";

/** A node as `ipnstate.PeerStatus` describes it, with only the fields the shell reads. */
export type FakeNode = {
  readonly ID: string;
  readonly HostName: string;
  readonly DNSName: string;
  readonly TailscaleIPs: ReadonlyArray<string>;
  readonly OS?: string;
  readonly Online: boolean;
  readonly ExitNodeOption?: boolean;
  readonly Location?: {
    readonly Country: string;
    readonly CountryCode: string;
    readonly City: string;
    readonly Priority: number;
  };
};

export type FakeProfile = {
  readonly ID: string;
  readonly Name: string;
  readonly DisplayName: string;
  readonly LoginName: string;
};

/** Everything the stand-in reports, which its handlers change as the shell asks. */
export type FakeTailnet = {
  backendState: string;
  self: FakeNode;
  peers: ReadonlyArray<FakeNode>;
  wantRunning: boolean;
  exitNodeId: string;
  allowLanAccess: boolean;
  /** The user tailscaled lets make changes, besides root. */
  operatorUser: string;
  profiles: ReadonlyArray<FakeProfile>;
  currentProfileId: string;
};

const node = (name: string, ip: string, extra: Partial<FakeNode> = {}): FakeNode => ({
  ID: `n${name.replaceAll("-", "")}CNTRL`,
  HostName: name,
  DNSName: `${name}.tail1234.ts.net.`,
  TailscaleIPs: [ip, `fd7a:115c:a1e0::${ip.split(".").at(-1) ?? "1"}`],
  Online: true,
  ...extra,
});

const mullvad = (code: string, city: string, country: string, priority: number, online = true) =>
  ({
    ID: `nmullvad${code}${city.slice(0, 3).toLowerCase()}CNTRL`,
    HostName: `${code}-${city.slice(0, 3).toLowerCase()}-wg-001.mullvad.ts.net`,
    DNSName: `${code}-${city.slice(0, 3).toLowerCase()}-wg-001.mullvad.ts.net.`,
    TailscaleIPs: [`100.120.${priority}.${code.charCodeAt(0)}`],
    Online: online,
    ExitNodeOption: true,
    Location: { Country: country, CountryCode: code.toUpperCase(), City: city, Priority: priority },
  }) satisfies FakeNode;

export const nas = node("nas", "100.64.0.2", { ExitNodeOption: true });
export const phone = node("pixel-9", "100.64.0.3", { OS: "android" });
export const desktop = node("desktop", "100.64.0.4", { Online: false });
export const iphone = node("iphone", "100.64.0.6", { OS: "iOS" });
export const raspberryPi = node("raspberrypi", "100.64.0.5", {
  ExitNodeOption: true,
  Online: false,
});
export const mullvadNewYork = mullvad("us", "New York", "USA", 80);
export const mullvadDallas = mullvad("us", "Dallas", "USA", 90);
export const mullvadStockholm = mullvad("se", "Stockholm", "Sweden", 70);
export const mullvadTokyo = mullvad("jp", "Tokyo", "Japan", 60, false);

export const homeProfile: FakeProfile = {
  ID: "a1b2",
  Name: "alex@example.com",
  DisplayName: "Home Tailnet",
  LoginName: "alex@example.com",
};

export const workProfile: FakeProfile = {
  ID: "c3d4",
  Name: "alex@work.example",
  DisplayName: "Work",
  LoginName: "alex@work.example",
};

/** A logged-in laptop on a home tailnet with a few devices and no exit nodes. */
export const homeTailnet = (): FakeTailnet => ({
  backendState: "Running",
  self: node("framework", "100.64.0.1", { OS: "linux" }),
  peers: [phone, desktop],
  wantRunning: true,
  exitNodeId: "",
  allowLanAccess: false,
  operatorUser: userInfo().username,
  profiles: [homeProfile],
  currentProfileId: homeProfile.ID,
});

/** The home tailnet with its own exit nodes, Mullvad's, and a second account. */
export const fullTailnet = (): FakeTailnet => ({
  ...homeTailnet(),
  peers: [
    nas,
    phone,
    desktop,
    raspberryPi,
    mullvadNewYork,
    mullvadDallas,
    mullvadStockholm,
    mullvadTokyo,
  ],
  profiles: [homeProfile, workProfile],
});

const MaskedPrefsPatch = Schema.Struct({
  WantRunning: Schema.optional(Schema.Boolean),
  WantRunningSet: Schema.optional(Schema.Boolean),
  ExitNodeID: Schema.optional(Schema.String),
  ExitNodeIDSet: Schema.optional(Schema.Boolean),
  ExitNodeAllowLANAccess: Schema.optional(Schema.Boolean),
  ExitNodeAllowLANAccessSet: Schema.optional(Schema.Boolean),
});
const decodePatch = Schema.decodeUnknownEffect(MaskedPrefsPatch);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

/** A change the shell asked for, in order. */
export type FakeRequest =
  | { readonly method: "PATCH"; readonly path: "/prefs"; readonly body: unknown }
  | { readonly method: "POST"; readonly path: string };

/**
 * Starts the stand-in tailscaled for the scope, in a temporary folder under `/tmp` (socket paths
 * stop at 108 bytes). Returns the socket's path, the tailnet to change from the test, every change
 * the shell asked for, and controls to announce a change, refuse changes like a user who isn't
 * the operator, and stop or start the daemon.
 */
export const fakeTailscaled = Effect.fn("fakeTailscaled")(function* (tailnet: FakeTailnet) {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped({ directory: "/tmp", prefix: "hydatos-ts-" });
  const socketPath = `${dir}/tailscaled.sock`;
  const requests: Array<FakeRequest> = [];
  let totalRequests = 0;
  const bus = yield* PubSub.unbounded<string>();
  const control = { denyChanges: false };
  let version = 0;

  const notify = Effect.gen(function* () {
    version += 1;
    const message = yield* encodeJson({ Version: "fake", Seq: version }).pipe(Effect.orDie);
    return yield* PubSub.publish(bus, message);
  });

  const status = () => ({
    BackendState: tailnet.backendState,
    TailscaleIPs: tailnet.self.TailscaleIPs,
    Self: tailnet.self,
    Peer: Object.fromEntries(tailnet.peers.map((peer) => [`nodekey:${peer.ID}`, peer])),
  });

  const prefs = () => ({
    ControlURL: "https://controlplane.tailscale.com",
    WantRunning: tailnet.wantRunning,
    ExitNodeID: tailnet.exitNodeId,
    ExitNodeIP: "",
    ExitNodeAllowLANAccess: tailnet.allowLanAccess,
    OperatorUser: tailnet.operatorUser,
  });

  const profile = (entry: FakeProfile) => ({
    ID: entry.ID,
    Name: entry.Name,
    Key: `profile-${entry.ID}`,
    NetworkProfile: { DisplayName: entry.DisplayName },
    UserProfile: { LoginName: entry.LoginName, DisplayName: "Alex" },
  });

  const denied = HttpServerResponse.text("access denied", { status: 403 });

  const app = Effect.gen(function* () {
    totalRequests += 1;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const { pathname } = new URL(request.url, "http://local-tailscaled.sock");
    const path = pathname.replace(/^\/localapi\/v0/u, "");

    // Like tailscaled, which keeps browsers out by the Host header.
    if (request.headers["host"] !== "local-tailscaled.sock") {
      return HttpServerResponse.text("invalid localapi request", { status: 403 });
    }

    if (request.method === "GET") {
      switch (path) {
        case "/status":
          return HttpServerResponse.jsonUnsafe(status());
        case "/prefs":
          return HttpServerResponse.jsonUnsafe(prefs());
        case "/profiles/":
          return HttpServerResponse.jsonUnsafe(tailnet.profiles.map(profile));
        case "/profiles/current": {
          const current = tailnet.profiles.find((entry) => entry.ID === tailnet.currentProfileId);
          return HttpServerResponse.jsonUnsafe(
            current === undefined ? { ID: "", Name: "" } : profile(current),
          );
        }
        case "/watch-ipn-bus": {
          const initial = yield* encodeJson({ Version: "fake", State: 6, Prefs: prefs() }).pipe(
            Effect.orDie,
          );
          const events = Stream.unwrap(
            Effect.gen(function* () {
              // Subscribe before yielding the initial snapshot so no notify is missed in between.
              const subscription = yield* PubSub.subscribe(bus);
              return Stream.concat(Stream.make(initial), Stream.fromSubscription(subscription));
            }),
          );
          return HttpServerResponse.stream(
            events.pipe(
              Stream.map((line) => `${line}\n`),
              Stream.encodeText,
            ),
            { contentType: "application/json" },
          );
        }
      }
    }

    if (request.method === "PATCH" && path === "/prefs") {
      const body = yield* request.json;
      requests.push({ method: "PATCH", path: "/prefs", body });

      if (control.denyChanges) {
        return denied;
      }

      const patch = yield* decodePatch(body);

      if (patch.WantRunningSet === true && patch.WantRunning !== undefined) {
        tailnet.wantRunning = patch.WantRunning;
        tailnet.backendState = patch.WantRunning ? "Running" : "Stopped";
      }

      if (patch.ExitNodeIDSet === true) {
        tailnet.exitNodeId = patch.ExitNodeID ?? "";
      }

      if (patch.ExitNodeAllowLANAccessSet === true) {
        tailnet.allowLanAccess = patch.ExitNodeAllowLANAccess ?? false;
      }

      yield* notify;
      return HttpServerResponse.jsonUnsafe(prefs());
    }

    if (request.method === "POST" && path.startsWith("/profiles/")) {
      requests.push({ method: "POST", path });

      if (control.denyChanges) {
        return denied;
      }

      tailnet.currentProfileId = decodeURIComponent(path.slice("/profiles/".length));
      yield* notify;
      return HttpServerResponse.empty({ status: 204 });
    }

    return HttpServerResponse.text("not found", { status: 404 });
  });

  // The running daemon's own scope, so a test can stop it and start it again, like a restart.
  let running: Scope.Closeable | null = null;

  const start = Effect.gen(function* () {
    const scope = yield* Scope.make();
    const server = yield* NodeHttpServer.make(() => createServer(), {
      path: socketPath,
      disablePreemptiveShutdown: true,
      gracefulShutdownTimeout: 0,
    }).pipe(Scope.provide(scope));

    yield* server.serve(app).pipe(Scope.provide(scope));
    running = scope;
  });

  const stop = Effect.gen(function* () {
    if (running === null) {
      return;
    }

    yield* Scope.close(running, Exit.void);
    running = null;
    yield* fs.remove(socketPath, { force: true });
  });

  yield* start;
  yield* Effect.addFinalizer(() => stop.pipe(Effect.ignore));

  return {
    socketPath,
    tailnet,
    requests,
    requestCount: () => totalRequests,
    control,
    /** Sends a message on the IPN bus, as tailscaled does after something changes. */
    notify: notify.pipe(Effect.asVoid),
    stop,
    start,
  };
});
