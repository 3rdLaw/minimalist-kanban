/**
 * Where the e2e suite's `obsidian` commands go: the owner's running app
 * ("live"), or a throwaway Obsidian this module starts and stops itself
 * ("sandbox", the default once proven — see the caller).
 *
 * Repo-agnostic: the vault name, vault path, plugin id and plugin root all
 * come from the caller, so this file (with obsidian-sandbox-setup.mjs and
 * bridge.ts) is shared verbatim with the sibling plugin repo.
 *
 * The sandbox
 * -----------
 * - Obsidian itself is downloaded by obsidian-launcher (official GitHub
 *   release assets) into ~/.cache/obsidian-e2e/obsidian-cache, pinned to a
 *   version the caller names and E2E_OBSIDIAN_VERSION overrides. It does not
 *   touch the installed Obsidian, its config or its vault list.
 * - It runs with its own --user-data-dir (so its own single-instance lock,
 *   localStorage and vault registry) and its own XDG_RUNTIME_DIR, which is
 *   where Obsidian (1.12.7+) puts the socket its CLI talks to. The
 *   installer's own `obsidian-cli`, pointed at that runtime dir, is therefore
 *   a CLI for the sandbox and nothing else: no app launch per command, so no
 *   window raise, and `plugin:reload` is the CLI's real reload.
 * - Before 1.12.7 there is no CLI. Then a test-only bootstrap plugin starts
 *   bridge.ts's poller inside the sandbox, and the bridge carries every
 *   command, plugin:* included (replicating the CLI's handlers).
 * - The vault is a COPY of `vaultSource` (minus .obsidian/plugins, workspace
 *   files, .trash and any symlink), with the plugin installed from
 *   `pluginRoot`'s built files. A run from a worktree tests that worktree's
 *   build, and the git-tracked vault is never written.
 * - Headless by default (`--ozone-platform=headless`) with the display
 *   variables removed from its environment, so it cannot reach the desktop
 *   at all. Older installers (Electron 28 crashes headless) get a private
 *   Xvfb instead; E2E_SANDBOX_DISPLAY=window shows a normal window.
 * - Never left running: stop() runs from the caller's exit handlers, and a
 *   detached watchdog kills the sandbox's process group and deletes its
 *   directories if the test process dies without running them (SIGKILL).
 *
 * Environment
 * -----------
 *   E2E_TARGET=sandbox|live        which one (the caller picks the default)
 *   E2E_LIVE_CLI=<path>|obsidian   live: the app's obsidian-cli (found on PATH
 *                                  or in the snap by default), or "obsidian"
 *                                  for the launcher plus the bridge
 *   E2E_OBSIDIAN_VERSION=1.12.7    sandbox app version, or "latest"/"earliest"
 *   E2E_OBSIDIAN_INSTALLER=...     installer version (default: same as app,
 *                                  falling back to the latest compatible)
 *   E2E_SANDBOX_DISPLAY=headless|xvfb|window
 *                                  default: headless where the installer
 *                                  supports it (1.12.7+), else a private Xvfb
 *   E2E_SANDBOX_KEEP=1             leave the sandbox's files behind (the
 *                                  process is still stopped), for debugging
 *   E2E_SANDBOX_ARGS="..."         extra Electron switches, e.g.
 *                                  --remote-debugging-port=9333
 */

import { execFileSync, spawn } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { bridgeBootstrapPlugin, type BridgeOptions } from "./bridge";

export interface ObsidianTarget {
  kind: "live" | "sandbox";
  /** Shell command prefix for the CLI; callers append `vault="..." <command>`. */
  cli: string;
  /** Environment to run `cli` with. */
  env: NodeJS.ProcessEnv;
  /** Pass to initBridge(): how (and whether) bridge.ts reaches this target. */
  bridgeOptions: BridgeOptions;
  /** One line for the log: what is being tested. */
  description: string;
  /** Stop the target if this module started it. Synchronous, idempotent, never throws. */
  stop(): void;
}

