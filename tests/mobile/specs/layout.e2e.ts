import { browser } from "@wdio/globals";
import { before, beforeEach, afterEach, after, describe, it } from "mocha";
import assert from "node:assert/strict";
import { obsidianPage } from "wdio-obsidian-service";
import {
  LONG,
  dismissDraftNotices,
  dismissKeyboard,
  inLane,
  keyboardDown,
  keyboardUp,
  openBoard,
  screenshot,
  tap,
  type Rect,
} from "./helpers";

// Layout on a phone that the other specs do not reach: landscape with the
// keyboard up, and an add-card box that grows. Runs in its own session
// because it turns the screen.

const PLUGIN = "minimalist-kanban";

async function setSetting(key: string, value: boolean): Promise<void> {
  await browser.executeObsidian(
    async ({ app }, id, k, v) => {
      const plugin = (app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins.plugins[id] as {
        settings: Record<string, unknown>;
        saveSettings(): Promise<void>;
      };
      plugin.settings[k] = v;
      await plugin.saveSettings();
    },
    PLUGIN,
    key,
    value,
  );
}

async function setOrientation(o: "PORTRAIT" | "LANDSCAPE"): Promise<void> {
  await browser.setOrientation(o);
  await browser.waitUntil(
    async () => {
      const { w, h } = await browser.execute(() => ({ w: window.innerWidth, h: window.innerHeight }));
      return o === "LANDSCAPE" ? w > h : h > w;
    },
    { timeout: 10_000, interval: 250, timeoutMsg: `the screen did not turn ${o.toLowerCase()}` },
  );
  // Obsidian lays the workspace out again after the resize.
  await browser.pause(1000);
}

/** Sets a textarea's text the way typing does (one input event) and keeps focus on it. */
async function typeInto(selector: string, value: string): Promise<void> {
  await browser.execute(
    (sel, v) => {
      const ta = document.querySelector<HTMLTextAreaElement>(sel);
      if (!ta) throw new Error(`no ${sel}`);
      ta.value = v;
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    },
    selector,
    value,
  );
}

interface Seen {
  el: Rect;
  list: Rect;
  lane: Rect;
  header: Rect | null;
  submit: Rect | null;
  scrolls: boolean;
  innerHeight: number;
  keyboardHeight: number;
}

/** Where `selector` (inside the board under test) is, with its list, its lane and the view header. */
function seen(selector: string): Promise<Seen> {
  return browser.execute((sel) => {
    const rect = (e: Element | null | undefined): Rect | null => {
      const r = e?.getBoundingClientRect();
      return r ? { top: r.top, bottom: r.bottom, left: r.left, right: r.right } : null;
    };
    const el = document.querySelector<HTMLTextAreaElement>(sel);
    if (!el) throw new Error(`no ${sel}`);
    const lane = el.closest(".kb-lane")!;
    const card = el.closest(".kb-item");
    return {
      el: rect(card ?? el)!,
      list: rect(lane.querySelector(".kb-lane-items"))!,
      lane: rect(lane)!,
      header: rect(document.querySelector(".kb-test-leaf .view-header")),
      submit: rect((card ?? el.parentElement)?.querySelector(".kb-submit-btn")),
      scrolls: el.scrollHeight > el.clientHeight + 1,
      innerHeight: window.innerHeight,
      keyboardHeight: parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--keyboard-height") || "0"),
    };
  }, selector);
}

describe("Layout on an Android phone", function () {
  before(async function () {
    const platform = await obsidianPage.getPlatform();
    assert.ok(platform.isAndroidApp, "not running in the Android app");
  });

  beforeEach(async function () {
    await obsidianPage.resetVault();
  });

  afterEach(async function () {
    if (this.currentTest?.state === "failed") {
      const name = this.currentTest.title.replace(/[^a-z0-9]+/gi, "-").slice(0, 60);
      await screenshot(`failed-${name}`).catch((e) => console.log("no failure screenshot:", e));
    }
    await browser
      .execute(() =>
        document.querySelectorAll<HTMLTextAreaElement>(".kb-add-item-input").forEach((t) => {
          t.value = "";
          t.dispatchEvent(new Event("input", { bubbles: true }));
        }),
      )
      .catch(() => {});
    await dismissDraftNotices().catch(() => {});
    await dismissKeyboard().catch(() => {});
    await setSetting("mobileEnterNewline", false).catch(() => {});
    await setOrientation("PORTRAIT").catch(() => {});
  });

  after(async function () {
    await setOrientation("PORTRAIT").catch(() => {});
  });

  it("landscape: the add-card box under a full list is above the keyboard and below the header", async function () {
    await setOrientation("LANDSCAPE");
    await openBoard(LONG, 3);
    await keyboardDown();
    await tap(await inLane(0, ".kb-add-item-input"));
    await keyboardUp();
    // The view shrinks for the keyboard some time after the focus; give the
    // box as long as the card editor gets (keyboard.e2e.ts) to settle.
    let s!: Seen;
    let visible = false;
    await browser
      .waitUntil(
        async () => {
          s = await seen(".kb-test-leaf .kb-add-item-input");
          const top = s.header ? s.header.bottom : 0;
          // 2px: the box's bottom edge lands within a pixel of the keyboard's
          // top, which Obsidian reports fractionally (keyboard top 150.67,
          // the shrunk view's bottom 151).
          visible = s.el.top >= top - 1 && s.el.bottom <= s.innerHeight - s.keyboardHeight + 2;
          return visible;
        },
        { timeout: 6000, interval: 250 },
      )
      .catch(() => {});
    await screenshot("landscape-add-box-keyboard");
    console.log("landscape add box:", JSON.stringify(s));
    assert.ok(
      visible,
      `add-card box at ${s.el.top.toFixed(0)}..${s.el.bottom.toFixed(0)}, header bottom ` +
        `${s.header?.bottom.toFixed(0)}, keyboard top ${(s.innerHeight - s.keyboardHeight).toFixed(0)}`,
    );
  });

  it("the add-card box stops growing and scrolls, leaving the list room", async function () {
    await setSetting("mobileEnterNewline", true);
    await openBoard(LONG, 3);
    await tap(await inLane(0, ".kb-add-item-input"));
    await keyboardUp();
    await typeInto(".kb-test-leaf .kb-add-item-input", "X" + "\nline".repeat(14));
    await browser.pause(500);
    const s = await seen(".kb-test-leaf .kb-add-item-input");
    await screenshot("add-box-14-lines");
    console.log("add box with 15 lines:", JSON.stringify(s));
    const lane = s.lane.bottom - s.lane.top;
    const box = s.el.bottom - s.el.top;
    const list = s.list.bottom - s.list.top;
    assert.ok(s.scrolls, "the box does not scroll");
    assert.ok(box <= lane * 0.5, `the box is ${box.toFixed(0)}px of a ${lane.toFixed(0)}px list`);
    assert.ok(list >= lane * 0.3, `the cards are squeezed to ${list.toFixed(0)}px`);
    assert.ok(
      s.submit && s.submit.bottom <= s.innerHeight - s.keyboardHeight + 1,
      `the check button is not above the keyboard: ${JSON.stringify(s.submit)}`,
    );
  });
});
