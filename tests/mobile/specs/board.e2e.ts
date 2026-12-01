import { browser, $$ } from "@wdio/globals";
import { before, beforeEach, afterEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import { obsidianPage } from "wdio-obsidian-service";
import {
  BOARD,
  LEAF,
  LONG,
  applyMutation,
  boardTagged,
  cardCenter,
  dismissDraftNotices,
  dismissKeyboard,
  eventCounts,
  externalEdit,
  inLane,
  keyboardDown,
  keyboardUp,
  laneMap,
  longPressDrag,
  openBoard,
  recordEvents,
  screenshot,
  section,
  sortableLeftovers,
  tagBoard,
  tap,
  waitForCard,
  waitForFile,
} from "./helpers";

// Runs in the real Obsidian Android app (see docs/MOBILE-E2E.md). The
// WebView context is the default; NATIVE_APP is only entered for things the
// page cannot do itself (screenshots that include the keyboard, real touch).

describe("Minimalist Kanban on Android", function () {
  before(async function () {
    const platform = await obsidianPage.getPlatform();
    assert.ok(platform.isAndroidApp, "not running in the Android app");
  });

  beforeEach(async function () {
    await obsidianPage.resetVault();
    await openBoard(BOARD, 3);
  });

  afterEach(async function () {
    if (this.currentTest?.state === "failed") {
      const name = this.currentTest.title.replace(/[^a-z0-9]+/gi, "-").slice(0, 60);
      await screenshot(`failed-${name}`).catch((e) => console.log("no failure screenshot:", e));
    }
    await dismissDraftNotices().catch(() => {});
    await dismissKeyboard().catch(() => {});
  });

  it("renders the board", async function () {
    assert.equal(await $$(`${LEAF} .kb-lane`).length, 3);
    const body = await browser.execute(() => document.body.className);
    for (const cls of ["is-mobile", "is-phone", "is-android"]) {
      assert.ok(body.split(" ").includes(cls), `body lacks ${cls}: ${body}`);
    }
  });

  // The add-card box under a 25-card list sits where the keyboard will
  // appear, so focusing it is exactly what made the browser scroll the board
  // away before 0.5.0 (docs/MOBILE.md). MOBILE_MUTATION=overflow-hidden puts
  // the old rule back and must make this test fail.
  it("keeps a long list's add-card box and the lanes inside the board with the keyboard up", async function () {
    await openBoard(LONG, 3);
    await applyMutation();
    const down = await keyboardDown();
    const box = await inLane(0, ".kb-add-item-input");
    // Precondition: the box starts below where the keyboard's top will be,
    // so the browser has to do something to reveal it.
    assert.ok(box.y > down.innerHeight * 0.65, `add-card box at y=${box.y} is not low enough to need revealing`);

    // A real tap: the WebView treats it as a user gesture and Android opens
    // the soft keyboard.
    await tap(box);
    const up = await keyboardUp();
    console.log("keyboard down:", JSON.stringify(down));
    console.log("keyboard up:", JSON.stringify(up));
    await screenshot("keyboard-up-long-list");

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
    // the keyboard, and nothing was scrolled to reveal the input.
    const visibleBottom = up.innerHeight - up.keyboardHeight;
    assert.deepEqual(up.scrolledAncestors, [], "an ancestor of the board was scrolled");
    assert.equal(up.boardScroll.top, 0, "board scrolled vertically");
    assert.ok(
      Math.abs(up.board.top - down.board.top) < 1,
      `board moved from top=${down.board.top} to ${up.board.top}`,
    );
    assert.ok(up.board.bottom <= visibleBottom + 1, `board bottom ${up.board.bottom} under the keyboard (${visibleBottom})`);
    assert.ok(Math.abs(up.board.bottom - up.viewContent.bottom) < 2, "board does not fill the view");

    assert.ok(up.active, "nothing focused");
    assert.match(up.active.className, /kb-add-item-input/);
    assert.ok(up.active.rect.top >= up.board.top - 1, "focused input above the board");
    assert.ok(
      up.active.rect.bottom <= visibleBottom + 1,
      `focused input bottom ${up.active.rect.bottom} under the keyboard top ${visibleBottom}`,
    );
    for (const [i, lane] of up.lanes.entries()) {
      assert.ok(lane.bottom <= up.board.bottom + 1, `lane ${i} extends past the board bottom`);
    }
  });

  it("moves a card to another lane with a real long-press drag", async function () {
    const from = await cardCenter("Buy milk");
    const to = await browser.execute(() => {
      const t = document
        .querySelectorAll(".kb-test-leaf .kb-lane")[1]
        .querySelector(".kb-lane-items")!
        .getBoundingClientRect();
      // The second lane is only partly on a phone screen; aim at its
      // visible part so the gesture never leaves the display.
      return { x: Math.min(t.left + t.width / 2, window.innerWidth - 24), y: t.bottom - 10 };
    });

    await recordEvents();
    await longPressDrag(from, to);
    console.log("events seen by the page:", JSON.stringify(await eventCounts()));

    const saved = await waitForFile(
      BOARD,
      (t) => section(t, "In Progress").includes("Buy milk"),
      "card did not move to In Progress",
    );
    assert.deepEqual(section(saved, "To Do"), ["Walk the dog"], "card still in (or duplicated into) To Do");
    assert.deepEqual(section(saved, "In Progress"), ["Write tests", "Buy milk"]);
    const lanes = await laneMap();
    assert.deepEqual(lanes["To Do"], ["Walk the dog"]);
    assert.deepEqual(lanes["In Progress"], ["Write tests", "Buy milk"]);
    assert.equal(await sortableLeftovers(), 0, "SortableJS drag classes left behind");

    // SortableJS's own drag mark (Sortable.dragged) is not a class, and while
    // it is set an external change remounts the board instead of updating it
    // in place (KanbanView.setViewData). So check it by its effect: an
    // external write after the drag must keep the board element.
    await tagBoard();
    await externalEdit(BOARD, "## Done", "## Done\n- remote card");
    await waitForCard("remote card");
    assert.ok(await boardTagged(), "the external write remounted the board: drag state was left behind");
  });
});
