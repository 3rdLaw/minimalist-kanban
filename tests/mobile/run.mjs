#!/usr/bin/env node
// Run the Android e2e suite: preflight, then (under the emulator lock) boot
// the emulator if none is running, run the specs, and stop the emulator again
// only if this run booted it.
//
// Repo-agnostic: the same file serves every plugin repo that has the Android
// e2e harness, next to emulator.sh; keep the copies identical. It finds the
// harness (package.json, emulator.sh) in its own directory and the repo root
// in the current directory (npm scripts run there). See docs/MOBILE-E2E.md.
//
//   node <harness>/run.mjs              # what `npm run test:mobile` runs
//   node <harness>/run.mjs --preflight  # only report what is missing
//   node <harness>/run.mjs --spec x     # any other arguments go to wdio
//
// Not set up is exit 1, or exit 77 ("skipped") when MOBILE_E2E_OPTIONAL=1,
// which is how `npm run verify` tells "skipped" from "failed".
//
// Honours ANDROID_HOME / ANDROID_SDK_ROOT, ANDROID_USER_HOME,
// ANDROID_EMULATOR_HOME, ANDROID_AVD_HOME and OBSIDIAN_AVD as emulator.sh does.

import { spawnSync, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HERE = import.meta.dirname;
const SELF = import.meta.filename;
const REL = path.relative(process.cwd(), HERE) || ".";
const HOME = os.homedir();
const ENV_SH = path.join(HOME, "Android", "env.sh");
const LOCK = path.join(HOME, ".cache", "obsidian-e2e", "emulator.lock");
const SKIP_EXIT = 77;
const LOCK_BUSY_EXIT = 75;

/** `~/x` for display, so messages do not carry a personal path. */
const tilde = (p) => (p === HOME || p.startsWith(HOME + path.sep) ? "~" + p.slice(HOME.length) : p);

/**
 * ANDROID_HOME unset but the setup's env.sh exists: source it, so a fresh shell
 * that never ran `source ~/Android/env.sh` still finds the install.
 * Returns whether it did.
 */
function loadEnvSh() {
  if (process.env.ANDROID_HOME || !fs.existsSync(ENV_SH)) return false;
  const out = execFileSync("bash", ["-c", '. "$1" >/dev/null && env -0', "bash", ENV_SH], { encoding: "utf-8" });
  for (const kv of out.split("\0")) {
    const i = kv.indexOf("=");
    if (i > 0) process.env[kv.slice(0, i)] = kv.slice(i + 1);
  }
  return true;
}

function sdkPaths() {
  const env = process.env;
  const sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT || path.join(HOME, "Android", "Sdk");
  const userHome = env.ANDROID_EMULATOR_HOME || env.ANDROID_USER_HOME || path.join(HOME, ".android");
  return {
    sdk,
    emulator: path.join(sdk, "emulator", "emulator"),
    adb: path.join(sdk, "platform-tools", "adb"),
    avd: env.OBSIDIAN_AVD || "obsidian_test",
    avdHome: env.ANDROID_AVD_HOME || path.join(userHome, "avd"),
  };
}

const isExec = (p) => {
  try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; }
};

const SETUP =
  "run the maintainer's dotfiles script android-e2e/setup.sh. It installs a JDK, the\n" +
  "     Android SDK, emulator and system image, and the obsidian_test AVD under ~/Android,\n" +
  "     without sudo (`setup.sh --check` verifies an install). Then: source ~/Android/env.sh\n" +
  "     The steps by hand are in docs/MOBILE-E2E.md.";

/** Everything missing, each with its remedy. Empty when set up. */
export function preflight() {
  const problems = [];
  const p = sdkPaths();
  const where = process.env.ANDROID_HOME ? `ANDROID_HOME (${tilde(p.sdk)})` : `${tilde(p.sdk)} (ANDROID_HOME is unset)`;

  const missing = [p.emulator, p.adb].filter((b) => !isExec(b)).map((b) => path.relative(p.sdk, b));
  if (missing.length) {
    problems.push({
      what: `Android SDK: no ${missing.join(" or ")} in ${where}.`,
      fix: SETUP,
    });
  }

  if (!fs.existsSync(path.join(p.avdHome, `${p.avd}.ini`))) {
    problems.push({
      what: `AVD "${p.avd}": not found in ${tilde(p.avdHome)}` +
        (process.env.OBSIDIAN_AVD ? ` (OBSIDIAN_AVD=${process.env.OBSIDIAN_AVD})` : "") + ".",
      fix: process.env.OBSIDIAN_AVD
        ? `unset OBSIDIAN_AVD to use obsidian_test, or create an AVD named "${p.avd}".`
        : missing.length
          ? "the setup script in 1 creates it too."
          : `re-run the setup; it only adds what is missing:\n     ${SETUP}`,
    });
  }

  if (!fs.existsSync("/dev/kvm")) {
    problems.push({
      what: "/dev/kvm does not exist, so the emulator cannot use hardware acceleration.",
      fix: "Enable virtualisation (VT-x / AMD-V) in the firmware and load the kvm module\n" +
        "     (`sudo modprobe kvm_intel` or `kvm_amd`).",
    });
  } else {
    try {
      fs.accessSync("/dev/kvm", fs.constants.R_OK | fs.constants.W_OK);
    } catch {
      problems.push({
        what: `/dev/kvm is not readable and writable by ${os.userInfo().username}.`,
        fix: "sudo usermod -aG kvm $USER   (needs root; then log out and back in)",
      });
    }
  }

  if (!isExec(path.join(HERE, "node_modules", ".bin", "wdio"))) {
    problems.push({
      what: `The Android harness's own packages are not installed (no ${REL}/node_modules).`,
      fix: `npm --prefix ${REL} install`,
    });
  }
  return problems;
}

