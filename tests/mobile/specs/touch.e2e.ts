import { browser } from "@wdio/globals";
import { before, beforeEach, afterEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import { obsidianPage } from "wdio-obsidian-service";
import {
  BOARD,
  LONG,
  boardTagged,
  cardCenter,
  dismissDraftNotices,
  dismissKeyboard,
  draftState,
  eventCounts,
  externalEdit,
  inLane,
  keyboardUp,
  laneMap,
  longPressDrag,
  openBoard,
  recordEvents,
  screenshot,
  section,
  sortableLeftovers,
  swipe,
  tagBoard,
  tagFocused,
  tap,
  scrolledAncestors,
  sortableState,
  touch,
  waitForCard,
  waitForFile,
  type Pt,
} from "./helpers";

// Real touch gestures (UiAutomator2 -> Android MotionEvents) against the
// SortableJS drag-and-drop and the board's scrolling. docs/MOBILE-E2E.md.

/** Scroll positions of the board and of each lane's card list. */
function scrolls(): Promise<{ board: number; lanes: number[] }> {
  return browser.execute(() => {
    const board = document.querySelector(".kb-test-leaf .kb-board")!;
    return {
      board: board.scrollLeft,
      lanes: Array.from(board.querySelectorAll(".kb-lane-items"), (l) => l.scrollTop),
    };
  });
}

/** Obsidian's side drawers that are open on screen (an edge swipe can open one). */
function openDrawers(): Promise<string[]> {
  return browser.execute(() =>
    Array.from(document.querySelectorAll<HTMLElement>(".workspace-drawer"))
      .filter((d) => {
        const r = d.getBoundingClientRect();
        return d.offsetParent !== null && r.width > 0 && r.right > 1 && r.left < window.innerWidth - 1;
      })
      .map((d) => d.className),
  );
}

/** A card in lane `lane` whose centre is on screen and clear of the edges. */
function visibleCard(lane: number): Promise<{ title: string; at: Pt }> {
  return browser.execute((i) => {
    const l = document.querySelectorAll(".kb-test-leaf .kb-lane")[i];
    const box = l.querySelector(".kb-lane-items")!.getBoundingClientRect();
    for (const card of l.querySelectorAll(".kb-item")) {
      const r = card.getBoundingClientRect();
      const y = r.top + r.height / 2;
      // On the title's right-hand part, so a leftward swipe from here has room
      // to travel. Not on the ⋮ button: SortableJS filters it (a press there
      // never starts a drag), so a gesture there is a plain scroll.
      const t = card.querySelector(".kb-item-title")!.getBoundingClientRect();
      const menu = card.querySelector(".kb-menu-btn")?.getBoundingClientRect();
      const x = Math.min(t.right - 15, (menu?.left ?? r.right) - 10, window.innerWidth - 40);
      if (y > box.top + 20 && y < box.bottom - 20 && x > r.left + 10) {
        return { title: card.querySelector(".kb-item-title")!.textContent!.trim(), at: { x, y } };
      }
    }
    throw new Error(`no fully visible card in lane ${i}`);
  }, lane);
}

/** A drop point near the bottom of lane `lane`'s card list, on screen. */
function dropPoint(lane: number): Promise<Pt> {
  return browser.execute((i) => {
    const t = document
      .querySelectorAll(".kb-test-leaf .kb-lane")[i]
      .querySelector(".kb-lane-items")!
      .getBoundingClientRect();
    const left = Math.max(t.left, 0);
    const right = Math.min(t.right, window.innerWidth);
    return { x: Math.min((left + right) / 2, window.innerWidth - 24), y: t.bottom - 10 };
  }, lane);
}

/** A point on the board's top padding: no control there, but a pointerup. */
function neutralSpot(): Promise<Pt> {
  return browser.execute(() => {
    const r = document.querySelector(".kb-test-leaf .kb-board")!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + 6 };
  });
}