export interface TargetOptions {
  /** Vault name the suite addresses (`vault=<name>`); the sandbox copy gets this folder name. */
  vaultName: string;
  /** The vault folder to copy into the sandbox. */
  vaultSource: string;
  pluginId: string;
  /** Folder holding the built plugin (main.js, manifest.json, styles.css). */
  pluginRoot: string;
  /** Sandbox app version when E2E_OBSIDIAN_VERSION is unset. */
  defaultAppVersion: string;
  /** "sandbox" or "live" when E2E_TARGET is unset. */
  defaultTarget: "sandbox" | "live";
}

const PLUGIN_FILES = ["main.js", "manifest.json", "styles.css"];
const CACHE_DIR = path.join(os.homedir(), ".cache", "obsidian-e2e", "obsidian-cache");
const READY_TIMEOUT_MS = 60_000;
const STOP_GRACE_MS = 3_000;

/** Block without a process (same trick as bridge.ts's nap). */
function nap(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** a >= b for dotted numeric versions. */
function versionAtLeast(a: string, b: string): boolean {
  const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return true;
}

export function openTarget(opts: TargetOptions): ObsidianTarget {
  const kind = (process.env.E2E_TARGET ?? opts.defaultTarget).toLowerCase();
  if (kind === "live") {
    const socketCli = liveSocketCli(opts.vaultName);
    if (socketCli) {
      return {
        kind: "live",
        cli: shq(socketCli),
        env: process.env,
        // As in the sandbox: a socket client launches nothing, so it never
        // takes focus, and it is faster than the bridge's file poller.
        bridgeOptions: { cli: shq(socketCli), env: process.env, disabled: true },
        description: `live: the running Obsidian's vault "${opts.vaultName}" (${socketCli})`,
        stop: () => {},
      };
    }
    return {
      kind: "live",
      cli: "obsidian",
      env: process.env,
      bridgeOptions: { cli: "obsidian", env: process.env },
      description: `live: the running Obsidian's vault "${opts.vaultName}" (\`obsidian\` launcher, with the bridge)`,
      stop: () => {},
    };
  }
  if (kind !== "sandbox") throw new Error(`E2E_TARGET must be "sandbox" or "live", not "${kind}"`);
  return startSandbox(opts);
}

/**
 * The running app's `obsidian-cli` for the live target, or null to use the
 * `obsidian` launcher (and the bridge) as before.
 *
 * From 1.12.7 the app listens on a socket in XDG_RUNTIME_DIR and its install
 * ships `obsidian-cli`, a client for it (~10ms a call, no process started in
 * the app, so no focus taken). The launcher instead starts a whole app
 * process per command that hands it over and quits (~700ms through snap,
 * ~770ms through flatpak, taking focus). Measured on 1.15.1 as a classic
 * snap: the socket is in the session's runtime dir and the snap's client
 * reaches it with no display variables set. An install that keeps the
 * socket elsewhere (a flatpak's own runtime dir, say) is not found, and the
 * launcher is used.
 *
 * E2E_LIVE_CLI names the client (a path), or "obsidian" for the launcher.
 * Otherwise this tries `obsidian-cli` on PATH, then the snap's. A client
 * counts only if it answers `version`. The vault need not be open: the first
 * command opens it, and until its window has loaded, commands other than
 * app-level ones fail ("Command ... not found"), so this waits for `eval`.
 */
function liveSocketCli(vaultName: string): string | null {
  const forced = process.env.E2E_LIVE_CLI;
  if (forced === "obsidian") return null;
  const candidates = forced
    ? [forced]
    : [
        ...(process.env.PATH ?? "").split(":").filter(Boolean).map((d) => path.join(d, "obsidian-cli")),
        "/snap/obsidian/current/app/obsidian-cli",
      ];
  const run = (cli: string, args: string[]): string => {
    try {
      return execFileSync(cli, args, { encoding: "utf-8", timeout: 5_000, stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      return "";
    }
  };
  const cli = candidates.find((c) => fs.existsSync(c) && /^\d+\.\d+/.test(run(c, ["version"]).trim()));
  if (!cli) {
    if (forced) throw new Error(`E2E_LIVE_CLI=${forced}: it does not answer \`version\`. Is Obsidian running?`);
    return null;
  }
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let last = "";
  while (Date.now() < deadline) {
    last = run(cli, [`vault=${vaultName}`, "eval", "code=1"]).trim();
    if (last === "=> 1") return cli;
    nap(250);
  }
  throw new Error(
    `live: ${cli} reaches the running Obsidian, but vault "${vaultName}" did not answer within ` +
    `${READY_TIMEOUT_MS / 1000}s (last reply: ${JSON.stringify(last)}). Is it registered in that app?`,
  );
}

/**
 * Whether the sandbox is running, judged by its main process (the group
 * leader). Not kill(-pgid, 0): the main process is this process's child, and
 * a synchronous suite never reaps it, so once it exits it stays a zombie that
 * still holds the group — and kill(..., 0) succeeds on a zombie.
 */
function groupAlive(pgid: number): boolean {
  try {
    return !/^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${pgid}/stat`, "utf-8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
  }
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Any process left in the group, zombies aside (renderers can outlive the main process). */
function anyInGroup(pgid: number): boolean {
  try {
    for (const d of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(d)) continue;
      try {
        const stat = fs.readFileSync(`/proc/${d}/stat`, "utf-8");
        const m = /^\d+ \(.*\) (\S) \d+ (\d+)/.exec(stat);
        if (m && m[1] !== "Z" && Number(m[2]) === pgid) return true;
      } catch { /* exited while listing */ }
    }
    return false;
  } catch {
    return groupAlive(pgid);
  }
}

function startSandbox(opts: TargetOptions): ObsidianTarget {
  const appVersion = process.env.E2E_OBSIDIAN_VERSION ?? opts.defaultAppVersion;
  const installerVersion = process.env.E2E_OBSIDIAN_INSTALLER ?? appVersion;
  const keep = Boolean(process.env.E2E_SANDBOX_KEEP);

  for (const f of PLUGIN_FILES) {
    if (!fs.existsSync(path.join(opts.pluginRoot, f))) {
      throw new Error(`sandbox: ${path.join(opts.pluginRoot, f)} is missing — run the build first`);
    }
  }

  // Short root under the temp dir: the CLI socket lives in it, and a unix
  // socket path must stay under ~108 bytes.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `obsidian-e2e-${opts.vaultName.slice(0, 20)}-`));
  const dirs = [root];
  const vault = path.join(root, opts.vaultName);
  const runDir = path.join(root, "run");
  fs.mkdirSync(runDir, { mode: 0o700 });

  let pgid = 0;
  /** Other processes the sandbox owns (Xvfb). */
  const extraPids: number[] = [];
  let stopped = false;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    try {
      if (pgid && anyInGroup(pgid)) {
        try { process.kill(-pgid, "SIGTERM"); } catch { /* gone */ }
        const deadline = Date.now() + STOP_GRACE_MS;
        while (anyInGroup(pgid) && Date.now() < deadline) nap(50);
        if (anyInGroup(pgid)) {
          try { process.kill(-pgid, "SIGKILL"); } catch { /* gone */ }
        }
      }
      // After Obsidian: an X server pulled out from under it can hang it.
      for (const pid of extraPids) {
        try { process.kill(pid, "SIGTERM"); } catch { /* gone */ }
        const deadline = Date.now() + STOP_GRACE_MS;
        while (groupAlive(pid) && Date.now() < deadline) nap(50);
        try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
      }
    } catch { /* best effort */ }
    if (!keep) {
      for (const d of dirs) {
        try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ }
      }
    }
  };

  try {
    // The vault copy: everything but per-machine state and symlinks. A plugin
    // dir in the source is typically a symlink to some checkout; copying it
    // and then installing into it would write THROUGH it.
    fs.cpSync(opts.vaultSource, vault, {
      recursive: true,
      filter: (src) => {
        if (fs.lstatSync(src).isSymbolicLink()) return false;
        const rel = path.relative(opts.vaultSource, src).split(path.sep).join("/");
        return !/^\.obsidian\/(plugins|workspace[^/]*\.json)$|^\.trash$/.test(rel);
      },
    });
    const pluginDir = path.join(vault, ".obsidian", "plugins", opts.pluginId);
    fs.mkdirSync(pluginDir, { recursive: true });
    for (const f of PLUGIN_FILES) fs.copyFileSync(path.join(opts.pluginRoot, f), path.join(pluginDir, f));
    const enabledPath = path.join(vault, ".obsidian", "community-plugins.json");
    let enabled: string[] = [];
    try { enabled = JSON.parse(fs.readFileSync(enabledPath, "utf-8")) as string[]; } catch { /* none yet */ }
    if (!enabled.includes(opts.pluginId)) enabled.push(opts.pluginId);
    fs.writeFileSync(enabledPath, JSON.stringify(enabled, null, 2));

    // Download (first use of a version only) and build the config dir.
    const setup = JSON.parse(execFileSync(
      process.execPath,
      [path.join(__dirname, "obsidian-sandbox-setup.mjs"), JSON.stringify({ appVersion, installerVersion, vault, cacheDir: CACHE_DIR })],
      { encoding: "utf-8", stdio: ["ignore", "pipe", "inherit"], timeout: 15 * 60_000 },
    ).trim().split("\n").pop()!) as { appVersion: string; installerVersion: string; installer: string; configDir: string };
    dirs.push(setup.configDir);

    const cliBin = path.join(path.dirname(setup.installer), "obsidian-cli");
    // The CLI needs both halves: the installer's client binary and the app's
    // socket server, which arrived together in 1.12.7.
    const hasCli = fs.existsSync(cliBin) && versionAtLeast(setup.appVersion, "1.12.7");
    const bridgeDir = path.join(root, "bridge");
    if (!hasCli) {
      fs.mkdirSync(bridgeDir);
      const boot = bridgeBootstrapPlugin(bridgeDir, opts.pluginId);
      const bootDir = path.join(vault, ".obsidian", "plugins", "e2e-bridge-bootstrap");
      fs.mkdirSync(bootDir, { recursive: true });
      fs.writeFileSync(path.join(bootDir, "manifest.json"), boot.manifest);
      fs.writeFileSync(path.join(bootDir, "main.js"), boot.main);
      enabled.push("e2e-bridge-bootstrap");
      fs.writeFileSync(enabledPath, JSON.stringify(enabled, null, 2));
    }

    // Headless needs a recent Electron: installer 1.6.2's Electron 28
    // segfaults under --ozone-platform=headless. Those (the same installers
    // that have no CLI) get a private Xvfb by default instead.
    const display = (process.env.E2E_SANDBOX_DISPLAY ?? (hasCli ? "headless" : "xvfb")).toLowerCase();
    const args = [`--user-data-dir=${setup.configDir}`, "--no-sandbox"];
    const env: NodeJS.ProcessEnv = { ...process.env, XDG_RUNTIME_DIR: runDir };
    const offDesktop = (): void => {
      // A sandbox off the desktop cannot reach it even by accident: no
      // display variables, and no session bus either.
      // XDG_SESSION_TYPE=wayland alone makes recent Electron pick Wayland.
      for (const k of ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "XDG_SESSION_TYPE"]) delete env[k];
    };
    if (display === "xvfb") {
      offDesktop();
      env.DISPLAY = startXvfb(root, extraPids);
      args.push("--ozone-platform=x11");
    } else if (display === "headless") {
      // 1024x800 is Obsidian's default window; the screen must be larger or
      // the window is clamped to the headless default screen.
      args.push("--ozone-platform=headless", "--ozone-override-screen-size=1600,1000");
      offDesktop();
    } else if (display !== "window") {
      throw new Error(`E2E_SANDBOX_DISPLAY must be "headless", "xvfb" or "window", not "${display}"`);
    } else if (env.WAYLAND_DISPLAY && !env.WAYLAND_DISPLAY.includes("/")) {
      // A relative WAYLAND_DISPLAY resolves against XDG_RUNTIME_DIR, which is
      // now the sandbox's own; keep it pointing at the real compositor.
      env.WAYLAND_DISPLAY = path.join(process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.()}`, env.WAYLAND_DISPLAY);
    }

    // Extra Electron/Chromium switches, e.g. --remote-debugging-port=9333 to
    // look inside a sandbox that never becomes ready.
    if (process.env.E2E_SANDBOX_ARGS) args.push(...process.env.E2E_SANDBOX_ARGS.split(/\s+/).filter(Boolean));
    const log = fs.openSync(path.join(root, "obsidian.log"), "w");
    const child = spawn(setup.installer, args, { env, detached: true, stdio: ["ignore", log, log] });
    fs.closeSync(log);
    child.unref();
    if (!child.pid) throw new Error("sandbox: Obsidian did not start");
    pgid = child.pid;

    // The watchdog outlives a SIGKILLed test process: when its parent is
    // gone it stops the sandbox's process group and removes its files.
    const watchdog = spawn(process.execPath, ["-e", WATCHDOG, String(process.pid), String(pgid), JSON.stringify(extraPids), keep ? "" : JSON.stringify(dirs)], {
      detached: true, stdio: "ignore",
    });
    watchdog.unref();

    const cli = hasCli
      ? `XDG_RUNTIME_DIR=${shq(runDir)} ${shq(cliBin)}`
      // Fails every call, loudly: with no CLI the bridge is the only way in.
      : `sh -c 'echo "no Obsidian CLI before 1.12.7, and the bridge did not answer" >&2; exit 1' sh`;
    const probe =
      "JSON.stringify({ ready: app.workspace.layoutReady, plugins: Object.keys(app.plugins.plugins), " +
      "version: require('electron').ipcRenderer.sendSync('version'), electron: process.versions.electron })";
    let running: { version?: string; electron?: string } = {};
    const deadline = Date.now() + READY_TIMEOUT_MS;
    let last = "";
    for (;;) {
      if (!groupAlive(pgid)) {
        throw new Error(`sandbox: Obsidian exited during startup. Log: ${path.join(root, "obsidian.log")}`);
      }
      try {
        if (hasCli) {
          // stderr piped, not inherited: until the app is listening every
          // probe prints "The CLI is unable to find Obsidian..." there. It is
          // kept in `last` for the timeout message instead.
          last = execFileSync(cliBin, [`vault=${opts.vaultName}`, "eval", `code=${probe}`], {
            env, encoding: "utf-8", timeout: 5_000, stdio: ["ignore", "pipe", "pipe"],
          });
          const m = /^=> (.*)$/m.exec(last);
          if (m) {
            const s = JSON.parse(m[1]) as { ready: boolean; plugins: string[]; version: string; electron: string };
            if (s.ready && s.plugins.includes(opts.pluginId)) { running = s; break; }
          }
        } else {
          last = fs.readFileSync(path.join(bridgeDir, "ready.json"), "utf-8");
          const s = JSON.parse(last) as { plugins: string[]; version: string; electron: string };
          if (s.plugins.includes(opts.pluginId)) { running = s; break; }
        }
      } catch (e) {
        const err = e as { stdout?: string; stderr?: string; message: string };
        last = [err.stdout, err.stderr].filter(Boolean).join("\n") || err.message;
      }
      if (Date.now() > deadline) throw new Error(`sandbox: not ready after ${READY_TIMEOUT_MS}ms. Last: ${last.trim()}`);
      nap(200);
    }

    // An installer runs a downloaded app only if it is NEWER than its own
    // bundled one; otherwise it silently runs its own. So "app 1.2.8 on
    // installer 1.15.1" is really 1.15.1, and would pass as 1.2.8.
    const expectedElectron = installerElectron(setup.installerVersion);
    if (running.version !== setup.appVersion || (expectedElectron && running.electron !== expectedElectron)) {
      throw new Error(
        `sandbox: asked for Obsidian ${setup.appVersion} on installer ${setup.installerVersion}` +
        (expectedElectron ? ` (Electron ${expectedElectron})` : "") +
        `, but Obsidian ${running.version ?? "?"} on Electron ${running.electron ?? "?"} started. ` +
        `An installer only loads an app newer than itself, so use an installer no newer than the app ` +
        `(E2E_OBSIDIAN_INSTALLER).`,
      );
    }

    return {
      kind: "sandbox",
      cli,
      env,
      bridgeOptions: hasCli
        // The CLI here is a 14KB socket client (~5ms a call): faster than the
        // bridge's file poller, and exactly the CLI's semantics.
        ? { cli, env, disabled: true }
        : { cli, env, dir: bridgeDir, preinstalled: true, pluginCommands: true },
      description:
        `sandbox: Obsidian ${running.version} (installer ${setup.installerVersion}, Electron ${running.electron}; ` +
        `both checked in the running app), ${display}, ` +
        `${hasCli ? "obsidian-cli" : "no CLI: bridge via bootstrap plugin"}, ` +
        `plugin from ${opts.pluginRoot}, vault copy at ${vault}`,
      stop,
    };
  } catch (e) {
    stop();
    throw e;
  }
}

/** The Electron version an installer ships, from obsidian-launcher's metadata cache; undefined if unknown. */
function installerElectron(installerVersion: string): string | undefined {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, "obsidian-versions.json"), "utf-8")) as {
      versions: { version: string; installers?: { appImage?: { electron?: string } } }[];
    };
    return meta.versions.find((v) => v.version === installerVersion)?.installers?.appImage?.electron;
  } catch {
    return undefined;
  }
}

