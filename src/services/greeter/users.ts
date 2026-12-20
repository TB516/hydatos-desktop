import type * as Gio from "@gtkx/gi/gio";
import * as GLib from "@gtkx/gi/glib";
import { Cause, Context, Effect, FileSystem, Layer, Option, Schema } from "effect";
import {
  booleanProperty,
  callDBus,
  getSystemBus,
  stringProperty,
  PROPERTIES_INTERFACE,
} from "../dbus/client.ts";
import type { DBusCallFailed } from "../dbus/client.ts";

const ACCOUNTS_BUS_NAME = "org.freedesktop.Accounts";
const ACCOUNTS_PATH = "/org/freedesktop/Accounts";
const ACCOUNTS_INTERFACE = "org.freedesktop.Accounts";
const ACCOUNTS_USER_INTERFACE = "org.freedesktop.Accounts.User";
const ACCOUNTS_TIMEOUT_MS = 5000;

const HOME_BUS_NAME = "org.freedesktop.home1";
const HOME_PATH = "/org/freedesktop/home1";
const HOME_MANAGER_INTERFACE = "org.freedesktop.home1.Manager";

/** The greeter's own account, which greetd runs it as, and never someone to log in. */
const GREETER_USER = "greeter";

/** The first UID `useradd` gives people, below which accounts belong to the system. */
const FIRST_HUMAN_UID = 1000;

/**
 * The last UID `useradd` gives people. Above it are `systemd-homed`'s and containers' ranges and
 * `nfsnobody`, none of which `/etc/passwd` lists people from.
 */
const LAST_HUMAN_UID = 60_000;

/** Login shells that refuse logins. */
const NO_LOGIN_SHELLS = new Set(["nologin", "false"]);

/** Someone who can log in, for the greeter's user list. */
export type GreeterUser = {
  readonly username: string;
  /** Their full name, or null when the account has none. */
  readonly realName: string | null;
  /** Their account picture from AccountsService or `systemd-homed`, or null to look in the usual places. */
  readonly iconFile: string | null;
};

const decodeObjectPaths = Schema.decodeUnknownOption(Schema.Tuple([Schema.Array(Schema.String)]));
const decodeProperties = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown));

// `ListHomes`'s reply: each home's name, UID, state, GID, real name, home folder, shell and object.
const decodeHomes = Schema.decodeUnknownOption(
  Schema.Tuple([
    Schema.Array(
      Schema.Tuple([
        Schema.String,
        Schema.Finite,
        Schema.String,
        Schema.Finite,
        Schema.String,
        Schema.String,
        Schema.String,
        Schema.String,
      ]),
    ),
  ]),
);

const decodeRecordReply = Schema.decodeUnknownOption(
  Schema.Tuple([Schema.String, Schema.Boolean, Schema.String]),
);

/** The parts of a JSON user record the greeter reads. */
const HomedUserRecord = Schema.Struct({
  userName: Schema.String,
  realName: Schema.optionalKey(Schema.String),
  disposition: Schema.optionalKey(Schema.String),
  blobDirectory: Schema.optionalKey(Schema.String),
  // Per machine ID, the fields that only hold on that machine, where homed puts `blobDirectory`.
  binding: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({ blobDirectory: Schema.optionalKey(Schema.String) }),
    ),
  ),
});

const decodeHomedUserRecord = Schema.decodeUnknownOption(Schema.fromJsonString(HomedUserRecord));

/** The name to sort and show `user` by. */
export function displayName(user: GreeterUser): string {
  return user.realName ?? user.username;
}

function byDisplayName(a: GreeterUser, b: GreeterUser): number {
  return displayName(a).localeCompare(displayName(b));
}

function blankToNull(value: string | undefined): string | null {
  return value === undefined || value.trim() === "" ? null : value;
}

/**
 * The people in `/etc/passwd`'s format: accounts with UIDs 1000 to 60000 and a login shell, leaving out
 * `nobody` and the greeter's own account, sorted by name.
 */
