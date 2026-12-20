import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import { Context, Effect, Layer, Queue, Schedule, Schema, Stream, SubscriptionRef } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { userInfo } from "node:os";

/** Where `tailscaled` serves its LocalAPI on Linux. */
const DEFAULT_SOCKET_PATH = "/run/tailscale/tailscaled.sock";

// tailscaled answers 403 unless the Host header names its socket, to keep browsers out.
const LOCAL_API = "http://local-tailscaled.sock/localapi/v0";

// `ipn.NotifyWatchOpt` bits: the current state and prefs on connect, no private keys, and netmap
// updates rate-limited to every few seconds, since every message only makes the shell re-read.
const NOTIFY_INITIAL_STATE = 2;
const NOTIFY_INITIAL_PREFS = 4;
const NOTIFY_NO_PRIVATE_KEYS = 16;
const NOTIFY_RATE_LIMIT = 256;
const WATCH_MASK =
  NOTIFY_INITIAL_STATE | NOTIFY_INITIAL_PREFS | NOTIFY_NO_PRIVATE_KEYS | NOTIFY_RATE_LIMIT;

// Reconnects quickly after tailscaled restarts, backing off to every 10 seconds while it's gone.
// `Stream.retry` starts over once the bus delivers a message again.
const reconnectSchedule = Schedule.min([
  Schedule.exponential("500 millis"),
  Schedule.spaced("10 seconds"),
]);

/** Where an exit node is, for Mullvad's nodes, which tailscaled tags with a location. */
export type TailscaleLocation = {
  readonly country: string;
  readonly countryCode: string;
  readonly city: string;
  /** Higher is better, among a country's nodes. */
  readonly priority: number;
};

/** Another device on the tailnet, or an exit node shared into it, like Mullvad's. */
export type TailscalePeer = {
  /** The node's stable ID, which picks it as an exit node. */
  readonly id: string;
  /** Its MagicDNS name, like `laptop`, or its host name without one. */
  readonly name: string;
  /** Its Tailscale IPv4 address, or null without one. */
  readonly ipv4: string | null;
  /** Its operating system as tailscaled reports it, like `linux`, `iOS` or `android`, or `""`. */
  readonly os: string;
  readonly online: boolean;
  /** Whether it offers itself as an exit node. */
  readonly exitNodeOption: boolean;
  /** Where it is, for Mullvad's exit nodes, or null for the tailnet's own devices. */
  readonly location: TailscaleLocation | null;
};

/** One Tailscale account and tailnet this machine is logged in to. */
export type TailscaleProfile = {
  readonly id: string;
  /** The tailnet's display name, falling back to the account's login name. */
  readonly name: string;
  /** The account's login name, like an email address. */
  readonly account: string;
};

/**
 * `tailscaled`'s backend states: `NoState` and `NeedsLogin` before the machine is set up, then
 * `NeedsMachineAuth`, `Stopped`, `Starting` and `Running`.
 */
export type TailscaleBackendState = string;

/** Everything the shell shows about Tailscale, from `tailscaled`'s LocalAPI. */
export type TailscaleState = {
  /** False while `tailscaled` isn't running or its socket is missing. */
  readonly available: boolean;
  /** The daemon's backend state, or null while unavailable. */
  readonly backendState: TailscaleBackendState | null;
  /** Whether Tailscale is meant to be up (`WantRunning`), which the toggle turns on and off. */
  readonly running: boolean;
  /** This machine on the tailnet, or null while unavailable. */
  readonly self: {
    readonly name: string;
    readonly ipv4: string | null;
    /** Its operating system, like {@link TailscalePeer.os}. */
    readonly os: string;
  } | null;
  /** The current tailnet's display name, or null when it has none. */
  readonly tailnetName: string | null;
  /** The ID of the exit node in use, or null for none. */
  readonly exitNodeId: string | null;
  /** Whether the local network stays reachable while an exit node is in use. */
  readonly allowLanAccess: boolean;
  /** Every other node in the tailnet's network map, by name. */
  readonly peers: ReadonlyArray<TailscalePeer>;
  /** The accounts this machine is logged in to, in tailscaled's order. */
  readonly profiles: ReadonlyArray<TailscaleProfile>;
  readonly currentProfileId: string | null;
  /**
   * Whether changes need the user made Tailscale's operator first: tailscaled refused one with 403,
   * or names another user as its operator while the shell doesn't run as root.
   */
  readonly operatorRequired: boolean;
};

