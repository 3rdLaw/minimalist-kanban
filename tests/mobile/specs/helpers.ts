import { browser, $ } from "@wdio/globals";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { obsidianPage } from "wdio-obsidian-service";

// Shared by the Android specs (docs/MOBILE-E2E.md). Coordinates passed to the
// gesture helpers are CSS pixels in the WebView, the same space as
// getBoundingClientRect(); they are converted to device pixels here.

export const ARTIFACTS = path.resolve(import.meta.dirname, "../artifacts");
export const WEBVIEW = "WEBVIEW_md.obsidian";
// The board under test (see openBoard); every selector is scoped to it.
export const LEAF = ".kb-test-leaf";

export const BOARD = "Board.md";
/** 25 cards in Backlog, so that lane overflows the phone screen. */
export const LONG = "Long.md";
/** One list: a card with a fenced code block, then two plain cards. */
export const CODE = "Code.md";

export interface Pt {
  x: number;
  y: number;
}

export interface Rect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface Geometry {
  keyboardHeight: number;
  innerHeight: number;
  innerWidth: number;
  visualViewportHeight: number;
  viewContent: Rect;
  board: Rect;
  boardScroll: { left: number; top: number };
  lanes: Rect[];
  active: { className: string; rect: Rect } | null;
  /** Ancestors of .kb-view scrolled either way (should always be empty). */
  scrolledAncestors: string[];
}

export function geometry(): Promise<Geometry> {
  return browser.execute(() => {
    const rect = (el: Element): Rect => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    };
    const board = document.querySelector<HTMLElement>(".kb-test-leaf .kb-board")!;
    const active = document.activeElement;
    const scrolledAncestors: string[] = [];
    for (let el = board.closest(".kb-view"); el; el = el.parentElement) {
      if (el.scrollTop !== 0 || el.scrollLeft !== 0) {
        scrolledAncestors.push(`${el.className}: top ${el.scrollTop}, left ${el.scrollLeft}`);
      }
    }
    return {
      keyboardHeight: parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--keyboard-height") || "0",
      ),
      innerHeight: window.innerHeight,
      innerWidth: window.innerWidth,
      visualViewportHeight: window.visualViewport?.height ?? NaN,
      viewContent: rect(board.closest(".view-content")!),
      board: rect(board),
      boardScroll: { left: board.scrollLeft, top: board.scrollTop },
      lanes: Array.from(board.querySelectorAll(".kb-lane"), rect),
      active:
        active && active !== document.body
          ? { className: active.className, rect: rect(active) }
          : null,
      scrolledAncestors,
    };
  });
}

/** Wait until --keyboard-height satisfies `ok` and holds still for 3 reads. */
export async function waitForKeyboard(ok: (h: number) => boolean): Promise<Geometry> {
  let last = NaN;
  let stable = 0;
  let g!: Geometry;
  await browser.waitUntil(
    async () => {
      g = await geometry();
      stable = g.keyboardHeight === last ? stable + 1 : 0;
      last = g.keyboardHeight;
      return ok(g.keyboardHeight) && stable >= 2;
    },
    { timeout: 15_000, interval: 250, timeoutMsg: "keyboard height never settled" },
  );
  return g;
}

export const keyboardUp = () => waitForKeyboard((h) => h > 100);
export const keyboardDown = () => waitForKeyboard((h) => h === 0);

/** Run `fn` in the NATIVE_APP context, then return to the WebView. */
export async function inNative<T>(fn: () => Promise<T>): Promise<T> {
  await browser.switchContext("NATIVE_APP");
  try {
    return await fn();
  } finally {
    await browser.switchContext(WEBVIEW);
  }
}

/** Full-device screenshot (the WebView-only screenshot omits the keyboard). */
export async function screenshot(name: string): Promise<string> {
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  const file = path.join(ARTIFACTS, `${name}.png`);
  await inNative(() => browser.saveScreenshot(file));
  return file;
}

export async function dismissKeyboard(): Promise<void> {
  await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur());
  if (await browser.isKeyboardShown()) await browser.hideKeyboard();
  await keyboardDown();
}