export function formatProblems(problems) {
  return [
    "",
    "Android e2e is not set up on this machine. Missing:",
    "",
    ...problems.flatMap((pr, i) => [`  ${i + 1}. ${pr.what}`, `     Fix: ${pr.fix}`, ""]),
    "Re-run once fixed. Details: docs/MOBILE-E2E.md.",
    "",
  ].join("\n");
}

function emulatorRunning(adb) {
  const r = spawnSync(adb, ["devices"], { encoding: "utf-8" });
  return r.status === 0 && /^emulator-\S+\s+device$/m.test(r.stdout);
}

/**
 * An emulator that is listed now and still listed `ms` later. A previous lock
 * holder's emulator can still be listed while it dies (`adb emu kill` does not
 * wait); taking that for a running one meant "reusing" it, failing, and never
 * stopping it. emulator.sh start makes the same check.
 */
function emulatorStaying(adb, ms = 20_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!emulatorRunning(adb)) return false;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
  }
  return emulatorRunning(adb);
}

/** The part that runs under the lock. Returns the exit code. */
function runLocked(wdioArgs) {
  const waitFrom = Number(process.env.MOBILE_E2E_LOCK_WAIT_FROM);
  if (waitFrom) console.log(`mobile: got the emulator lock after ${Math.round((Date.now() - waitFrom) / 1000)}s`);
  const { adb } = sdkPaths();
  const emulatorSh = path.join(HERE, "emulator.sh");
  const wasRunning = emulatorRunning(adb) && emulatorStaying(adb);
  let interrupted = false;
  // Ctrl-C reaches the children too (same process group); stay alive long
  // enough to stop an emulator this run started.
  const onSignal = () => { interrupted = true; };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    if (wasRunning) {
      console.log("mobile: using the emulator that is already running (left running afterwards)");
    } else {
      const s = spawnSync(emulatorSh, ["start"], { stdio: "inherit" });
      if (s.status !== 0 || interrupted) return s.status || 1;
    }
    const t = spawnSync("npm", ["--prefix", HERE, "test", "--", ...wdioArgs], { stdio: "inherit" });
    // A failed run with no emulator left: it died under the tests, and every
    // later error ("invalid session id", "device not found") is a consequence.
    // Say so, with what the emulator logged last, instead of leaving a page of
    // step errors to be read as test failures.
    if (t.status !== 0 && !interrupted && !emulatorRunning(adb)) {
      console.log("mobile: THE EMULATOR DIED DURING THIS RUN; the failures above are not test results");
      spawnSync(emulatorSh, ["last-log", "40"], { stdio: "inherit" });
    }
    return interrupted ? 130 : (t.status ?? 1);
  } finally {
    if (!wasRunning) {
      console.log("mobile: stopping the emulator this run started");
      spawnSync(emulatorSh, ["stop"], { stdio: "inherit" });
    }
  }
}

function main() {
  const argv = process.argv.slice(2);
  const locked = argv[0] === "--locked";
  if (locked) process.exit(runLocked(argv.slice(1)));

  const preflightOnly = argv[0] === "--preflight";
  // Everything else goes to wdio (`npm run test:mobile -- --spec x`).
  const wdioArgs = argv.filter((a, i) => !(i === 0 && (a === "--preflight" || a === "--")));

  if (loadEnvSh()) console.log(`mobile: ANDROID_HOME was unset; sourced ${tilde(ENV_SH)}`);
  const problems = preflight();
  if (preflightOnly) {
    console.log(problems.length ? formatProblems(problems) : "Android e2e: set up.");
    process.exit(problems.length ? 1 : 0);
  }
  if (problems.length) {
    console.error(formatProblems(problems));
    process.exit(process.env.MOBILE_E2E_OPTIONAL === "1" ? SKIP_EXIT : 1);
  }

  // Other agents and repos share the one emulator: everything from boot to
  // stop happens under this lock.
  fs.mkdirSync(path.dirname(LOCK), { recursive: true });
  // -o: the lock fd is not passed on, so an emulator booted under the lock
  // (nohup, and left running if the run is killed) cannot keep holding it.
  const args = ["-o", LOCK, process.execPath, SELF, "--locked", ...wdioArgs];
  let r = spawnSync("flock", ["-n", "-E", String(LOCK_BUSY_EXIT), ...args], { stdio: "inherit" });
  if (r.status === LOCK_BUSY_EXIT) {
    console.log(`mobile: the emulator is in use (${tilde(LOCK)}); waiting for it...`);
    r = spawnSync("flock", args, {
      stdio: "inherit",
      env: { ...process.env, MOBILE_E2E_LOCK_WAIT_FROM: String(Date.now()) },
    });
  }
  if (r.error) throw r.error;
  process.exit(r.status ?? 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) main();