/**
 * Start a private Xvfb on a free display; returns DISPLAY. Xvfb comes from
 * PATH or Homebrew (`brew install xorg-server`: no root needed).
 */
function startXvfb(root: string, extraPids: number[]): string {
  const candidates = [
    ...(process.env.PATH ?? "").split(":").map((d) => path.join(d, "Xvfb")),
    "/home/linuxbrew/.linuxbrew/bin/Xvfb",
  ];
  const bin = candidates.find((c) => fs.existsSync(c));
  if (!bin) {
    throw new Error("sandbox: E2E_SANDBOX_DISPLAY=xvfb needs Xvfb (e.g. `brew install xorg-server`)");
  }
  // -displayfd: Xvfb picks a free display number and writes it to fd 3.
  const numFile = path.join(root, "xvfb-display");
  const fd3 = fs.openSync(numFile, "w");
  const log = fs.openSync(path.join(root, "xvfb.log"), "w");
  const x = spawn(bin, ["-displayfd", "3", "-screen", "0", "1600x1000x24", "-nolisten", "tcp"], {
    detached: true, stdio: ["ignore", log, log, fd3],
  });
  fs.closeSync(fd3);
  fs.closeSync(log);
  x.unref();
  if (!x.pid) throw new Error("sandbox: Xvfb did not start");
  extraPids.push(x.pid);
  const deadline = Date.now() + 10_000;
  for (;;) {
    const n = fs.readFileSync(numFile, "utf-8").trim();
    if (/^\d+$/.test(n)) return `:${n}`;
    if (Date.now() > deadline || !groupAlive(x.pid)) {
      throw new Error(`sandbox: Xvfb did not report a display. Log: ${path.join(root, "xvfb.log")}`);
    }
    nap(50);
  }
}

