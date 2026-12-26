import { execSync } from "child_process";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { App, FileSystemAdapter, MarkdownView, TFile, WorkspaceLeaf } from "obsidian";
import { initBridge, bridgeTry, bridgeEval, stopBridge, bridgeExpectReload, nap } from "./bridge";
import { openTarget } from "./obsidian-target";
import { parseBoard } from "../../src/parser";

/**
 * The renderer's global `app`. It exists ONLY inside functions run in the page
 * by evalFn(); declared here so that page code typechecks against the real
 * Obsidian typings. Referencing it anywhere else is a ReferenceError at runtime.
 */
declare const app: App;

/** Obsidian internals the tests reach for, which the public typings leave out. */
interface AppInternals {
  emulateMobile(on: boolean): void;
  updateFontSize(): void;
  setBaseFontSize?(px: number): void;
  vault: { getConfig(key: string): unknown; setConfig(key: string, value: unknown): void };
  plugins: {
    plugins: Record<string, { settings: Record<string, unknown>; saveSettings(): Promise<void>; addCardDraft?: string }>;
  };
  /** The settings window. Its tab's DOM is reached through these objects. */
  setting: {
    open(): void;
    close(): void;
    openTabById(id: string): unknown;
    activeTab: { id: string; containerEl: HTMLElement } | null;
    containerEl: HTMLElement;
  };
  internalPlugins: {
    getEnabledPluginById(id: "bookmarks"): {
      items: { path?: string }[];
      addItem(item: { type: "file"; ctime: number; path: string }): void;
      removeItem(item: { path?: string }): void;
    } | null;
  };
  commands: {
    executeCommandById(id: string): boolean;
    commands: Record<string, { id: string; name: string; checkCallback?(checking: boolean): boolean | void }>;
  };
}

/** A workspace leaf's internal id, which the public typings leave out. */
type LeafWithId = WorkspaceLeaf & { id: string };

/** A DOM element the tests tag with an expando to detect a remount. */
type Probed = HTMLTextAreaElement & { __kbProbe?: boolean };

const VAULT_DEFAULT = "minimalist-kanban-vault";
const VAULT = process.env.OBSIDIAN_E2E_VAULT || VAULT_DEFAULT;
const PLUGIN_ID = "minimalist-kanban";
const REPO_ROOT = path.resolve(__dirname, "..", "..");

/**
 * The Obsidian version a sandbox run uses unless E2E_OBSIDIAN_VERSION says
 * otherwise. Pinned so a run is reproducible; raise it now and then, or a
 * change in Obsidian goes unnoticed here (it was 1.12.7 until 1.15.1's reading
 * of `%%%` had been out for some time). The oldest that needs no Xvfb is
 * 1.12.7, the first whose installer ships the `obsidian-cli`.
 */
const SANDBOX_OBSIDIAN_VERSION = "1.15.1";

/**
 * "sandbox" or "live" when E2E_TARGET is unset. Sandbox: it tests THIS
 * checkout's build without touching the owner's app, and was green in
 * consecutive full runs on 1.12.7 before becoming the default.
 */
const DEFAULT_TARGET: "sandbox" | "live" = "sandbox";

/**
 * The sandbox installs the plugin from this checkout's built files, and
 * main.js is gitignored here: fail before starting anything if it is missing
 * or older than the source it is built from, rather than test a stale build.
 */
function assertFreshBuild(): void {
  const main = path.join(REPO_ROOT, "main.js");
  if (!fs.existsSync(main)) {
    throw new Error(`${main} is missing. Run \`npm run build\` first: the sandbox tests this checkout's build.`);
  }
  const built = fs.statSync(main).mtimeMs;
  const newest = (dir: string): { file: string; mtime: number } => {
    let best = { file: "", mtime: 0 };
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      const c = e.isDirectory() ? newest(f) : { file: f, mtime: fs.statSync(f).mtimeMs };
      if (c.mtime > best.mtime) best = c;
    }
    return best;
  };
  const src = newest(path.join(REPO_ROOT, "src"));
  if (src.mtime > built) {
    throw new Error(
      `${main} is older than ${src.file}. Run \`npm run build\` first: the sandbox ` +
      `tests this checkout's build, and would otherwise test a stale one.`
    );
  }
}

if ((process.env.E2E_TARGET ?? DEFAULT_TARGET).toLowerCase() === "sandbox") {
  try {
    assertFreshBuild();
  } catch (e) {
    console.error(`\n  ${(e as Error).message}\n`);
    process.exit(1);
  }
}

const TARGET = openTarget({
  vaultName: VAULT,
  vaultSource: path.join(__dirname, VAULT_DEFAULT),
  pluginId: PLUGIN_ID,
  pluginRoot: REPO_ROOT,
  defaultAppVersion: SANDBOX_OBSIDIAN_VERSION,
  defaultTarget: DEFAULT_TARGET,
});
// Normal end, process.exit() and an uncaught exception all emit "exit". A
// signal or SIGKILL does not: the target's watchdog stops the sandbox then.
process.on("exit", () => TARGET.stop());
initBridge(VAULT, TARGET.bridgeOptions);
const SANDBOX = TARGET.kind === "sandbox";

// Say up front what is being driven, so a run against the owner's real app is
// obvious in the log.
console.log(`\n  minimalist-kanban e2e — vault "${VAULT}"\n  ${TARGET.description}`);
const TEST_FILE = "E2E Sanity Test";
const TEST_PATH = `${TEST_FILE}.md`;

const KANBAN_CONTENT = [
  "---",
  "kanban-plugin: board",
  "---",
  "",
  "## To Do",
  "- Buy milk",
  "- Walk the dog",
  "",
  "## In Progress",
  "- Write tests",
  "",
  "## Done",
  "",
].join("\\n");

// ── CLI helpers ─────────────────────────────────────────

function cli(cmd: string, retries = 3): string {
  // eval and dev:dom go through the in-renderer bridge, which needs no process
  // and so never raises the window. It returns null when it cannot serve a
  // command — or cannot be reached — and this falls through to the CLI
  // unchanged. See bridge.ts.
  const bridged = bridgeTry(cmd);
  if (bridged !== null) return bridged;
  return cliProcess(cmd, retries);
}

/** The CLI path only: one `obsidian` launch per attempt, never the bridge. */
function cliProcess(cmd: string, retries = 3): string {
  const full = `${TARGET.cli} vault="${VAULT}" ${cmd}`;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return execSync(full, { encoding: "utf-8", timeout: 15_000, env: TARGET.env }).trim();
    } catch (err: any) {
      const stderr = err.stderr?.toString().trim() ?? "";
      const stdout = err.stdout?.toString().trim() ?? "";
      // The `obsidian` CLI never exits non-zero. A bad vault, an unknown
      // subcommand, a missing path, a syntax error in `eval`, even an exception
      // thrown inside `eval` all come back rc=0 with "Error: ..." on stdout. So
      // execSync only throws for transport-level failures, and they arrive in
      // at least three shapes:
      //
      //   crashed helper       stderr carries zypak / SIGABRT / Aborting
      //   timed out            code ETIMEDOUT, signal SIGTERM, output EMPTY
      //   silent non-zero exit status set, code/signal unset, output EMPTY
      //
      // Deciding retries by matching stderr TEXT only ever caught the first
      // shape; the other two carry no text and failed their test on the first
      // blip. Because every application-level outcome is rc=0 + text, ANY throw
      // here is transport-level and worth retrying. See flake pattern 1.
      const timedOut = err.code === "ETIMEDOUT" || err.signal === "SIGTERM" || err.signal === "SIGKILL";
      if (attempt < retries) {
        // A timeout means the app was busy; give it longer than a crash would.
        // Genuinely time-based: a backoff before retrying a launch, with no
        // condition to poll for.
        sleep(timedOut ? 2000 : 300);
        continue;
      }
      throw new Error(
        `CLI failed after ${retries + 1} attempts: ${full}\n` +
        `status: ${err.status ?? "(none)"}  code: ${err.code ?? "(none)"}  ` +
        `signal: ${err.signal ?? "(none)"}\n` +
        `message: ${err.message ?? "(none)"}\n` +
        `stdout: ${stdout}\nstderr: ${stderr}`
      );
    }
  }
  throw new Error(`CLI failed after retries: ${full}`);
}

function evaluate(code: string): string {
  const escaped = code.replace(/"/g, '\\"');
  return cli(`eval code="${escaped}"`);
}

/**
 * Run `fn(...args)` in the renderer and return its result, typed.
 *
 * Preferred over evaluate() for new code: the page code is a real function, so
 * it is typechecked (`app` and `document` resolve to the real Obsidian and DOM
 * types) and needs no string concatenation or `\"` escaping. Rules:
 *
 *   - `fn` is shipped as SOURCE (`fn.toString()`), so it must not close over
 *     anything from this file. Pass what it needs as `args`; they and the
 *     return value must survive JSON (no elements, functions or undefined in
 *     arrays). Type-only casts are fine, since they vanish at compile time.
 *   - Synchronous only. The eval transport drops a promise that takes real
 *     time (bridge.ts reproduces the CLI there), so a returned promise throws
 *     here rather than silently reading as undefined. To wait for something
 *     async, start it from one call and poll for its effect with waitUntil().
 *   - Nested functions are fine: tsx/esbuild rewrites them to
 *     `__name(fn, "name")` calls, and the page has no `__name`, so the
 *     wrapper defines a pass-through one.
 *
 * Throws if the page function throws, with the renderer's message.
 */
function evalFn<A extends unknown[], R>(fn: (...args: A) => R, ...args: A): R {
  const src =
    "(() => { const __name = (f) => f;" +
    ` const r = (${fn.toString()})(...${JSON.stringify(args)});` +
    " if (r && typeof r.then === 'function')" +
    "   throw new Error('evalFn: the page function returned a promise; only synchronous functions are supported');" +
    " return JSON.stringify({ v: r }); })()";
  let out = bridgeEval(src);
  if (out === null) {
    // CLI fallback. Unlike evaluate(), escape everything `sh` treats specially
    // inside double quotes: function source can hold backticks and `${`, and
    // JSON args can hold `\"`. This bypasses bridgeTry(), whose unescaping
    // undoes only `\"`, so the two escapings never meet.
    out = cliProcess(`eval code="${src.replace(/[\\"$`]/g, "\\$&")}"`);
  }
  const value = evalResult(out);
  if (!value.startsWith("=> ")) {
    throw new Error(`evalFn(${fn.name || "anonymous"}) failed in the renderer: ${out}`);
  }
  return (JSON.parse(value.slice(3)) as { v: R }).v;
}

/**
 * An eval's output from its result on. The real CLI relays the page's console
 * output during the eval AHEAD of the result ("[error] ...\n=> ..."); the
 * bridge never did. A result can span lines (the CLI indents objects), so this
 * keeps everything from the first "=> " / "Error:" line.
 */
function evalResult(out: string): string {
  const lines = out.split("\n");
  const at = lines.findIndex((l) => l.startsWith("=> ") || l === "=>" || l.startsWith("Error:"));
  return at <= 0 ? out : lines.slice(at).join("\n");
}

/**
 * Block for `ms` without spawning anything. Only for waits that are genuinely
 * about time (a backoff, or waiting out a debounce to prove nothing happens);
 * anything waiting for a condition polls it with waitUntil()/waitFor().
 */
function sleep(ms: number) {
  nap(ms);
}

/**
 * Interval between polls. A bridged call costs ~24ms, so polling every 500ms
 * (as this used to) added up to half a second to every wait for nothing.
 */
const POLL_MS = 40;

/**
 * Poll `probe()` until `predicate` accepts its result, and return that result.
 * A probe that throws counts as "not yet". The final probe after the deadline
 * is allowed to throw, so a timeout reports the real error if there is one.
 */
function waitUntil<T>(
  probe: () => T,
  predicate: (value: T) => boolean,
  timeoutMs = 5000
): T {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const result = probe();
      if (predicate(result)) return result;
    } catch {
      // keep trying
    }
    nap(POLL_MS);
  }
  const result = probe();
  if (predicate(result)) return result;
  throw new Error(
    `waitFor timed out after ${timeoutMs}ms. Last output: ` +
    (typeof result === "string" ? result : JSON.stringify(result))
  );
}

function waitFor(
  cmd: string,
  predicate: (output: string) => boolean,
  timeoutMs = 5000
): string {
  return waitUntil(() => cli(cmd), predicate, timeoutMs);
}

function waitForDom(selector: string, expected: string, timeoutMs = 5000) {
  return waitFor(
    `dev:dom selector="${selector}" total`,
    (out) => out.includes(expected),
    timeoutMs
  );
}

/** Poll `read` until file content satisfies the predicate (requestSave debounce is ~2s) */
function waitForFile(
  predicate: (content: string) => boolean,
  timeoutMs = 5000
): string {
  return waitFor(
    `read path="${TEST_PATH}"`,
    predicate,
    timeoutMs
  );
}

function domTotal(selector: string): string {
  return cli(`dev:dom selector="${selector}" total`);
}

function domTextAll(selector: string): string {
  return cli(`dev:dom selector="${selector}" text all`);
}

// The run shares one leaf — "the host leaf". Switching a file into an existing
// leaf never raises the OS window, but the CLI's `create ... open` always
// does, once per board, which stole focus repeatedly during a run and let a
// stray click break whichever test was mid-flight.
//
// Bootstrapping still needs one activating open, so a run raises the window
// exactly once instead of once per board.
//
// A board leaf's view type flips from "markdown" to "kanban-board" via the
// plugin's setViewState redirect, so the host leaf is looked up under both.
const HOST_NOTE = "_e2e_host";
const HOST_PATH = `${HOST_NOTE}.md`;

/**
 * Show `path` in the host leaf without activating it, so the OS window is
 * never raised. Polls because `create` returns before the vault registers the
 * file, and openFile needs the TFile.
 *
 * This waits on the vault's file registry, NOT metadataCache — tests that
 * deliberately open a brand-new board still exercise the redirect's
 * content-read fallback.
 */
function showInHostLeaf(path: string): void {
  const step = (target: string): "ok" | "no-leaf" | "no-file" | "opening" => {
    const leaves: WorkspaceLeaf[] = [];
    app.workspace.iterateAllLeaves((l) => {
      const t = l.view && l.view.getViewType ? l.view.getViewType() : "";
      if (t === "markdown" || t === "kanban-board") leaves.push(l);
    });
    const leaf = leaves.find((l) => l.view.containerEl.offsetParent !== null) ?? leaves[0];
    if (!leaf) return "no-leaf";
    const file = app.vault.getAbstractFileByPath(target);
    if (!file) return "no-file";
    // openFile is async, so report success only once the view has actually
    // switched — otherwise callers race it. Re-entrant: a second poll won't
    // re-open. Both MarkdownView and KanbanView expose `file`.
    const shown = (leaf.view as { file?: TFile | null }).file;
    if (shown && shown.path === target) return "ok";
    void leaf.openFile(file as TFile, { active: false });
    return "opening";
  };
  let out: string;
  try {
    out = waitUntil(
      () => evalFn(step, path),
      (o) => o === "ok" || o === "no-leaf",
      8000
    );
  } catch (err: any) {
    // 'no-file' stays out of the predicate on purpose: create returns before
    // the vault indexes the file, so a transient 'no-file' must keep polling.
    // But it is also the one reply that can never become 'ok' by itself, so if
    // the poll ran out while still seeing it, report THAT rather than the
    // generic timeout — which names the symptom and leaves the cause (the file
    // was never created) out entirely.
    if (String(err.message).includes("no-file")) {
      throw new Error(
        `showInHostLeaf("${path}"): vault still had no such file after 8000ms. ` +
        `It was deleted, or the create that should have made it never landed ` +
        `on this path.`
      );
    }
    throw err;
  }
  if (out.includes("no-leaf")) {
    // Nothing to reuse — bootstrap with an activating open. Expected only at
    // suite start; mid-run it means a leaf was torn down unexpectedly.
    cli(`open path="${path}"`);
  }
}

/**
 * Open the shared host leaf. The only window-raise in a run.
 *
 * The note is a COMMITTED FIXTURE, not created here. `create` does not fail on
 * a name that is taken — it succeeds having made "_e2e_host 1.md" instead
 * (flake pattern 1) — so creating it each run meant any run that started with the
 * note still present, i.e. any run killed before its cleanup, orphaned another
 * numbered copy into this git-tracked vault. Committing it removes the failure
 * mode rather than guarding it: there is no create left to duplicate, and
 * nothing to delete at the end of a run.
 */
function bootstrapHostLeaf() {
  // Still polled: the fixture is on disk from the start, but the vault's file
  // registry populates asynchronously and `open` needs the TFile.
  waitFor(
    `eval code="app.vault.getAbstractFileByPath('${HOST_PATH}') ? 'indexed' : 'waiting'"`,
    (out) => out.includes("indexed"),
    8000
  );
  cli(`open path="${HOST_PATH}"`);
}

function cleanup() {
  try {
    cli(`delete path="${TEST_PATH}" permanent`);
  } catch {
    // file doesn't exist
  }
}

// ── Per-test state hygiene ──────────────────────────────

/**
 * Put the plugin's settings in a known state before anything runs.
 *
 * They persist to the plugin's data.json, which is NOT tracked in git — so
 * whatever the last run happened to leave there silently decided how this run
 * behaves. Pinning them here means a suite result depends on the suite, not on
 * the machine it runs on. Tests that need a setting on still set it themselves.
 */
function resetPluginSettings(): void {
  evalFn(() => {
    const p = (app as unknown as AppInternals).plugins.plugins["minimalist-kanban"];
    Object.assign(p.settings, {
      showCheckboxes: false, showArchive: false, enterNewline: false, prependCards: false,
      mobileEnterNewline: false,
    });
    void p.saveSettings();
  });
}

/**
 * Every note the suite has created, deleted at the end of a run.
 *
 * Deliberately NOT deleted per test: setup overwrites (createNote deletes
 * first), and deleting a file the host leaf is showing can tear the leaf down.
 * This is the safety net for the case that actually leaks — a test that throws
 * before reaching its own inline delete.
 */
const createdPaths = new Set<string>();

/**
 * Create a note, and make sure it lands on the path the caller asked for.
 *
 * `create` does not fail on a taken name: it succeeds having made "Name 1.md"
 * (see flake pattern 1), so a leftover from an earlier failure would leave the
 * test reading STALE content with the fresh copy orphaned beside it. Deleting
 * first makes the create deterministic; verifying the reported path catches the
 * case where the delete did not take.
 */
function createNote(name: string, content: string): void {
  const path = `${name}.md`;
  createdPaths.add(path);
  cli(`delete path="${path}" permanent`);
  const out = cli(`create name="${name}" content="${content}"`);
  const made = /Created:\s*(.+)$/m.exec(out)?.[1]?.trim();
  if (made && made !== path) {
    cli(`delete path="${made}" permanent`);
    throw new Error(
      `createNote("${name}"): create landed on "${made}" — the vault still ` +
      `held a copy the delete above did not clear.`
    );
  }
}

/**
 * Dismiss transient UI so a failing test cannot poison the next one.
 *
 * This is what the observed cascade needed: a link-suggest test threw before
 * its closing Escape, leaving the card edit textarea open, and the next test's
 * wait for `.kb-item-edit` then matched the stale one and timed out. Toasts are
 * left alone — they expire on their own, and the tests that assert on
 * `.kb-undo-toast` need the plugin's own bookkeeping intact.
 */
