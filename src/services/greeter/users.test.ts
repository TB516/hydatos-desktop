import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { UserAccounts, parseHomedUserRecord, parsePasswd } from "./users.ts";

const passwd = [
  "root:x:0:0:root:/root:/bin/bash",
  "greeter:x:977:977::/var/lib/greetd:/usr/bin/nologin",
  "nobody:x:65534:65534:Kernel Overflow User:/:/usr/sbin/nologin",
  "zoe:x:1001:1001::/home/zoe:/bin/zsh",
  "ada:x:1000:1000:Ada Lovelace,Room 1,,:/home/ada:/bin/bash",
  "svc:x:1002:1002:Service:/srv:/usr/sbin/nologin",
  "nosh:x:1003:1003:No shell:/home/nosh:",
  "nfsnobody:x:65534:65534:Anonymous NFS User:/var/lib/nfs:/bin/bash",
  "container:x:100000:100000::/home/container:/bin/sh",
  "last:x:60000:60000:Last:/home/last:/bin/sh",
  "",
].join("\n");

it("lists people with a login shell and a UID from 1000 to 60000, by name, with their full names", () => {
  expect(parsePasswd(passwd)).toEqual([
    { username: "ada", realName: "Ada Lovelace", iconFile: null },
    { username: "last", realName: "Last", iconFile: null },
    { username: "zoe", realName: null, iconFile: null },
  ]);
});

it.effect("falls back to /etc/passwd without AccountsService, and to nobody without either", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const passwdPath = `${dir}/passwd`;
    yield* fs.writeFileString(passwdPath, passwd);

    const list = (path: string) =>
      Effect.gen(function* () {
        const accounts = yield* UserAccounts;
        return yield* accounts.list;
      }).pipe(
        Effect.provide(
          UserAccounts.layerAt({ bus: Effect.succeed(null), passwdPath: path }).pipe(
            Layer.provide(NodeServices.layer),
          ),
        ),
      );

    expect((yield* list(passwdPath)).map((user) => user.username)).toEqual(["ada", "last", "zoe"]);
    expect(yield* list(`${dir}/missing`)).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("reads a homed user record's name, full name and avatar from its blob folder", () => {
  expect(
    parseHomedUserRecord(
      JSON.stringify({
        userName: "ada",
        realName: "Ada Lovelace",
        disposition: "regular",
        binding: { "0123abcd": { blobDirectory: "/var/cache/systemd/home/ada", uid: 60_001 } },
        privileged: { hashedPassword: ["$y$..."] },
      }),
    ),
  ).toEqual({
    username: "ada",
    realName: "Ada Lovelace",
    iconFile: "/var/cache/systemd/home/ada/avatar",
  });
  expect(
    parseHomedUserRecord(JSON.stringify({ userName: "zoe", blobDirectory: "/blobs/zoe" })),
  ).toEqual({
    username: "zoe",
    realName: null,
    iconFile: "/blobs/zoe/avatar",
  });
  expect(
    parseHomedUserRecord(JSON.stringify({ userName: "svc", disposition: "system" })),
  ).toBeNull();
  expect(parseHomedUserRecord(JSON.stringify({ userName: "greeter" }))).toBeNull();
  expect(parseHomedUserRecord("not json")).toBeNull();
});