describe("Touch: drag and scroll on Android", function () {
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
    // A gesture that leaves SortableJS mid-drag is ended by any tap; tap a
    // neutral spot (the board's own top padding) so the next test starts clean.
    await tap(await neutralSpot()).catch(() => {});
    await dismissDraftNotices().catch(() => {});
    await dismissKeyboard().catch(() => {});
  });

  // MOBILE.md suspected that a touch on a card that turns into a scroll ends
  // in pointercancel and leaves SortableJS's drag mark set. On Android,
  // SortableJS does not use native drag and drop (it detects Chrome for
  // Android), so it listens for pointercancel and ends the gesture there.
  it("scrolls a list with a swipe that starts on a card, moving nothing and leaving SortableJS idle", async function () {
    await openBoard(LONG, 3);
    const s0 = await scrolls();
    const before = await laneMap();
    await recordEvents();
    const c = await cardCenter("Card 08");
    await swipe(c, { x: c.x, y: c.y - 300 });
    const s1 = await scrolls();
    const events = await eventCounts();
    const state = await sortableState();
    const ua = await browser.execute(() => navigator.userAgent);
    console.log("vertical swipe events:", JSON.stringify(events));
    console.log(`POINTERCANCEL on a scroll swipe that starts on a card: ${events.pointercancel ?? 0}; SortableJS state after it: ${JSON.stringify(state)}; UA: ${ua}`);
    assert.ok(s1.lanes[0] > s0.lanes[0] + 50, `Backlog did not scroll: ${s0.lanes[0]} -> ${s1.lanes[0]}`);
    assert.deepEqual(await laneMap(), before, "the scroll gesture moved a card");
    assert.equal(await sortableLeftovers(), 0, "the scroll gesture left SortableJS drag classes");
    assert.deepEqual(state, { dragged: null, active: false }, `SortableJS still thinks a drag is under way (pointercancel=${events.pointercancel ?? 0})`);
  });

  // A list with more cards than fit on screen scrolls vertically, so the
  // browser may take the drag for a scroll of that list.
  it("long-press drags a card out of a list long enough to scroll", async function () {
    await openBoard(LONG, 3);
    const card = await visibleCard(0);
    await recordEvents();
    await longPressDrag(card.at, await dropPoint(1));
    const events = await eventCounts();
    const moved = await browser
      .waitUntil(async () => (await laneMap())["Doing"]?.includes(card.title), { timeout: 4000, interval: 100 })
      .catch(() => false);
    const sc = await scrolls();
    if (!moved) await screenshot("drag-from-scrollable-list");
    console.log("drag from a scrollable list:", JSON.stringify({ card, moved, events, scrolls: sc, state: await sortableState() }));
    // The press is on the card's title. Pressing its ⋮ button instead (which
    // SortableJS filters) scrolls the list, which once looked like this bug.
    assert.equal(events.pointercancel ?? 0, 0, `the WebView cancelled the drag (events ${JSON.stringify(events)})`);
    assert.ok(
      moved,
      `"${card.title}" was not moved to Doing (events ${JSON.stringify(events)}, Backlog scrollTop ${sc.lanes[0]})`,
    );
    // Wait for the save too. Left pending, it lands after the next test's
    // vault reset and moves the card under that test.
    const saved = await waitForFile(LONG, (t) => section(t, "Doing").includes(card.title), "the move was not saved");
    assert.ok(!section(saved, "Backlog").includes(card.title), `"${card.title}" is still in Backlog in the file`);
  });

  it("scrolls the board sideways with a swipe that starts on a card, without opening a sidebar or moving a card", async function () {
    await openBoard(LONG, 3);
    const before = await laneMap();
    const s0 = await scrolls();
    const c = (await visibleCard(0)).at;
    await recordEvents();
    await swipe(c, { x: 20, y: c.y });
    const s1 = await scrolls();
    console.log("horizontal swipe events:", JSON.stringify(await eventCounts()), "state", JSON.stringify(await sortableState()));
    assert.ok(s1.board > s0.board + 50, `board did not scroll sideways: ${s0.board} -> ${s1.board}`);
    assert.deepEqual(await openDrawers(), [], "the swipe opened a sidebar");
    assert.deepEqual(await laneMap(), before, "the swipe moved a card");
  });

  // Sync landing (stood in for by a vault write; this is not Obsidian Sync)
  // after the user scrolled a list by swiping on its cards while typing.
  it("keeps a half-typed card and the keyboard when an external change follows a scroll swipe", async function () {
    await openBoard(LONG, 3);
    await tap(await inLane(1, ".kb-add-item-input"));
    await keyboardUp();
    // Focusing a box in the half-visible second list must not scroll
    // anything outside the board (the board itself may scroll to show it).
    assert.deepEqual(await scrolledAncestors(), [], "focusing the add-card box scrolled an ancestor of the board");
    await browser.keys("half typed");
    await tagFocused();
    assert.equal((await draftState()).value, "half typed");

    await recordEvents();
    const card = await visibleCard(0);
    await swipe(card.at, { x: card.at.x, y: card.at.y - 150 });
    const events = await eventCounts();
    console.log("swipe events with the keyboard up:", JSON.stringify(events));
    const state = await sortableState();
    console.log("SortableJS state after the swipe:", JSON.stringify(state));
    assert.deepEqual(state, { dragged: null, active: false }, "the swipe left SortableJS mid-drag");
    await externalEdit(LONG, "- Shipped one", "- Shipped one\n- remote card");
    await waitForCard("remote card");
    const after = await draftState();
    const kb = await browser.isKeyboardShown();
    if (after.drafts) await screenshot("scroll-then-sync-remount");
    assert.deepEqual(
      { ...after, keyboard: kb },
      { probe: true, value: "half typed", drafts: 0, keyboard: true },
      `an external change after a scroll swipe (pointercancel=${events.pointercancel ?? 0}, ` +
        `SortableJS state ${JSON.stringify(state)}) remounted the board`,
    );
  });

  // The list handle has no touch delay, and the board scrolls sideways, so
  // the browser could take a sideways drag for a pan. Two ways a person
  // starts the drag: straight away, and after resting the finger briefly.
  for (const press of [0, 150]) {
    it(`reorders lists by dragging a list's handle with a finger (${press}ms press)`, async function () {
      await openBoard(BOARD, 3);
      const handle = await inLane(0, ".kb-lane-drag-handle");
      const width = await browser.execute(() => window.innerWidth);
      await recordEvents();
      await touch(handle, [{ pause: press }, { to: { x: width - 30, y: handle.y }, ms: 600 }, { pause: 400 }]);
      const events = await eventCounts();
      const sc = await scrolls();
      console.log(`list drag (${press}ms press):`, JSON.stringify(events), "board scrollLeft", sc.board);
      const saved = await waitForFile(
        BOARD,
        (t) => t.indexOf("## In Progress") < t.indexOf("## To Do"),
        `list drag by touch did not reorder the lists (board scrollLeft=${sc.board}, events ${JSON.stringify(events)})`,
      );
      assert.deepEqual(saved.match(/^## .*/gm), ["## In Progress", "## To Do", "## Done"]);
      assert.equal(await sortableLeftovers(), 0, "SortableJS drag classes left behind");
      await tagBoard();
      await externalEdit(BOARD, "## Done", "## Done\n- remote card");
      await waitForCard("remote card");
      assert.ok(await boardTagged(), "external write after the list drag remounted the board");
    });
  }

  // SortableJS scrolls the board while the dragged card is within 30px of its
  // edge. A finger is never perfectly still, so the hold at the edge
  // trembles by a few pixels, as a real one does.
  it("auto-scrolls the board while a card is held at the screen edge, and drops it in an off-screen list", async function () {
    await openBoard(LONG, 3);
    const g = await browser.execute(() => {
      const board = document.querySelector(".kb-test-leaf .kb-board")!;
      const lanes = board.querySelectorAll(".kb-lane");
      const shipped = lanes[2].querySelector(".kb-item")!.getBoundingClientRect();
      return {
        doneLeft: lanes[2].getBoundingClientRect().left,
        shippedY: shipped.top + shipped.height / 2,
        width: window.innerWidth,
        max: board.scrollWidth - board.clientWidth,
      };
    });
    assert.ok(g.doneLeft > g.width, `Done starts on screen (left=${g.doneLeft})`);
    await recordScrollTimeline();

    const alpha = await cardCenter("Alpha task");
    const from = { x: Math.min(alpha.x, g.width - 40), y: alpha.y };
    const edge = { x: g.width - 10, y: alpha.y };
    const tremble = Array.from({ length: 40 }, (_, i) => ({
      to: { x: edge.x + (i % 2 ? -3 : 0), y: edge.y + (i % 2 ? 2 : 0) },
      ms: 100,
    }));
    // Once the board has scrolled past 524px, x=60 is inside Done (its
    // maximum scroll is 744): drop on Done's card "Shipped one".
    await recordEvents();
    await touch(from, [
      { pause: 600 },
      { to: edge, ms: 500 },
      ...tremble, // 4s at the edge
      { to: { x: 60, y: g.shippedY }, ms: 600 },
      { pause: 400 },
    ]);
    const sc = await scrolls();
    console.log("auto-scroll:", JSON.stringify({ g, scrollLeft: sc.board }), JSON.stringify(await eventCounts()));
    console.log("auto-scroll timeline:", await scrollTimeline());
    assert.deepEqual(await openDrawers(), [], "holding at the edge opened a sidebar");
    assert.ok(sc.board > 524, `board auto-scrolled only to ${sc.board} of ${g.max} in 4s at the edge`);
    const saved = await waitForFile(LONG, (t) => section(t, "Done").includes("Alpha task"), "card not dropped in Done");
    assert.deepEqual(section(saved, "Doing"), ["Beta task"]);
    assert.equal(await sortableLeftovers(), 0, "SortableJS drag classes left behind");
  });
});

/** Logs every scroll of the board, with the time since recording started. */
async function recordScrollTimeline(): Promise<void> {
  await browser.execute(() => {
    const w = window as unknown as { __kbScroll: string[] };
    w.__kbScroll = [];
    const t0 = performance.now();
    const board = document.querySelector(".kb-test-leaf .kb-board")!;
    board.addEventListener("scroll", () =>
      w.__kbScroll.push(`${Math.round(performance.now() - t0)}:${Math.round(board.scrollLeft)}`),
    );
  });
}

async function scrollTimeline(): Promise<string> {
  const t = await browser.execute(() => (window as unknown as { __kbScroll: string[] }).__kbScroll);
  return t.length > 12 ? [...t.slice(0, 6), "...", ...t.slice(-6)].join(" ") : t.join(" ");
}
