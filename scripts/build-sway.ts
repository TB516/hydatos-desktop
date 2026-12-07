// Builds the pinned sway that the UI tests run headless, into .cache/sway.
// Each version gets its own folder, and .cache/sway/bin links to the current one.
// See docs/development.md for why the project builds its own sway.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";

const swayVersion = "1.12";
const wlrootsVersion = "0.20.2";

const cacheDir = join(import.meta.dirname, "..", ".cache", "sway");
const versionName = `${swayVersion}-${wlrootsVersion}-headless`;
const versionDir = join(cacheDir, versionName);
const sourceDir = join(versionDir, "source");
const binLink = join(cacheDir, "bin");

function run(command: string, args: ReadonlyArray<string>, cwd?: string) {
  execFileSync(command, args, { cwd, stdio: "inherit" });
}

function linkCurrentVersion() {
  rmSync(binLink, { force: true });
  // Relative, so the link survives the project folder moving.
  symlinkSync(join(versionName, "bin"), binLink);
}

if (existsSync(join(versionDir, "bin", "sway"))) {
  linkCurrentVersion();
  process.exit(0);
}

// oxlint-disable-next-line no-console -- the build script reports its progress
console.log(`Building sway ${swayVersion} with wlroots ${wlrootsVersion} into ${versionDir}`);

rmSync(versionDir, { recursive: true, force: true });
mkdirSync(versionDir, { recursive: true });

const clone = ["-c", "advice.detachedHead=false", "clone", "--quiet", "--depth", "1", "--branch"];
run("git", [...clone, swayVersion, "https://github.com/swaywm/sway.git", sourceDir]);
run("git", [
  ...clone,
  wlrootsVersion,
  "https://gitlab.freedesktop.org/wlroots/wlroots.git",
  join(sourceDir, "subprojects", "wlroots"),
]);

// Only what headless sway needs. wlroots is built in and linked statically.
// werror is off because libinput 1.32 deprecates LIBINPUT_CONFIG_SCROLL_CIRCULAR.
run(
  "meson",
  [
    "setup",
    "build",
    `--prefix=${versionDir}`,
    "--default-library=static",
    "--wrap-mode=nodownload",
    "-Dwerror=false",
    "-Dwlroots:werror=false",
    "-Dwlroots:xwayland=disabled",
    "-Dwlroots:backends=libinput",
    "-Dwlroots:examples=false",
    "-Dman-pages=disabled",
    "-Dtray=disabled",
    "-Dgdk-pixbuf=disabled",
    "-Dswaybar=false",
    "-Dswaynag=false",
    "-Ddefault-wallpaper=false",
    "-Dzsh-completions=false",
    "-Dbash-completions=false",
    "-Dfish-completions=false",
  ],
  sourceDir,
);
run("ninja", ["-C", "build", "install"], sourceDir);

rmSync(sourceDir, { recursive: true });
linkCurrentVersion();