function resetUiState(): void {
  try {
    evalFn(() => {
      document
        .querySelectorAll<HTMLElement>(".kb-item-edit, .kb-lane-title-input, .kb-add-item-input")
        .forEach((el) => {
          el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
          el.blur();
        });
      // Unsent add-card text would otherwise come back as a draft notice when
      // the next test replaces the file under the open view.
      document.querySelectorAll<HTMLTextAreaElement>(".kb-add-item-input").forEach((el) => {
        el.value = "";
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
      document.querySelectorAll<HTMLElement>(".kb-draft-dismiss").forEach((b) => b.click());
      // Obsidian's context menu is appended to body and survives a failed click
      document.querySelectorAll(".menu").forEach((m) => m.remove());
      // A dialog a failed test left open, and the text it would keep.
      document.querySelectorAll<HTMLElement>(".modal-container .modal-bg").forEach((bg) => bg.click());
      const plugin = (app as unknown as AppInternals).plugins.plugins["minimalist-kanban"];
      if (plugin) plugin.addCardDraft = "";
    });
  } catch { /* best effort — never mask the real failure */ }
}

/** JSON map of every lane title to its card titles, for order assertions. */
function laneMap(): string[] {
  return evalFn(() =>
    [...document.querySelectorAll(".kb-lane")].map(
      (l) =>
        l.querySelector(".kb-lane-title")?.textContent + ": " +
        [...l.querySelectorAll(".kb-item-title")].map((i) => i.textContent?.trim()).join(", ")
    )
  );
}

/**
 * An element for synthDrag to act on: the card with this title, or the
 * `index`th match of a CSS selector (default the first).
 */
type DragTarget = { card: string } | { css: string; index?: number };

/** State synthDrag keeps on `window` between its stages. */
type DragWindow = Window & { __drag: HTMLElement; __drop: HTMLElement; __dt: DataTransfer };

/**
 * Synthetic drag-and-drop. SortableJS uses native HTML5 DnD in Electron,
 * which synthetic mouse events alone can't trigger. This staged sequence
 * works: pointerdown arms the element (Sortable sets draggable=true), then
 * dragstart on the draggable, dragenter/dragover/drop on the target, and
 * dragend — each stage in its own eval so Sortable sees separate turns.
 * Between stages it polls for the state SortableJS sets when it has taken the
 * previous one: `sortable-chosen` once pointerdown armed the element, and
 * `sortable-ghost` once its deferred (_nextTick) drag start has run — a
 * dragover that arrives before then is ignored.
 *
 * arm:  element receiving pointerdown (the drag handle, or the card)
 * drag: the draggable element (the lane, or the card)
 * drop: the drop target
 * at: where on the target to drop — "bottom" inserts after a card,
 *     "right" moves a lane past the target lane
 */
function synthDrag(arm: DragTarget, drag: DragTarget, drop: DragTarget, at: "bottom" | "right") {
  evalFn((armT: DragTarget, dragT: DragTarget, dropT: DragTarget) => {
    const find = (t: DragTarget): HTMLElement => {
      const el =
        "card" in t
          ? [...document.querySelectorAll(".kb-item")].find(
              (i) => i.querySelector(".kb-item-title")?.textContent?.trim() === t.card
            )
          : document.querySelectorAll(t.css)[t.index ?? 0];
      if (!el) throw new Error(`synthDrag: no element for ${JSON.stringify(t)}`);
      return el as HTMLElement;
    };
    const w = window as unknown as DragWindow;
    w.__drag = find(dragT);
    w.__drop = find(dropT);
    w.__dt = new DataTransfer();
    const armEl = find(armT);
    const r = armEl.getBoundingClientRect();
    armEl.dispatchEvent(new PointerEvent("pointerdown", {
      bubbles: true, cancelable: true, clientX: r.x + 5, clientY: r.y + 5, button: 0,
    }));
  }, arm, drag, drop);
  waitDragClass("sortable-chosen");
  evalFn(() => {
    const w = window as unknown as DragWindow;
    const r = w.__drag.getBoundingClientRect();
    w.__drag.dispatchEvent(new DragEvent("dragstart", {
      bubbles: true, cancelable: true, clientX: r.x + 10, clientY: r.y + 10, button: 0,
      dataTransfer: w.__dt,
    }));
  });
  waitDragClass("sortable-ghost");
  evalFn((where: "bottom" | "right") => {
    const w = window as unknown as DragWindow;
    const t = w.__drop.getBoundingClientRect();
    const p = where === "bottom"
      ? { x: t.x + t.width / 2, y: t.y + t.height - 2 }
      : { x: t.x + t.width - 5, y: t.y + 20 };
    const o = {
      bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, button: 0,
      dataTransfer: w.__dt,
    };
    w.__drop.dispatchEvent(new DragEvent("dragenter", o));
    w.__drop.dispatchEvent(new DragEvent("dragover", o));
    w.__drop.dispatchEvent(new DragEvent("drop", o));
    w.__drag.dispatchEvent(new DragEvent("dragend", o));
  }, at);
}

/** Poll until synthDrag's dragged element carries `cls`. */
function waitDragClass(cls: string): void {
  waitUntil(
    () => evalFn((c: string) =>
      !!(window as unknown as DragWindow).__drag?.classList.contains(c), cls),
    (has) => has,
    3000
  );
}

function findCard(title: string): string {
  return `[...document.querySelectorAll('.kb-item')].find(i => i.querySelector('.kb-item-title')?.textContent.trim() === '${title}')`;
}

function createBoard() {
  createNote(TEST_FILE, KANBAN_CONTENT);
  showInHostLeaf(TEST_PATH);
  waitForDom(".kb-lane", "3", 8000);
}

/**
 * Click the open menu's item called `label`, polling until the menu shows it,
 * so callers need not guess how long the menu takes to open.
 */
function clickMenuItem(label: string) {
  waitUntil(
    () => evalFn((l: string) => {
      const title = [...document.querySelectorAll(".menu-item-title")].find((el) => el.textContent === l);
      const item = title?.closest<HTMLElement>(".menu-item");
      if (!item) return false;
      item.click();
      return true;
    }, label),
    (clicked) => clicked,
    3000
  );
}

// ── Board setup ─────────────────────────────────────────
// Every test builds the board it needs, unconditionally. Sharing one board
// across a run was convenient but meant a test's meaning depended on which
// tests ran before it: "toggle back restores board" asserted 4 lanes only
// because an earlier test had added one, and the archive tests asserted against
// a lane an earlier test had renamed. Nothing could be run or read in
// isolation, and a failure early in a group cascaded through the rest.
//
// createNote() deletes before creating, so setup is also the teardown of
// whatever the previous test left; the end-of-run sweep clears the files.

const DRAG_CONTENT = [
  "---", "kanban-plugin: board", "---", "",
  "## Alpha", "- card one", "- card two", "",
  "## Beta", "- card three", "",
].join("\\n");

const ACTIONS_CONTENT = [
  "---", "kanban-plugin: board", "---", "",
  "## One", "- alpha", "- beta", "",
  "## Two", "- gamma", "",
].join("\\n");

function setupBoard(file: string, path: string, content: string, lanes: string): void {
  createNote(file, content);
  showInHostLeaf(path);
  waitForDom(".kb-lane", lanes, 8000);
}

const setupDragBoard = () => setupBoard(DRAG_FILE, DRAG_PATH, DRAG_CONTENT, "2");
const setupActionsBoard = () => setupBoard(ACTIONS_FILE, ACTIONS_PATH, ACTIONS_CONTENT, "2");

/**
 * Set a plugin setting and return a restore function, so a test that flips one
 * can put it back in a `finally`.
 *
 * Settings are process-wide: showCheckboxes and showArchive were switched on by
 * one test and switched off by a LATER one, so running either alone left the
 * plugin misconfigured for everything after it.
 */
/**
 * Read where the accepted suggestion ended up, without assuming the editor is
 * still open.
 *
 * Accepting with Enter normally leaves the textarea open, but Item.svelte also
 * treats Enter as submit, so the card can close and commit instead — and then
 * reading `.kb-item-edit`.value threw "Cannot read properties of null", which
 * surfaced as an unparseable-JSON error naming nothing useful. The link text is
 * what the test is actually about, so look for it wherever it landed and report
 * the whole state when it is nowhere.
 */
function cardTextAfterAccept(): { text: string; state: string } {
  const s = evalFn(() => {
    const ta = document.querySelector<HTMLTextAreaElement>(".kb-item-edit");
    const titles = [...document.querySelectorAll(".kb-item-title")].map((e) => e.textContent?.trim() ?? "");
    const suggestions = document.querySelectorAll(".kb-link-suggest .suggestion-title").length;
    return { open: !!ta, value: ta ? ta.value : null, titles, suggestions };
  });
  return {
    // value is null exactly when the editor is closed
    text: s.value ?? s.titles.join(" | "),
    state: JSON.stringify(s),
  };
}

function setPluginSetting(key: string, value: boolean): () => void {
  // Returns the value it replaced, so one call both reads and writes.
  const apply = (v: boolean): boolean =>
    evalFn((k: string, val: boolean) => {
      const p = (app as unknown as AppInternals).plugins.plugins["minimalist-kanban"];
      const was = p.settings[k] === true;
      p.settings[k] = val;
      void p.saveSettings();
      return was;
    }, key, v);
  // Restore what was actually there, not `!value`. Settings persist to the
  // plugin's data.json, which is NOT tracked in git — so assuming the previous
  // value was the opposite let a test that set an already-true setting flip it
  // false for every later run on this machine.
  const previous = apply(value);
  return () => { try { apply(previous); } catch { /* best effort */ } };
}

// ── Failure capture ─────────────────────────────────────

/**
 * Where a failing test's renderer state goes: one directory per run, one file
 * per failed test. Under ~/.cache beside the bridge's files, never in the
 * vault (which is tracked in git, and where a write fires file events).
 */
const FAILURE_DIR = path.join(
  os.homedir(), ".cache", "obsidian-e2e", VAULT, "failures",
  new Date().toISOString().replace(/[:.]/g, "-")
);

/** Cap on the `.kb-board` outerHTML kept in a failure capture. */
const BOARD_HTML_CAP = 20_000;

/**
 * What the renderer looked like at the moment a test failed, run in the page
 * by captureFailure(). Everything a failure message usually leaves out: which
 * view the host leaf ended up in, what was left open, and where focus went.
 */
function pageSnapshot(htmlCap: number) {
  const text = (el: Element, max = 300) => (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  const describe = (el: Element | null) =>
    el
      ? el.tagName.toLowerCase() + (el.id ? `#${el.id}` : "") +
        [...el.classList].map((c) => `.${c}`).join("")
      : null;
  const open = (sel: string) => {
    const els = [...document.querySelectorAll(sel)];
    return { count: els.length, text: els.slice(0, 10).map((e) => text(e)) };
  };
  const leafInfo = (leaf: WorkspaceLeaf | null) =>
    leaf
      ? {
          type: leaf.view?.getViewType?.() ?? null,
          file: (leaf.view as { file?: TFile | null }).file?.path ?? null,
          visible: leaf.view?.containerEl.offsetParent != null,
        }
      : null;
  const leaves: ReturnType<typeof leafInfo>[] = [];
  app.workspace.iterateAllLeaves((l) => { leaves.push(leafInfo(l)); });
  const boards = [...document.querySelectorAll<HTMLElement>(".kb-board")];
  const board = boards.find((b) => b.offsetParent !== null) ?? boards[0];
  const html = board ? board.outerHTML : null;
  const active = document.activeElement;
  return {
    activeLeaf: leafInfo(app.workspace.activeLeaf),
    leaves,
    bodyClasses: [...document.body.classList],
    open: {
      modal: open(".modal"),
      menu: open(".menu"),
      notice: open(".notice"),
      draftNotice: open(".kb-draft-notice"),
      undoToast: open(".kb-undo-toast"),
    },
    editors: [
      ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        ".kb-item-edit, .kb-lane-title-input, .kb-add-item-input"
      ),
    ].map((el) => ({ el: describe(el), value: el.value, focused: el === active })),
    activeElement: active
      ? { el: describe(active), text: text(active, 120), value: (active as HTMLInputElement).value ?? null }
      : null,
    documentHasFocus: document.hasFocus(),
    boards: boards.length,
    boardHtml: html && html.length > htmlCap
      ? `${html.slice(0, htmlCap)}\n<!-- truncated: ${html.length - htmlCap} more chars -->`
      : html,
  };
}

/** State window.__e2eShot moves through while a screenshot is written. */
type ShotWindow = Window & { __e2eShot?: string };

/**
 * Screenshot the renderer into `file`, from inside the page: Electron's
 * webContents.capturePage() reads the compositor, so it neither raises nor
 * focuses the window and spawns nothing. It is async, so this starts it in one
 * call and polls for the result. Returns a short status for the capture file.
 */
function captureScreenshot(file: string): string {
  evalFn((out: string) => {
    const w = window as unknown as ShotWindow;
    w.__e2eShot = "pending";
    // Obsidian exposes Electron's remote module to the renderer.
    const remote = (require("electron") as unknown as {
      remote: { getCurrentWebContents(): { capturePage(): Promise<{ toPNG(): Uint8Array; isEmpty(): boolean }> } };
    }).remote;
    remote.getCurrentWebContents().capturePage().then(
      (img) => {
        if (img.isEmpty()) { w.__e2eShot = "empty (window minimised or hidden?)"; return; }
        (require("fs") as typeof import("fs")).writeFileSync(out, img.toPNG());
        w.__e2eShot = "ok";
      },
      (err: Error) => { w.__e2eShot = `error: ${err.message}`; }
    );
  }, file);
  try {
    return waitUntil(
      () => evalFn(() => (window as unknown as ShotWindow).__e2eShot ?? "missing"),
      (s) => s !== "pending",
      5000
    );
  } catch {
    return "timed out";
  }
}

/** A filename-safe form of a test name. */
function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "test";
}

/**
 * Write what the renderer looked like when `name` failed, and return the path,
 * or null if even that failed. Runs BEFORE resetUiState(), which would
 * otherwise tidy away the open editor or menu that explains the failure.
 *
 * Never throws: a capture that fails must not mask the test's own error, so
 * each part records its own error in the file instead.
 */
function captureFailure(name: string, err: unknown): string | null {
  try {
    fs.mkdirSync(FAILURE_DIR, { recursive: true });
    let base = path.join(FAILURE_DIR, slugify(name));
    for (let n = 2; fs.existsSync(`${base}.json`); n++) base = path.join(FAILURE_DIR, `${slugify(name)}-${n}`);
    let state: unknown;
    try {
      state = evalFn(pageSnapshot, BOARD_HTML_CAP);
    } catch (e) {
      state = { captureError: String((e as Error)?.message ?? e) };
    }
    let screenshot: string;
    try {
      screenshot = captureScreenshot(`${base}.png`);
    } catch (e) {
      screenshot = `error: ${String((e as Error)?.message ?? e)}`;
    }
    fs.writeFileSync(`${base}.json`, JSON.stringify({
      test: name,
      error: String((err as Error)?.message ?? err),
      capturedAt: new Date().toISOString(),
      screenshot: screenshot === "ok" ? `${base}.png` : screenshot,
      state,
    }, null, 2));
    return `${base}.json`;
  } catch {
    return null;
  }
}

// ── Test runner ─────────────────────────────────────────

let passed = 0;
let failed = 0;
let skipped = 0;

/**
 * `E2E="substring" npm run test:e2e` runs only tests whose name contains the
 * substring, case-insensitively. A full sandbox run takes ~45s; one test takes
 * seconds, which matters when iterating on a single failure.
 */
const E2E_FILTER = process.env.E2E?.toLowerCase() ?? "";

// ── Host-note guard ─────────────────────────────────────

/** The host note as the run found it on disk; null if it could not be read. */
let hostBaseline: string | null = null;
/** The host note's path on disk (the vault, or the sandbox's copy of it). */
let hostDiskPath: string | null = null;

function recordHostBaseline(): void {
  try {
    const base = evalFn(() => (app.vault.adapter as FileSystemAdapter).getBasePath?.() ?? null);
    hostDiskPath = base ? path.join(base, HOST_PATH) : null;
    hostBaseline = hostDiskPath ? fs.readFileSync(hostDiskPath, "utf-8") : null;
  } catch {
    hostBaseline = null;
  }
}

/**
 * The host note's text: as an open editor holds it when a leaf has it loaded
 * (so an unsaved edit counts), else as it is on disk. An editor reporting ""
 * reads as not loaded: straight after a leaf switches back, the view reports
 * "" until the file's data arrives, and the fixture is never legitimately
 * empty.
 */
function hostText(): { text: string | null; inEditor: boolean } {
  const inEditor = evalFn((hostPath: string) => {
    const leaf = app.workspace.getLeavesOfType("markdown")
      .find((l) => (l.view as MarkdownView).file?.path === hostPath);
    const text = leaf ? (leaf.view as MarkdownView).getViewData() : "";
    return text === "" ? null : text;
  }, HOST_PATH);
  if (inEditor !== null) return { text: inEditor, inEditor: true };
  try {
    return { text: hostDiskPath ? fs.readFileSync(hostDiskPath, "utf-8") : null, inEditor: false };
  } catch {
    return { text: null, inEditor: false };
  }
}

/**
 * If the host note no longer matches the run's baseline, put it back and say
 * how it differed. The host leaf shows every board in turn, so a stray
 * keystroke while the window is raised (live), or a write that lands in the
 * wrong note, would otherwise end up in the committed fixture unnoticed.
 */
function checkHostNote(): string | null {
  const baseline = hostBaseline;
  if (baseline === null) return null;
  let current: { text: string | null; inEditor: boolean };
  try {
    // A mismatch must persist: a view that is mid-load can briefly disagree.
    waitUntil(hostText, (t) => t.text === null || t.text === baseline, 500);
    return null;
  } catch {
    try { current = hostText(); } catch { return null; }
  }
  if (current.text === null || current.text === baseline) return null;
  const was = baseline.split("\n");
  const now = current.text.split("\n");
  let line = 0;
  while (line < was.length && line < now.length && was[line] === now[line]) line++;
  try {
    evalFn((hostPath: string, content: string) => {
      const leaf = app.workspace.getLeavesOfType("markdown")
        .find((l) => (l.view as MarkdownView).file?.path === hostPath);
      if (leaf) {
        (leaf.view as MarkdownView).editor.setValue(content);
        return;
      }
      const f = app.vault.getAbstractFileByPath(hostPath);
      if (f) void app.vault.modify(f as TFile, content);
    }, HOST_PATH, baseline);
  } catch { /* reported below either way */ }
  return (
    `The host note ${HOST_PATH} changed during this test (or from a write still in flight from the ` +
    `one before), and was put back. A stray keystroke while the window was raised, or a write that ` +
    `landed in the wrong note. First difference at line ${line + 1}:\n` +
    `  was: ${JSON.stringify(was[line] ?? "(end of note)")}\n` +
    `  now: ${JSON.stringify(now[line] ?? "(end of note)")}`
  );
}

/** For the host-note guard: a write can land after the test that caused it. */
let previousTest = "";

function test(name: string, fn: () => void) {
  if (E2E_FILTER && !name.toLowerCase().includes(E2E_FILTER)) {
    skipped++;
    return;
  }
  // PASS/FAIL is printed after cleanup, so a host-note write that lands
  // during cleanup can still fail the test that caused it.
  let failure: string | null = null;
  let artifact: string | null = null;
  try {
    fn();
  } catch (err: unknown) {
    failure = String((err as Error)?.message ?? err);
    // Before resetUiState() below, which tidies away the open editor or menu
    // that may be the whole explanation.
    artifact = captureFailure(name, err);
  } finally {
    // Runs on pass too: a test that returns early can leave an editor open
    // just as easily as one that throws.
    resetUiState();
  }
  let hostChange = checkHostNote();
  if (hostChange && previousTest) hostChange += `\n  (previous test: "${previousTest}")`;
  previousTest = name;
  if (hostChange) {
    failure = failure ? `${failure}\n${hostChange}` : hostChange;
    if (!artifact) artifact = captureFailure(name, new Error(hostChange));
  }
  if (failure === null) {
    console.log(`  PASS  ${name}`);
    passed++;
    return;
  }
  console.log(`  FAIL  ${name}`);
  // Every line, not just the first: cli() puts the failing command on line
  // one and the diagnostic (status/code/signal/message/stdout/stderr) after
  // it, and that is usually the only thing that says WHY a run failed.
  for (const line of failure.split("\n")) console.log(`        ${line}`);
  console.log(`        renderer state: ${artifact ?? "(capture failed)"}`);
  failed++;
}

/**
 * Make the live app's page behave as if its window had OS focus, without
 * taking it (live target only).
 *
 * The live app is a window the maintainer is not looking at, and a renderer
 * without focus differs in ways the tests depend on: `el.focus()` moves
 * `document.activeElement` but fires no `focus` event (so a box gated on its
 * own focus handler never shows its submit button), and Obsidian's
 * `Notice.hide()` detaches the notice only when its exit animation finishes,
 * which it then never does. Measured on the snap's 1.15.1 with
 * `document.hasFocus()` false: 0 focus events, and a hidden notice still in
 * the DOM 2s later; with emulation on, 1 event and gone within 600ms. Under
 * the flatpak the `obsidian` launcher raised the window on every call, which
 * is what kept this hidden. The sandbox's headless window has focus already.
 *
 * Chromium's `Emulation.setFocusEmulationEnabled`, sent through the
 * webContents' own debugger, gives the page focus semantics and leaves the
 * window manager alone. The attachment belongs to the webContents, so it
 * survives `app.emulateMobile()`'s reload. Off detaches the debugger only if
 * this suite attached it.
 */
let focusDebuggerOurs = false;
function emulateLiveFocus(on: boolean): void {
  type Debugger = {
    isAttached(): boolean;
    attach(version: string): void;
    detach(): void;
    sendCommand(method: string, params: object): Promise<unknown>;
  };
  let result: string;
  try {
    result = evalFn((want: boolean, ours: boolean) => {
      const req = (window as unknown as { require: (m: string) => unknown }).require;
      const remote = req("@electron/remote") as { getCurrentWebContents(): { debugger: Debugger } };
      const dbg = remote.getCurrentWebContents().debugger;
      let attached = "";
      if (want && !dbg.isAttached()) {
        dbg.attach("1.3");
        attached = "attached";
      }
      if (!dbg.isAttached()) return "";
      void dbg.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: want }).then(() => {
        if (!want && ours) dbg.detach();
      });
      return attached;
    }, on, focusDebuggerOurs);
  } catch (e) {
    console.log(`  WARNING: focus emulation ${on ? "on" : "off"} failed: ${(e as Error).message}`);
    return;
  }
  if (!on) {
    focusDebuggerOurs = false;
    return;
  }
  if (result === "attached") focusDebuggerOurs = true;
  waitUntil(() => evalFn(() => document.hasFocus()), (f) => f, 3000);
}