/**
 * Opens `file` and waits for its lanes. Boards left open by earlier tests are
 * closed first: Obsidian keeps them as hidden tabs, and their elements (and
 * scroll positions) would otherwise be found by selectors. The view's
 * element gets the class `kb-test-leaf` (LEAF), which scopes every selector.
 */
export async function openBoard(file: string, lanes: number): Promise<void> {
  await browser.executeObsidian(({ app }) => {
    app.workspace.detachLeavesOfType("kanban-board");
  });
  await obsidianPage.openFile(file);
  await browser.waitUntil(
    async () =>
      (await browser.executeObsidian(({ app, obsidian }) => {
        const view = app.workspace.getActiveViewOfType(obsidian.View);
        document.querySelectorAll(".kb-test-leaf").forEach((e) => e.classList.remove("kb-test-leaf"));
        view?.containerEl.classList.add("kb-test-leaf");
        return `${app.workspace.getActiveFile()?.path}:${view?.containerEl.querySelectorAll(".kb-lane").length}`;
      })) === `${file}:${lanes}`,
    { timeout: 20_000, timeoutMsg: `${file} never showed ${lanes} lanes` },
  );
  // Closing a board with text in it hands the text back in a notice.
  await browser.execute(() =>
    document.querySelectorAll<HTMLElement>(".kb-draft-dismiss").forEach((b) => b.click()),
  );
}

/**
 * SortableJS's module state, read through the instance it stores on a list
 * element: `dragged` is the element it thinks is being dragged (set from the
 * first pointerdown on a card until the gesture ends), `active` a drag in
 * progress. KanbanView.setViewData remounts the board while either is set.
 */
export function sortableState(): Promise<{ dragged: string | null; active: boolean }> {
  return browser.execute(() => {
    const el = document.querySelector(".kb-test-leaf .kb-lane-items") as unknown as Record<string, unknown> | null;
    if (!el) throw new Error("no list element");
    const key = Object.keys(el).find((k) => k.startsWith("Sortable"));
    const inst = key ? (el[key] as { constructor: { dragged: Element | null; active: unknown } }) : null;
    if (!inst) throw new Error("no SortableJS instance on the list element");
    const S = inst.constructor;
    return {
      dragged: S.dragged ? (S.dragged.textContent ?? "").trim() || S.dragged.className : null,
      active: S.active != null,
    };
  });
}

// ── Locating things on the page ─────────────────────────

