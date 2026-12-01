import { browser } from "@wdio/globals";
import { before, beforeEach, afterEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import { obsidianPage } from "wdio-obsidian-service";
import {
  BOARD,
  cardCenter,
  dismissDraftNotices,
  dismissKeyboard,
  draftState,
  gboard,
  inLane,
  keyboardUp,
  laneMap,
  openBoard,
  screenshot,
  section,
  tap,
  waitForFile,
  type Pt,
  type Rect,
} from "./helpers";

// What Enter does on a soft keyboard, and the check-mark submit button that
// appears when Enter adds a new line ("Enter key adds new line on mobile",
// `mobileEnterNewline`). Enter is Gboard's own action key, tapped in
// NATIVE_APP (see gboard() in helpers.ts); text is typed with browser.keys().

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

/** Runs `body` with `mobileEnterNewline` set, restoring the default after. */
async function withMobileNewline(on: boolean, body: () => Promise<void>): Promise<void> {
  await setSetting("mobileEnterNewline", on);
  try {
    // The board is opened after the change, so it mounts with it.
    await openBoard(BOARD, 3);
    await body();
  } finally {
    await setSetting("mobileEnterNewline", false);
  }
}

interface KeyLog {
  type: string;
  key?: string;
  code?: string;
  keyCode?: number;
  isComposing?: boolean;
  inputType?: string;
  data?: string | null;
}

/** Records keydown/beforeinput/input on the focused textarea's document. */
async function recordKeys(): Promise<void> {
  await browser.execute(() => {
    const w = window as unknown as { __kbKeys: unknown[]; __kbKeysOn?: boolean };
    w.__kbKeys = [];
    if (w.__kbKeysOn) return;
    w.__kbKeysOn = true;
    document.addEventListener(
      "keydown",
      (e) => w.__kbKeys.push({ type: "keydown", key: e.key, code: e.code, keyCode: e.keyCode, isComposing: e.isComposing }),
      true,
    );
    for (const t of ["beforeinput", "input"]) {
      document.addEventListener(
        t,
        (e) => {
          const ie = e as InputEvent;
          w.__kbKeys.push({ type: t, inputType: ie.inputType, data: ie.data, isComposing: ie.isComposing });
        },
        true,
      );
    }
  });
}

function keyLog(): Promise<KeyLog[]> {
  return browser.execute(() => (window as unknown as { __kbKeys: KeyLog[] }).__kbKeys);
}

function rect(selector: string): Promise<Rect | null> {
  return browser.execute((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
  }, selector);
}

const centre = (r: Rect): Pt => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 });

function focused(): Promise<{ cls: string; value: string; hint: string | null }> {
  return browser.execute(() => {
    const el = document.activeElement as HTMLTextAreaElement;
    return { cls: el?.className ?? "", value: el?.value ?? "", hint: el?.getAttribute("enterkeyhint") };
  });
}

/** Taps a card's text to edit it, and waits for the keyboard. */
async function editCard(title: string): Promise<number> {
  const c = await cardCenter(title);
  await tap({ x: c.x - 60, y: c.y });
  const g = await keyboardUp();
  await browser.waitUntil(async () => /kb-item-edit/.test((await focused()).cls), {
    timeout: 5000,
    timeoutMsg: "the card editor did not take focus",
  });
  return g.keyboardHeight;
}

/** Tap the add-card box of the first list and wait for the keyboard. */
async function focusAddBox(): Promise<number> {
  await tap(await inLane(0, ".kb-add-item-input"));
  return (await keyboardUp()).keyboardHeight;
}