/**
 * node -e source: argv = [parentPid, pgid, extraPidsJson, dirsJson]. Waits
 * for the test process to end however it ends; then stops whatever is left
 * of the sandbox (normally nothing: stop() got there first) and removes its
 * directories.
 */
const WATCHDOG = `
const [parent, pgid, extraJson, dirsJson] = process.argv.slice(1).map(String);
const fs = require('fs');
const alive = (pid) => {
  // A killed parent stays a zombie until ITS parent reaps it, and kill(pid, 0)
  // succeeds on a zombie; on Linux, read the state instead.
  if (pid > 0) { try { return !/^\\d+ \\(.*\\) Z/.test(fs.readFileSync('/proc/' + pid + '/stat', 'utf8')); } catch (e) { if (e.code === 'ENOENT') return false; } }
  try { process.kill(pid, 0); return true; } catch { return false; }
};
const clean = () => { for (const d of dirsJson ? JSON.parse(dirsJson) : []) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } process.exit(0); };
const extras = JSON.parse(extraJson || '[]');
const t = setInterval(() => {
  if (alive(Number(parent))) return;
  clearInterval(t);
  const live = alive(-Number(pgid)) || extras.some((p) => alive(p));
  try { process.kill(-Number(pgid), 'SIGTERM'); } catch {}
  setTimeout(() => {
    for (const p of extras) { try { process.kill(p, 'SIGTERM'); } catch {} }
    setTimeout(() => {
      try { process.kill(-Number(pgid), 'SIGKILL'); } catch {}
      for (const p of extras) { try { process.kill(p, 'SIGKILL'); } catch {} }
      clean();
    }, live ? 1000 : 0);
  }, live ? ${STOP_GRACE_MS} : 0);
}, 500);
`;