/**
 * E2E coverage (E2E_COVERAGE=<dir>, sandbox only; scripts/e2e-coverage.mjs
 * sets it and builds main.js unminified with an inline sourcemap). V8 precise
 * coverage through the webContents' debugger, the one emulateLiveFocus() uses
 * on the live target: started before the plugin is reloaded, so every function
 * of the fresh plugin script is counted, and taken once at the end. Precise
 * coverage keeps every script's counters alive, so the instances that plugin
 * reloads leave behind are in the one snapshot too; the script merges them.
 * Writes coverage.json (Profiler.takePreciseCoverage for the plugin's scripts,
 * with their source). Pauses are skipped: a `debugger` statement must not stop
 * the run.
 *
 * The CDP calls are async and evalFn is synchronous, so each step starts the
 * work in the page, parks the outcome on `window.__e2eCoverage`, and polls.
 */
const COVERAGE_DIR = process.env.E2E_COVERAGE ?? "";
type CoverageState = { __e2eCoverage?: { done: boolean; error?: string; value?: number } };

function coverageStep(step: "start" | "take", outFile: string): number {
  evalFn((step: "start" | "take", outFile: string) => {
    type Dbg = {
      isAttached(): boolean;
      attach(version: string): void;
      sendCommand(method: string, params?: object): Promise<unknown>;
    };
    const w = window as unknown as CoverageState & { require: (m: string) => unknown };
    const remote = w.require("@electron/remote") as { getCurrentWebContents(): { debugger: Dbg } };
    const dbg = remote.getCurrentWebContents().debugger;
    const state: NonNullable<CoverageState["__e2eCoverage"]> = { done: false };
    w.__e2eCoverage = state;
    const run = async (): Promise<number> => {
      if (step === "start") {
        if (!dbg.isAttached()) dbg.attach("1.3");
        // Debugger.enable for getScriptSource at the end. Obsidian evaluates
        // a plugin's main.js with `//# sourceURL=plugin:<id>`: that is the url.
        await dbg.sendCommand("Debugger.enable");
        await dbg.sendCommand("Debugger.setSkipAllPauses", { skip: true });
        await dbg.sendCommand("Profiler.enable");
        await dbg.sendCommand("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
        return 0;
      }
      const { result } = await dbg.sendCommand("Profiler.takePreciseCoverage") as {
        result: { scriptId: string; url: string; functions: unknown[] }[];
      };
      const out: { url: string; source: string | null; functions: unknown[] }[] = [];
      for (const r of result.filter((r) => r.url.startsWith("plugin:"))) {
        // A script from before a window reload (app.emulateMobile) keeps its
        // counts but not its source: null, and the mapping script borrows the
        // wrapper offset from an instance that has one (same main.js).
        let source: string | null = null;
        try {
          ({ scriptSource: source } = await dbg.sendCommand("Debugger.getScriptSource", { scriptId: r.scriptId }) as { scriptSource: string });
        } catch { /* script collected with its context */ }
        out.push({ url: r.url, source, functions: r.functions });
      }
      await dbg.sendCommand("Profiler.stopPreciseCoverage");
      (w.require("fs") as { writeFileSync(p: string, s: string): void }).writeFileSync(outFile, JSON.stringify(out));
      return out.length;
    };
    run().then(
      (value) => { state.value = value; state.done = true; },
      (e: unknown) => { state.error = String(e); state.done = true; },
    );
    return true;
  }, step, outFile);
  const state = waitUntil(
    () => evalFn(() => (window as unknown as CoverageState).__e2eCoverage ?? null),
    (s) => !!s?.done,
    30_000,
  )!;
  if (state.error) throw new Error(`coverage ${step} failed in the renderer: ${state.error}`);
  return state.value ?? 0;
}

// ── Tests ───────────────────────────────────────────────

console.log("\n=== e2e tests ===\n");
if (E2E_FILTER) console.log(`  Filter: "${E2E_FILTER}"\n`);

cleanup();
bootstrapHostLeaf();
if (!SANDBOX) {
  emulateLiveFocus(true);
  // A run that dies before the end must not leave it on either.
  process.on("exit", () => { if (focusDebuggerOurs) emulateLiveFocus(false); });
}
recordHostBaseline();
resetPluginSettings();
if (COVERAGE_DIR) {
  assert.ok(SANDBOX, "E2E_COVERAGE is for the sandbox only: the live target runs another checkout's build");
  fs.mkdirSync(COVERAGE_DIR, { recursive: true });
  coverageStep("start", "");
  cli(`plugin:reload id=${PLUGIN_ID}`);
  waitFor("plugins:enabled", (out) => out.includes(PLUGIN_ID), 8_000);
}

// ── Plugin lifecycle ────────────────────────────────────

test("plugin is enabled", () => {
  const list = cli("plugins:enabled");
  assert.ok(list.includes("minimalist-kanban"), `minimalist-kanban not in enabled plugins`);
});

test("plugin reloads without error", () => {
  cli("plugin:reload id=minimalist-kanban");
});

// ── Board rendering ─────────────────────────────────────

// One board, several assertions about how it renders. These were five separate
// tests, but none of them mutates anything — so as independent tests they would
// each rebuild the same board to assert one line about it. Grouped, the setup
// is paid once and the test still fails at the first thing that is wrong.
test("board renders lanes, titles and cards, and round-trips to file", () => {
  createBoard();

  const content = cli(`read path="${TEST_PATH}"`);
  assert.ok(content.includes("kanban-plugin: board"), "Missing frontmatter");
  assert.ok(content.includes("## To Do"), "Missing To Do lane");

  assert.equal(domTotal(".kb-lane"), "3", "Expected 3 lanes");

  const titles = domTextAll(".kb-lane-title");
  assert.ok(titles.includes("To Do"), `Missing "To Do" in: ${titles}`);
  assert.ok(titles.includes("In Progress"), `Missing "In Progress" in: ${titles}`);
  assert.ok(titles.includes("Done"), `Missing "Done" in: ${titles}`);

  const cards = domTextAll(".kb-item-title");
  for (const card of ["Buy milk", "Walk the dog", "Write tests"]) {
    assert.ok(cards.includes(card), `Missing card "${card}" in: ${cards}`);
    assert.ok(content.includes(card), `Card "${card}" missing from file`);
  }
});

// ── Add a lane ──────────────────────────────────────────

test("clicking '+ Add List' adds a new lane", () => {
  createBoard();
  evaluate("document.querySelector('.kb-add-lane-btn').click()");
  waitForDom(".kb-lane", "4");
  const titles = domTextAll(".kb-lane-title");
  assert.ok(titles.includes("New List"), `Missing "New List" in: ${titles}`);
  // requestSave is debounced ~2s — wait for file to update
  waitForFile((c) => c.includes("## New List"), 5000);
});

// ── Add a card ──────────────────────────────────────────

test("typing in textarea and pressing Enter adds a card", () => {
  createBoard();
  // Target the "Done" lane's textarea (index 2, since Done is 3rd original lane)
  evaluate([
    "const ta = document.querySelectorAll('.kb-add-item-input')[2]",
    "ta.value = 'Card from e2e'",
    "ta.dispatchEvent(new Event('input', {bubbles:true}))",
    "ta.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}))",
  ].join("; "));

  // Wait for the card to appear in DOM
  waitFor(
    'dev:dom selector=".kb-item-title" text all',
    (out) => out.includes("Card from e2e"),
    5000
  );

  // Wait for the file to update, then verify card is under ## Done
  waitForFile((c) => c.includes("Card from e2e"), 5000);
  const content = cli(`read path="${TEST_PATH}"`);
  const doneIdx = content.indexOf("## Done");
  const cardIdx = content.indexOf("Card from e2e");
  assert.ok(cardIdx > doneIdx, "Card should be under ## Done");
});

// ── Delete a card ───────────────────────────────────────

test("deleting a card via context menu removes it", () => {
  createBoard();
  const before = domTextAll(".kb-item-title");
  assert.ok(before.includes("Buy milk"), "Setup: Buy milk should exist");

  // Open the first card's context menu
  evaluate("document.querySelector('.kb-item .kb-menu-btn').click()");

  // Click "Delete card" in the menu
  clickMenuItem("Delete card");

  // Wait for card to disappear from DOM
  waitFor(
    'dev:dom selector=".kb-item-title" text all',
    (out) => !out.includes("Buy milk"),
    5000
  );

  // Wait for file to update
  waitForFile((c) => !c.includes("Buy milk"), 5000);
});

// ── Undo card deletion ──────────────────────────────────

test("undo: deleting a card shows toast, clicking Undo restores card", () => {
  createBoard();
  const before = domTextAll(".kb-item-title");
  assert.ok(before.includes("Walk the dog"), "Setup: Walk the dog should exist");

  // Open the menu for the card whose title is "Walk the dog"
  evaluate([
    "const card = [...document.querySelectorAll('.kb-item')].find(c => c.querySelector('.kb-item-title')?.textContent.trim() === 'Walk the dog')",
    "card.querySelector('.kb-menu-btn').click()",
  ].join("; "));

  clickMenuItem("Delete card");

  // Wait for card to disappear
  waitFor(
    'dev:dom selector=".kb-item-title" text all',
    (out) => !out.includes("Walk the dog"),
    5000
  );

  // Undo toast appears with message and Undo button
  waitForDom(".kb-undo-toast", "1", 3000);
  const toastText = domTextAll(".kb-undo-toast");
  assert.ok(
    toastText.includes("Card deleted"),
    `Toast should mention "Card deleted": ${toastText}`
  );
  assert.equal(domTotal(".kb-undo-btn"), "1", "Undo button should exist");

  // The board draws it at the bottom of its own view, clear of the header
  // (an Obsidian Notice sat over the header on phones).
  const pos = evalFn(() => {
    const toast = document.querySelector(".kb-undo-toast")!;
    const leaf = toast.closest(".workspace-leaf-content");
    const view = toast.closest(".kb-view")?.getBoundingClientRect();
    const header = leaf?.querySelector(".view-header")?.getBoundingClientRect();
    const r = toast.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, height: r.height, viewBottom: view?.bottom ?? null, headerBottom: header?.bottom ?? null };
  });
  assert.ok(pos.viewBottom !== null && pos.headerBottom !== null && pos.height > 0, `toast not in a board view: ${JSON.stringify(pos)}`);
  assert.ok(
    pos.top >= pos.headerBottom! && pos.bottom <= pos.viewBottom! && pos.viewBottom! - pos.bottom <= 40,
    `toast is not at the bottom of the view: ${JSON.stringify(pos)}`
  );

  // Click Undo
  evaluate("document.querySelector('.kb-undo-btn').click()");

  // Card returns to DOM
  waitFor(
    'dev:dom selector=".kb-item-title" text all',
    (out) => out.includes("Walk the dog"),
    3000
  );

  // File content has the card restored
  waitForFile((c) => c.includes("Walk the dog"), 5000);
});

// ── Plugin reload preserves state ───────────────────────

test("plugin reload preserves board state", () => {
  createBoard();
  const beforeCards = domTextAll(".kb-item-title");
  const beforeLanes = domTotal(".kb-lane");

  cli("plugin:reload id=minimalist-kanban");
  waitForDom(".kb-lane", beforeLanes, 8000);

  const afterCards = domTextAll(".kb-item-title");
  assert.equal(afterCards, beforeCards, "Cards should be identical after reload");
});

// ── Toggle Kanban/Markdown view ─────────────────────────

// One round trip rather than two tests: "toggle back" can only mean anything
// after a "toggle away", so as separate tests the second could never stand
// alone — it asserted 4 lanes purely because an earlier test had added one.
test("toggling to markdown view and back restores the board", () => {
  createBoard();

  cli('command id="minimalist-kanban:toggle-kanban-view"');
  // The view switch is async — wait for lanes to disappear
  waitFor(
    'dev:dom selector=".kb-lane" total',
    (out) => out.includes("No elements found"),
    5000
  );
  assert.equal(domTotal(".cm-editor"), "1", "CodeMirror should be visible");

  cli('command id="minimalist-kanban:toggle-kanban-view"');
  waitForDom(".kb-lane", "3", 8000);
  const cards = domTextAll(".kb-item-title");
  assert.ok(cards.includes("Walk the dog"), `Card lost across toggle: ${cards}`);
  assert.ok(cards.includes("Write tests"), `Card lost across toggle: ${cards}`);
});

/**
 * The Markdown view's "Switch to kanban view" action, next to the view's own
 * actions: how many there are, and whether it is drawn like its neighbours.
 */
function toggleActionState() {
  return evalFn(() => {
    const view = app.workspace.getMostRecentLeaf()?.view;
    const actions = view?.containerEl.querySelector(".view-actions");
    const ours = actions?.querySelectorAll<HTMLElement>("[data-kb-toggle]") ?? [];
    const native = [...(actions?.querySelectorAll<HTMLElement>(".view-action") ?? [])].filter(
      (el) => !el.hasAttribute("data-kb-toggle")
    );
    const describe = (el: HTMLElement | undefined) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        tag: el.tagName,
        cls: el.className,
        top: Math.round(r.top),
        height: Math.round(r.height),
        color: cs.color,
        display: cs.display,
      };
    };
    return {
      type: view?.getViewType(),
      count: ours.length,
      ours: describe(ours[0]),
      native: describe(native[native.length - 1]),
    };
  });
}

/** The front view's visible header actions, left to right: the switch, the bookmark, others. */
function headerActionOrder(): { type: string | undefined; order: string[] } {
  return evalFn(() => {
    const view = app.workspace.getMostRecentLeaf()?.view;
    const actions = [...(view?.containerEl.querySelectorAll<HTMLElement>(".view-actions > .view-action") ?? [])];
    return {
      type: view?.getViewType(),
      order: actions.filter((el) => el.offsetParent !== null).map((el) =>
        el.hasAttribute("data-kb-toggle") ? "switch" : el.classList.contains("mod-bookmark") ? "bookmark" : "other"),
    };
  });
}

test("the button that switches views is left of the bookmark in both views, whichever was open first", () => {
  createBoard();
  const bookmark = (on: boolean) => evalFn((path: string, add: boolean) => {
    const plugin = (app as unknown as AppInternals).internalPlugins.getEnabledPluginById("bookmarks");
    if (!plugin) throw new Error("the Bookmarks core plugin is off");
    const item = plugin.items.find((i) => i.path === path);
    if (add && !item) plugin.addItem({ type: "file", ctime: 0, path });
    if (!add && item) plugin.removeItem(item);
  }, TEST_PATH, on);
  bookmark(true);
  try {
    const orders: string[] = [];
    for (const type of ["kanban-board", "markdown", "kanban-board", "markdown"]) {
      if (orders.length > 0) cli('command id="minimalist-kanban:toggle-kanban-view"');
      const now = waitUntil(headerActionOrder, (h) => h.type === type && h.order.includes("bookmark") && h.order.includes("switch"), 5000);
      orders.push(`${type}: ${now.order.slice(0, 2).join(" ")}`);
    }
    assert.deepEqual(orders, orders.map((o) => o.replace(/: .*/, ": switch bookmark")));
  } finally {
    bookmark(false);
    if (headerActionOrder().type === "markdown") cli('command id="minimalist-kanban:toggle-kanban-view"');
    waitForDom(".kb-lane", "3", 8000);
  }
});

test("the Markdown view's switch-to-kanban action looks like the view's own actions", () => {
  createBoard();
  try {
    for (let round = 0; round < 2; round++) {
      cli('command id="minimalist-kanban:toggle-kanban-view"');
      const s = waitUntil(toggleActionState, (st) => st.type === "markdown" && st.count > 0, 5000);
      assert.equal(s.count, 1, `round ${round}: expected one toggle action: ${JSON.stringify(s)}`);
      assert.ok(s.ours && s.native, `round ${round}: actions missing: ${JSON.stringify(s)}`);
      assert.ok(s.ours.cls.split(" ").includes("clickable-icon"), `classes: ${JSON.stringify(s)}`);
      assert.equal(s.ours.top, s.native.top, `misaligned: ${JSON.stringify(s)}`);
      assert.equal(s.ours.height, s.native.height, `size: ${JSON.stringify(s)}`);
      assert.equal(s.ours.color, s.native.color, `colour: ${JSON.stringify(s)}`);
      assert.equal(s.ours.display, s.native.display, `display: ${JSON.stringify(s)}`);
      // Back to the board through the action itself.
      evalFn(() =>
        app.workspace.getMostRecentLeaf()?.view.containerEl
          .querySelector<HTMLElement>(".view-actions [data-kb-toggle]")?.click()
      );
      waitForDom(".kb-lane", "3", 8000);
    }
  } finally {
    resetUiState();
  }
});

// ── Card and list layout ────────────────────────────────

const LAYOUT_FILE = "E2E Layout Test";
const LAYOUT_PATH = `${LAYOUT_FILE}.md`;

/** Lane titles and cards whose rendering the layout tests measure. */
const LAYOUT_CONTENT = [
  "---", "kanban-plugin: board", "---", "",
  "## Supercalifragilisticexpialidocious_unbroken_list_name_without_spaces",
  "- [ ] short",
  "",
  "## Blocks",
  "- [ ] Plain first", "  second line", "  third line",
  "- [ ] Nested list", "  - child a", "  - child b",
  "- [ ] Code block", "  ```js", "  const x = 1;", "  ```",
  "- [ ] > quote in card",
  "- [ ] 1. numbered looking",
  "- [ ] مرحبا بالعالم هذا نص عربي",
  "- [ ] שלום עולם mixed with English",
  "",
  "## Long",
  ...Array.from({ length: 40 }, (_, i) => `- [ ] Card ${i + 1}`),
  "",
].join("\n");

/**
 * Create the layout board and show it. Its content (backticks, `>`, RTL text)
 * would not survive the CLI's shell-quoted `create content=`, so the note is
 * created empty and the text written through the vault API.
 */