export function parsePasswd(text: string): ReadonlyArray<GreeterUser> {
  const users: Array<GreeterUser> = [];

  for (const line of text.split("\n")) {
    const [username, , uidText, , gecos, , shell] = line.split(":");

    if (username === undefined || username === "" || uidText === undefined) {
      continue;
    }

    const uid = Number(uidText);
    const shellName = shell?.trim().split("/").at(-1) ?? "";

    if (
      !Number.isInteger(uid) ||
      uid < FIRST_HUMAN_UID ||
      uid > LAST_HUMAN_UID ||
      username === "nobody" ||
      username === GREETER_USER ||
      shellName === "" ||
      NO_LOGIN_SHELLS.has(shellName)
    ) {
      continue;
    }

    // GECOS holds the full name first, then the rest after commas.
    users.push({ username, realName: blankToNull(gecos?.split(",")[0]), iconFile: null });
  }

  return users.sort(byDisplayName);
}

/**
 * One list of everyone in `accountsService` and `homed`, sorted by name. Someone in both gets the
 * full name from whichever has one, and homed's avatar first, since it sits outside their
 * encrypted home where the greeter can read it.
 */
function mergeUsers(
  accountsService: ReadonlyArray<GreeterUser>,
  homed: ReadonlyArray<GreeterUser>,
): ReadonlyArray<GreeterUser> {
  const merged = new Map(accountsService.map((user) => [user.username, user]));

  for (const user of homed) {
    const known = merged.get(user.username);

    merged.set(
      user.username,
      known === undefined
        ? user
        : {
            username: user.username,
            realName: known.realName ?? user.realName,
            iconFile: user.iconFile ?? known.iconFile,
          },
    );
  }

  return Array.from(merged.values()).sort(byDisplayName);
}

/** One account's properties from AccountsService, or null for a system account or the greeter. */
// oxlint-disable-next-line quality/no-unsafe-dictionary-type -- raw a{sv} properties, read one by one below
function accountsServiceUser(properties: { readonly [name: string]: unknown }): GreeterUser | null {
  const username = stringProperty(properties["UserName"]);

  if (
    username === undefined ||
    username === "" ||
    username === GREETER_USER ||
    booleanProperty(properties["SystemAccount"]) === true
  ) {
    return null;
  }

  return {
    username,
    realName: blankToNull(stringProperty(properties["RealName"])),
    iconFile: blankToNull(stringProperty(properties["IconFile"])),
  };
}

/**
 * The person in a `systemd-homed` JSON user record, with the `avatar` in its blob folder (kept
 * outside the encrypted home, for greeters), or null for a system account, the greeter, or a
 * record that doesn't parse.
 */
export function parseHomedUserRecord(json: string): GreeterUser | null {
  return Option.match(decodeHomedUserRecord(json), {
    onNone: () => null,
    onSome: (record) => {
      if (
        record.userName === "" ||
        record.userName === GREETER_USER ||
        (record.disposition !== undefined && record.disposition !== "regular")
      ) {
        return null;
      }

      // homed writes it under this machine's binding, which is usually the record's only one.
      const blobDirectory =
        record.blobDirectory ??
        Object.values(record.binding ?? {}).find((binding) => binding.blobDirectory !== undefined)
          ?.blobDirectory;

      return {
        username: record.userName,
        realName: blankToNull(record.realName),
        iconFile: blobDirectory === undefined ? null : `${blobDirectory}/avatar`,
      };
    },
  });
}

/** The people `systemd-homed` manages, or a failed call when it isn't running. */
const listHomedUsers = Effect.fnUntraced(function* (bus: Gio.DBusConnection) {
  const homes = yield* callDBus(
    bus,
    {
      busName: HOME_BUS_NAME,
      objectPath: HOME_PATH,
      interfaceName: HOME_MANAGER_INTERFACE,
      method: "ListHomes",
      replyType: "(a(susussso))",
      timeoutMs: ACCOUNTS_TIMEOUT_MS,
    },
    (reply) => Option.getOrElse(decodeHomes(reply.recursiveUnpack()), () => [[]])[0],
  );

  const users = yield* Effect.forEach(
    homes,
    ([name]) =>
      callDBus(
        bus,
        {
          busName: HOME_BUS_NAME,
          objectPath: HOME_PATH,
          interfaceName: HOME_MANAGER_INTERFACE,
          method: "GetUserRecordByName",
          parameters: new GLib.Variant("(s)", [name]),
          replyType: "(sbo)",
          timeoutMs: ACCOUNTS_TIMEOUT_MS,
        },
        (reply) =>
          Option.match(decodeRecordReply(reply.recursiveUnpack()), {
            onNone: () => null,
            onSome: ([json]) => parseHomedUserRecord(json),
          }),
      ).pipe(
        Effect.catch((error) =>
          Effect.logDebug("Couldn't read a systemd-homed user record", Cause.fail(error)).pipe(
            Effect.annotateLogs({ name }),
            Effect.as(null),
          ),
        ),
      ),
    { concurrency: "unbounded" },
  );

  return users.filter((user) => user !== null).sort(byDisplayName);
});

