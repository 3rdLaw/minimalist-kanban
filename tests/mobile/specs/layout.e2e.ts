import { browser } from "@wdio/globals";
import { before, beforeEach, afterEach, after, describe, it } from "mocha";
import assert from "node:assert/strict";
import { obsidianPage } from "wdio-obsidian-service";
import {
  BOARD,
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
// keyboard up, editors and the add-card box that grow, and Obsidian's font
// size. Runs in its own session because it rotates the screen.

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

/**
 * Obsidian's "Font size" (Appearance), applied at once. Obsidian 1.15 keeps
 * it per device (setBaseFontSize, in localStorage); older versions in the
 * vault config.
 */
async function setFontSize(px: number): Promise<void> {
  await browser.executeObsidian(({ app }, size) => {
    const a = app as unknown as {
      setBaseFontSize?(px: number): void;
      vault: { setConfig(k: string, v: unknown): void };
      updateFontSize(): void;
    };
    if (a.setBaseFontSize) a.setBaseFontSize(size);
    else {
      a.vault.setConfig("baseFontSize", size);
      a.updateFontSize();
    }
  }, px);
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
    await setFontSize(16).catch(() => {});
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

  it("a multi-line card editor at the end of a long list stays inside the list as it grows", async function () {
    await setSetting("mobileEnterNewline", true);
    await openBoard(LONG, 3);
    await browser.execute(() => {
      const list = document.querySelector<HTMLElement>(".kb-test-leaf .kb-lane-items")!;
      list.scrollTop = list.scrollHeight;
    });
    const last = await browser.execute(() => {
      const t = Array.from(document.querySelectorAll(".kb-test-leaf .kb-lane")[0].querySelectorAll(".kb-item-title")).pop()!;
      const r = t.getBoundingClientRect();
      return { x: r.left + 20, y: r.top + r.height / 2 };
    });
    await tap(last);
    await keyboardUp();
    await browser.waitUntil(
      async () => browser.execute(() => !!document.querySelector(".kb-test-leaf .kb-item-edit")),
      { timeout: 5000, timeoutMsg: "the card editor did not open" },
    );
    await browser.pause(1500); // the view shrinks for the keyboard some time after the focus
    const text = await browser.execute(() => document.querySelector<HTMLTextAreaElement>(".kb-test-leaf .kb-item-edit")!.value);
    for (let i = 1; i <= 8; i++) await typeInto(".kb-test-leaf .kb-item-edit", text + "\nline".repeat(i));
    await browser.pause(500);
    const s = await seen(".kb-test-leaf .kb-item-edit");
    await screenshot("editor-grown-8-lines");
    console.log("grown editor:", JSON.stringify(s));
    assert.ok(s.el.bottom <= s.list.bottom + 0.5, `the card ends at ${s.el.bottom.toFixed(1)}, the list at ${s.list.bottom.toFixed(1)}`);
    assert.ok(s.submit && s.submit.bottom <= s.list.bottom + 0.5, `the check button is cut: ${JSON.stringify(s.submit)}`);
  });

  it("font size 24: the board's text scales and the lists still fit", async function () {
    await setFontSize(24);
    await setSetting("showCheckboxes", true);
    try {
      await openBoard(BOARD, 3);
      const m = await browser.execute(() => {
        const size = (sel: string) => getComputedStyle(document.querySelector(`.kb-test-leaf ${sel}`)!).fontSize;
        const board = document.querySelector(".kb-test-leaf .kb-board")!.getBoundingClientRect();
        const overflow = Array.from(document.querySelectorAll(".kb-test-leaf .kb-lane")).map((lane) => {
          const r = lane.getBoundingClientRect();
          const out = Array.from(lane.querySelectorAll(".kb-lane-header > *, .kb-item > *")).filter((c) => {
            const cr = c.getBoundingClientRect();
            return cr.right > r.right + 0.5 || cr.left < r.left - 0.5;
          });
          return { bottom: r.bottom, out: out.length };
        });
        // The checkbox sits on the first line of the card's text.
        const cb = document.querySelector(".kb-test-leaf .kb-item-checkbox")!.getBoundingClientRect();
        const title = document.querySelector(".kb-test-leaf .kb-item-title")!;
        const line = parseFloat(getComputedStyle(title).lineHeight);
        const tr = title.getBoundingClientRect();
        return {
          textSize: getComputedStyle(document.body).getPropertyValue("--font-text-size"),
          card: size(".kb-item-title"),
          laneTitle: size(".kb-lane-title"),
          addBox: size(".kb-add-item-input"),
          boardBottom: board.bottom,
          lanes: overflow,
          checkboxOffset: cb.top + cb.height / 2 - (tr.top + 1 + line / 2),
        };
      });
      await screenshot("font-size-24-portrait");
      console.log("font size 24:", JSON.stringify(m));
      // 24 * 13 / 16, times Android's font scale (1 on the test AVD).
      assert.equal(m.card, "19.5px");
      assert.equal(m.laneTitle, "19.5px");
      assert.equal(m.addBox, "19.5px");
      for (const l of m.lanes) {
        assert.equal(l.out, 0, "something sticks out of a list");
        assert.ok(l.bottom <= m.boardBottom + 1, "a list runs past the board");
      }
      assert.ok(Math.abs(m.checkboxOffset) <= 3, `the checkbox is ${m.checkboxOffset.toFixed(1)}px off the first line's centre`);
    } finally {
      await setSetting("showCheckboxes", false);
    }
  });
});