function setupLayoutBoard(): void {
  createNote(LAYOUT_FILE, "");
  evalFn((p: string, c: string) => {
    const f = app.vault.getAbstractFileByPath(p) as TFile | null;
    if (!f) throw new Error(`setupLayoutBoard: no file ${p}`);
    void app.vault.modify(f, c);
  }, LAYOUT_PATH, LAYOUT_CONTENT);
  waitFor(`read path="${LAYOUT_PATH}"`, (c) => c.includes("## Blocks"), 5000);
  // Obsidian may still have the empty note indexed, which is not a board and
  // would open as Markdown.
  waitUntil(
    () => evalFn((p: string) => app.metadataCache.getCache(p)?.frontmatter?.["kanban-plugin"] === "board", LAYOUT_PATH),
    (indexed) => indexed,
    5000
  );
  showInHostLeaf(LAYOUT_PATH);
  waitForDom(".kb-lane", "3", 8000);
}

test("layout: a long unbroken list name wraps, keeping the count and menu in the list", () => {
  setupLayoutBoard();
  const lanes = evalFn(() =>
    [...document.querySelectorAll<HTMLElement>(".kb-lane")].map((lane) => {
      const edge = (sel: string) => {
        const r = lane.querySelector(sel)?.getBoundingClientRect();
        return r ? { left: Math.round(r.left), right: Math.round(r.right) } : null;
      };
      return {
        name: lane.querySelector(".kb-lane-title")?.textContent?.slice(0, 12),
        lane: edge(".kb-lane-header"),
        title: edge(".kb-lane-title"),
        count: edge(".kb-lane-count"),
        menu: edge(".kb-lane-header .kb-menu-btn"),
      };
    })
  );
  for (const l of lanes) {
    const msg = JSON.stringify(lanes);
    assert.ok(l.lane && l.title && l.count && l.menu, `header parts missing: ${msg}`);
    assert.ok(l.title.right <= l.count.left, `title runs into the count: ${msg}`);
    assert.ok(l.count.right <= l.menu.left, `count runs into the menu: ${msg}`);
    assert.ok(l.menu.right <= l.lane.right, `menu outside the list: ${msg}`);
  }
});

/** Measurements of each card on the layout board, once every card has rendered. */
function layoutCards() {
  waitUntil(
    () => evalFn(() => [...document.querySelectorAll(".kb-item-title")].every((t) => t.childNodes.length > 0)),
    (done) => done,
    5000
  );
  return evalFn(() =>
    [...document.querySelectorAll<HTMLElement>(".kb-item-title")].map((title) => {
      const box = title.getBoundingClientRect();
      // Whitespace-only text that still takes up room on screen: a blank line.
      const walker = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
      let blankLines = 0;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.textContent?.trim() || n.parentElement?.closest("pre")) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        if ([...range.getClientRects()].some((r) => r.height > 0)) blankLines++;
      }
      const blocks = [...title.children].filter((el) => getComputedStyle(el).display !== "inline");
      const first = blocks[0]?.getBoundingClientRect();
      const last = blocks[blocks.length - 1]?.getBoundingClientRect();
      const copy = title.querySelector<HTMLElement>(".copy-code-button");
      const cs = getComputedStyle(title);
      return {
        text: (title.textContent ?? "").trim().split("\n")[0].slice(0, 16),
        height: box.height,
        lineHeight: parseFloat(cs.lineHeight),
        blankLines,
        blocks: blocks.length,
        // Space in the title above the first block and below the last.
        spare: first && last ? box.height - (last.bottom - first.top) : 0,
        // A code block's copy button is hidden in cards (styles.css).
        copyShown: copy ? getComputedStyle(copy).display !== "none" : false,
        direction: cs.direction,
        // Where the text sits in the title: flush left, flush right, or both.
        textLeft: (() => {
          const range = document.createRange();
          range.selectNodeContents(title);
          return Math.round(range.getBoundingClientRect().left - box.left);
        })(),
        textRight: (() => {
          const range = document.createRange();
          range.selectNodeContents(title);
          return Math.round(box.right - range.getBoundingClientRect().right);
        })(),
      };
    })
  );
}

test("layout: cards with block Markdown have no blank lines or outer margins", () => {
  setupLayoutBoard();
  const cards = layoutCards();
  const msg = JSON.stringify(cards);
  const card = (text: string) => {
    const c = cards.find((x) => x.text.startsWith(text));
    assert.ok(c, `no card "${text}": ${msg}`);
    return c;
  };
  for (const text of ["Nested list", "Code block", "quote in card", "numbered looking"]) {
    const c = card(text);
    assert.ok(c.blocks > 0, `"${text}" rendered no blocks: ${msg}`);
    assert.equal(c.blankLines, 0, `"${text}" has blank lines: ${msg}`);
    // 1px padding above and below.
    assert.ok(c.spare <= 3, `"${text}" has space around its blocks: ${msg}`);
    assert.equal(c.copyShown, false, `"${text}": a copy button is shown: ${msg}`);
  }
  // A plain multi-line card still shows its three lines, and nothing more.
  const plain = card("Plain first");
  assert.equal(plain.blocks, 0, msg);
  assert.ok(Math.abs(plain.height - (3 * plain.lineHeight + 2)) <= 1, `plain card height: ${msg}`);
});

test("layout: right-to-left cards are right-aligned", () => {
  setupLayoutBoard();
  const cards = layoutCards();
  const msg = JSON.stringify(cards);
  for (const start of ["مرحبا", "שלום"]) {
    const c = cards.find((x) => x.text.startsWith(start));
    assert.ok(c, `no card "${start}": ${msg}`);
    assert.equal(c.direction, "rtl", `"${start}": ${msg}`);
    assert.ok(c.textRight <= 1 && c.textLeft > 20, `"${start}" is not flush right: ${msg}`);
  }
  for (const start of ["short", "Nested list"]) {
    const c = cards.find((x) => x.text.startsWith(start));
    assert.ok(c && c.direction === "ltr" && c.textLeft <= 1, `"${start}" is not left to right: ${msg}`);
  }
});

/**
 * Obsidian's "Font size" setting (Appearance), applied at once; returns the
 * previous value. Obsidian 1.15 keeps it per device (setBaseFontSize, in
 * localStorage); older versions in the vault config.
 */
function setBaseFontSize(px: number): number {
  return evalFn((size: number) => {
    const a = app as unknown as AppInternals;
    const before = parseFloat(getComputedStyle(document.body).getPropertyValue("--font-text-size")) || 16;
    if (a.setBaseFontSize) a.setBaseFontSize(size);
    else {
      a.vault.setConfig("baseFontSize", size);
      a.updateFontSize();
    }
    return before;
  }, px);
}

/** The computed font size of the board's text, by element. */
function boardFontSizes(): Record<string, string> {
  return evalFn(() => {
    const sizes: Record<string, string> = {};
    for (const sel of [".kb-lane-title", ".kb-lane-count", ".kb-item-title", ".kb-add-item-input", ".kb-add-lane-btn"]) {
      const el = document.querySelector(sel);
      sizes[sel] = el ? getComputedStyle(el).fontSize : "missing";
    }
    return sizes;
  });
}

test("layout: the board's text follows Obsidian's font size, and is unchanged at the default", () => {
  setupLayoutBoard();
  const before = setBaseFontSize(16);
  try {
    const atDefault = boardFontSizes();
    assert.deepEqual(atDefault, {
      ".kb-lane-title": "13px", ".kb-lane-count": "11px", ".kb-item-title": "13px",
      ".kb-add-item-input": "13px", ".kb-add-lane-btn": "13px",
    });
    setBaseFontSize(24);
    const at24 = boardFontSizes();
    assert.deepEqual(at24, {
      ".kb-lane-title": "19.5px", ".kb-lane-count": "16.5px", ".kb-item-title": "19.5px",
      ".kb-add-item-input": "19.5px", ".kb-add-lane-btn": "19.5px",
    });
  } finally {
    setBaseFontSize(typeof before === "number" ? before : 16);
  }
});

/** The "Long" list on the layout board: its card list, the focused editor or box, and their edges. */
function longListState() {
  return evalFn(() => {
    const lane = [...document.querySelectorAll<HTMLElement>(".kb-lane")].find(
      (l) => l.querySelector(".kb-lane-title")?.textContent === "Long"
    );
    const list = lane?.querySelector<HTMLElement>(".kb-lane-items");
    if (!lane || !list) throw new Error("no Long list");
    const edge = (el: Element | null | undefined) => {
      const r = el?.getBoundingClientRect();
      return r ? { top: Math.round(r.top), bottom: Math.round(r.bottom) } : null;
    };
    return {
      lane: edge(lane),
      list: edge(list),
      card: edge(list.querySelector(".kb-item-edit")?.closest(".kb-item")),
      box: edge(lane.querySelector(".kb-add-item-input")),
      boxScrolls: (() => {
        const box = lane.querySelector<HTMLTextAreaElement>(".kb-add-item-input");
        return box ? box.scrollHeight > box.clientHeight + 1 : false;
      })(),
    };
  });
}

/** Set the focused textarea's text as typing would, one input event. */
function typeInto(selector: string, value: string): void {
  evalFn((sel: string, v: string) => {
    const ta = document.querySelector<HTMLTextAreaElement>(sel);
    if (!ta) throw new Error(`no ${sel}`);
    ta.focus();
    ta.value = v;
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  }, selector, value);
}

test("layout: a card editor that grows past the bottom of its list stays in view", () => {
  setupLayoutBoard();
  // Edit the last card, scrolled into view at the bottom of the list.
  evalFn(() => {
    const titles = [...document.querySelectorAll<HTMLElement>(".kb-item-title")];
    const last = titles.find((t) => t.textContent === "Card 40");
    if (!last) throw new Error("no Card 40");
    last.scrollIntoView({ block: "end" });
    last.click();
  });
  waitUntil(longListState, (st) => st.card !== null, 3000);
  typeInto(".kb-item-edit", "Card 40" + "\nmore".repeat(8));
  const st = waitUntil(longListState, (x) => !!x.card && !!x.list && x.card.bottom <= x.list.bottom, 2000);
  assert.ok(st.card && st.list && st.card.top >= st.list.top, `editor above the list: ${JSON.stringify(st)}`);
});

test("layout: the add-card box stops growing and scrolls, leaving the list room", () => {
  setupLayoutBoard();
  const start = longListState();
  typeInto(".kb-lane:nth-child(3) .kb-add-item-input", "X" + "\nline".repeat(30));
  const st = waitUntil(longListState, (x) => x.boxScrolls, 2000);
  const lane = st.lane!.bottom - st.lane!.top;
  const box = st.box!.bottom - st.box!.top;
  const list = st.list!.bottom - st.list!.top;
  const msg = JSON.stringify({ start, st, lane, box, list });
  assert.ok(box <= lane * 0.5, `the box takes more than half the list: ${msg}`);
  assert.ok(list >= lane * 0.3, `the cards are squeezed: ${msg}`);
});

// ── Mobile: lanes stay within viewport ──────────────────

/**
 * Wait for the renderer to come back from emulateMobile()'s page reload in the
 * requested mode. The first call after the reload reinstalls the bridge's
 * poller, which bridge.ts already retries while the page is still loading.
 */
function waitForMobile(on: boolean): void {
  waitUntil(
    () => evalFn((id: string) => ({
      mobile: document.body.classList.contains("is-mobile"),
      ready: app.workspace.layoutReady,
      plugin: !!(app as unknown as AppInternals).plugins.plugins[id],
      // From 1.15 a picture of the last session covers the app while it starts,
      // and Obsidian swallows every key press until it is gone.
      covered: !!document.getElementById("startup-snapshot"),
    }), PLUGIN_ID),
    (s) => s.mobile === on && s.ready && s.plugin && !s.covered,
    15000
  );
}

/**
 * Turn mobile emulation on or off, and wait until the renderer is back in that
 * mode. `app.emulateMobile(on)` sets (it does not toggle) a localStorage flag
 * and then reloads the page.
 *
 * Live through the `obsidian` launcher: the bridge's poller dies with the
 * page, so the call is announced with bridgeExpectReload(). The flag is the
 * live app's own, shared with the owner's real vault, which is why these tests
 * belong in the sandbox.
 *
 * Sandbox, and live through `obsidian-cli` (the bridge is off for both): there
 * is no bridge, and a CLI eval whose renderer reloads under it
 * may get no reply, so cli() would sit out its timeout and then retry. The
 * call is therefore scheduled for after the eval has replied, and skipped when
 * the page is already in the requested mode, so a retried or repeated call can
 * only re-set the same mode, never undo it. In the sandbox the flag lands in
 * its own --user-data-dir.
 */
function setMobile(on: boolean): void {
  if (SANDBOX || TARGET.bridgeOptions.disabled) {
    evalFn((want: boolean) => {
      if (document.body.classList.contains("is-mobile") === want) return false;
      setTimeout(() => (app as unknown as AppInternals).emulateMobile(want), 0);
      return true;
    }, on);
  } else {
    bridgeExpectReload();
    evaluate(`app.emulateMobile(${on})`);
  }
  waitForMobile(on);
}

test("mobile mode: lanes do not extend past board bottom", () => {
  createBoard();
  setMobile(true);
  try {
    // Reload plugin so mobile styles take effect on the view
    cli("plugin:reload id=minimalist-kanban");
    // Emulated mobile restores its own saved layout (workspace-mobile.json),
    // which in a fresh sandbox has no board open at all.
    showInHostLeaf(TEST_PATH);
    waitForDom(".kb-lane", "3", 8000);

    const { laneBtm, boardBtm } = evalFn(() => {
      const board = document.querySelector(".kb-board");
      if (!board) throw new Error("no .kb-board");
      let maxBottom = 0;
      document.querySelectorAll(".kb-lane").forEach((l) => {
        maxBottom = Math.max(maxBottom, l.getBoundingClientRect().bottom);
      });
      return {
        laneBtm: Math.round(maxBottom),
        boardBtm: Math.round(board.getBoundingClientRect().bottom),
      };
    });
    assert.ok(
      laneBtm <= boardBtm,
      `Lane bottom (${laneBtm}) should not exceed board bottom (${boardBtm})`
    );
  } finally {
    // Mobile emulation is process-wide. Leaving it on when the assertion above
    // fails would put every later test in mobile layout, so restore it here
    // rather than at the end of the happy path.
    setMobile(false);
    cli("plugin:reload id=minimalist-kanban");
    showInHostLeaf(TEST_PATH);
    waitForDom(".kb-lane", "3", 8000);
  }
});

// ── Mobile Enter setting ────────────────────────────────

/** The add-card box of lane `laneTitle`: its submit button, key hint and focus. */
function addBoxState(laneTitle: string) {
  return evalFn((title: string) => {
    const lane = [...document.querySelectorAll(".kb-lane")].find(
      (l) => l.querySelector(".kb-lane-title")?.textContent === title
    );
    const box = lane?.querySelector<HTMLTextAreaElement>(".kb-add-item-input");
    if (!box) throw new Error(`no add-card box in lane ${title}`);
    return {
      button: !!lane?.querySelector(".kb-submit-btn"),
      hint: box.getAttribute("enterkeyhint"),
      focused: document.activeElement === box,
      value: box.value,
    };
  }, laneTitle);
}

test("mobile Enter setting: Enter adds a line on mobile only, and the check button submits", () => {
  createBoard();
  const restore = setPluginSetting("mobileEnterNewline", true);
  try {
    // Desktop: the mobile setting does nothing. Enter submits, no button.
    waitForDom(".kb-lane", "3", 8000);
    evalFn(() => document.querySelectorAll<HTMLTextAreaElement>(".kb-add-item-input")[2].focus());
    const desktop = addBoxState("Done");
    assert.deepEqual([desktop.button, desktop.hint], [false, "send"], JSON.stringify(desktop));

    setMobile(true);
    try {
      cli("plugin:reload id=minimalist-kanban");
      showInHostLeaf(TEST_PATH);
      waitForDom(".kb-lane", "3", 8000);

      evalFn(() => document.querySelectorAll<HTMLTextAreaElement>(".kb-add-item-input")[2].focus());
      const focused = waitUntil(() => addBoxState("Done"), (st) => st.button, 3000);
      assert.equal(focused.hint, "enter", "the keyboard's Enter key should be labelled as a new line");

      // Enter no longer submits. (A synthetic keydown cannot insert the line
      // itself; what matters is that the plugin does not take it as submit.)
      const enter = evalFn(() => {
        const box = document.querySelectorAll<HTMLTextAreaElement>(".kb-add-item-input")[2];
        box.value = "line one";
        box.dispatchEvent(new Event("input", { bubbles: true }));
        return box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      });
      assert.equal(enter, true, "Enter was prevented, so it was taken as submit");
      assert.equal(addBoxState("Done").value, "line one", "Enter submitted the card");

      // The button: its press must not take focus; its click submits.
      const press = evalFn(() => {
        const box = document.querySelectorAll<HTMLTextAreaElement>(".kb-add-item-input")[2];
        box.value = "line one\nline two";
        box.dispatchEvent(new Event("input", { bubbles: true }));
        const btn = box.parentElement?.querySelector<HTMLButtonElement>(".kb-submit-btn");
        if (!btn) throw new Error("no submit button");
        const r = btn.getBoundingClientRect();
        const at = { bubbles: true, cancelable: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 };
        const pointer = btn.dispatchEvent(new PointerEvent("pointerdown", { ...at, pointerType: "touch" }));
        const mouse = btn.dispatchEvent(new MouseEvent("mousedown", at));
        btn.click();
        return { pointer, mouse, width: Math.round(r.width), height: Math.round(r.height) };
      });
      assert.deepEqual([press.pointer, press.mouse], [false, false], "the button's press would move focus");
      // Drawn at 28px (its ::after extends the touch target to 48px). Obsidian's
      // own button rules (on a tablet, 20px side padding) must not win.
      assert.deepEqual([press.width, press.height], [28, 28], "submit button size");

      waitFor('dev:dom selector=".kb-item-title" text all', (o) => o.includes("line two"), 5000);
      const after = addBoxState("Done");
      assert.equal(after.value, "", "the box was not cleared for the next card");
      assert.ok(after.focused && after.button, `the box lost focus or its button: ${JSON.stringify(after)}`);
      const saved = waitForFile((c) => c.includes("- [ ] line one\n  line two"), 8000);
      assert.equal((saved.match(/line one/g) || []).length, 1, `card duplicated or split:\n${saved}`);
    } finally {
      setMobile(false);
      cli("plugin:reload id=minimalist-kanban");
      showInHostLeaf(TEST_PATH);
      waitForDom(".kb-lane", "3", 8000);
    }
  } finally {
    restore();
  }
});

// ── Auto-scroll on new card ─────────────────────────────

test("adding cards scrolls the lane to show the new item", () => {
  createBoard();
  // Add several cards to the "To Do" lane to overflow it
  for (let i = 0; i < 15; i++) {
    evaluate([
      'const ta = document.querySelectorAll(".kb-add-item-input")[0]',
      `ta.value = 'Scroll test ${i}'`,
      "ta.dispatchEvent(new Event('input', {bubbles:true}))",
      "ta.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}))",
    ].join("; "));
    // Each card must land before the next is typed into the same box.
    waitUntil(
      () => evalFn((t: string) =>
        [...document.querySelectorAll(".kb-item-title")].some((e) => e.textContent?.trim() === t),
        `Scroll test ${i}`),
      (found) => found,
      5000
    );
  }

  // Wait for the last card to appear
  waitFor(
    'dev:dom selector=".kb-item-title" text all',
    (out) => out.includes("Scroll test 14"),
    5000
  );

  // Check that the items container is scrolled to the bottom
  const scroll = evalFn(() => {
    const items = document.querySelector(".kb-lane-items");
    if (!items) throw new Error("no .kb-lane-items");
    return {
      scrollTop: Math.round(items.scrollTop),
      scrollHeight: items.scrollHeight,
      clientHeight: items.clientHeight,
      atBottom: items.scrollTop + items.clientHeight >= items.scrollHeight - 5,
    };
  });
  assert.ok(
    scroll.atBottom,
    `Lane should be scrolled to bottom after adding cards (scrollTop=${scroll.scrollTop}, scrollHeight=${scroll.scrollHeight}, clientHeight=${scroll.clientHeight})`
  );
});

// ── Link suggest ───────────────────────────────────────

const LINK_TARGET = "Link Target";