/** tailscaled refused a change, because only root and its operator user may make them. */
export class TailscaleAccessDenied extends Schema.TaggedError<
  TailscaleAccessDenied,
  { readonly brand: unique symbol }
>()("TailscaleAccessDenied", {
  message: Schema.String,
}) {}

/** tailscaled isn't running, or failed a request. */
export class TailscaleRequestFailed extends Schema.TaggedError<
  TailscaleRequestFailed,
  { readonly brand: unique symbol }
>()("TailscaleRequestFailed", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

/** Socket-level failure when tailscaled isn't running or isn't installed. */
class TailscaleUnreachable extends Schema.TaggedError<
  TailscaleUnreachable,
  { readonly brand: unique symbol }
>()("TailscaleUnreachable", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

/** The current user's name couldn't be looked up. */
class UserLookupFailed extends Schema.TaggedError<
  UserLookupFailed,
  { readonly brand: unique symbol }
>()("UserLookupFailed", {
  cause: Schema.Defect(),
}) {}

const unavailableState: TailscaleState = {
  available: false,
  backendState: null,
  running: false,
  self: null,
  tailnetName: null,
  exitNodeId: null,
  allowLanAccess: false,
  peers: [],
  profiles: [],
  currentProfileId: null,
  operatorRequired: false,
};

// Go leaves empty lists and maps as null.
const PeerStatus = Schema.Struct({
  ID: Schema.String,
  HostName: Schema.String,
  DNSName: Schema.String,
  TailscaleIPs: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  OS: Schema.optional(Schema.NullOr(Schema.String)),
  Online: Schema.Boolean,
  ExitNodeOption: Schema.optional(Schema.Boolean),
  Location: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        Country: Schema.String,
        CountryCode: Schema.String,
        City: Schema.String,
        Priority: Schema.optional(Schema.Finite),
      }),
    ),
  ),
});

const Status = Schema.Struct({
  BackendState: Schema.String,
  Self: Schema.optional(Schema.NullOr(PeerStatus)),
  Peer: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, PeerStatus))),
});

const Prefs = Schema.Struct({
  WantRunning: Schema.Boolean,
  ExitNodeID: Schema.optional(Schema.String),
  ExitNodeAllowLANAccess: Schema.optional(Schema.Boolean),
  OperatorUser: Schema.optional(Schema.String),
});

const LoginProfile = Schema.Struct({
  ID: Schema.String,
  Name: Schema.String,
  NetworkProfile: Schema.optional(Schema.Struct({ DisplayName: Schema.optional(Schema.String) })),
  UserProfile: Schema.optional(Schema.Struct({ LoginName: Schema.optional(Schema.String) })),
});

const LoginProfiles = Schema.NullOr(Schema.Array(LoginProfile));

/** `ipn.MaskedPrefs`: the prefs to change, each with its `…Set` flag. */
const MaskedPrefs = Schema.Struct({
  WantRunning: Schema.optionalKey(Schema.Boolean),
  WantRunningSet: Schema.optionalKey(Schema.Boolean),
  ExitNodeID: Schema.optionalKey(Schema.String),
  ExitNodeIDSet: Schema.optionalKey(Schema.Boolean),
  ExitNodeIP: Schema.optionalKey(Schema.String),
  ExitNodeIPSet: Schema.optionalKey(Schema.Boolean),
  ExitNodeAllowLANAccess: Schema.optionalKey(Schema.Boolean),
  ExitNodeAllowLANAccessSet: Schema.optionalKey(Schema.Boolean),
});

type MaskedPrefs = typeof MaskedPrefs.Type;

type TailscaleLayerOptions = {
  readonly user?: string | null;
  readonly isRoot?: boolean;
};

