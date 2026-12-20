import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Schema } from "effect";
import { fakeAccountsService } from "../../../tests/fixtures/accounts-service.ts";
import { privateBus } from "../../../tests/fixtures/dbus.ts";
import { fakeHomed } from "../../../tests/fixtures/homed.ts";
import { UserAccounts } from "./users.ts";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

function listUsers(passwdPath: string) {
  return Effect.gen(function* () {
    const bus = yield* privateBus;
    const layer = UserAccounts.layerAt({ bus: Effect.succeed(bus), passwdPath }).pipe(
      Layer.provide(NodeServices.layer),
    );

    return yield* Effect.gen(function* () {
      const accounts = yield* UserAccounts;
      return yield* accounts.list;
    }).pipe(Effect.provide(layer));
  });
}

it.live("lists AccountsService's people with their names and pictures, skipping the rest", () =>
  Effect.gen(function* () {
    yield* fakeAccountsService([
      { userName: "zoe", realName: "", iconFile: "", systemAccount: false },
      { userName: "gdm", realName: "GDM", iconFile: "", systemAccount: true },
      { userName: "greeter", realName: "", iconFile: "", systemAccount: false },
      {
        userName: "ada",
        realName: "Ada Lovelace",
        iconFile: "/var/lib/AccountsService/icons/ada",
        systemAccount: false,
      },
    ]);

    expect(yield* listUsers("/nonexistent")).toEqual([
      { username: "ada", realName: "Ada Lovelace", iconFile: "/var/lib/AccountsService/icons/ada" },
      { username: "zoe", realName: null, iconFile: null },
    ]);
  }),
);

it.live("falls back to systemd-homed's people while AccountsService isn't running", () =>
  Effect.gen(function* () {
    yield* fakeHomed(
      new Map([
        [
          "ada",
          yield* encodeJson({
            userName: "ada",
            realName: "Ada Lovelace",
            disposition: "regular",
            binding: { "0123abcd": { blobDirectory: "/var/cache/systemd/home/ada" } },
          }),
        ],
        ["svc", yield* encodeJson({ userName: "svc", disposition: "intrinsic" })],
      ]),
    );

    expect(yield* listUsers("/nonexistent")).toEqual([
      { username: "ada", realName: "Ada Lovelace", iconFile: "/var/cache/systemd/home/ada/avatar" },
    ]);
  }),
);

it.live("merges AccountsService's and homed's people, preferring homed's readable avatar", () =>
  Effect.gen(function* () {
    yield* fakeAccountsService([
      {
        userName: "ada",
        realName: "Ada Lovelace",
        iconFile: "/var/lib/AccountsService/icons/ada",
        systemAccount: false,
      },
      { userName: "zoe", realName: "Zoe", iconFile: "", systemAccount: false },
    ]);
    yield* fakeHomed(
      new Map([
        [
          "ada",
          yield* encodeJson({
            userName: "ada",
            disposition: "regular",
            blobDirectory: "/blobs/ada",
          }),
        ],
        ["bob", yield* encodeJson({ userName: "bob", realName: "Bob", disposition: "regular" })],
      ]),
    );

    expect(yield* listUsers("/nonexistent")).toEqual([
      { username: "ada", realName: "Ada Lovelace", iconFile: "/blobs/ada/avatar" },
      { username: "bob", realName: "Bob", iconFile: null },
      { username: "zoe", realName: "Zoe", iconFile: null },
    ]);
  }),
);

it.live("falls back to the passwd file while AccountsService and homed aren't running", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(`${dir}/passwd`, "ada:x:1000:1000:Ada:/home/ada:/bin/bash\n");

    // Nothing owns AccountsService's or homed's names on this bus, and the greeter never starts them.
    expect(yield* listUsers(`${dir}/passwd`)).toEqual([
      { username: "ada", realName: "Ada", iconFile: null },
    ]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("skips an unreadable homed record without discarding the other users", () =>
  Effect.gen(function* () {
    yield* fakeHomed(
      new Map<string, string | null>([
        ["broken", null],
        ["ada", yield* encodeJson({ userName: "ada", realName: "Ada", disposition: "regular" })],
      ]),
    );

    expect(yield* listUsers("/nonexistent")).toEqual([
      { username: "ada", realName: "Ada", iconFile: null },
    ]);
  }),
);