/**
 * Put the note the suggest tests link to in place, and wait until BOTH indexes
 * it needs are populated: the vault file list (file suggestions) and
 * metadataCache headings (heading suggestions).
 *
 * Polled, not slept. The original `sleep(1000)` after create was a fixed guess
 * at asynchronous indexing, and when it came up short the test failed with
 * "No elements found" — reporting a broken feature when the feature was fine.
 *
 * Called by both suggest tests so neither depends on the other having run.
 */
function ensureLinkTarget(): void {
  createNote(LINK_TARGET, "# Important Section\\nSome content");
  waitUntil(
    () => evalFn((path: string) => {
      const f = app.vault.getAbstractFileByPath(path);
      if (!f) return "no-file";
      const c = app.metadataCache.getFileCache(f as TFile);
      return c && c.headings && c.headings.length ? "indexed" : "waiting";
    }, `${LINK_TARGET}.md`),
    (o) => o === "indexed",
    8000
  );
}

test("link suggest: [[ triggers file autocomplete in card edit", () => {
  ensureLinkTarget();
  // These drive the 'Write tests' card, so they need the default board too.
  createBoard();

  // Click the "Write tests" card to enter edit mode
  evaluate([
    "const t = [...document.querySelectorAll('.kb-item-title')].find(e => e.textContent.trim() === 'Write tests')",
    "t.click()",
  ].join("; "));
  waitFor('dev:dom selector=".kb-item-edit" total', (o) => o.includes("1"), 3000);

  // Type [[Link to trigger file suggestions
  evaluate([
    "const ta = document.querySelector('.kb-item-edit')",
    "ta.value = '[[Link'",
    "ta.selectionStart = 6",
    "ta.selectionEnd = 6",
    "ta.dispatchEvent(new Event('input', {bubbles:true}))",
  ].join("; "));

  // Poll for the popup instead of sleep(500) + a single-shot read: the suggest
  // renders asynchronously, so one read at a fixed offset either catches it or
  // reports "No elements found" and fails a working feature.
  const suggestText = waitFor(
    'dev:dom selector=".kb-link-suggest .suggestion-title" text all',
    (o) => o.includes("Link Target"),
    5000
  );
  assert.ok(
    suggestText.includes("Link Target"),
    `Expected "Link Target" in suggest: ${suggestText}`
  );

  // Press Enter to accept the suggestion
  evaluate(
    "document.querySelector('.kb-item-edit').dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}))"
  );

  // Verify the accepted suggestion landed, open editor or committed card.
  // Polled: the text before Enter is "[[Link", so this cannot pass early.
  let accepted = cardTextAfterAccept();
  try {
    accepted = waitUntil(cardTextAfterAccept, (a) => a.text.includes("[[Link Target]]"), 3000);
  } catch { /* asserted below, with the state */ }
  assert.ok(
    accepted.text.includes("[[Link Target]]"),
    `Expected [[Link Target]] after accept. State: ${accepted.state}`
  );

  // Verify suggest popup is hidden. A popup that was removed outright is also
  // hidden — reading .classList off null used to throw here instead.
  const suggestActive = () => evalFn(() => {
    const el = document.querySelector(".kb-link-suggest");
    return el ? el.classList.contains("is-active") : false;
  });
  let hasActive = suggestActive();
  try { hasActive = waitUntil(suggestActive, (a) => !a, 3000); } catch { /* asserted below */ }
  assert.ok(!hasActive, "Suggest should not have is-active class after accept");

  // Escape to cancel edit without saving — no-op if Enter already committed it
  evaluate(
    "const ta = document.querySelector('.kb-item-edit');" +
    " if (ta) ta.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))"
  );
  waitFor('dev:dom selector=".kb-item-edit" total', (o) => o.includes("No elements found"), 3000);
});

test("link suggest: # shows heading autocomplete", () => {
  // Idempotent: does not assume the previous test ran or succeeded.
  ensureLinkTarget();
  // These drive the 'Write tests' card, so they need the default board too.
  createBoard();

  // Click "Write tests" to enter edit mode
  evaluate([
    "const t = [...document.querySelectorAll('.kb-item-title')].find(e => e.textContent.trim() === 'Write tests')",
    "t.click()",
  ].join("; "));
  waitFor('dev:dom selector=".kb-item-edit" total', (o) => o.includes("1"), 3000);

  // Type [[Link Target# to trigger heading suggestions for that note
  evaluate([
    "const ta = document.querySelector('.kb-item-edit')",
    "ta.value = '[[Link Target#'",
    "ta.selectionStart = 14",
    "ta.selectionEnd = 14",
    "ta.dispatchEvent(new Event('input', {bubbles:true}))",
  ].join("; "));

  // Poll, for the same reason as the file suggest above.
  const headings = waitFor(
    'dev:dom selector=".kb-link-suggest .suggestion-title" text all',
    (o) => o.includes("Important Section"),
    5000
  );
  assert.ok(
    headings.includes("Important Section"),
    `Expected "Important Section" in headings: ${headings}`
  );

  // Press Enter to accept
  evaluate(
    "document.querySelector('.kb-item-edit').dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}))"
  );

  // Verify the heading link landed, open editor or committed card. Polled; the
  // text before Enter is "[[Link Target#", so this cannot pass early.
  let accepted = cardTextAfterAccept();
  try {
    accepted = waitUntil(
      cardTextAfterAccept,
      (a) => a.text.includes("[[Link Target#Important Section]]"),
      3000
    );
  } catch { /* asserted below, with the state */ }
  assert.ok(
    accepted.text.includes("[[Link Target#Important Section]]"),
    `Expected heading link after accept. State: ${accepted.state}`
  );

  // Escape to cancel edit — no-op if Enter already committed it
  evaluate(
    "const ta = document.querySelector('.kb-item-edit');" +
    " if (ta) ta.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))"
  );
  waitFor('dev:dom selector=".kb-item-edit" total', (o) => o.includes("No elements found"), 3000);
  // The helper note is not deleted here. An inline cleanup only runs when the
  // test reaches it, which is exactly what leaked "Link Target.md" when this
  // test flaked — and the next run's `create` then made "Link Target 1.md".
  // createNote() registered it; the end-of-run sweep removes it either way.
});

// ── Content preservation through the live save pipeline ─

test("editing a board preserves custom frontmatter, preamble, and fenced content", () => {
  const FILE = "E2E Preservation Test";
  const PATH = `${FILE}.md`;
  // ~~~ fences (not ```) because the content passes through a shell string
  const content = [
    "---",
    "kanban-plugin: board",
    "tags: [e2e-keep]",
    "---",
    "",
    "Intro note kept by the parser.",
    "",
    "## Keep",
    "- Existing card",
    "",
    "~~~",
    "- not a card",
    "## not a lane",
    "~~~",
    "",
  ].join("\\n");

  try { cli(`delete path="${PATH}" permanent`); } catch { /* didn't exist */ }

  try {
    // Opening a brand-new file exercises the redirect's content-read
    // fallback (metadataCache hasn't indexed it yet)
    createNote(FILE, content);
    showInHostLeaf(PATH);
    waitForDom(".kb-lane", "1", 8000);

    // Fence decoys must not render as cards or lanes
    const cards = domTextAll(".kb-item-title");
    assert.ok(cards.includes("Existing card"), `Missing real card: ${cards}`);
    assert.ok(!cards.includes("not a card"), `Fence content rendered as card: ${cards}`);
    const titles = domTextAll(".kb-lane-title");
    assert.ok(!titles.includes("not a lane"), `Fence content rendered as lane: ${titles}`);

    // Make a real edit through the UI to trigger the save pipeline
    evaluate([
      "const ta = document.querySelector('.kb-add-item-input')",
      "ta.value = 'New e2e card'",
      "ta.dispatchEvent(new Event('input', {bubbles:true}))",
      "ta.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}))",
    ].join("; "));

    // Wait out the debounced save, then verify nothing was mangled
    const saved = waitFor(
      `read path="${PATH}"`,
      (c) => c.includes("New e2e card"),
      8000
    );
    assert.ok(saved.includes("tags: [e2e-keep]"), "Custom frontmatter key was dropped");
    assert.ok(saved.includes("Intro note kept by the parser."), "Preamble text was dropped");
    assert.ok(saved.includes("- not a card"), "Fenced content was dropped");
    assert.ok(saved.includes("## not a lane"), "Fenced content was dropped");
    assert.ok(saved.includes("- [ ] Existing card"), "Existing card lost");
  } finally {
    try { cli(`delete path="${PATH}" permanent`); } catch { /* already gone */ }
  }
});

// ── Multi-paragraph card text ───────────────────────────

test("multi-paragraph card text survives the save/reload cycle", () => {
  const FILE = "E2E Multiline Test";
  const PATH = `${FILE}.md`;
  const content = [
    "---",
    "kanban-plugin: board",
    "---",
    "",
    "## Col",
    "- Seed card",
    "",
  ].join("\\n");

  try { cli(`delete path="${PATH}" permanent`); } catch { /* didn't exist */ }

  try {
    createNote(FILE, content);
    showInHostLeaf(PATH);
    waitForDom(".kb-lane", "1", 8000);

    // Edit the card into two paragraphs separated by a blank line, blur to save
    evaluate([
      "const t = [...document.querySelectorAll('.kb-item-title')].find(e => e.textContent.trim() === 'Seed card')",
      "t.click()",
    ].join("; "));
    waitFor('dev:dom selector=".kb-item-edit" total', (o) => o.includes("1"), 3000);
    evaluate([
      "const ta = document.querySelector('.kb-item-edit')",
      "ta.value = 'para one\\n\\npara two'",
      "ta.dispatchEvent(new Event('input', {bubbles:true}))",
      // blur() is a no-op when the window never granted focus — fire the event
      "ta.dispatchEvent(new FocusEvent('blur'))",
    ].join("; "));

    // Wait out the debounced save; the file must still hold a single card
    const saved = waitFor(`read path="${PATH}"`, (c) => c.includes("para two"), 8000);
    assert.equal(
      (saved.match(/- \[ \]/g) || []).length,
      1,
      `Card was split in the file: ${JSON.stringify(saved)}`
    );

    // Reload the plugin (forces a fresh parse) and check the card stayed whole
    cli("plugin:reload id=minimalist-kanban");
    waitForDom(".kb-lane", "1", 8000);
    const cards = domTextAll(".kb-item-title");
    assert.ok(cards.includes("para one"), `Card lost first paragraph: ${cards}`);
    assert.ok(cards.includes("para two"), `Card lost second paragraph: ${cards}`);
    assert.equal(domTotal(".kb-item"), "1", "Card was split on re-parse");
  } finally {
    try { cli(`delete path="${PATH}" permanent`); } catch { /* already gone */ }
  }
});

// ── Drag and drop ───────────────────────────────────────

const DRAG_FILE = "E2E Drag Test";
const DRAG_PATH = `${DRAG_FILE}.md`;

test("drag: card moves across lanes and saves in order", () => {
  setupDragBoard();

  // Drop "card one" onto the bottom edge of "card three" (inserts after it)
  synthDrag({ card: "card one" }, { card: "card one" }, { card: "card three" }, "bottom");

  waitFor(
    'dev:dom selector=".kb-lane" text all',
    (out) => /Beta[\s\S]*card three[\s\S]*card one/.test(out),
    5000
  );
  assert.deepEqual(laneMap(), ["Alpha: card two", "Beta: card three, card one"]);

  const saved = waitFor(
    `read path="${DRAG_PATH}"`,
    (c) => /## Beta[\s\S]*card one/.test(c),
    8000
  );
  const alphaSection = saved.substring(saved.indexOf("## Alpha"), saved.indexOf("## Beta"));
  assert.ok(!alphaSection.includes("card one"), `card one still under Alpha:\n${saved}`);
  assert.ok(
    saved.indexOf("card three") < saved.indexOf("card one"),
    `card one should be after card three:\n${saved}`
  );
});

test("drag: lane reorder via drag handle saves", () => {
  setupDragBoard();
  // Continues from the previous test's board: Alpha, Beta
  synthDrag(
    { css: ".kb-lane .kb-lane-drag-handle" },
    { css: ".kb-lane" },
    { css: ".kb-lane", index: 1 },
    "right"
  );

  waitFor(
    'dev:dom selector=".kb-lane-title" text all',
    (out) => out.indexOf("Beta") < out.indexOf("Alpha"),
    5000
  );
  const saved = waitFor(
    `read path="${DRAG_PATH}"`,
    (c) => c.indexOf("## Beta") < c.indexOf("## Alpha"),
    8000
  );
  assert.ok(saved.indexOf("## Beta") < saved.indexOf("## Alpha"), `Lane order not saved:\n${saved}`);

  try { cli(`delete path="${DRAG_PATH}" permanent`); } catch { /* already gone */ }
});

// ── Card menu, archive, lane actions, settings ──────────

const ACTIONS_FILE = "E2E Actions Test";
const ACTIONS_PATH = `${ACTIONS_FILE}.md`;

function openCardMenu(title: string) {
  evalFn((t: string) => {
    // A multi-line card's text has no newline (its lines render with <br>),
    // so a card can also be named by its first line.
    const cards = [...document.querySelectorAll(".kb-item")];
    const text = (i: Element) => i.querySelector(".kb-item-title")?.textContent?.trim() ?? "";
    const card = cards.find((i) => text(i) === t) ?? cards.find((i) => text(i).startsWith(t));
    if (!card) throw new Error(`no card "${t}"`);
    card.querySelector<HTMLElement>(".kb-menu-btn")!.click();
  }, title);
}

/** Open the menu of the list with this title. */
function openLaneMenu(title: string) {
  evalFn((t: string) => {
    const lane = [...document.querySelectorAll(".kb-lane")].find(
      (l) => l.querySelector(".kb-lane-title")?.textContent === t
    );
    if (!lane) throw new Error(`no list "${t}"`);
    lane.querySelector<HTMLElement>(".kb-lane-header .kb-menu-btn")!.click();
  }, title);
}

/** Titles of the items in every open menu, once at least one is open. */
function openMenuTitles(): string[] {
  return waitUntil(
    () => evalFn(() =>
      [...document.querySelectorAll(".menu .menu-item-title")].map((el) => el.textContent ?? "")),
    (titles) => titles.length > 0,
    3000
  );
}

/** Close any open menu (the next action may be another menu's button). */
function closeMenus() {
  evalFn(() => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    document.querySelectorAll(".menu").forEach((m) => m.remove());
  });
}

/**
 * Every leaf in the workspace, and the active one, so a test that opens new
 * tabs or splits can put the workspace back: showInHostLeaf() picks the first
 * visible markdown or board leaf, and a stray split would become the "host".
 */
function leafSnapshot(): { ids: string[]; active: string | null } {
  return evalFn(() => {
    const ids: string[] = [];
    app.workspace.iterateAllLeaves((l) => { ids.push((l as LeafWithId).id); });
    const active = (app.workspace.getMostRecentLeaf() as LeafWithId | null)?.id ?? null;
    return { ids, active };
  });
}

/** Detach every leaf not in `snap`, and make its active leaf active again. */
function restoreLeaves(snap: { ids: string[]; active: string | null }): void {
  evalFn((ids: string[], active: string | null) => {
    const extra: WorkspaceLeaf[] = [];
    let previous: WorkspaceLeaf | null = null;
    app.workspace.iterateAllLeaves((l) => {
      const id = (l as LeafWithId).id;
      if (!ids.includes(id)) extra.push(l);
      if (id === active) previous = l;
    });
    extra.forEach((l) => l.detach());
    if (previous) app.workspace.setActiveLeaf(previous, { focus: false });
  }, snap.ids, snap.active);
}

/** New leaves since `snap`, with the file each one shows. */
function newLeaves(snap: { ids: string[] }): { type: string; file: string | null }[] {
  return evalFn((ids: string[]) => {
    const out: { type: string; file: string | null }[] = [];
    app.workspace.iterateAllLeaves((l) => {
      if (ids.includes((l as LeafWithId).id)) return;
      out.push({
        type: l.view.getViewType(),
        file: (l.view as { file?: TFile | null }).file?.path ?? null,
      });
    });
    return out;
  }, snap.ids);
}

/** The file the host leaf (the first visible markdown or board leaf) shows. */
function hostLeafFile(): { type: string; file: string | null } | null {
  return evalFn(() => {
    const leaves: WorkspaceLeaf[] = [];
    app.workspace.iterateAllLeaves((l) => {
      const t = l.view.getViewType();
      if (t === "markdown" || t === "kanban-board") leaves.push(l);
    });
    const leaf = leaves.find((l) => l.view.containerEl.offsetParent !== null) ?? leaves[0];
    if (!leaf) return null;
    return { type: leaf.view.getViewType(), file: (leaf.view as { file?: TFile | null }).file?.path ?? null };
  });
}

/** What the leaf with this id shows; null if there is no such leaf. */
function leafView(id: string): { type: string; file: string | null } | null {
  return evalFn((leafId: string) => {
    let found: { type: string; file: string | null } | null = null;
    app.workspace.iterateAllLeaves((l) => {
      if ((l as LeafWithId).id !== leafId) return;
      found = { type: l.view.getViewType(), file: (l.view as { file?: TFile | null }).file?.path ?? null };
    });
    return found;
  }, id);
}

/** The id of the leaf showing this file (the first, if several do). */
function leafShowing(path: string): string {
  const id = evalFn((p: string) => {
    let found: string | null = null;
    app.workspace.iterateAllLeaves((l) => {
      if (!found && (l.view as { file?: TFile | null }).file?.path === p) found = (l as LeafWithId).id;
    });
    return found;
  }, path);
  if (!id) throw new Error(`no leaf shows ${path}`);
  return id;
}

/** Whether the vault has a file at this path. */
function vaultHas(path: string): boolean {
  return evalFn((p: string) => app.vault.getAbstractFileByPath(p) !== null, path);
}

test("context menu: duplicate card", () => {
  setupActionsBoard();

  openCardMenu("alpha");
  clickMenuItem("Duplicate card");
  const saved = waitFor(
    `read path="${ACTIONS_PATH}"`,
    (c) => (c.match(/- \[ \] alpha/g) || []).length === 2,
    8000
  );
  // The duplicate sits directly after the original, before beta
  assert.ok(
    /- \[ \] alpha\n- \[ \] alpha\n- \[ \] beta/.test(saved),
    `Duplicate not adjacent:\n${saved}`
  );
});

test("context menu: move to top", () => {
  setupActionsBoard();
  openCardMenu("beta");
  clickMenuItem("Move to top");
  const saved = waitFor(
    `read path="${ACTIONS_PATH}"`,
    (c) => /## One\n- \[ \] beta/.test(c),
    8000
  );
  assert.ok(saved.indexOf("beta") < saved.indexOf("alpha"), `beta should be first:\n${saved}`);
});