const makeTailscale = Effect.fnUntraced(function* (options?: TailscaleLayerOptions) {
  const client = (yield* HttpClient.HttpClient).pipe(
    HttpClient.mapRequest(HttpClientRequest.prependUrl(LOCAL_API)),
  );
  // Set by the last change: true after tailscaled refused it, false after it went through
  // or once `OperatorUser` actually changes to grant access.
  const denied = yield* SubscriptionRef.make(false);
  let lastOperator: string | null = null;
  const isRoot = options?.isRoot ?? process.getuid?.() === 0;
  const user =
    options?.user !== undefined
      ? options.user
      : yield* Effect.try({
          try: () => userInfo().username,
          catch: (cause) => new UserLookupFailed({ cause }),
        }).pipe(Effect.orElseSucceed(() => null));

  const sendRaw = (request: HttpClientRequest.HttpClientRequest) =>
    client.execute(request).pipe(
      Effect.mapError(
        (cause) => new TailscaleUnreachable({ message: "Couldn't reach tailscaled", cause }),
      ),
      Effect.flatMap(
        (
          response,
        ): Effect.Effect<
          HttpClientResponse.HttpClientResponse,
          TailscaleAccessDenied | TailscaleRequestFailed
        > => {
          if (response.status === 403) {
            return response.text.pipe(
              Effect.orElseSucceed(() => ""),
              Effect.flatMap((body) =>
                Effect.fail(new TailscaleAccessDenied({ message: body.trim() || "Access denied" })),
              ),
            );
          }

          if (response.status >= 300) {
            return response.text.pipe(
              Effect.orElseSucceed(() => ""),
              Effect.flatMap((body) =>
                Effect.fail(
                  new TailscaleRequestFailed({
                    message: `tailscaled answered ${response.status}: ${body.trim()}`,
                    cause: null,
                  }),
                ),
              ),
            );
          }

          return Effect.succeed(response);
        },
      ),
    );

  // Non-streaming LocalAPI requests time out so a hung daemon can't freeze state updates.
  const send = (request: HttpClientRequest.HttpClientRequest) =>
    sendRaw(request).pipe(
      Effect.timeout("5 seconds"),
      Effect.catchTag("TimeoutError", (cause) =>
        Effect.fail(new TailscaleRequestFailed({ message: "tailscaled timed out", cause })),
      ),
    );

  const mapUnreachable = <A>(
    effect: Effect.Effect<A, TailscaleAccessDenied | TailscaleRequestFailed | TailscaleUnreachable>,
  ) =>
    effect.pipe(
      Effect.catchTag("TailscaleUnreachable", (error) =>
        Effect.fail(new TailscaleRequestFailed({ message: error.message, cause: error.cause })),
      ),
    );

  const getJson = <A>(path: string, schema: Schema.Decoder<A>) =>
    sendRaw(HttpClientRequest.get(path)).pipe(
      Effect.flatMap((response) =>
        response.json.pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(schema)),
          Effect.mapError(
            (cause) =>
              new TailscaleRequestFailed({ message: `Unexpected reply from ${path}`, cause }),
          ),
        ),
      ),
      Effect.timeout("5 seconds"),
      Effect.catchTag("TimeoutError", (cause) =>
        Effect.fail(
          new TailscaleRequestFailed({ message: `tailscaled timed out on ${path}`, cause }),
        ),
      ),
    );

  const readState = Effect.all(
    [
      getJson("/status", Status),
      getJson("/prefs", Prefs),
      getJson("/profiles/", LoginProfiles),
      getJson("/profiles/current", LoginProfile),
      SubscriptionRef.get(denied),
    ],
    { concurrency: "unbounded" },
  ).pipe(
    Effect.flatMap(([status, prefs, profiles, current, wasDenied]) => {
      const operator = prefs.OperatorUser ?? "";
      const operatorChanged = lastOperator !== null && operator !== lastOperator;
      lastOperator = operator;
      const granted = isRoot || (user !== null && operator === user);
      const clearNow = wasDenied && operatorChanged && granted;
      const clearDenied = clearNow ? SubscriptionRef.set(denied, false) : Effect.void;

      return clearDenied.pipe(
        Effect.as(
          tailscaleState({
            status,
            prefs,
            profiles: profiles ?? [],
            current,
            user,
            isRoot,
            wasDenied: wasDenied && !clearNow,
          }),
        ),
      );
    }),
    Effect.catchTag("TailscaleUnreachable", (error) =>
      Effect.logDebug("tailscaled is unavailable", error).pipe(Effect.as(unavailableState)),
    ),
    Effect.catch((error) =>
      Effect.logWarning("Failed to read tailscaled state", error).pipe(Effect.as(unavailableState)),
    ),
  );

  // Every message on the IPN bus, until tailscaled closes it or goes away.
  const busMessages = HttpClientResponse.stream(
    sendRaw(HttpClientRequest.get("/watch-ipn-bus", { urlParams: { mask: String(WATCH_MASK) } })),
  ).pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.concat(
      Stream.fail(
        new TailscaleRequestFailed({ message: "tailscaled closed the IPN bus", cause: null }),
      ),
    ),
  );

  // Ticks on every bus message, each failed change, and each time the bus drops, so the shell
  // re-reads, finding tailscaled gone. A burst of messages reads the state once.
  const ticks = Stream.callback<void>(
    (queue) =>
      Effect.gen(function* () {
        const tick = Effect.sync(() => {
          Queue.offerUnsafe(queue, undefined);
        });

        yield* busMessages.pipe(
          Stream.retry(reconnectSchedule.pipe(Schedule.tap(() => tick))),
          Stream.runForEach(() => tick),
          Effect.forkScoped,
        );
        yield* SubscriptionRef.changes(denied).pipe(
          Stream.drop(1),
          Stream.runForEach(() => tick),
          Effect.forkScoped,
        );
      }),
    { bufferSize: 1, strategy: "sliding" },
  );

  // Lets the state say whether changes need the operator, after each one.
  const rememberDenial = <A>(
    effect: Effect.Effect<A, TailscaleAccessDenied | TailscaleRequestFailed>,
  ) =>
    effect.pipe(
      Effect.tap(() => SubscriptionRef.set(denied, false)),
      Effect.tapError((error) =>
        error._tag === "TailscaleAccessDenied" ? SubscriptionRef.set(denied, true) : Effect.void,
      ),
    );

  const patchPrefs = (prefs: MaskedPrefs) =>
    Effect.gen(function* () {
      const request = yield* HttpClientRequest.patch("/prefs").pipe(
        HttpClientRequest.schemaBodyJson(MaskedPrefs)(prefs),
        Effect.mapError(
          (cause) => new TailscaleRequestFailed({ message: "Couldn't encode prefs", cause }),
        ),
      );

      yield* mapUnreachable(send(request));
    }).pipe(rememberDenial);

  return Tailscale.of({
    changes: ticks.pipe(
      // Reads after the message that ticked, never while the bus is still delivering it.
      Stream.mapEffect(() => Effect.yieldNow.pipe(Effect.andThen(readState))),
      Stream.changes,
    ),

    setRunning: Effect.fn("Tailscale.setRunning")(function* (running: boolean) {
      yield* patchPrefs({ WantRunning: running, WantRunningSet: true });
    }),

    setExitNode: Effect.fn("Tailscale.setExitNode")(function* (nodeId: string | null) {
      // Clears an exit node picked by IP too, like `tailscale set --exit-node`.
      yield* patchPrefs({
        ExitNodeID: nodeId ?? "",
        ExitNodeIDSet: true,
        ExitNodeIP: "",
        ExitNodeIPSet: true,
      });
    }),

    setAllowLanAccess: Effect.fn("Tailscale.setAllowLanAccess")(function* (allow: boolean) {
      yield* patchPrefs({ ExitNodeAllowLANAccess: allow, ExitNodeAllowLANAccessSet: true });
    }),

    switchProfile: Effect.fn("Tailscale.switchProfile")(function* (profileId: string) {
      yield* mapUnreachable(
        send(HttpClientRequest.post(`/profiles/${encodeURIComponent(profileId)}`)),
      ).pipe(rememberDenial);
    }),
  });
});