/** Centre of the card whose text is `title`, and its lane's index. */
export function cardCenter(title: string): Promise<Pt> {
  return browser.execute((t) => {
    const card = Array.from(
      document.querySelectorAll(".kb-test-leaf .kb-item"),
    ).find((el) => el.querySelector(".kb-item-title")?.textContent?.trim() === t);
    if (!card) throw new Error(`no card "${t}"`);
    const r = card.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, title);
}

/**
 * A point on the element matching `selector` inside lane `lane` (0-based):
 * its centre, moved inside the screen when the lane is only partly on it.
 */
export function inLane(lane: number, selector: string): Promise<Pt> {
  return browser.execute(
    (i, sel) => {
      const l = document.querySelectorAll(".kb-test-leaf .kb-lane")[i];
      const el = l?.querySelector(sel);
      if (!el) throw new Error(`no ${sel} in lane ${i}`);
      const r = el.getBoundingClientRect();
      const m = Math.min(10, r.width / 4);
      const left = Math.max(r.left, 0) + m;
      const right = Math.min(r.right, window.innerWidth) - m;
      if (right <= left) {
        const anc: string[] = [];
        for (let a = l.parentElement; a; a = a.parentElement) {
          if (a.scrollLeft || a.scrollTop) anc.push(`${a.className}: ${a.scrollLeft},${a.scrollTop}`);
        }
        throw new Error(
          `${sel} in lane ${i} is off screen: x ${r.left}..${r.right} of ${window.innerWidth}; scrolled: ${anc.join("; ")}`,
        );
      }
      return { x: Math.min(Math.max(r.left + r.width / 2, left), right), y: r.top + r.height / 2 };
    },
    lane,
    selector,
  );
}

/** Lane titles with their card texts, in on-screen order. */
export function laneMap(): Promise<Record<string, string[]>> {
  return browser.execute(() => {
    const out: Record<string, string[]> = {};
    for (const l of document.querySelectorAll(".kb-test-leaf .kb-lane")) {
      const title = l.querySelector(".kb-lane-title")?.textContent?.trim() ?? "?";
      out[title] = Array.from(l.querySelectorAll(".kb-item-title"), (t) => t.textContent!.trim());
    }
    return out;
  });
}

/** The card lines under `## heading` in a board file. */
export function section(text: string, heading: string): string[] {
  const start = text.indexOf(`## ${heading}\n`);
  if (start < 0) return [];
  const rest = text.slice(start + heading.length + 4);
  const end = rest.search(/^## /m);
  return (end < 0 ? rest : rest.slice(0, end))
    .split("\n")
    .filter((l) => l.startsWith("- "))
    .map((l) => l.replace(/^- (\[.\] )?/, ""));
}

/** Waits for the saved file to satisfy `ok` (the view saves after ~2s). */
export async function waitForFile(
  file: string,
  ok: (text: string) => boolean,
  what: string,
  timeout = 10_000,
): Promise<string> {
  let text = "";
  await browser.waitUntil(
    async () => {
      text = await obsidianPage.read(file);
      return ok(text);
    },
    { timeout, interval: 250, timeoutMsg: `${file}: ${what}` },
  ).catch((e: Error) => {
    throw new Error(`${e.message}\n--- file ---\n${text}`);
  });
  return text;
}

// ── External writes (a stand-in for Obsidian Sync) ──────

/**
 * Replaces `from` with `to` in `file` through the vault API, the way an
 * external change reaches an open view (setViewData(data, false)). This is
 * NOT Obsidian Sync, which needs an account; it exercises the same view code
 * path a Sync pull does, without Sync's own timing.
 */
export async function externalEdit(file: string, from: string, to: string): Promise<void> {
  await browser.executeObsidian(
    async ({ app, obsidian }, p, a, b) => {
      const f = app.vault.getAbstractFileByPath(p);
      if (!(f instanceof obsidian.TFile)) throw new Error(`externalEdit: no file ${p}`);
      const c = await app.vault.read(f);
      if (!c.includes(a)) throw new Error(`externalEdit: "${a}" not in ${p}`);
      await app.vault.modify(f, c.replace(a, b));
    },
    file,
    from,
    to,
  );
}

/** Marks the focused element so a remount (which replaces it) is detectable. */
export async function tagFocused(): Promise<void> {
  const ok = await browser.execute(() => {
    const el = document.activeElement as (HTMLElement & { __kbProbe?: boolean }) | null;
    if (!el || el === document.body) return false;
    el.__kbProbe = true;
    return true;
  });
  assert.ok(ok, "nothing focused to tag");
}

export interface DraftState {
  /** The focused element is the one tagFocused() marked. */
  probe: boolean;
  value: string | null;
  drafts: number;
}

export function draftState(): Promise<DraftState> {
  return browser.execute(() => {
    const el = document.activeElement as (HTMLTextAreaElement & { __kbProbe?: boolean }) | null;
    return {
      probe: !!el?.__kbProbe,
      value: el && "value" in el ? el.value : null,
      drafts: document.querySelectorAll(".kb-draft-notice").length,
    };
  });
}

/** Whether any element tagged by tagFocused() is still in the document. */
export function probeAlive(): Promise<boolean> {
  return browser.execute(() =>
    Array.from(document.querySelectorAll("textarea, input")).some(
      (el) => (el as HTMLElement & { __kbProbe?: boolean }).__kbProbe,
    ),
  );
}

// ── Recording what the page receives ────────────────────

const EVENTS = [
  "pointerdown", "pointermove", "pointerup", "pointercancel",
  "touchstart", "touchmove", "touchend", "touchcancel",
  "mousedown", "click", "dragstart", "dragend", "drop", "contextmenu",
];

/** Starts counting the DOM events a gesture produces (see eventCounts). */
export async function recordEvents(): Promise<void> {
  await browser.execute((types) => {
    const w = window as unknown as { __kbEvents: Record<string, number>; __kbRec?: boolean };
    w.__kbEvents = {};
    if (w.__kbRec) return;
    w.__kbRec = true;
    for (const t of types) {
      window.addEventListener(
        t,
        () => { w.__kbEvents[t] = (w.__kbEvents[t] ?? 0) + 1; },
        true,
      );
    }
  }, EVENTS);
}

export function eventCounts(): Promise<Record<string, number>> {
  return browser.execute(
    () => (window as unknown as { __kbEvents: Record<string, number> }).__kbEvents ?? {},
  );
}

export function sortableLeftovers(): Promise<number> {
  return browser.execute(
    () => document.querySelectorAll(".sortable-chosen, .sortable-ghost, .sortable-drag, .sortable-fallback").length,
  );
}

// ── Real touch input ────────────────────────────────────

interface Mapping {
  dpr: number;
  origin: Pt;
}

let origin: { at: Pt; page: string } | null = null;

/**
 * CSS px -> device px, through the native WebView's position on screen. The
 * position is looked up again only when the page's size has changed (it was
 * turned, say): the lookup is a trip to the native context and back.
 */
async function mapping(): Promise<Mapping> {
  const { dpr, page } = await browser.execute(() => ({
    dpr: window.devicePixelRatio,
    page: `${window.innerWidth}x${window.innerHeight}`,
  }));
  if (origin?.page !== page) {
    origin = { at: await inNative(async () => $("//android.webkit.WebView").getLocation()), page };
  }
  return { dpr, origin: origin.at };
}

const dev = (m: Mapping, p: Pt): Pt => ({
  x: Math.round(m.origin.x + p.x * m.dpr),
  y: Math.round(m.origin.y + p.y * m.dpr),
});

// ── Obsidian's native interface ─────────────────────────
// Since 1.16 Obsidian on Android draws its menus and navigation bar with
// native views (setting "Native interface", on by default). They are not in
// the page, so they are found through UiAutomator instead.

interface NativeNode {
  /** Its text, or else its content description. */
  label: string;
  rect: Rect;
}

/** Every native view on screen outside the WebView, in CSS px. */
export async function nativeNodes(): Promise<NativeNode[]> {
  const m = await mapping();
  const xml = await inNative(async () => {
    // A menu is a window of its own, which the page source leaves out otherwise.
    await browser.updateSettings({ enableMultiWindows: true });
    try {
      return await browser.getPageSource();
    } finally {
      await browser.updateSettings({ enableMultiWindows: false });
    }
  });
  const outside = xml.replace(/<android\.webkit\.WebView[\s\S]*<\/android\.webkit\.WebView>/, "");
  const nodes: NativeNode[] = [];
  for (const [, attrs] of outside.matchAll(/<[\w.$]+ ([^>]*?)\/?>/g)) {
    const a = Object.fromEntries(Array.from(attrs.matchAll(/([\w-]+)="([^"]*)"/g), (x) => [x[1], x[2]]));
    const b = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(a.bounds ?? "");
    if (!b) continue;
    const x = (v: string) => (+v - m.origin.x) / m.dpr;
    const y = (v: string) => (+v - m.origin.y) / m.dpr;
    nodes.push({
      label: a.text || a["content-desc"] || "",
      rect: { left: x(b[1]), top: y(b[2]), right: x(b[3]), bottom: y(b[4]) },
    });
  }
  return nodes;
}

export const hasNativeInterface = () => browser.execute(() => document.body.classList.contains("has-native-chrome"));

/** The centre of the open menu's item `title`, in Obsidian's own menu or a native one. */
export async function menuItem(title: string): Promise<Pt | null> {
  const inPage = await browser.execute((t) => {
    const el = Array.from(document.querySelectorAll<HTMLElement>(".menu-item-title")).find(
      (e) => e.textContent?.trim() === t && e.offsetParent !== null,
    );
    const r = el?.getBoundingClientRect();
    return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
  }, title);
  if (inPage || !(await hasNativeInterface())) return inPage;
  const r = (await nativeNodes()).find((n) => n.label === title)?.rect;
  return r ? { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 } : null;
}

/** Obsidian's floating navigation bar, drawn in the page or natively. */
export async function navigationBar(): Promise<Rect | null> {
  if (!(await hasNativeInterface())) {
    return browser.execute(() => {
      const bar = Array.from(document.querySelectorAll<HTMLElement>(".mobile-navbar")).find(
        (n) => n.offsetParent !== null || getComputedStyle(n).position === "fixed",
      );
      const r = bar?.getBoundingClientRect();
      return r && r.height > 0 ? { top: r.top, bottom: r.bottom, left: r.left, right: r.right } : null;
    });
  }
  const nodes = await nativeNodes();
  const button = nodes.find((n) => n.label === "Open quick switcher")?.rect;
  if (!button) return null;
  // The outermost view around the button that is still bar-sized.
  const around = nodes
    .map((n) => n.rect)
    .filter((r) => r.top <= button.top && r.bottom >= button.bottom && r.left <= button.left && r.right >= button.right)
    .filter((r) => r.bottom - r.top < 200);
  return around.reduce((a, b) => (b.top < a.top || b.right - b.left > a.right - a.left ? b : a), button);
}

type Seg = { to: Pt; ms: number } | { pause: number };

type Action =
  | { type: "pointerMove"; duration: number; x: number; y: number }
  | { type: "pointerDown" | "pointerUp"; button: 0 }
  | { type: "pause"; duration: number };

/**
 * One finger: down at `start`, then each segment (a straight move over `ms`,
 * split into ~25ms steps, or a pause), then up. Injected through UiAutomator2
 * as Android MotionEvents, so the WebView treats it as a real touch.
 */
export async function touch(start: Pt, segs: Seg[]): Promise<void> {
  const m = await mapping();
  let cur = dev(m, start);
  const actions: Action[] = [
    { type: "pointerMove", duration: 0, x: cur.x, y: cur.y },
    { type: "pointerDown", button: 0 },
  ];
  for (const s of segs) {
    if ("pause" in s) {
      actions.push({ type: "pause", duration: s.pause });
      continue;
    }
    const to = dev(m, s.to);
    const steps = Math.max(1, Math.round(s.ms / 25));
    for (let i = 1; i <= steps; i++) {
      actions.push({
        type: "pointerMove",
        duration: Math.round(s.ms / steps),
        x: Math.round(cur.x + ((to.x - cur.x) * i) / steps),
        y: Math.round(cur.y + ((to.y - cur.y) * i) / steps),
      });
    }
    cur = to;
  }
  actions.push({ type: "pointerUp", button: 0 });
  await inNative(async () => {
    await browser.performActions([
      { type: "pointer", id: "finger1", parameters: { pointerType: "touch" }, actions },
    ]);
    await browser.releaseActions();
  });
}

export const tap = (p: Pt) => touch(p, [{ pause: 60 }]);

/** A scroll gesture: no hold, a steady move, a short stop so it does not fling. */
export const swipe = (from: Pt, to: Pt, ms = 400) =>
  touch(from, [{ to, ms }, { pause: 150 }]);

/** Long-press (past SortableJS's 150ms touch delay), drag, hold, release. */
export const longPressDrag = (
  from: Pt,
  to: Pt,
  { hold = 600, ms = 500, endHold = 300 }: { hold?: number; ms?: number; endHold?: number } = {},
) => touch(from, [{ pause: hold }, { to, ms }, { pause: endHold }]);

// ── Android keys ────────────────────────────────────────

export const KEYCODE = { HOME: 3, BACK: 4, ENTER: 66 } as const;

export async function pressKey(code: number): Promise<void> {
  await browser.pressKeyCode(code);
}

// ── Known bugs and quarantine ───────────────────────────

/**
 * Runs a test whose correct assertion currently fails because of a confirmed
 * plugin bug. The body states the CORRECT behaviour. An AssertionError is the
 * expected outcome: it is logged (with its measured numbers) and the test
 * passes. Any other error (a setup step or a wait timing out) still fails the
 * test, and so does the body passing: then the bug is gone or the test no
 * longer reproduces it, and this wrapper must be removed.
 */
export async function knownBug(bug: string, body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } catch (e) {
    if (e instanceof assert.AssertionError) {
      const line = `KNOWN BUG (${bug}) reproduced: ${e.message}`;
      console.log(line);
      fs.mkdirSync(ARTIFACTS, { recursive: true });
      fs.appendFileSync(path.join(ARTIFACTS, "known-bugs.log"), `${new Date().toISOString()} ${line}\n`);
      return;
    }
    throw e;
  }
  throw new Error(
    `KNOWN BUG (${bug}) did not reproduce: the correct behaviour now holds. ` +
      "If the bug was fixed, drop the knownBug() wrapper so this is an ordinary test.",
  );
}

/**
 * Quarantined tests are listed (as pending) but only run with
 * MOBILE_QUARANTINE=1, because they are not reliable enough to gate on.
 */
export const QUARANTINE = process.env.MOBILE_QUARANTINE === "1";

/**
 * MOBILE_MUTATION re-introduces a known-bad variant of the plugin's mobile
 * handling, to prove a test can fail. Unset in normal runs. Values:
 *   overflow-hidden    `.is-mobile .kb-view { overflow: hidden }`, the rule
 *                      before 0.5.0 that let the browser scroll the board
 *                      away when an input was focused (docs/MOBILE.md);
 *                      also blocks Board.svelte's focusin scrollTop reset.
 *   no-phone-padding   drops `.is-phone .kb-board`'s bottom padding for the
 *                      floating navigation bar.
 *   no-absolute        drops the board's absolute positioning inside the view
 *                      (the fix for the keyboard resize, docs/MOBILE.md) for
 *                      the desktop rule, `height: 100%`.
 */
export async function applyMutation(): Promise<string | null> {
  const m = process.env.MOBILE_MUTATION;
  if (!m) return null;
  const css: Record<string, string> = {
    "overflow-hidden": ".is-mobile .kb-view { overflow: hidden !important; }",
    "no-phone-padding": ".is-phone .kb-board { padding-bottom: 16px !important; }",
    "no-absolute": ".is-mobile .kb-board { position: static !important; height: 100% !important; }",
  };
  if (!css[m]) throw new Error(`unknown MOBILE_MUTATION ${m}`);
  await browser.execute(
    (text, blockReset) => {
      let el = document.getElementById("kb-test-mutation");
      if (!el) {
        el = document.createElement("style");
        el.id = "kb-test-mutation";
        document.head.appendChild(el);
      }
      el.textContent = text;
      const w = window as unknown as { __kbBlockReset?: boolean };
      if (blockReset && !w.__kbBlockReset) {
        w.__kbBlockReset = true;
        // Captured at the document, so the board's own focusin listener
        // (which resets ancestors' scrollTop) never sees the event.
        document.addEventListener(
          "focusin",
          (e) => {
            if ((e.target as Element).closest?.(".kb-board")) e.stopPropagation();
          },
          true,
        );
      }
    },
    css[m],
    m === "overflow-hidden",
  );
  console.log(`MOBILE_MUTATION=${m} applied`);
  return m;
}

/** Marks the board element, which an in-place update keeps and a remount replaces. */
export async function tagBoard(): Promise<void> {
  await browser.execute(() => {
    (document.querySelector(".kb-test-leaf .kb-board") as HTMLElement & {
      __kbProbe?: boolean;
    }).__kbProbe = true;
  });
}

export function boardTagged(): Promise<boolean> {
  return browser.execute(
    () =>
      !!(document.querySelector(".kb-test-leaf .kb-board") as
        | (HTMLElement & { __kbProbe?: boolean })
        | null)?.__kbProbe,
  );
}

/** Waits until a card with text `title` is on screen. */
export async function waitForCard(title: string, timeout = 10_000): Promise<void> {
  await browser.waitUntil(
    async () => Object.values(await laneMap()).some((cards) => cards.includes(title)),
    { timeout, interval: 100, timeoutMsg: `card "${title}" never rendered` },
  );
}

/** Clicks every draft-notice Dismiss button (cleanup between tests). */
export async function dismissDraftNotices(): Promise<void> {
  await browser.execute(() =>
    document.querySelectorAll<HTMLElement>(".kb-draft-dismiss").forEach((b) => b.click()),
  );
}

/** A tap at device pixels (for things outside the WebView, like Gboard). */
export async function tapDevice(p: Pt): Promise<void> {
  await inNative(async () => {
    await browser.performActions([
      {
        type: "pointer",
        id: "finger1",
        parameters: { pointerType: "touch" },
        actions: [
          { type: "pointerMove", duration: 0, x: Math.round(p.x), y: Math.round(p.y) },
          { type: "pointerDown", button: 0 },
          { type: "pause", duration: 60 },
          { type: "pointerUp", button: 0 },
        ],
      },
    ]);
    await browser.releaseActions();
  });
}

const GBOARD_PACKAGE = "com.google.android.inputmethod.latin";

/**
 * Gboard's keys as UiAutomator sees them: key -> centre in device pixels.
 * Gboard exposes every key as an accessibility node (content-desc "q", "Space",
 * "Send"/"Done"/"Next"/"Enter", ...), but only in the keyboard's own window,
 * which UiAutomator2 leaves out of the page source unless its
 * `enableMultiWindows` setting is on. Letters are keyed by their lower-case
 * content-desc (it turns upper-case with Shift), Enter/the action key as "\n"
 * (resource-id key_pos_ime_action, whatever its label), Space as " ".
 */
export async function gboardKeys(): Promise<Map<string, Pt>> {
  const xml = await inNative(async () => {
    await browser.updateSettings({ enableMultiWindows: true });
    try {
      return await browser.getPageSource();
    } finally {
      await browser.updateSettings({ enableMultiWindows: false });
    }
  });
  const keys = new Map<string, Pt>();
  for (const [, attrs] of xml.matchAll(/<[\w.$]+ ([^>]*?)\/?>/g)) {
    const a = Object.fromEntries(Array.from(attrs.matchAll(/([\w-]+)="([^"]*)"/g), (m) => [m[1], m[2]]));
    if (a.package !== GBOARD_PACKAGE || a.clickable !== "true") continue;
    const b = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/.exec(a.bounds ?? "");
    if (!b) continue;
    const at = { x: (+b[1] + +b[3]) / 2, y: (+b[2] + +b[4]) / 2 };
    const id = (a["resource-id"] ?? "").split("/").pop();
    const desc = a["content-desc"] ?? "";
    if (id === "key_pos_ime_action") keys.set("\n", at);
    else if (id === "key_pos_space") keys.set(" ", at);
    else if (/^\p{L}$/u.test(desc)) keys.set(desc.toLowerCase(), at);
  }
  return keys;
}

/**
 * Where Gboard's key `k` is when UiAutomator does not report it: the stock
 * QWERTY layout of the API 36 image's Gboard, as fractions of the keyboard's
 * size, measured from a screenshot. Only a fallback; another layout or Gboard
 * version moves the keys.
 */
async function gboardKeyByPosition(k: string, keyboardHeightCss: number): Promise<Pt> {
  const { width, height } = await inNative(() => browser.getWindowSize());
  const dpr = await browser.execute(() => window.devicePixelRatio);
  const kbH = keyboardHeightCss * dpr;
  const top = height - kbH;
  const rows = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];
  const rowY = [0.224, 0.4, 0.575, 0.751].map((f) => top + f * kbH);
  if (k === "\n") return { x: 0.92 * width, y: rowY[3] };
  if (k === " ") return { x: 0.55 * width, y: rowY[3] };
  const r = rows.findIndex((row) => row.includes(k));
  if (r < 0) throw new Error(`no Gboard key for ${JSON.stringify(k)}`);
  return { x: ((rows[r].indexOf(k) + [0.5, 1, 2][r]) / 10) * width, y: rowY[r] };
}

/**
 * Taps Gboard's own keys ("\n" is the action key: Enter, Send, Done...), found
 * through UiAutomator (gboardKeys); a key it does not report is tapped by
 * position instead, and the fallback is logged.
 */
export async function gboard(keys: string, keyboardHeightCss: number): Promise<void> {
  const found = await gboardKeys();
  for (const k of keys) {
    let at = found.get(k);
    if (!at) {
      console.log(`gboard: no accessibility node for ${JSON.stringify(k)}; tapping it by position`);
      at = await gboardKeyByPosition(k, keyboardHeightCss);
    }
    await tapDevice(at);
  }
}


/** Ancestors of the board (above .kb-view) scrolled either way. */
export function scrolledAncestors(): Promise<string[]> {
  return browser.execute(() => {
    const out: string[] = [];
    const view = document.querySelector(".kb-test-leaf .kb-view");
    for (let el = view; el; el = el.parentElement) {
      if (el.scrollTop || el.scrollLeft) out.push(`${el.className}: top ${el.scrollTop}, left ${el.scrollLeft}`);
    }
    return out;
  });
}