test("context menu: move to bottom, then to another list", () => {
  setupActionsBoard();
  openCardMenu("alpha");
  clickMenuItem("Move to bottom");
  // Only the plugin's save writes "- [ ]": the setup content has bare "- ".
  waitFor(`read path="${ACTIONS_PATH}"`, (c) => /## One\n- \[ \] beta\n- \[ \] alpha\n/.test(c), 8000);

  openCardMenu("alpha");
  // "Move to list" is a submenu on desktop (a flat list on a phone); the
  // current list is in it too, checked.
  clickMenuItem("Move to list");
  const titles = openMenuTitles();
  assert.ok(titles.includes("One") && titles.includes("Two"), `lists missing from the menu: ${JSON.stringify(titles)}`);
  clickMenuItem("Two");
  const saved = waitFor(
    `read path="${ACTIONS_PATH}"`,
    (c) => /## Two\n- \[ \] gamma\n- \[ \] alpha(\n|$)/.test(c),
    8000
  );
  assert.ok(/## One\n- \[ \] beta\n\n/.test(saved), `alpha still in One:\n${saved}`);
  assert.deepEqual(laneMap(), ["One: beta", "Two: gamma, alpha"]);
});

test("list menu: move a list right, then back left", () => {
  setupActionsBoard();
  openLaneMenu("One");
  const first = openMenuTitles();
  // The first list cannot move left, so its menu does not offer it.
  assert.ok(first.includes("Move list right"), `no "Move list right": ${JSON.stringify(first)}`);
  assert.ok(!first.includes("Move list left"), `first list offers "Move list left": ${JSON.stringify(first)}`);
  clickMenuItem("Move list right");
  waitFor(`read path="${ACTIONS_PATH}"`, (c) => c.indexOf("## Two") >= 0 && c.indexOf("## Two") < c.indexOf("## One"), 8000);
  assert.deepEqual(laneMap(), ["Two: gamma", "One: alpha, beta"]);

  openLaneMenu("One");
  const last = openMenuTitles();
  assert.ok(last.includes("Move list left"), `no "Move list left": ${JSON.stringify(last)}`);
  assert.ok(!last.includes("Move list right"), `last list offers "Move list right": ${JSON.stringify(last)}`);
  clickMenuItem("Move list left");
  // Written by the second move only: the first left the file with Two first.
  const saved = waitFor(
    `read path="${ACTIONS_PATH}"`,
    (c) => c.indexOf("## One") >= 0 && c.indexOf("## One") < c.indexOf("## Two"),
    8000
  );
  assert.ok(/## One\n- \[ \] alpha\n- \[ \] beta\n/.test(saved), `cards did not move with their list:\n${saved}`);
  assert.deepEqual(laneMap(), ["One: alpha, beta", "Two: gamma"]);
});

// ── New note from card ──────────────────────────────────

const NOTE_BOARD_FILE = "E2E Note Board";
const NOTE_BOARD_PATH = `${NOTE_BOARD_FILE}.md`;
const NOTE_FROM_CARD = "E2E note from card";
const PLAIN_NOTE = "E2E plain note";

test("context menu: new note from card makes the note, opens it, and links the card", () => {
  setupBoard(NOTE_BOARD_FILE, NOTE_BOARD_PATH, [
    "---", "kanban-plugin: board", "---", "",
    "## One", `- ${NOTE_FROM_CARD}`, "  with a second line", `- ${PLAIN_NOTE}`, "",
    "## Two", "- gamma", "",
  ].join("\\n"), "2");
  // Neither note may exist yet; a name that is taken gets a number instead.
  for (const p of [`${NOTE_FROM_CARD}.md`, `${PLAIN_NOTE} 1.md`]) {
    createdPaths.add(p);
    cli(`delete path="${p}" permanent`);
  }
  createNote(PLAIN_NOTE, "already here");
  waitUntil(() => vaultHas(`${PLAIN_NOTE}.md`), (has) => has, 5000);
  const snap = leafSnapshot();
  const boardLeaf = leafShowing(NOTE_BOARD_PATH);
  try {
    // The first line names the note; the whole card text becomes its body,
    // since the card itself is about to become just a link.
    openCardMenu(NOTE_FROM_CARD);
    clickMenuItem("New note from card");
    const note = waitFor(`read path="${NOTE_FROM_CARD}.md"`, (c) => !c.startsWith("Error:"), 8000);
    assert.equal(note, `${NOTE_FROM_CARD}\nwith a second line`);
    const board = waitFor(`read path="${NOTE_BOARD_PATH}"`, (c) => c.includes(`- [ ] [[${NOTE_FROM_CARD}]]`), 8000);
    assert.ok(!board.includes("with a second line"), `the card kept its text:\n${board}`);
    // Opened beside the board, which stays where it was.
    const opened = waitUntil(() => newLeaves(snap), (ls) => ls.some((l) => l.file === `${NOTE_FROM_CARD}.md`), 5000);
    assert.equal(opened.length, 1, `expected one new leaf: ${JSON.stringify(opened)}`);
    assert.deepEqual(leafView(boardLeaf), { type: "kanban-board", file: NOTE_BOARD_PATH });
    restoreLeaves(snap);

    // A card that is only the name makes an empty note, and a taken name
    // gets the next free one.
    openCardMenu(PLAIN_NOTE);
    clickMenuItem("New note from card");
    const plain = waitFor(`read path="${PLAIN_NOTE} 1.md"`, (c) => !c.startsWith("Error:"), 8000);
    assert.equal(plain, "");
    assert.equal(cli(`read path="${PLAIN_NOTE}.md"`), "already here");
    waitFor(`read path="${NOTE_BOARD_PATH}"`, (c) => c.includes(`- [ ] [[${PLAIN_NOTE} 1]]`), 8000);
    // The linked card renders as a link to the new note.
    const links = waitUntil(
      () => evalFn(() =>
        [...document.querySelectorAll(".kb-item-title a.internal-link")].map((a) => a.getAttribute("data-href"))),
      (hrefs) => hrefs.length === 2,
      5000
    );
    assert.deepEqual(links, [NOTE_FROM_CARD, `${PLAIN_NOTE} 1`]);
  } finally {
    restoreLeaves(snap);
  }
});

const MOVE_BOARD_FILE = "E2E Move Board";
const MOVE_FOLDER = "E2E Moved";
const MOVED_BOARD_PATH = `${MOVE_FOLDER}/${MOVE_BOARD_FILE}.md`;
const MOVED_CARD = "E2E note beside a moved board";

/** Move a file with Obsidian's own rename (as the file explorer does), making the folder first. */
function moveFile(from: string, to: string): void {
  evalFn((f: string, t: string) => {
    const file = app.vault.getAbstractFileByPath(f);
    if (!file) throw new Error(`no file ${f}`);
    const folder = t.substring(0, t.lastIndexOf("/"));
    const ready = !folder || app.vault.getAbstractFileByPath(folder)
      ? Promise.resolve()
      : app.vault.createFolder(folder).then(() => undefined);
    void ready.then(() => app.fileManager.renameFile(file, t));
  }, from, to);
  waitUntil(() => vaultHas(to), (has) => has, 5000);
}

test("context menu: after the open board moves, a new note from a card goes beside it", () => {
  const rootPath = `${MOVE_BOARD_FILE}.md`;
  const notePath = `${MOVE_FOLDER}/${MOVED_CARD}.md`;
  for (const p of [notePath, MOVED_BOARD_PATH, `${MOVED_CARD}.md`]) {
    createdPaths.add(p);
    cli(`delete path="${p}" permanent`);
  }
  setupBoard(MOVE_BOARD_FILE, rootPath, [
    "---", "kanban-plugin: board", "---", "",
    "## One", `- ${MOVED_CARD}`, "",
  ].join("\\n"), "1");
  const snap = leafSnapshot();
  const boardLeaf = leafShowing(rootPath);
  try {
    // The view follows its file into the folder, without a remount.
    moveFile(rootPath, MOVED_BOARD_PATH);
    waitUntil(() => leafView(boardLeaf), (v) => v?.file === MOVED_BOARD_PATH, 5000);

    openCardMenu(MOVED_CARD);
    clickMenuItem("New note from card");
    waitUntil(() => vaultHas(notePath), (has) => has, 8000);
    assert.ok(!vaultHas(`${MOVED_CARD}.md`), "the note was made at the board's old location");
    waitFor(`read path="${MOVED_BOARD_PATH}"`, (c) => c.includes(`${MOVED_CARD}]]`), 8000);
  } finally {
    restoreLeaves(snap);
    // Put the board back at the root (the host leaf is showing it), then
    // remove the note and the folder, which the end-of-run sweep cannot.
    if (vaultHas(MOVED_BOARD_PATH)) moveFile(MOVED_BOARD_PATH, rootPath);
    cli(`delete path="${notePath}" permanent`);
    evalFn((folder: string) => {
      const f = app.vault.getAbstractFileByPath(folder);
      if (f) void app.vault.delete(f, true);
    }, MOVE_FOLDER);
    waitUntil(() => vaultHas(MOVE_FOLDER), (has) => !has, 5000);
  }
});

// ── Links in cards ──────────────────────────────────────

const LINK_BOARD_FILE = "E2E Link Board";
const LINK_BOARD_PATH = `${LINK_BOARD_FILE}.md`;

/** Click in the card with this title: on its rendered link, or on its text. */
function clickInCard(title: string, on: "link" | "text", ctrl: boolean): void {
  evalFn((t: string, where: string, mod: boolean) => {
    const card = [...document.querySelectorAll(".kb-item")].find(
      (i) => i.querySelector(".kb-item-title")?.textContent?.trim() === t
    );
    if (!card) throw new Error(`no card "${t}"`);
    const el = where === "link"
      ? card.querySelector(".kb-item-title a.internal-link")
      : card.querySelector(".kb-item-title");
    if (!el) throw new Error(`no ${where} in card "${t}"`);
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ctrlKey: mod }));
  }, title, on, ctrl);
}

test("links in cards: Ctrl-click opens the link in a new tab, a plain click in place", () => {
  ensureLinkTarget();
  setupBoard(LINK_BOARD_FILE, LINK_BOARD_PATH, [
    "---", "kanban-plugin: board", "---", "",
    "## One", `- see [[${LINK_TARGET}]] now`, "",
    "## Two", "- gamma", "",
  ].join("\\n"), "2");
  const card = `see ${LINK_TARGET} now`;
  waitUntil(
    () => evalFn(() => document.querySelectorAll(".kb-item-title a.internal-link").length),
    (n) => n === 1,
    5000
  );
  const snap = leafSnapshot();
  const boardLeaf = leafShowing(LINK_BOARD_PATH);
  const target = `${LINK_TARGET}.md`;
  const editors = () => evalFn(() => document.querySelectorAll(".kb-item-edit").length);
  try {
    for (const on of ["link", "text"] as const) {
      // On the link, its own handler opens it; elsewhere on the card, the
      // card finds the wikilink in its Markdown. Either way, not the editor.
      clickInCard(card, on, true);
      const opened = waitUntil(() => newLeaves(snap), (ls) => ls.some((l) => l.file === target), 5000);
      assert.equal(opened.length, 1, `Ctrl-click on the ${on}: expected one new tab: ${JSON.stringify(opened)}`);
      assert.deepEqual(leafView(boardLeaf), { type: "kanban-board", file: LINK_BOARD_PATH }, `Ctrl-click on the ${on} moved the board`);
      assert.equal(editors(), 0, `Ctrl-click on the ${on} opened the card editor`);
      restoreLeaves(snap);
      waitUntil(() => newLeaves(snap).length, (n) => n === 0, 3000);
    }

    // A plain click on the link follows it in the board's own leaf.
    clickInCard(card, "link", false);
    waitUntil(() => leafView(boardLeaf), (f) => f?.file === target, 5000);
    assert.deepEqual(newLeaves(snap), [], "a plain click opened a new leaf");
  } finally {
    restoreLeaves(snap);
  }
});

// ── Commands ────────────────────────────────────────────

test("commands: the plugin's commands, and create-board makes and opens a board", () => {
  const ids = evalFn(() =>
    Object.keys((app as unknown as AppInternals).commands.commands)
      .filter((id) => id.startsWith("minimalist-kanban:")).sort());
  // A command added without a test here fails this on purpose.
  assert.deepEqual(ids, ["minimalist-kanban:add-card", "minimalist-kanban:create-kanban-board", "minimalist-kanban:toggle-kanban-view"]);

  // The toggle is offered on a board and not on a plain note (its round
  // trip has its own test). Asked without running it.
  const offered = () => evalFn(() =>
    (app as unknown as AppInternals).commands.commands["minimalist-kanban:toggle-kanban-view"]
      .checkCallback?.(true) === true);
  createBoard();
  assert.equal(offered(), true, "the toggle command is not offered on a board");
  showInHostLeaf(HOST_PATH);
  waitUntil(hostLeafFile, (f) => f?.type === "markdown" && f.file === HOST_PATH, 5000);
  assert.equal(offered(), false, "the toggle command is offered on a note that is not a board");

  // A new board goes to the default location for new notes (the vault root
  // here), as "Kanban Board.md", or the next free name.
  const existing = evalFn(() => app.vault.getMarkdownFiles().map((f) => f.path));
  const expected = ["Kanban Board.md", ...Array.from({ length: 20 }, (_, i) => `Kanban Board ${i + 1}.md`)]
    .find((p) => !existing.includes(p))!;
  createdPaths.add(expected);
  const snap = leafSnapshot();
  try {
    cli('command id="minimalist-kanban:create-kanban-board"');
    submitNewBoard("");
    const content = waitFor(`read path="${expected}"`, (c) => !c.startsWith("Error:"), 8000);
    assert.equal(content, "---\nkanban-plugin: board\n---\n\n## To Do\n\n## In Progress\n\n## Done");
    // Opened as a board, in the current leaf.
    waitUntil(() => leafView(snap.active!), (f) => f?.file === expected && f.type === "kanban-board", 8000);
    assert.deepEqual(newLeaves(snap), [], "create-board opened a new leaf");
    waitForDom(".kb-lane", "3", 8000);
    assert.deepEqual(laneMap(), ["To Do: ", "In Progress: ", "Done: "]);
  } finally {
    restoreLeaves(snap);
  }
});

/** Fills in the new board dialog's name, once it is open, and presses Enter. */
function submitNewBoard(name: string): void {
  waitUntil(() => evalFn(() => !!document.querySelector(".kb-new-board input")), Boolean, 3000);
  evalFn((n: string) => {
    const input = document.querySelector<HTMLInputElement>(".kb-new-board input")!;
    input.value = n;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  }, name);
}

test("create-board: a name and a folder can be given; a name that is taken is refused", () => {
  const FOLDER = "E2E Boards";
  const PATH = `${FOLDER}/Roadmap.md`;
  evalFn((f: string) => { void app.vault.createFolder(f); }, FOLDER);
  waitUntil(() => evalFn((f: string) => !!app.vault.getAbstractFileByPath(f), FOLDER), Boolean, 3000);
  const snap = leafSnapshot();
  const inFolder = () => {
    cli('command id="minimalist-kanban:create-kanban-board"');
    waitUntil(() => evalFn(() => !!document.querySelector(".kb-new-board input")), Boolean, 3000);
    evalFn(() => document.querySelector<HTMLElement>(".kb-new-board .kb-dialog-choice")!.click());
    waitUntil(
      () => evalFn((f: string) => {
        const row = [...document.querySelectorAll<HTMLElement>(".prompt .suggestion-item")].find((e) => e.textContent === f);
        row?.click();
        return !!row;
      }, FOLDER),
      Boolean,
      3000
    );
    waitUntil(
      () => evalFn(() => ({
        folder: document.querySelector(".kb-new-board .kb-dialog-choice")?.textContent,
        focused: document.activeElement === document.querySelector(".kb-new-board input"),
      })),
      (st) => st.folder === FOLDER && st.focused,
      3000
    );
  };
  try {
    inFolder();
    submitNewBoard("Roadmap");
    waitUntil(() => leafView(snap.active!), (f) => f?.file === PATH && f.type === "kanban-board", 8000);
    waitUntil(() => evalFn(() => document.querySelector(".kb-new-board") === null), Boolean, 3000);
    inFolder();
    submitNewBoard("roadmap");
    const error = waitUntil(
      () => evalFn(() => document.querySelector(".kb-new-board .kb-dialog-error")?.textContent ?? ""),
      Boolean,
      3000
    );
    assert.ok(error.includes("already a file"), error);
  } finally {
    resetUiState();
    restoreLeaves(snap);
    evalFn((f: string) => {
      const folder = app.vault.getAbstractFileByPath(f);
      if (folder) void app.vault.delete(folder, true);
    }, FOLDER);
  }
});

// ── Settings tab ────────────────────────────────────────

/** The plugin's settings, as each toggle's name and which key it sets. */
const SETTINGS: [name: string, key: string][] = [
  ["Show checkboxes", "showCheckboxes"],
  ["Enter key adds new line", "enterNewline"],
  ["Enter key adds new line on mobile", "mobileEnterNewline"],
  ["Prepend new cards", "prependCards"],
  ["Show archive list", "showArchive"],
];

/** Open the settings window on this plugin's tab. */
function openPluginSettings(): void {
  evalFn(() => {
    const s = (app as unknown as AppInternals).setting;
    s.open();
    s.openTabById("minimalist-kanban");
  });
}

/**
 * The plugin's settings tab as shown: each setting's name and whether its
 * toggle is on. Null while the tab is not shown.
 *
 * Read through `app.setting`, never `document`: 1.12.7 shows settings as a
 * modal in the main window, but 1.15.1 opens them in a window of their own (a
 * second BrowserWindow in the same renderer, so the same `app`, but the tab's
 * ownerDocument is not `document` and `.mod-settings` is not in it; measured
 * 2026-12-06). The objects reach the tab in both.
 */
function settingsTab(): { name: string; on: boolean | null }[] | null {
  return evalFn(() => {
    const tab = (app as unknown as AppInternals).setting.activeTab;
    if (!tab || tab.id !== "minimalist-kanban" || !tab.containerEl.isConnected) return null;
    return [...tab.containerEl.querySelectorAll(".setting-item")].map((el) => {
      const toggle = el.querySelector(".checkbox-container");
      return {
        name: el.querySelector(".setting-item-name")?.textContent ?? "",
        on: toggle ? toggle.classList.contains("is-enabled") : null,
      };
    });
  });
}

/** Click the toggle of the setting with this name, as a user would. */
function clickSettingToggle(name: string): void {
  evalFn((n: string) => {
    const tab = (app as unknown as AppInternals).setting.activeTab;
    const item = [...(tab?.containerEl.querySelectorAll(".setting-item") ?? [])].find(
      (el) => el.querySelector(".setting-item-name")?.textContent === n
    );
    const toggle = item?.querySelector<HTMLElement>(".checkbox-container");
    if (!toggle) throw new Error(`no toggle for "${n}"`);
    toggle.click();
  }, name);
}

/** The plugin's settings in memory. */
function pluginSettings(): Record<string, unknown> {
  return evalFn(() => ({ ...(app as unknown as AppInternals).plugins.plugins["minimalist-kanban"].settings }));
}

