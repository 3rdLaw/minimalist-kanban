import { browser } from "@wdio/globals";
import { before, beforeEach, afterEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import { obsidianPage } from "wdio-obsidian-service";
import {
  BOARD,
  cardCenter,
  dismissDraftNotices,
  dismissKeyboard,
  keyboardUp,
  openBoard,
  screenshot,
  section,
  tap,
  type Pt,
} from "./helpers";

// Cards: what a tap on a card does, and what closing the board does to a
// card being edited (docs/MOBILE-E2E.md). From the second Android
// exploratory pass.

/** The centre of the first visible element matching `selector`, or null. */
function centreOf(selector: string): Promise<Pt | null> {
  return browser.execute((sel) => {
    const el = Array.from(document.querySelectorAll<HTMLElement>(sel)).find((e) => e.offsetParent !== null);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, selector);
}

describe("Cards on Android", function () {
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
    await dismissDraftNotices().catch(() => {});
    await dismissKeyboard().catch(() => {});
  });

  // Round 2, finding 1: the edit was saved (2s later, by the debounce) and
  // also reported as "Unsaved text" in a draft notice.
  it("saves a card being edited when the board is toggled to Markdown, with no draft notice", async function () {
    await openBoard(BOARD, 3);
    await tap(await cardCenter("Buy milk"));
    await keyboardUp();
    // The caret is at the end on a phone.
    await browser.keys(" dt0");
    const toggle = await centreOf('.kb-test-leaf .view-action[aria-label="Toggle markdown view"]');
    assert.ok(toggle, "no Toggle markdown view button in the view header");
    await tap(toggle);

    // The board writes the edit as it closes, before the Markdown view reads
    // the file, so the Markdown view shows it from the start.
    const md = (await browser.waitUntil(
      () =>
        browser.executeObsidian(({ app, obsidian }, file) => {
          const view = app.workspace.getActiveViewOfType(obsidian.MarkdownView);
          return view?.file?.path === file ? view.editor.getValue() : false;
        }, BOARD),
      { timeout: 10_000, timeoutMsg: "the Markdown view did not open" },
    )) as string;
    const saved = await obsidianPage.read(BOARD);
    const notices = await browser.execute(() => document.querySelectorAll(".kb-draft-notice").length);
    console.log("toggle mid-edit:", JSON.stringify({ notices, md, saved }));
    await screenshot("toggle-mid-edit");
    assert.equal(notices, 0, "a draft notice reported the saved edit as unsaved");
    assert.deepEqual(section(saved, "To Do"), ["Buy milk dt0", "Walk the dog"]);
    assert.ok(md.includes("Buy milk dt0"), `the Markdown view opened without the edit:\n${md}`);
  });
});
