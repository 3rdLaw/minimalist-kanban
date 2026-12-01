import { browser, $, $$ } from "@wdio/globals";
import { before, beforeEach, afterEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { obsidianPage } from "wdio-obsidian-service";

// Runs in the real Obsidian Android app (see docs/MOBILE-E2E.md). The
// WebView context is the default; NATIVE_APP is only entered for things the
// page cannot do itself (screenshots that include the keyboard, real touch).

const ARTIFACTS = path.resolve(import.meta.dirname, "../artifacts");
const BOARD = "Board.md";
// openFile() can leave earlier boards in background tabs; only the active
// leaf is on screen, so every selector is scoped to it.
const LEAF = ".workspace-leaf.mod-active";

interface Rect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

interface Geometry {
  keyboardHeight: number;
  innerHeight: number;
  visualViewportHeight: number;
  viewContent: Rect;
  board: Rect;
  lanes: Rect[];
  active: { className: string; rect: Rect } | null;
}

function geometry(): Promise<Geometry> {
  return browser.execute(() => {
    const rect = (el: Element): Rect => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    };
    const board = document.querySelector(".workspace-leaf.mod-active .kb-board")!;
    const active = document.activeElement;
    return {
      keyboardHeight: parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--keyboard-height") || "0",
      ),
      innerHeight: window.innerHeight,
      visualViewportHeight: window.visualViewport?.height ?? NaN,
      viewContent: rect(board.closest(".view-content")!),
      board: rect(board),
      lanes: Array.from(board.querySelectorAll(".kb-lane"), rect),
      active:
        active && active !== document.body
          ? { className: active.className, rect: rect(active) }
          : null,
    };
  });
}

/** Wait until --keyboard-height satisfies `ok` and holds still for 3 reads. */
async function waitForKeyboard(ok: (h: number) => boolean): Promise<Geometry> {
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

/** Full-device screenshot (the WebView-only screenshot omits the keyboard). */
async function screenshot(name: string): Promise<void> {
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  const ctx = await browser.getContext();
  await browser.switchContext("NATIVE_APP");
  try {
    await browser.saveScreenshot(path.join(ARTIFACTS, `${name}.png`));
  } finally {
    await browser.switchContext(ctx as string);
  }
}

async function dismissKeyboard(): Promise<void> {
  await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur());
  if (await browser.isKeyboardShown()) await browser.hideKeyboard();
  await waitForKeyboard((h) => h === 0);
}

