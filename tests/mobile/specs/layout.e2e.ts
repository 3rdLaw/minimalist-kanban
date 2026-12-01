import { browser } from "@wdio/globals";
import { before, beforeEach, afterEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import { obsidianPage } from "wdio-obsidian-service";
import {
  LONG,
  dismissDraftNotices,
  dismissKeyboard,
  inLane,
  keyboardUp,
  openBoard,
  screenshot,
  tap,
  type Rect,
} from "./helpers";

// Layout on a phone that the other specs do not reach: an add-card box that
// grows.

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