/**
 * Tailscale, from `tailscaled`'s LocalAPI on its Unix socket. Follows the daemon's IPN bus, so it
 * updates as soon as anything changes, and reconnects when the daemon restarts. Without the daemon
 * the state reports `available: false`, so the service never fails to start.
 */
export class Tailscale extends Context.Service<
  Tailscale,
  {
    /** The current Tailscale state, then the new state after every change. */
    readonly changes: Stream.Stream<TailscaleState>;
    /** Brings Tailscale up or down, like `tailscale up` and `tailscale down`. */
    readonly setRunning: (
      running: boolean,
    ) => Effect.Effect<void, TailscaleAccessDenied | TailscaleRequestFailed>;
    /** Routes all traffic through the exit node `nodeId`, or stops using one with null. */
    readonly setExitNode: (
      nodeId: string | null,
    ) => Effect.Effect<void, TailscaleAccessDenied | TailscaleRequestFailed>;
    /** Keeps the local network reachable while an exit node is in use, or not. */
    readonly setAllowLanAccess: (
      allow: boolean,
    ) => Effect.Effect<void, TailscaleAccessDenied | TailscaleRequestFailed>;
    /** Switches to another logged-in account. */
    readonly switchProfile: (
      profileId: string,
    ) => Effect.Effect<void, TailscaleAccessDenied | TailscaleRequestFailed>;
  }