/** The people AccountsService knows about, or a failed call when it isn't running. */
const listAccountsServiceUsers = Effect.fnUntraced(function* (bus: Gio.DBusConnection) {
  const paths = yield* callDBus(
    bus,
    {
      busName: ACCOUNTS_BUS_NAME,
      objectPath: ACCOUNTS_PATH,
      interfaceName: ACCOUNTS_INTERFACE,
      method: "ListCachedUsers",
      replyType: "(ao)",
      timeoutMs: ACCOUNTS_TIMEOUT_MS,
    },
    (reply) => Option.getOrElse(decodeObjectPaths(reply.recursiveUnpack()), () => [[]])[0],
  );

  const users = yield* Effect.forEach(
    paths,
    (objectPath) =>
      callDBus(
        bus,
        {
          busName: ACCOUNTS_BUS_NAME,
          objectPath,
          interfaceName: PROPERTIES_INTERFACE,
          method: "GetAll",
          parameters: new GLib.Variant("(s)", [ACCOUNTS_USER_INTERFACE]),
          replyType: "(a{sv})",
          timeoutMs: ACCOUNTS_TIMEOUT_MS,
        },
        (reply) =>
          Option.match(decodeProperties(reply.getChildValue(0).recursiveUnpack()), {
            onNone: () => null,
            onSome: accountsServiceUser,
          }),
      ).pipe(
        Effect.catch((error) =>
          Effect.logDebug("Couldn't read an AccountsService user", Cause.fail(error)).pipe(
            Effect.annotateLogs({ objectPath }),
            Effect.as(null),
          ),
        ),
      ),
    { concurrency: "unbounded" },
  );

  return users.filter((user) => user !== null).sort(byDisplayName);
});

/**
 * The people who can log in, for the greeter: everyone AccountsService and `systemd-homed` know
 * about together, with their full names and pictures, else `/etc/passwd`'s people when neither is
 * running or lists anybody. None ever fails the greeter, which falls back to typing a username.
 */
export class UserAccounts extends Context.Service<
  UserAccounts,
  {
    /** Everyone who can log in, sorted by name, or empty when none can be found. */
    readonly list: Effect.Effect<ReadonlyArray<GreeterUser>>;
  }
>()("hydatos-desktop/services/greeter/users/UserAccounts") {
  /** Asks AccountsService and `systemd-homed` on `bus`, then reads `passwdPath`. Tests point both at their own. */
  static layerAt(options: {
    readonly bus: Effect.Effect<Gio.DBusConnection | null>;
    readonly passwdPath: string;
  }) {
    return Layer.effect(
      UserAccounts,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;

        const fromBus = (
          name: string,
          listUsers: (
            bus: Gio.DBusConnection,
          ) => Effect.Effect<ReadonlyArray<GreeterUser>, DBusCallFailed>,
        ) =>
          Effect.gen(function* () {
            const bus = yield* options.bus;

            if (bus === null) {
              return [];
            }

            return yield* listUsers(bus).pipe(
              Effect.catch((error) =>
                Effect.logInfo(`${name} is unavailable`, Cause.fail(error)).pipe(Effect.as([])),
              ),
            );
          });

        const fromPasswd = fs.readFileString(options.passwdPath).pipe(
          Effect.map(parsePasswd),
          Effect.catch((error) =>
            Effect.logWarning("Can't read the user list", Cause.fail(error)).pipe(
              Effect.annotateLogs({ path: options.passwdPath }),
              Effect.as([]),
            ),
          ),
        );

        const list = Effect.gen(function* () {
          const [accountsService, homed] = yield* Effect.all(
            [
              fromBus("AccountsService", listAccountsServiceUsers),
              fromBus("systemd-homed", listHomedUsers),
            ],
            { concurrency: "unbounded" },
          );
          const users = mergeUsers(accountsService, homed);

          return users.length > 0 ? users : yield* fromPasswd;
        }).pipe(Effect.withSpan("UserAccounts.list"));

        return UserAccounts.of({ list });
      }),
    );
  }

  static readonly layer = UserAccounts.layerAt({ bus: getSystemBus, passwdPath: "/etc/passwd" });
}