describe("Minimalist Kanban on Android", function () {
  before(async function () {
    const platform = await obsidianPage.getPlatform();
    assert.ok(platform.isAndroidApp, "not running in the Android app");
  });

  beforeEach(async function () {
    await obsidianPage.resetVault();
    await obsidianPage.openFile(BOARD);
    await $(`${LEAF} .kb-lane`).waitForExist({ timeout: 20_000 });
  });

  afterEach(async function () {
    if (this.currentTest?.state === "failed") {
      const name = this.currentTest.title.replace(/[^a-z0-9]+/gi, "-").slice(0, 60);
      await screenshot(`failed-${name}`).catch((e) => console.log("no failure screenshot:", e));
    }
    await dismissKeyboard().catch(() => {});
  });

  it("renders the board", async function () {
    assert.equal(await $$(`${LEAF} .kb-lane`).length, 3);
    const body = await browser.execute(() => document.body.className);
    for (const cls of ["is-mobile", "is-phone", "is-android"]) {
      assert.ok(body.split(" ").includes(cls), `body lacks ${cls}: ${body}`);
    }
  });

  it("keeps the focused add-card box and the lanes inside the board with the keyboard up", async function () {
    const down = await waitForKeyboard((h) => h === 0);
    // A real tap: chromedriver dispatches it as input, so the WebView treats
    // it as a user gesture and Android opens the soft keyboard.
    await $(`${LEAF} .kb-add-item-input`).click();
    const up = await waitForKeyboard((h) => h > 100);
    console.log("keyboard down:", JSON.stringify(down));
    console.log("keyboard up:", JSON.stringify(up));
    await screenshot("keyboard-up");

    assert.ok(await browser.isKeyboardShown(), "Android reports no soft keyboard");

    // Obsidian's documented behaviour (docs/MOBILE.md): the viewport does not
    // move, Obsidian shrinks the view instead. If this starts failing, Obsidian
    // changed how it handles the keyboard and the mobile CSS needs a re-check.
    assert.equal(up.innerHeight, down.innerHeight, "innerHeight changed");
    const vcShrink =
      down.viewContent.bottom - down.viewContent.top - (up.viewContent.bottom - up.viewContent.top);
    assert.ok(
      Math.abs(vcShrink - up.keyboardHeight) < 2,
      `.view-content shrank by ${vcShrink}, keyboard is ${up.keyboardHeight}`,
    );

    // The plugin's own layout: the board fills the shrunk view, sits above
    // the keyboard, and was not scrolled out of view to reveal the input.
    const visibleBottom = up.innerHeight - up.keyboardHeight;
    assert.ok(up.board.top >= up.viewContent.top - 1, "board scrolled above the view");
    assert.ok(up.board.bottom <= visibleBottom + 1, "board extends under the keyboard");
    assert.ok(Math.abs(up.board.bottom - up.viewContent.bottom) < 2, "board does not fill the view");

    assert.ok(up.active, "nothing focused");
    assert.match(up.active.className, /kb-add-item-input/);
    assert.ok(up.active.rect.top >= up.board.top - 1, "focused input above the board");
    assert.ok(up.active.rect.bottom <= up.board.bottom + 1, "focused input below the board");
    for (const [i, lane] of up.lanes.entries()) {
      assert.ok(lane.bottom <= up.board.bottom + 1, `lane ${i} extends past the board bottom`);
    }
  });

  it("moves a card to another lane with a real long-press drag", async function () {
    const points = await browser.execute(() => {
      const board = document.querySelector(".workspace-leaf.mod-active .kb-board")!;
      const card = Array.from(board.querySelectorAll(".kb-item")).find((el) =>
        el.textContent?.includes("Buy milk"),
      )!;
      const target = board.querySelectorAll(".kb-lane")[1].querySelector(".kb-lane-items")!;
      const c = card.getBoundingClientRect();
      const t = target.getBoundingClientRect();
      return {
        dpr: window.devicePixelRatio,
        from: { x: c.left + c.width / 2, y: c.top + c.height / 2 },
        // The second lane is only partly on a phone screen; aim at its
        // visible part so the gesture never leaves the display.
        to: { x: Math.min(t.left + t.width / 2, window.innerWidth - 24), y: t.bottom - 10 },
      };
    });

    // Record what the page actually receives, for diagnosing a failed drag.
    await browser.execute(() => {
      const w = window as unknown as { __kbEvents: Record<string, number> };
      w.__kbEvents = {};
      for (const t of [
        "pointerdown", "pointermove", "pointerup", "pointercancel",
        "touchstart", "touchmove", "touchend", "touchcancel",
        "mousedown", "dragstart", "dragend", "drop", "contextmenu",
      ]) {
        window.addEventListener(t, () => { w.__kbEvents[t] = (w.__kbEvents[t] ?? 0) + 1; }, true);
      }
      const obs = new MutationObserver((ms) => {
        for (const m of ms) {
          const el = m.target as Element;
          for (const c of ["sortable-chosen", "sortable-ghost", "sortable-drag"]) {
            if (el.classList?.contains(c)) w.__kbEvents["class:" + c] = 1;
          }
        }
      });
      obs.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class"] });
    });

    // Map CSS pixels to device pixels through the native WebView's position.
    await browser.switchContext("NATIVE_APP");
    try {
      const wv = await $("//android.webkit.WebView");
      const origin = await wv.getLocation();
      const dev = (p: { x: number; y: number }) => ({
        x: Math.round(origin.x + p.x * points.dpr),
        y: Math.round(origin.y + p.y * points.dpr),
      });
      const from = dev(points.from);
      const to = dev(points.to);
      console.log("drag", JSON.stringify({ points, origin, from, to }));
      const steps = 10;
      const moves = Array.from({ length: steps }, (_, i) => ({
        type: "pointerMove" as const,
        duration: 50,
        x: Math.round(from.x + ((to.x - from.x) * (i + 1)) / steps),
        y: Math.round(from.y + ((to.y - from.y) * (i + 1)) / steps),
      }));
      await browser.performActions([
        {
          type: "pointer",
          id: "finger1",
          parameters: { pointerType: "touch" },
          actions: [
            { type: "pointerMove", duration: 0, x: from.x, y: from.y },
            { type: "pointerDown", button: 0 },
            { type: "pause", duration: 600 }, // > Sortable's 150ms touch delay
            ...moves,
            { type: "pause", duration: 300 },
            { type: "pointerUp", button: 0 },
          ],
        },
      ]);
      await browser.releaseActions();
    } finally {
      await browser.switchContext("WEBVIEW_md.obsidian");
    }

    console.log(
      "events seen by the page:",
      JSON.stringify(await browser.execute(() => (window as unknown as { __kbEvents: unknown }).__kbEvents)),
    );
    await browser.waitUntil(
      async () => {
        const text = await obsidianPage.read(BOARD);
        const inProgress = text.split("## In Progress")[1]?.split("## Done")[0] ?? "";
        return inProgress.includes("Buy milk");
      },
      { timeout: 10_000, timeoutMsg: "card did not move to In Progress in the file" },
    );
    const lane1 = await browser.execute(() =>
      document.querySelectorAll(".workspace-leaf.mod-active .kb-lane")[1].textContent ?? "",
    );
    assert.ok(lane1.includes("Buy milk"), "card not rendered in In Progress");
    // SortableJS cleans its marker classes up when the drag ends; a leftover
    // would mean it still thinks a drag is in progress (see MOBILE.md, "Sync
    // landing while you type").
    const leftovers = await browser.execute(
      () => document.querySelectorAll(".sortable-chosen, .sortable-ghost, .sortable-drag").length,
    );
    assert.equal(leftovers, 0, "SortableJS drag state left behind");
  });
});