describe("Enter key and submit button on Android", function () {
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

  it("setting off: Gboard's action key submits a new card (enterkeyhint send)", async function () {
    await withMobileNewline(false, async () => {
      const kb = await focusAddBox();
      assert.equal((await focused()).hint, "send");
      await browser.keys("send me");
      await screenshot("hint-send");
      await recordKeys();
      await gboard("\n", kb);
      const log = await keyLog();
      console.log("action key (send) events:", JSON.stringify(log));
      const saved = await waitForFile(
        BOARD,
        (t) => section(t, "To Do").includes("send me"),
        `Gboard's action key did not submit; events ${JSON.stringify(log)}`,
      );
      assert.deepEqual(section(saved, "To Do"), ["Buy milk", "Walk the dog", "send me"]);
      assert.equal((await focused()).value, "", "the add-card box was not cleared");
      assert.ok(await browser.isKeyboardShown(), "keyboard closed after submitting");
    });
  });

  it("setting off: Gboard's action key commits an inline card edit (enterkeyhint done)", async function () {
    await withMobileNewline(false, async () => {
      const kb = await editCard("Buy milk");
      assert.equal((await focused()).hint, "done");
      await browser.keys(" now");
      await screenshot("hint-done");
      await recordKeys();
      await gboard("\n", kb);
      const log = await keyLog();
      console.log("action key (done) events:", JSON.stringify(log));
      await waitForFile(
        BOARD,
        (t) => section(t, "To Do").includes("Buy milk now"),
        `Gboard's action key did not commit the edit; events ${JSON.stringify(log)}`,
      );
      assert.ok(!/kb-item-edit/.test((await focused()).cls), "the editor is still open");
    });
  });

  it("setting on: Gboard's Enter adds a line break in the add-card box and in the card editor, and adds no card", async function () {
    await withMobileNewline(true, async () => {
      let kb = await focusAddBox();
      assert.equal((await focused()).hint, "enter");
      await browser.keys("first");
      await screenshot("hint-enter");
      await recordKeys();
      await gboard("\n", kb);
      await browser.keys("second");
      const box = await focused();
      console.log("Enter (newline) events:", JSON.stringify(await keyLog()));
      assert.equal(box.value, "first\nsecond", "Enter did not add a line break in the add-card box");

      // Leave the add-card box (its text stays a draft) and edit a card.
      await browser.execute(() => {
        const t = document.activeElement as HTMLTextAreaElement;
        t.value = "";
        t.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await dismissKeyboard();
      kb = await editCard("Walk the dog");
      await gboard("\n", kb);
      await browser.keys("in the park");
      const ed = await focused();
      assert.match(ed.cls, /kb-item-edit/, "Enter closed the card editor");
      assert.equal(ed.value, "Walk the dog\nin the park");
      // Nothing was submitted or committed: no new card, no edited card.
      const cards = await browser.execute(
        () => document.querySelectorAll(".kb-test-leaf .kb-lane")[0].querySelectorAll(".kb-item").length,
      );
      assert.equal(cards, 2, "a card was added");
      assert.deepEqual(section(await obsidianPage.read(BOARD), "To Do"), ["Buy milk", "Walk the dog"]);
    });
  });

  it("setting on: a tap on the check button adds the card and keeps the box focused with the keyboard up", async function () {
    await withMobileNewline(true, async () => {
      await focusAddBox();
      await browser.keys("checked in");
      const btn = await rect(".kb-test-leaf .kb-lane-footer .kb-submit-btn");
      assert.ok(btn, "no submit button beside the focused add-card box");
      const before = await keyboardUp();
      assert.ok(await browser.isKeyboardShown(), "keyboard not shown before the tap");
      await tap(centre(btn));
      const saved = await waitForFile(BOARD, (t) => section(t, "To Do").includes("checked in"), "the check button did not add the card");
      assert.deepEqual(section(saved, "To Do"), ["Buy milk", "Walk the dog", "checked in"]);
      const after = await keyboardUp();
      const f = await focused();
      console.log("check tap:", JSON.stringify({ btn, kbBefore: before.keyboardHeight, kbAfter: after.keyboardHeight, focused: f }));
      assert.match(f.cls, /kb-add-item-input/, "focus left the add-card box");
      assert.equal(f.value, "", "the add-card box was not cleared");
      assert.ok(after.keyboardHeight > 0 && (await browser.isKeyboardShown()), "keyboard closed");
    });
  });

  it("setting on: the check button does not submit whitespace", async function () {
    await withMobileNewline(true, async () => {
      await focusAddBox();
      await browser.keys("   ");
      const btn = await rect(".kb-test-leaf .kb-lane-footer .kb-submit-btn");
      assert.ok(btn, "no submit button");
      const dimmed = await browser.execute(() =>
        document.querySelector(".kb-test-leaf .kb-lane-footer .kb-submit-btn")!.classList.contains("is-empty"),
      );
      assert.ok(dimmed, "the button is not dimmed for whitespace");
      await tap(centre(btn));
      await browser.pause(2500); // past the save debounce: proving nothing is saved
      assert.deepEqual(section(await obsidianPage.read(BOARD), "To Do"), ["Buy milk", "Walk the dog"]);
      assert.deepEqual((await laneMap())["To Do"], ["Buy milk", "Walk the dog"]);
      assert.match((await focused()).cls, /kb-add-item-input/, "focus left the add-card box");
    });
  });

  it("setting on: the check button commits a multi-line card edit and the file keeps the line break", async function () {
    await withMobileNewline(true, async () => {
      const kb = await editCard("Buy milk");
      await gboard("\n", kb);
      await browser.keys("and bread");
      const btn = await rect(".kb-test-leaf .kb-item .kb-submit-btn");
      assert.ok(btn, "no submit button in the card editor");
      await tap(centre(btn));
      const saved = await waitForFile(BOARD, (t) => t.includes("and bread"), "the check button did not commit the edit");
      console.log("multi-line card on disk:\n" + saved);
      const lines = saved.split("\n");
      const i = lines.findIndex((l) => l.includes("Buy milk"));
      assert.ok(i >= 0 && !lines[i].includes("and bread"), "the line break was not kept");
      assert.match(lines[i + 1] ?? "", /^\s+and bread$/, `the card's second line is not its continuation:\n${saved}`);
      assert.ok(!/kb-item-edit/.test((await focused()).cls), "the editor is still open");
    });
  });

  it("setting on: the check button is visible above the keyboard and does not take taps meant for the menu button", async function () {
    await withMobileNewline(true, async () => {
      // In the add-card box.
      await focusAddBox();
      const g = await keyboardUp();
      const add = await browser.execute(() => {
        const b = document.querySelector(".kb-test-leaf .kb-lane-footer .kb-submit-btn")!;
        const r = b.getBoundingClientRect();
        const board = document.querySelector(".kb-test-leaf .kb-board")!.getBoundingClientRect();
        const lane = b.closest(".kb-lane")!.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return {
          r: { top: r.top, bottom: r.bottom, left: r.left, right: r.right },
          board: { top: board.top, bottom: board.bottom },
          lane: { left: lane.left, right: lane.right },
          hit: !!top && b.contains(top),
        };
      });
      const visibleBottom = g.innerHeight - g.keyboardHeight;
      console.log("add-box button:", JSON.stringify({ ...add, visibleBottom }));
      assert.ok(add.hit, "the button is covered at its centre");
      assert.ok(add.r.bottom <= Math.min(add.board.bottom, visibleBottom) + 1, "the button is under the keyboard or outside the board");
      assert.ok(add.r.left >= add.lane.left && add.r.right <= add.lane.right, "the button sticks out of its list");
      assert.ok(add.r.right - add.r.left >= 27, `the button is ${add.r.right - add.r.left}px wide`);
      await screenshot("submit-button-add-box");
      await dismissKeyboard();

      // In the card editor, beside the card's ⋮ menu button.
      await editCard("Buy milk");
      const ed = await browser.execute(() => {
        const card = document.querySelector(".kb-test-leaf .kb-item-edit")!.closest(".kb-item")!;
        const sb = card.querySelector(".kb-submit-btn")!.getBoundingClientRect();
        const mb = card.querySelector(".kb-menu-btn")!.getBoundingClientRect();
        // The check's ::after extends its hit area 10px each way.
        const hit = { left: sb.left - 10, right: sb.right + 10, top: sb.top - 10, bottom: sb.bottom + 10 };
        const overlapX = Math.max(0, Math.min(hit.right, mb.right) - Math.max(hit.left, mb.left));
        const overlapY = Math.max(0, Math.min(hit.bottom, mb.bottom) - Math.max(hit.top, mb.top));
        const atMenu = document.elementFromPoint(mb.left + mb.width / 2, mb.top + mb.height / 2);
        return {
          submit: { left: sb.left, right: sb.right, top: sb.top, bottom: sb.bottom },
          menu: { left: mb.left, right: mb.right, top: mb.top, bottom: mb.bottom },
          overlap: { x: overlapX, y: overlapY },
          atMenuCentre: atMenu ? `${atMenu.tagName}.${atMenu.getAttribute("class")}` : null,
        };
      });
      console.log("editor buttons:", JSON.stringify(ed));
      await screenshot("submit-button-editor");
      // A real tap on the menu button's centre must open the card menu.
      await tap({ x: (ed.menu.left + ed.menu.right) / 2, y: (ed.menu.top + ed.menu.bottom) / 2 });
      const opened = await browser
        .waitUntil(
          async () =>
            browser.execute(() =>
              Array.from(document.querySelectorAll(".menu-item-title")).some((e) => e.textContent?.trim() === "Delete card"),
            ),
          { timeout: 3000, interval: 100 },
        )
        .catch(() => false);
      await screenshot("menu-tap-while-editing");
      const saved = await obsidianPage.read(BOARD);
      assert.ok(
        opened,
        `a tap on the menu button's centre did not open the card menu (hit-area overlap ` +
          `${ed.overlap.x.toFixed(1)}x${ed.overlap.y.toFixed(1)}px, element there: ${ed.atMenuCentre})`,
      );
      assert.deepEqual(section(saved, "To Do"), ["Buy milk", "Walk the dog"], "the tap changed the card");
    });
  });

  // Quarantined: types on Gboard's letter keys by position (see gboard()),
  // which holds only for this emulator image's Gboard. MOBILE_QUARANTINE=1.
  (process.env.MOBILE_QUARANTINE === "1" ? it : it.skip)(
    "[quarantined] setting off: adds a card with Gboard's Enter while the typed word is still being composed",
    async function () {
      await withMobileNewline(false, async () => {
        const kb = await focusAddBox();
        await gboard("milk", kb);
        await browser.waitUntil(async () => /^milk$/i.test((await draftState()).value ?? ""), {
          timeout: 5000,
          timeoutMsg: "Gboard typing did not reach the add-card box",
        });
        await recordKeys();
        await gboard("\n", kb);
        console.log("Enter while composing events:", JSON.stringify(await keyLog()));
        const saved = await waitForFile(BOARD, (t) => section(t, "To Do").some((c) => /^milk$/i.test(c)), "Gboard Enter did not add the card");
        await browser.pause(1000); // proving a non-event: the composed word must not come back
        assert.equal((await draftState()).value, "", "the add-card box is not empty after Enter");
        assert.equal(section(saved, "To Do").length, 3, "Enter added more or fewer than one card");
        assert.ok(await browser.isKeyboardShown(), "keyboard closed after Enter");
      });
    },
  );
});