/** The plugin's settings as saved to its data.json; null if unreadable. */
function savedSettings(): Record<string, unknown> | null {
  const file = evalFn((id: string) => {
    const base = (app.vault.adapter as FileSystemAdapter).getBasePath?.();
    return base ? [base, app.vault.configDir, "plugins", id, "data.json"].join("/") : null;
  }, PLUGIN_ID);
  try {
    return file ? (JSON.parse(fs.readFileSync(file, "utf-8")) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

test("settings tab: every setting is listed, and each toggle saves its setting", () => {
  setupActionsBoard();
  const before = pluginSettings();
  const checkboxes = () => evalFn(() => document.querySelectorAll(".kb-item-checkbox").length);
  try {
    openPluginSettings();
    const shown = waitUntil(settingsTab, (t) => t !== null && t.length > 0, 5000)!;
    assert.deepEqual(shown.map((s) => s.name), SETTINGS.map(([name]) => name));
    for (const [name, key] of SETTINGS) {
      const was = pluginSettings()[key] === true;
      assert.equal(shown.find((s) => s.name === name)?.on, was, `"${name}" toggle does not show the setting`);
      for (const want of [!was, was]) {
        clickSettingToggle(name);
        waitUntil(() => pluginSettings()[key], (v) => v === want, 3000);
        waitUntil(() => savedSettings()?.[key], (v) => v === want, 5000);
        waitUntil(settingsTab, (t) => t?.find((s) => s.name === name)?.on === want, 3000);
        // Checkboxes are the one setting an open board shows at once.
        if (key === "showCheckboxes") waitUntil(checkboxes, (n) => n === (want ? 3 : 0), 5000);
      }
    }

    // A setting changed elsewhere shows when the tab is opened again.
    evalFn(() => (app as unknown as AppInternals).setting.close());
    waitUntil(settingsTab, (t) => t === null, 3000);
    const restore = setPluginSetting("showCheckboxes", !(before.showCheckboxes === true));
    try {
      openPluginSettings();
      const again = waitUntil(settingsTab, (t) => t !== null && t.length > 0, 5000)!;
      assert.equal(again.find((s) => s.name === "Show checkboxes")?.on, !(before.showCheckboxes === true));
    } finally {
      restore();
    }
  } finally {
    try { evalFn(() => (app as unknown as AppInternals).setting.close()); } catch { /* best effort */ }
    evalFn((s: Record<string, unknown>) => {
      const p = (app as unknown as AppInternals).plugins.plugins["minimalist-kanban"];
      Object.assign(p.settings, s);
      void p.saveSettings();
    }, before);
  }
});

test("checkbox: toggling a card checkbox writes [x]", () => {
  setupActionsBoard();
  const restore = setPluginSetting("showCheckboxes", true);
  try {
    // Three cards on a freshly built board. This used to expect four, which
    // only held because an earlier test had duplicated one.
    waitForDom(".kb-item-checkbox", "3", 5000);

    evaluate(`${findCard("beta")}.querySelector('.kb-item-checkbox').click()`);
    const saved = waitFor(
      `read path="${ACTIONS_PATH}"`,
      (c) => c.includes("- [x] beta"),
      8000
    );
    assert.ok(saved.includes("- [x] beta"), `Checkbox state not saved:\n${saved}`);
  } finally {
    restore();
    waitFor('dev:dom selector=".kb-item-checkbox" total', (o) => o.includes("No elements found"), 5000);
  }
});

test("lane rename via title edit", () => {
  setupActionsBoard();
  evaluate(
    "[...document.querySelectorAll('.kb-lane-title')].find(t => t.textContent === 'Two').click()"
  );
  waitFor('dev:dom selector=".kb-lane-title-input" total', (o) => o.includes("1"), 3000);
  evaluate([
    "const inp = document.querySelector('.kb-lane-title-input')",
    "inp.value = 'Renamed'",
    "inp.dispatchEvent(new Event('input', {bubbles:true}))",
    "inp.dispatchEvent(new FocusEvent('blur'))",
  ].join("; "));
  const saved = waitFor(`read path="${ACTIONS_PATH}"`, (c) => c.includes("## Renamed"), 8000);
  assert.ok(!saved.includes("## Two"), `Old lane title still present:\n${saved}`);
});

// The whole archive lifecycle in one test: archive, undo, archive again, then
// restore from the archive lane. These were two tests, but the second restored
// exactly what the first had archived — it could not run without it — and both
// asserted against "## Renamed", a lane title a *third* test happened to set.
// Against a freshly built board the lane is "Two".
test("archive card: archive, undo, re-archive, then restore", () => {
  setupActionsBoard();
  const restore = setPluginSetting("showArchive", true);
  try {
    // Archive gamma, then undo
    openCardMenu("gamma");
    clickMenuItem("Archive card");
    waitForDom(".kb-undo-toast", "1", 3000);
    const toastText = domTextAll(".kb-undo-toast");
    assert.ok(toastText.includes("Card archived"), `Unexpected toast: ${toastText}`);
    evaluate("document.querySelector('.kb-undo-btn').click()");
    waitFor(
      'dev:dom selector=".kb-item-title" text all',
      (out) => out.includes("gamma"),
      3000
    );
    // Until the save has run: the file held "gamma" all along. Undone before
    // it, there is no change to write, and the file keeps its own form.
    waitUntil(() => evalFn((path: string) => {
      const views: { file?: TFile; hasUnsavedChange?: boolean }[] = [];
      app.workspace.iterateAllLeaves((leaf) => void views.push(leaf.view as unknown as (typeof views)[number]));
      return views.some((v) => v.file?.path === path && v.hasUnsavedChange === false);
    }, ACTIONS_PATH), (done) => done, 8000);
    let saved = waitFor(
      `read path="${ACTIONS_PATH}"`,
      (c) => /## Two\n- (?:\[ \] )?gamma/.test(c) && !c.includes("## Archive"),
      8000
    );

    // Archive again, this time letting it stand
    openCardMenu("gamma");
    clickMenuItem("Archive card");
    waitForDom(".kb-archive-lane", "1", 5000);
    const archiveText = domTextAll(".kb-archive-lane");
    assert.ok(archiveText.includes("gamma"), `Archive lane missing card: ${archiveText}`);

    saved = waitFor(`read path="${ACTIONS_PATH}"`, (c) => c.includes("## Archive"), 8000);
    assert.ok(
      /---\n\n## Archive\n- \[ \] gamma/.test(saved),
      `Archive section malformed:\n${saved}`
    );

    // And restore it out of the archive again
    evaluate("document.querySelector('.kb-archive-item .kb-menu-btn').click()");
    clickMenuItem("Restore card");
    saved = waitFor(
      `read path="${ACTIONS_PATH}"`,
      (c) => !c.includes("## Archive") && /## Two\n- \[ \] gamma/.test(c),
      8000
    );
    assert.ok(/## Two[\s\S]*- \[ \] gamma/.test(saved), `gamma not restored:\n${saved}`);
  } finally {
    restore();
  }
});

test("lane delete shows undo toast and restores lane with cards", () => {
  setupActionsBoard();
  // Delete the "Two" lane (holds gamma). This used to target a lane called
  // "Renamed", which only existed because another test had renamed it.
  evaluate(
    "[...document.querySelectorAll('.kb-lane')].find(l => l.querySelector('.kb-lane-title').textContent === 'Two').querySelector('.kb-lane-header .kb-menu-btn').click()"
  );
  clickMenuItem("Delete list");
  waitFor('dev:dom selector=".kb-lane" total', (o) => o.includes("1"), 5000);
  waitFor(`read path="${ACTIONS_PATH}"`, (c) => !c.includes("## Two"), 8000);

  waitForDom(".kb-undo-toast", "1", 3000);
  const toastText = domTextAll(".kb-undo-toast");
  assert.ok(toastText.includes('List "Two" deleted'), `Unexpected toast: ${toastText}`);
  evaluate("document.querySelector('.kb-undo-btn').click()");
  waitFor('dev:dom selector=".kb-lane" total', (o) => o.includes("2"), 5000);

  // "## Two" is in ACTIONS_CONTENT, so waiting for it matched the file before
  // the delete had even been written. Wait for the restored card in the
  // plugin's normalised form, which only a save can produce.
  const saved = waitFor(
    `read path="${ACTIONS_PATH}"`,
    (c) => /## Two\n- \[ \] gamma/.test(c),
    8000
  );
  assert.ok(/## Two[\s\S]*- \[ \] gamma/.test(saved), `Lane restored without cards:\n${saved}`);
});

// ── External changes (e.g. Obsidian Sync) ───────────────

/**
 * Rewrite the actions board through the vault, the way a Sync pull lands: a
 * `modify` event on the open file, handled by TextFileView.onModify. `from`
 * and `to` are a plain string replacement on the current file content.
 */
function externalEdit(from: string, to: string, path = ACTIONS_PATH): void {
  // Starts the async read/modify and returns at once (evalFn is synchronous
  // only); callers poll for the effect.
  evalFn((p: string, a: string, b: string) => {
    const f = app.vault.getAbstractFileByPath(p) as TFile | null;
    if (!f) throw new Error(`externalEdit: no file ${p}`);
    void app.vault.read(f).then((c) => app.vault.modify(f, c.replace(a, b)));
  }, path, from, to);
}

/** Type into lane `laneTitle`'s add-card box and tag the element so a remount is detectable. */
function typeDraft(laneTitle: string, text: string): void {
  evalFn((title: string, value: string) => {
    const lane = [...document.querySelectorAll(".kb-lane")].find(
      (l) => l.querySelector(".kb-lane-title")?.textContent === title
    );
    const ta = lane?.querySelector<Probed>(".kb-add-item-input");
    if (!ta) throw new Error(`typeDraft: no add-card box in lane ${title}`);
    ta.focus();
    ta.value = value;
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    ta.__kbProbe = true;
  }, laneTitle, text);
}

test("external change: a half-typed card survives when the lanes are unchanged", () => {
  setupActionsBoard();
  typeDraft("Two", "half-typed");
  externalEdit("- beta", "- beta\n- remote card");
  waitFor('dev:dom selector=".kb-item-title" text all', (o) => o.includes("remote card"), 5000);
  assert.deepEqual(draftState(), { probe: true, value: "half-typed", drafts: 0 });

  // Submitting now must file the card under Two, alongside the remote change.
  evaluate(
    "document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}))"
  );
  const saved = waitFor(`read path="${ACTIONS_PATH}"`, (c) => c.includes("half-typed"), 8000);
  assert.ok(/## One[\s\S]*remote card[\s\S]*## Two[\s\S]*half-typed/.test(saved), `Unexpected file:\n${saved}`);
});

/** Whether the focused element is still the tagged draft input, and what it holds. */
function draftState(): { probe: boolean; value: string | null; drafts: number } {
  return evalFn(() => {
    const ta = document.activeElement as Probed | null;
    return {
      probe: !!ta?.__kbProbe,
      value: ta?.value ?? null,
      drafts: document.querySelectorAll(".kb-draft-notice").length,
    };
  });
}

// SortableJS marks a drag from the first touch on a card, and the board
// remounts rather than update under a drag. On Android a touch that turns into
// a scroll ends in pointercancel, which SortableJS does not listen for with
// native drag support, so the mark outlives the gesture until the next
// pointerup anywhere. The tap that focuses the add-card box is that pointerup.
test("external change: a cancelled touch on a card does not force a remount once the box is tapped", () => {
  setupActionsBoard();
  evalFn(() => {
    const card = document.querySelector(".kb-item");
    if (!card) throw new Error("no .kb-item");
    const r = card.getBoundingClientRect();
    const at = {
      bubbles: true, cancelable: true, pointerId: 7, pointerType: "touch", isPrimary: true,
      clientX: r.left + 10, clientY: r.top + 5, button: 0,
    };
    card.dispatchEvent(new PointerEvent("pointerdown", at));
    card.dispatchEvent(new PointerEvent("pointercancel", at));
    document.querySelectorAll<Probed>(".kb-add-item-input")[1].__kbProbe = true;
  });
  // Control: with the mark still set, an external change remounts. Without
  // this the test would pass whether or not the touch did anything.
  externalEdit("- beta", "- beta\n- remote one");
  waitFor('dev:dom selector=".kb-item-title" text all', (o) => o.includes("remote one"), 5000);
  assert.equal(
    evalFn(() => !!document.querySelectorAll<Probed>(".kb-add-item-input")[1].__kbProbe),
    false,
    "Setup: the cancelled touch should have left SortableJS's drag mark set"
  );

  evalFn(() => {
    const ta = document.querySelectorAll(".kb-add-item-input")[1];
    const t = ta.getBoundingClientRect();
    const tap = {
      bubbles: true, cancelable: true, pointerId: 8, pointerType: "touch", isPrimary: true,
      clientX: t.left + 5, clientY: t.top + 5, button: 0,
    };
    ta.dispatchEvent(new PointerEvent("pointerdown", tap));
    ta.dispatchEvent(new PointerEvent("pointerup", tap));
  });
  typeDraft("Two", "half-typed");
  externalEdit("- remote one", "- remote one\n- remote two");
  waitFor('dev:dom selector=".kb-item-title" text all', (o) => o.includes("remote two"), 5000);
  assert.deepEqual(draftState(), { probe: true, value: "half-typed", drafts: 0 });
});

// The plugin's setViewData() replaces the board with what it is given, and
// relies on Obsidian to have merged an unsaved change into that first.
test("external change: a card added but not yet saved is merged with it, and both are written", () => {
  const original = ACTIONS_CONTENT.replaceAll("\\n", "\n");
  for (const [from, to] of [["- gamma", "- gamma\n- remote"], ["- beta", "- beta\n- remote"], ["## Two", "## New\n- remote\n\n## Two"]]) {
    setupActionsBoard();
    typeInto(".kb-add-item-input", "local addition");
    // In one call: were the board to save in between, there would be nothing to merge.
    const unsaved = evalFn((path: string, changed: string) => {
      document.querySelector(".kb-add-item-input")!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      );
      const views: { file?: TFile; hasUnsavedChange?: boolean }[] = [];
      app.workspace.iterateAllLeaves((leaf) => void views.push(leaf.view as unknown as (typeof views)[number]));
      const waiting = views.some((v) => v.file?.path === path && v.hasUnsavedChange === true);
      void app.vault.modify(app.vault.getAbstractFileByPath(path) as TFile, changed);
      return waiting;
    }, ACTIONS_PATH, original.replace(from, to));
    assert.ok(unsaved, "Setup: the added card should still be waiting to be saved");
    const both = (text: string) => text.includes("local addition") && text.includes("remote");
    waitFor('dev:dom selector=".kb-item-title" text all', both, 5000);
    waitFor(`read path="${ACTIONS_PATH}"`, both, 5000);
    assert.equal(evalFn(() => document.querySelectorAll(".kb-draft-notice").length), 0, "A notice was shown although nothing was lost");
  }
});

// Removing a focused textarea blurs it in Chromium, and blur commits an
// inline card edit. That commit must not put the replaced board back.
test("external change: an inline card edit cut off by a remount cannot revert the remote change", () => {
  setupActionsBoard();
  evaluate(
    "[...document.querySelectorAll('.kb-item-title')].find(e => e.textContent.trim() === 'alpha').click()"
  );
  waitForDom(".kb-item-edit", "1", 3000);
  evaluate(
    "(() => { const ta = document.querySelector('.kb-item-edit'); ta.focus();" +
    " ta.value = 'alpha, edited locally'; ta.dispatchEvent(new Event('input', {bubbles:true})); })()"
  );
  externalEdit("## Two", "## Two renamed");
  try {
    waitFor('dev:dom selector=".kb-draft-notice" total', (o) => o.trim() !== "0", 5000);
    const notices = domTextAll(".kb-draft-notice");
    assert.equal(domTotal(".kb-draft-notice"), "1", `Expected one draft notice, got: ${notices}`);
    assert.ok(notices.includes("alpha, edited locally"), `Edit text not handed back: ${notices}`);
    // Past the 2s save debounce: a revert would have been written by now.
    // Genuinely time-based: this proves something does NOT happen, so there
    // is no condition to poll for.
    sleep(3000);
    const saved = cli(`read path="${ACTIONS_PATH}"`);
    assert.ok(saved.includes("## Two renamed"), `Remote rename reverted:\n${saved}`);
    assert.ok(!saved.includes("edited locally"), `Stale edit committed:\n${saved}`);
  } finally {
    evaluate("document.querySelectorAll('.kb-draft-dismiss').forEach(b => b.click())");
  }
});

// Uses the shared test board, as the other mobile test does: emulated mobile
// keeps its own saved layout (workspace-mobile.json), and whatever board this
// leaves open there is what the next run's mobile tests open. The test board is
// recreated at the start of every run; the actions board would be deleted.
test("external change: mobile layout keeps the half-typed card too", () => {
  createBoard();
  setMobile(true);
  try {
    cli("plugin:reload id=minimalist-kanban");
    showInHostLeaf(TEST_PATH);
    waitForDom(".kb-lane", "3", 8000);
    typeDraft("Done", "half-typed");
    externalEdit("- Write tests", "- Write tests\n- remote card", TEST_PATH);
    waitFor('dev:dom selector=".kb-item-title" text all', (o) => o.includes("remote card"), 5000);
    assert.deepEqual(draftState(), { probe: true, value: "half-typed", drafts: 0 });
  } finally {
    setMobile(false);
    cli("plugin:reload id=minimalist-kanban");
  }
});

test("external change: a lane rename remounts and hands back the half-typed card", () => {
  setupActionsBoard();
  typeDraft("Two", "half-typed");
  externalEdit("## Two", "## Two renamed");
  try {
    waitForDom(".kb-draft-notice", "1", 5000);
    const text = domTextAll(".kb-draft-notice");
    assert.ok(text.includes("New card in Two: half-typed"), `Unexpected notice: ${text}`);

    // Obsidian hides a notice on any click inside it; this one holds the only
    // copy of the text, so a click on the text must leave it up.
    evaluate("document.querySelector('.kb-draft-row span').click()");
    // Genuinely time-based: proving the notice does NOT go away, so there is
    // no condition to poll for. Obsidian's hide would have run by now.
    sleep(500);
    assert.equal(domTotal(".kb-draft-notice"), "1", "A click on the rescued text dismissed the notice");
    evaluate("document.querySelector('.kb-draft-dismiss').click()");
    waitFor('dev:dom selector=".kb-draft-notice" total', (o) => !o.includes("1"), 3000);
  } finally {
    // The notice stays until dismissed; do not leave it for later tests.
    evaluate("document.querySelectorAll('.kb-draft-dismiss').forEach(b => b.click())");
  }
});


// ── Obsidian's %% comments ──────────────────────────────

/**
 * The parser's `%%` rules (OPENS_PERCENT_COMMENT in src/blocks.ts) were
 * measured against Obsidian's reading view. Its metadata cache agrees with
 * reading view on every `%%` case measured, so this compares the list items
 * Obsidian indexes in plain notes against the cards the parser reads from
 * the same text, through public API only: a newer Obsidian
 * (E2E_OBSIDIAN_VERSION) that changes the rules fails here. HTML comments
 * are left out: there the cache lists items reading view hides.
 */
const COMMENT_CASES: Record<string, string[]> = {
  "inline then lone": ["- a1 %%", "- a2", "%%", "- a3"],
  "paragraph then lone": ["para %%", "", "- a2", "%%", "- a3"],
  "text after closer": ["- b1", "%%", "- b2", "end %% tail", "- b3"],
  "card after closer": ["%%", "- a", "x %%- [ ] b", "  cont", "- c"],
  "indented card after closer": ["%%", "- a", "x %%  - b", "- c"],
  "code after closer": ["%%", "- a", "x %%    - b", "- c"],
  "comment after closer": ["%%", "- a", "x %% %%", "- b", "%%", "- c"],
  "run after closer": ["%%", "- a", "%%%%", "- b", "%%", "- c"],
  "fence after closer": ["%%", "- a", "x %%```", "- b", "```", "- c"],
  "fence holds %%": ["- c1", "```", "%%", "```", "- c2", "%%", "- c3", "%%", "- c4"],
  "inline code opens nothing": ["- c1 `%%`", "- c2", "%%", "- c3"],
  "inline code closes": ["%%", "- g1", "`%%`", "- g2", "%%", "- g3"],
  "closer in a fence": ["%%", "```", "%%", "```", "- c2"],
  "one-line comment": ["%% inline %%", "- d1", "- d2"],
  "one-line in a card": ["- d0 %% x %% y %%", "- d1", "%%", "- d2"],
  "unclosed": ["- e1", "%%", "- e2", "", "## Next", "- e3"],
  "unclosed inline": ["- e1 %%", "- e2", "", "## Next", "- e3"],
  "percent on the opener's line": ["%% 50% done", "- a", "%%", "- b"],
  "percent ends the opener's line": ["%% done 50%", "- a", "%%", "- b"],
  "percent inside": ["%%", "- a", "50% x", "- b", "%%", "- c"],
  "percent in an item's %%": ["- x", "", "  %% 5% a", "  - n", "- y"],
  "percent after a closer's %%": ["%%", "- a", "%% %% 5%", "- b", "%%", "- c"],
  "closed by a run of 3": ["%%", "- a", "x %%% y", "- b", "%%", "- c"],
  "run then %%": ["%%% x %%", "- a"],
  "item comment after blank": ["- x", "", "  %%", "- y", "%%", "- z"],
  "item comment, 3 spaces": ["- x", "", "   %%", "- y", "%%", "- z"],
  "item comment closed after blank": ["- x", "- y", "  %%", "", "  %%", "- z"],
  "item comment hides nested": ["- x", "", "  %%", "  - n", "- y"],
  "item comment, blank then margin": ["- x", "", "  %%", "", "- y", "%%", "- z"],
  "item comment then list name": ["- x", "", "  %%", "## H", "- y", "%%", "- z"],
  "1 space is the file's": ["- x", "", " %%", "- y", "%%", "- z"],
  "margin %% in item comment": ["- x", "  %%", "%%", "- y"],
  "lazy text then margin %%": ["- x", "", "  %%", "text", "%%", "- y"],
  "lazy <!-- in item comment": ["- x", "  %%", "<!--", "- y", "-->", "- z"],
};

/**
 * A run of three or more opened a comment in 1.12.7 and does not in 1.15.1;
 * the parser follows the newer, so these are compared from there on.
 */
const COMMENT_RUN_CASES: Record<string, string[]> = {
  "run of 3 vs 2": ["%%%", "- g1", "%%", "- g2"],
  "run of 3 vs 4": ["%%%", "- a", "%%%%", "- b"],
  "run of 4 vs 3": ["%%%%", "- a", "%%%", "- b"],
  "run of 4 alone": ["%%%%", "- g1"],
  "run of 3, then a comment": ["%%% x", "- a", "%%", "- b", "%%", "- c"],
  "run of 3 in an item": ["- x", "", "  %%%", "  - n", "- y"],
  "closed by a run of 5": ["%%", "- a", "%%%%%", "- b", "%%", "- c"],
};

/**
 * Lines starting with three backticks or tildes, compared the same way: with
 * another backtick later on the line it is inline code, not a fence.
 */
const FENCE_CASES: Record<string, string[]> = {
  "inline code, then text": ["- a", "", "```npm test``` before merging", "", "- b"],
  "inline code alone": ["- a", "", "```npm test```", "", "- b"],
  "unbalanced backticks": ["- a", "", "```js ` x", "", "- b"],
  "inline code in a fence": ["```", "```x``` y", "- a", "```", "- b"],
  "fence with an info string": ["```js title", "- a", "```", "- b"],
  "tilde fence, backticks in its info": ["~~~ `js`", "- a", "~~~", "- b"],
  "inline code after a closer": ["%%", "- a", "x %%```y``` z", "- b"],
  "inline code, lazy in an item comment": ["- x", "  %%", "```y``` z", "  - n", "- w"],
};

/**
 * Where the other blocks begin and end, and what is inside an item: the
 * measurements src/blocks.ts was written from. Left out is what the board
 * reads otherwise on purpose: `<!--` straight under an item, which hides
 * nothing in Obsidian, and an item with nothing on its first line.
 */
const BLOCK_CASES: Record<string, string[]> = {
  "math": ["- a", "", "$$", "x = a", "- b", "+ c", "$$", "- d"],
  "math after text": ["text", "$$", "- b", "$$", "- c"],
  "math under an item": ["- a", "$$", "x", "- b", "$$", "- d"],
  "math in an item": ["- a", "", "  $$", "  x", "- b", "  $$", "- c"],
  "math on one line": ["$$ x $$", "- b"],
  "math closed after text": ["$$", "- b", "y $$ ", "- d"],
  "math not closed before text": ["$$", "x", "$$ - b", "- c"],
  "math with a list name": ["$$", "", "## h", "$$", "- d"],
  "math after a closer": ["%%", "x %% $$", "- b", "$$", "- c"],
  "one dollar more": ["$$ a $ b", "- c", "$$", "- d"],
  "HTML": ["- a", "", "<ul>", "- b", "</ul>", "- c", "", "- d"],
  "HTML after text": ["text", "<div>", "- b", "", "- c"],
  "HTML under an item": ["- a", "<div>", "- b", "", "- c"],
  "HTML in an item": ["- a", "", "  <div>", "  - x", "- b"],
  "HTML, a line of spaces": ["<div>", "- b", "  ", "- c", "", "- d"],
  "preformatted": ["<pre>", "## no", "", "- b", "</pre>", "- c"],
  "preformatted under an item": ["- a", "<pre>", "- b", "</pre>", "- c"],
  "script": ["<script>", "- b", "", "- d", "</script>", "- c"],
  "any tag alone": ["<br>", "- b", "", "- c"],
  "any tag alone after text": ["text", "<span>", "- b"],
  "tag with text": ["<b>x</b>", "- c"],
  "HTML comment after text": ["text", "<!--", "- b", "-->", "- c"],
  "HTML comment in an item": ["- x", "", "  <!--", "- y", "-->", "- z"],
  "fence in an item": ["- a", "", "  ```", "  code", "- b", "", "## B", "- c"],
  "fence under an item": ["- a", "```", "- b", "```", "- c"],
  "loose nested items": ["- buy", "", "  - milk", "", "  - eggs", "- z"],
  "heading in an item": ["- a", "", "  ## sub", "", "  more", "- z"],
  "indented items": ["  - one", "  - two", "  - three"],
  "items stepping in": ["- a", " - b", "  - c"],
  "wide marker": ["-   a", "  - b", "- c"],
  "list name after an indented item": ["  - a", "  ## B", "- c"],
  "tab after ##": ["- a", "", "##\tB", "- b"],
  "rule of dashes": ["- a", "", "- - -", "- b"],
  "rule of asterisks": ["- a", "* * *", "- b"],
  "in a numbered item": ["1. one", "   - sub", "2. two", "", "   ## h", "- c"],
  "under a wide number": ["10. one", "   - b", "- c"],
  "number in a paragraph": ["text", "2. x", "   - s", "- c"],
  "number after a quote": ["> a", "2. x", "   - s", "- c"],
  "no-break space": ["\u00a0- b", "- c"],
  "line separator": ["- one\u2028two", "- b"],
  "carriage return": ["- one\r- two", "- c"],
  "separator before code": ["- a", "", "<!-- -->", "", "    - code", "- b"],
};

test("Obsidian reads math, HTML, code and nested items as the board does", () => {
  assertSameListItems("E2E Block Case", BLOCK_CASES);
});

test("Obsidian reads %% comments in a plain note as the board does", () => {
  const version = evalFn(() => /obsidian\/([\d.]+)/.exec(navigator.userAgent)?.[1] ?? "");
  const [major, minor] = version.split(".").map(Number);
  assert.ok(major >= 1, `no Obsidian version in the user agent: "${version}"`);
  const runs = major > 1 || minor >= 15 ? COMMENT_RUN_CASES : {};
  assertSameListItems("E2E Comment Case", { ...COMMENT_CASES, ...runs });
});

test("Obsidian reads fences and inline code in a plain note as the board does", () => {
  assertSameListItems("E2E Fence Case", FENCE_CASES);
});

/**
 * Fails unless Obsidian indexes in each case's note the list items the parser
 * makes cards of (not those inside another, nor numbered ones), and the
 * headings it makes lists of.
 */
function assertSameListItems(
  base: string,
  cases: Record<string, string[]>,
  ofItem = (s: string) => /[-*+]\s+(?:\[[^\]]\]\s+)?(\S+)/.exec(s)?.[1] ?? s,
  ofCard = (title: string) => title.split(/\s/)[0]
) {
  const files = Object.entries(cases).map(([name, body], n) => {
    const path = `${base} ${n}.md`;
    createdPaths.add(path);
    return { name, path, content: ["## Todo", ...body, ""].join("\n") };
  });
  for (const f of files) {
    evalFn((p: string, c: string) => { void app.vault.adapter.write(p, c); }, f.path, f.content);
  }
  // Each note's list items, as Obsidian's metadata cache has them, once the
  // cache has indexed the content just written.
  const indexed = waitUntil(
    () => evalFn((list: { path: string; content: string }[]) => list.map(({ path, content }) => {
      const file = app.vault.getAbstractFileByPath(path) as TFile | null;
      const cache = file && app.metadataCache.getFileCache(file);
      if (!file || !cache?.sections || file.stat.size !== new TextEncoder().encode(content).length) return null;
      const items = (cache.listItems ?? []).filter((li) => li.parent < 0);
      return {
        items: items.map((li) => content.slice(li.position.start.offset, li.position.end.offset)),
        lists: (cache.headings ?? []).filter((h) => h.level === 2).map((h) => h.heading),
      };
    }), files),
    (all) => all.every((note) => note !== null),
    8000
  );
  const mismatches: string[] = [];
  files.forEach((f, n) => {
    const { items, lists } = indexed[n]!;
    const parsed = parseBoard(f.content).lanes;
    const obsidian = [lists, items.filter((s) => !/^\s*\d/.test(s)).map(ofItem)];
    const board = [parsed.map((l) => l.title), parsed.flatMap((l) => l.items.map((i) => ofCard(i.title)))];
    if (JSON.stringify(obsidian) !== JSON.stringify(board)) {
      mismatches.push(`${f.name}: Obsidian ${JSON.stringify(obsidian)}, board ${JSON.stringify(board)}`);
    }
  });
  assert.deepEqual(mismatches, [], `Obsidian and the parser disagree:\n  ${mismatches.join("\n  ")}`);
}

/**
 * What belongs to a list item, where the text is not indented as the board
 * writes it: the whole of each item Obsidian indexes against the whole of each
 * card. Left out are lines the board keeps out of a card on purpose
 * (continuesCard in src/blocks.ts): a comment on a line of its own; a numbered
 * line, which is a list item of its own; and a quote, a table, HTML and text
 * after a code block, which Obsidian's index counts to the item although in
 * CommonMark each ends it.
 */
const CARD_TEXT_CASES: Record<string, string[]> = {
  "unindented line": ["- a", "more", "- b"],
  "two unindented lines": ["- a", "more", " and more", "- b"],
  "no space after the dash": ["- a", "-more", "- b"],
  "after a blank line": ["- a", "", "more", "", "- b"],
  "indented after a blank line": ["- a", "", "  more", "- b"],
  "comment indented after a blank line": ["- a", "", "  %%", "  more", "  %%", "- b"],
  "code indented after a blank line": ["- a", "", "  ```", "  more", "  ```", "- b"],
  "math under it": ["- a", "$$", "more", "$$", "- b"],
  "code by tabs": ["- a", "", "\t\tmore", "- b"],
  "indented to a wide marker": ["-   a", "", "    more", "- b"],
  "less than a wide marker": ["-   a", "", "  more", "- b"],
  "indented after two blank lines": ["- a", "", "", "  more", "  still", "- b"],
  "indented by a tab after a blank line": ["- a", "", "\tmore", "- b"],
  "unindented after an indented paragraph": ["- a", "", "  more", "still", "- b"],
  "heading": ["- a", "### more", "- b"],
  "rule": ["- a", "---", "- b"],
  "rule of asterisks": ["- a", "***", "- b"],
  "code": ["- a", "```", "more", "```", "- b"],
  "link": ["- a", "<https://example.com>", "- b"],
  "plus": ["+ a", "+ b"],
};

test("Obsidian takes the same text into a list item as the board into a card", () => {
  const lines = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean);
  assertSameListItems(
    "E2E Card Text Case",
    CARD_TEXT_CASES,
    (item) => JSON.stringify(lines(item.replace(/^[-*+]\s+/, ""))),
    (title) => JSON.stringify(lines(title))
  );
});

// ── Other text ──────────────────────────────────────────

test("other text: what is not a card is shown under its list, and can be removed and put back", () => {
  const content = KANBAN_CONTENT.replace(
    "## In Progress",
    // createNote takes line breaks escaped, as KANBAN_CONTENT has them.
    "%%\\nnot a card\\n- [ ] nor this\\n%%\\n\\nA paragraph.\\n\\n## In Progress"
  );
  createNote(TEST_FILE, content);
  showInHostLeaf(TEST_PATH);
  waitForDom(".kb-lane", "3", 8000);
  const state = () => evalFn(() => ({
    toggles: [...document.querySelectorAll(".kb-other-text > .kb-other-text-toggle")].map((e) => e.textContent!.trim()),
    entries: [...document.querySelectorAll(".kb-other-text-body")].map((e) => e.textContent),
    toast: document.querySelector(".kb-undo-message")?.textContent ?? null,
  }));
  const click = (sel: string) => evalFn((q: string) => document.querySelector<HTMLElement>(q)!.click(), sel);
  assert.deepEqual(state().toggles, ["Other text (2)"]);
  click(".kb-other-text-toggle");
  waitUntil(state, (st) => st.entries.length === 2, 3000);
  assert.deepEqual(state().entries, ["Commentnot a card\n- [ ] nor this", "A paragraph."]);

  // It opens inside the list, over nothing.
  const boxes = evalFn(() => {
    const box = (q: string) => { const b = document.querySelector(q)!.getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; };
    return { items: box(".kb-lane-items"), text: box(".kb-other-text"), footer: box(".kb-lane-footer"), lane: box(".kb-lane") };
  });
  assert.ok(
    boxes.items.bottom <= boxes.text.top + 1 && boxes.text.bottom <= boxes.footer.top + 1 && boxes.footer.bottom <= boxes.lane.bottom + 1,
    JSON.stringify(boxes)
  );

  click("[aria-label='Remove comment']");
  waitUntil(state, (st) => st.entries.length === 1 && st.toast === "Comment removed", 3000);
  const removed = waitForFile((c) => !c.includes("not a card"));
  assert.ok(removed.includes("A paragraph.") && !removed.includes("%%"), removed);
  click(".kb-undo-btn");
  waitForFile((c) => c.includes("%%\nnot a card\n- [ ] nor this\n%%\n\nA paragraph.\n\n## In Progress"));
});

// ── Add card ────────────────────────────────────────────

const ADD_CARD_NOTE = "E2E Add Card Note";

function openAddCard(): void {
  evalFn((id: string) => (app as unknown as AppInternals).commands.executeCommandById(`${id}:add-card`), PLUGIN_ID);
  waitUntil(addCardState, (st) => st !== null && st.list !== "…", 5000);
}

function addCardState() {
  return evalFn(() => {
    const dialog = document.querySelector(".kb-add-card");
    if (!dialog) return null;
    const box = dialog.querySelector("textarea")!;
    return {
      list: dialog.querySelector(".kb-dialog-choice")!.textContent,
      text: box.value,
      focused: document.activeElement === box,
      error: dialog.querySelector(".kb-dialog-error")!.textContent,
    };
  });
}

function pressInAddCard(key: string): void {
  evalFn((k: string) => {
    document.querySelector(".kb-add-card textarea")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: k, code: k, bubbles: true, cancelable: true }));
  }, key);
}