>()("hydatos-desktop/services/tailscale") {
  /** Talks to the `tailscaled` serving its LocalAPI at `socketPath`, which tests point at a stand-in. */
  static layerAt(socketPath: string, options?: TailscaleLayerOptions) {
    return Layer.effect(Tailscale, makeTailscale(options)).pipe(
      Layer.provide(NodeHttpClient.layerNodeHttpOptions({ socketPath })),
    );
  }

  static readonly layer = Tailscale.layerAt(DEFAULT_SOCKET_PATH);
}

function tailscaleState(input: {
  readonly status: typeof Status.Type;
  readonly prefs: typeof Prefs.Type;
  readonly profiles: ReadonlyArray<typeof LoginProfile.Type>;
  readonly current: typeof LoginProfile.Type;
  readonly user: string | null;
  readonly isRoot: boolean;
  readonly wasDenied: boolean;
}): TailscaleState {
  const { status, prefs, current } = input;
  const self = status.Self;
  const operator = prefs.OperatorUser ?? "";
  const exitNodeId = prefs.ExitNodeID ?? "";
  const currentProfileId = current.ID === "" ? null : current.ID;

  return {
    available: true,
    backendState: status.BackendState,
    running: prefs.WantRunning,
    self:
      self === null || self === undefined
        ? null
        : { name: peerName(self), ipv4: ipv4(self), os: self.OS ?? "" },
    tailnetName: emptyToNull(current.NetworkProfile?.DisplayName),
    exitNodeId: exitNodeId === "" ? null : exitNodeId,
    allowLanAccess: prefs.ExitNodeAllowLANAccess ?? false,
    peers: Object.values(status.Peer ?? {})
      .map((peer): TailscalePeer => ({
        id: peer.ID,
        name: peerName(peer),
        ipv4: ipv4(peer),
        os: peer.OS ?? "",
        online: peer.Online,
        exitNodeOption: peer.ExitNodeOption ?? false,
        location:
          peer.Location === null || peer.Location === undefined
            ? null
            : {
                country: peer.Location.Country,
                countryCode: peer.Location.CountryCode,
                city: peer.Location.City,
                priority: peer.Location.Priority ?? 0,
              },
      }))
      .toSorted((a, b) => a.name.localeCompare(b.name)),
    profiles: input.profiles.map((profile) => ({
      id: profile.ID,
      name: emptyToNull(profile.NetworkProfile?.DisplayName) ?? profile.Name,
      account: emptyToNull(profile.UserProfile?.LoginName) ?? profile.Name,
    })),
    currentProfileId,
    operatorRequired: input.wasDenied || (!input.isRoot && operator !== input.user),
  };
}

/** A node's MagicDNS name, the first label of its DNS name, falling back to its host name. */
function peerName(peer: typeof PeerStatus.Type): string {
  const [label] = peer.DNSName.split(".");

  return label === undefined || label === "" ? peer.HostName : label;
}

function ipv4(peer: typeof PeerStatus.Type): string | null {
  return peer.TailscaleIPs?.find((ip) => !ip.includes(":")) ?? null;
}

function emptyToNull(value: string | undefined): string | null {
  return value === undefined || value === "" ? null : value;
}
