// Builds the PAM helper the lock screen runs to check passwords, into .cache/pam by default
// or into the folder given as the first argument. See "PAM helper" in docs/development.md.

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const projectRoot = join(import.meta.dirname, "..");
const outDir = resolve(projectRoot, process.argv[2] ?? join(".cache", "pam"));
const targetDir = join(projectRoot, ".cache", "pam", "target");

execFileSync(
  "cargo",
  [
    "build",
    "--release",
    "--manifest-path",
    join(projectRoot, "native", "hydatos-shell-pam", "Cargo.toml"),
    "--target-dir",
    targetDir,
  ],
  { stdio: "inherit" },
);

mkdirSync(outDir, { recursive: true });
copyFileSync(join(targetDir, "release", "hydatos-shell-pam"), join(outDir, "hydatos-shell-pam"));