/** Picks "<board> › <list>" in the dialog's list picker. */
function pickList(label: string): void {
  evalFn(() => document.querySelector<HTMLElement>(".kb-dialog-choice")!.click());
  waitUntil(
    () => evalFn((l: string) => {
      const row = [...document.querySelectorAll<HTMLElement>(".prompt .suggestion-item")].find((e) => e.textContent === l);
      row?.click();
      return !!row;
    }, label),
    (clicked) => clicked,
    3000
  );
  waitUntil(addCardState, (st) => st?.list === label && st.focused, 3000);
}

test("add card: from a note, to a board that is not open; the note stays in front", () => {
  createNote(TEST_FILE, KANBAN_CONTENT);
  createNote(ADD_CARD_NOTE, "A note.");
  showInHostLeaf(`${ADD_CARD_NOTE}.md`);
  openAddCard();
  assert.equal(addCardState()!.focused, true, "the text box should have the focus");
  pickList(`${TEST_FILE} › In Progress`);
  typeInto(".kb-add-card textarea", "From a note\nwith a second line");
  pressInAddCard("Enter");
  waitUntil(addCardState, (st) => st === null, 5000);
  const saved = waitForFile((c) => c.includes("From a note"));
  const cards = parseBoard(saved).lanes.find((l) => l.title === "In Progress")!.items.map((i) => i.title);
  assert.equal(cards[cards.length - 1], "From a note\nwith a second line", saved);
  assert.equal(evalFn(() => app.workspace.getActiveFile()?.path ?? null)?.includes(TEST_FILE), false, "the board was opened");

  // The next time it starts on that list, and with no text.
  openAddCard();
  const next = addCardState()!;
  assert.deepEqual([next.list, next.text], [`${TEST_FILE} › In Progress`, ""]);
});

test("add card: on the open board it keeps an unsaved change and the text being typed", () => {
  createBoard();
  typeInto(".kb-add-item-input", "just added");
  evalFn(() => {
    document.querySelector(".kb-add-item-input")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  typeInto(".kb-add-item-input", "half typed");
  openAddCard();
  pickList(`${TEST_FILE} › Done`);
  typeInto(".kb-add-card textarea", "from the dialog");
  pressInAddCard("Enter");
  waitUntil(addCardState, (st) => st === null, 5000);
  const saved = waitForFile((c) => c.includes("from the dialog"));
  assert.ok(saved.includes("just added"), `the board's unsaved change was lost:\n${saved}`);
  assert.equal(evalFn(() => document.querySelector<HTMLTextAreaElement>(".kb-add-item-input")!.value), "half typed");
  // Nothing written later puts an older board back.
  waitUntil(() => evalFn(() => document.querySelector(".kb-board")!.textContent!.includes("from the dialog")), Boolean, 3000);
});

test("add card: a board open as Markdown keeps what was just typed in it", () => {
  createBoard();
  cli('command id="minimalist-kanban:toggle-kanban-view"');
  waitUntil(toggleActionState, (st) => st.type === "markdown", 5000);
  evalFn((path: string) => {
    const leaf = app.workspace.getLeavesOfType("markdown").find((l) => (l.view as MarkdownView).file?.path === path)!;
    const editor = (leaf.view as MarkdownView).editor;
    editor.replaceRange("\n- [ ] typed in the editor", { line: editor.lastLine(), ch: editor.getLine(editor.lastLine()).length });
  }, TEST_PATH);
  openAddCard();
  pickList(`${TEST_FILE} › To Do`);
  typeInto(".kb-add-card textarea", "from the dialog");
  pressInAddCard("Enter");
  waitUntil(addCardState, (st) => st === null, 5000);
  const saved = waitForFile((c) => c.includes("from the dialog"));
  assert.ok(saved.includes("- [ ] typed in the editor"), saved);
  // The editor has taken the change, so its next save keeps the card.
  waitUntil(() => evalFn((path: string) => {
    const leaf = app.workspace.getLeavesOfType("markdown").find((l) => (l.view as MarkdownView).file?.path === path)!;
    const text = (leaf.view as MarkdownView).editor.getValue();
    return text.includes("from the dialog") && text.includes("typed in the editor");
  }, TEST_PATH), Boolean, 5000);
  cli('command id="minimalist-kanban:toggle-kanban-view"');
  waitForDom(".kb-lane", "3", 8000);
});

test("add card: link suggestions show above the dialog, and Escape closes them before it; the text is kept", () => {
  createBoard();
  ensureLinkTarget();
  openAddCard();
  evalFn(() => {
    const box = document.querySelector<HTMLTextAreaElement>(".kb-add-card textarea")!;
    box.value = "see [[";
    box.setSelectionRange(6, 6);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const onTop = () => evalFn(() => {
    const popup = document.querySelector(".kb-link-suggest.is-active");
    if (!popup) return "none";
    const b = popup.getBoundingClientRect();
    return popup.contains(document.elementFromPoint(b.left + b.width / 2, b.top + 10)) ? "on top" : "covered";
  });
  waitUntil(onTop, (st) => st !== "none", 3000);
  assert.equal(onTop(), "on top");
  pressInAddCard("Escape");
  waitUntil(onTop, (st) => st === "none", 3000);
  assert.equal(addCardState()?.text, "see [[", "Escape closed the dialog with the suggestions");
  pressInAddCard("Escape");
  waitUntil(addCardState, (st) => st === null, 3000);
  openAddCard();
  assert.equal(addCardState()!.text, "see [[");
});

// ── Cleanup ─────────────────────────────────────────────

cleanup();
// Sweep every note the run created. Tests still delete their own boards inline
// where that matters for the next test, but an inline delete only runs if the
// test got that far — this catches what a thrown test left behind, so a
// failure never leaks into the git-tracked vault (or into the next run, where
// `create` would silently turn the leftover into a numbered duplicate).
for (const path of createdPaths) {
  try { cli(`delete path="${path}" permanent`); } catch { /* already gone */ }
}
// The host note is NOT swept: it is a committed fixture (see bootstrapHostLeaf)
// and createNote never registered it. Removing it here is what left the vault
// in a state where the next run's `create` silently made "_e2e_host 1.md".

// Give the maintainer's app its real focus back. Before stopBridge(): after
// it, this eval would go through the `obsidian` launcher, which raises the window.
if (!SANDBOX) emulateLiveFocus(false);
if (COVERAGE_DIR) {
  const n = coverageStep("take", path.join(COVERAGE_DIR, "coverage.json"));
  console.log(`  coverage: ${n} plugin script instance(s) written to ${COVERAGE_DIR}`);
}
// The poller is a window-level interval, so it outlives this process. Stop it
// so a hand-driven Obsidian is not left polling a file forever.
stopBridge();

const parts = [`${passed} passed`, `${failed} failed`];
if (skipped > 0) parts.push(`${skipped} skipped`);
console.log(`\n  ${parts.join(", ")}\n`);
process.exit(failed > 0 ? 1 : 0);
