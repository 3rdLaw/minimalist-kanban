import { browser } from "@wdio/globals";
import { before, beforeEach, afterEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import { obsidianPage } from "wdio-obsidian-service";
import {
  BOARD,
  CODE,
  cardCenter,
  dismissDraftNotices,
  dismissKeyboard,
  eventCounts,
  geometry,
  inLane,
  KEYCODE,
  pressKey,
  keyboardUp,
  laneMap,
  openBoard,
  recordEvents,
  screenshot,
  section,
  tap,
  touch,
  waitForFile,
  type Pt,
  hasNativeInterface,
  menuItem,
  navigationBar,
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

async function waitFor<T>(fn: () => Promise<T | null | false>, what: string, timeout = 10_000): Promise<T> {
  let v: T | null | false = null;
  await browser.waitUntil(async () => !!(v = await fn()), { timeout, interval: 100, timeoutMsg: what });
  return v as T;
}

/** Taps ⋮ on card `title`, then the menu item `item`. */
async function cardMenuAction(title: string, item: string): Promise<void> {
  const btn = await browser.execute((t) => {
    const card = Array.from(document.querySelectorAll(".kb-test-leaf .kb-item")).find(
      (el) => el.querySelector(".kb-item-title")?.textContent?.trim() === t,
    );
    const r = card?.querySelector(".kb-menu-btn")?.getBoundingClientRect();
    return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
  }, title);
  assert.ok(btn, `no menu button on "${title}"`);
  await tap(btn);
  await tap(await waitFor(() => menuItem(item), `no menu item "${item}"`));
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

  // Round 2, finding 2: Obsidian's copy button, placed over the one-line
  // code block at 44px, covered the code and reached 20px into the next
  // card, and a tap on it copied the code and opened the editor too.
  it("shows no copy button on a code block card, which keeps to its own box", async function () {
    await openBoard(CODE, 1);
    await browser.waitUntil(
      () => browser.execute(() => !!document.querySelector(".kb-test-leaf .kb-item-title pre")),
      { timeout: 10_000, timeoutMsg: "the code block never rendered" },
    );
    const m = await browser.execute(() => {
      const cards = Array.from(document.querySelectorAll<HTMLElement>(".kb-test-leaf .kb-item"));
      const card = cards.find((c) => c.querySelector("pre"))!;
      const next = cards[cards.indexOf(card) + 1];
      const pre = card.querySelector("pre")!.getBoundingClientRect();
      const r = (el: Element) => {
        const b = el.getBoundingClientRect();
        return { top: b.top, bottom: b.bottom, left: b.left, right: b.right };
      };
      const shown = Array.from(card.querySelectorAll<HTMLElement>(".copy-code-button")).filter(
        (b) => getComputedStyle(b).display !== "none" && b.getBoundingClientRect().height > 0,
      ).length;
      // Where the button was: the code line's right end, and just inside the
      // top of the next card.
      const hit = (x: number, y: number) => {
        const el = document.elementFromPoint(x, y);
        return { card: el?.closest(".kb-item") === card ? "code" : el?.closest(".kb-item") === next ? "next" : "other", tag: el?.tagName ?? null };
      };
      return {
        card: r(card),
        next: r(next),
        pre: r(card.querySelector("pre")!),
        shown,
        onCode: hit(pre.right - 10, (pre.top + pre.bottom) / 2),
        nextTop: hit(pre.right - 10, next.getBoundingClientRect().top + 3),
      };
    });
    console.log("code card:", JSON.stringify(m));
    await screenshot("code-card");
    assert.equal(m.shown, 0, "a copy button is shown in the card");
    assert.ok(m.pre.bottom <= m.card.bottom, `the code (to ${m.pre.bottom}) ends below its card (${m.card.bottom})`);
    assert.ok(m.card.bottom <= m.next.top, `the card (to ${m.card.bottom}) runs into the next one (from ${m.next.top})`);
    assert.equal(m.onCode.card, "code", "the code line's right end is not the code card's");
    assert.notEqual(m.onCode.tag, "BUTTON", "a button still sits on the code line");
    assert.equal(m.nextTop.card, "next", "the top of the next card belongs to something else");

    // A tap where the button was edits the card, as a tap on its code does.
    await tap({ x: m.pre.right - 10, y: (m.pre.top + m.pre.bottom) / 2 });
    await keyboardUp();
    const value = await browser.execute(() => (document.activeElement as HTMLTextAreaElement | null)?.value ?? null);
    assert.equal(value, "Code block\n```\nconst x = 1;\n```");
  });

  // Round 2, finding 3: the undo toast was an Obsidian Notice, which on a
  // phone covers the floating view header (title, Toggle markdown view, More
  // options) for its seven seconds. The board now draws it at the bottom of
  // its view, above the floating navigation bar.
  it("shows the undo toast at the bottom of the board, clear of the header and the navigation bar", async function () {
    await openBoard(BOARD, 3);
    await cardMenuAction("Walk the dog", "Delete card");
    await waitForFile(BOARD, (t) => !t.includes("Walk the dog"), "card not deleted");
    await waitFor(() => browser.execute(() => !!document.querySelector(".kb-test-leaf .kb-undo-toast")), "no undo toast");
    const m = await browser.execute(() => {
      const leaf = document.querySelector(".kb-test-leaf")!;
      const toast = leaf.querySelector(".kb-undo-toast")!;
      const r = (el: Element | null) => {
        const b = el?.getBoundingClientRect();
        return b ? { top: b.top, bottom: b.bottom, left: b.left, right: b.right } : null;
      };
      // Every header button still gets its own taps.
      const actions = Array.from(leaf.querySelectorAll<HTMLElement>(".view-header .clickable-icon"))
        .filter((a) => a.offsetParent !== null)
        .map((a) => {
          const b = a.getBoundingClientRect();
          const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
          return { label: a.getAttribute("aria-label"), own: !!hit && a.contains(hit) };
        });
      const undo = leaf.querySelector(".kb-undo-btn")!.getBoundingClientRect();
      const undoHit = document.elementFromPoint(undo.left + undo.width / 2, undo.top + undo.height / 2);
      return {
        toast: r(toast),
        header: r(leaf.querySelector(".view-header")),
        view: r(leaf.querySelector(".kb-view")),
        actions,
        undoHit: undoHit?.closest(".kb-undo-btn") ? "undo" : `${undoHit?.tagName}.${undoHit?.className}`,
        innerHeight: window.innerHeight,
      };
    });
    const navbar = await navigationBar();
    console.log("undo toast:", JSON.stringify({ ...m, navbar }));
    await screenshot("undo-toast-position");
    assert.ok(m.toast && m.header && m.view, "toast, header or view not found");
    assert.ok(m.toast.top >= m.header.bottom, `the toast (from ${m.toast.top}) covers the header (to ${m.header.bottom})`);
    assert.ok(m.toast.bottom <= m.view.bottom && m.toast.bottom <= m.innerHeight, `the toast ends at ${m.toast.bottom}, outside the view`);
    assert.ok(navbar, "no navigation bar found");
    assert.ok(m.toast.bottom <= navbar.top, `the toast (to ${m.toast.bottom}) is under the navigation bar (from ${navbar.top})`);
    // The native interface draws the header's buttons too, over the page's own
    // (which then never get a tap); that the toast is below the header is all
    // the page can tell there.
    if (!(await hasNativeInterface())) {
      assert.ok(m.actions.length > 0, "no header buttons found");
      assert.deepEqual(m.actions.filter((a) => !a.own), [], "header buttons covered");
    }
    assert.equal(m.undoHit, "undo", "the Undo button is covered");

    await tap(await waitFor(() => centreOf(".kb-test-leaf .kb-undo-btn"), "no Undo button"));
    const saved = await waitForFile(BOARD, (t) => section(t, "To Do").includes("Walk the dog"), "Undo did not restore the card");
    assert.deepEqual(section(saved, "To Do"), ["Buy milk", "Walk the dog"]);
  });

  // Round 2, finding 4: a tap on a card's blank part (below its one line of
  // text, which is 20px of a 57px card) did nothing.
  it("opens a card's editor with a tap on the card below its text", async function () {
    await openBoard(BOARD, 3);
    const m = await browser.execute(() => {
      const card = Array.from(document.querySelectorAll<HTMLElement>(".kb-test-leaf .kb-item")).find(
        (c) => c.querySelector(".kb-item-title")?.textContent?.trim() === "Buy milk",
      )!;
      const c = card.getBoundingClientRect();
      const t = card.querySelector(".kb-item-title")!.getBoundingClientRect();
      const at = { x: c.left + c.width * 0.4, y: (t.bottom + c.bottom) / 2 };
      const hit = document.elementFromPoint(at.x, at.y);
      return { card: { top: c.top, bottom: c.bottom }, title: { top: t.top, bottom: t.bottom }, at, hit: hit === card ? "card" : `${hit?.tagName}.${hit?.className}` };
    });
    console.log("blank part of a card:", JSON.stringify(m));
    assert.ok(m.card.bottom - m.title.bottom >= 8, `no blank part below the text to tap: ${JSON.stringify(m)}`);
    assert.equal(m.hit, "card", "the point is not on the card's own blank area");
    await tap(m.at);
    await keyboardUp();
    const state = await browser.execute(() => {
      const el = document.activeElement as HTMLTextAreaElement;
      return { cls: el.className, value: el.value };
    });
    assert.deepEqual(state, { cls: "kb-item-edit", value: "Buy milk" });
  });

  // SortableJS starts a touch drag on the first move after a 150ms hold. A
  // drag that comes back within the tap slop can still end in a click on
  // Chrome for Android, where SortableJS's own guard against it is off.
  it("opens no editor after a long-press drag that ends where it started, or a long press", async function () {
    await openBoard(BOARD, 3);
    const before = await laneMap();
    const at = await cardCenter("Buy milk");
    const away = { x: at.x, y: at.y + 80 };
    await touch(at, [{ pause: 600 }, { to: away, ms: 300 }, { to: at, ms: 300 }, { pause: 300 }]);
    await browser.pause(1000); // proving a non-event: nothing to poll for
    const afterDrag = await browser.execute(() => ({
      editors: document.querySelectorAll(".kb-test-leaf .kb-item-edit").length,
      focused: document.activeElement?.className ?? null,
    }));
    console.log("drag back to the start:", JSON.stringify(afterDrag));
    assert.equal(afterDrag.editors, 0, "a drag back to its start opened the card's editor");
    assert.deepEqual(await laneMap(), before, "the drag moved a card");

    // The case the guard is for: held past the 150ms delay but short of a
    // long press, then moved a few pixels, which starts a SortableJS drag but
    // stays inside Android's tap slop, so the WebView still sends a click.
    await recordEvents();
    await touch(at, [{ pause: 250 }, { to: { x: at.x, y: at.y + 4 }, ms: 60 }, { pause: 100 }]);
    await browser.pause(1000); // proving a non-event: nothing to poll for
    const small = await browser.execute(() => document.querySelectorAll(".kb-test-leaf .kb-item-edit").length);
    console.log("small drag inside the tap slop:", JSON.stringify({ editors: small, events: await eventCounts() }));
    assert.equal(small, 0, "a small drag inside the tap slop opened the card's editor");
    assert.deepEqual(await laneMap(), before, "the small drag moved a card");

    // A press held past Android's long-press time, without moving: the
    // card is picked up by SortableJS, and Android sends no click after a
    // long press. If this fails, the click does come, and the plugin has to
    // ignore it as it does after a drag (cardDrag.ts).
    await touch(at, [{ pause: 900 }]);
    await browser.pause(1000); // proving a non-event: nothing to poll for
    const afterHold = await browser.execute(() => document.querySelectorAll(".kb-test-leaf .kb-item-edit").length);
    assert.equal(afterHold, 0, "a long press opened the card's editor");
    assert.equal(await browser.isKeyboardShown(), false, "a long press brought up the keyboard");
    assert.deepEqual(await laneMap(), before);
  });

  it("keeps a cleared card or list name and says why, once, but not when the board is closed", async function () {
    const notices = () =>
      browser.execute(() => Array.from(document.querySelectorAll(".notice"), (n) => n.textContent?.trim() ?? ""));
    const clearNotices = () => browser.execute(() => document.querySelectorAll(".notice").forEach((n) => n.remove()));
    const clearOpenEditor = async (cls: string) => {
      await browser.waitUntil(
        () => browser.execute((c) => document.activeElement?.classList.contains(c) ?? false, cls),
        { timeout: 10_000, timeoutMsg: `no ${cls} open` },
      );
      await keyboardUp();
      await browser.execute(() => {
        const el = document.activeElement as HTMLInputElement;
        el.value = "";
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    const said = (text: string) =>
      browser.waitUntil(async () => (await notices()).length > 0, { timeout: 5_000, timeoutMsg: `no notice: ${text}` });

    await openBoard(BOARD, 3);
    const before = await laneMap();
    const file = await obsidianPage.read(BOARD);
    await clearNotices();

    await tap(await cardCenter("Buy milk"));
    await clearOpenEditor("kb-item-edit");
    await pressKey(KEYCODE.ENTER);
    await said("card");
    await browser.pause(500); // a second one would be here by now
    assert.deepEqual(await notices(), ['A card can\'t be empty. To remove it, use "Delete card" in its menu.']);
    await screenshot("cleared-card");
    await clearNotices();

    await tap(await inLane(0, ".kb-lane-title"));
    await clearOpenEditor("kb-lane-title-input");
    const g = await geometry();
    await tap({ x: g.innerWidth / 2, y: g.board.top + 6 }); // the board's own padding
    await said("list");
    await browser.pause(500);
    assert.deepEqual(await notices(), ['A list needs a name. To remove it, use "Delete list" in its menu.']);
    await clearNotices();
    assert.deepEqual(await laneMap(), before);

    // The view closes with a cleared editor open.
    await tap(await cardCenter("Buy milk"));
    await clearOpenEditor("kb-item-edit");
    await browser.executeObsidian(({ app }) => app.workspace.activeLeaf?.detach());
    await browser.pause(1000); // proving a non-event: nothing to poll for
    assert.deepEqual(await notices(), []);
    assert.equal(await obsidianPage.read(BOARD), file);
  });

  it("follows a link in a card with a tap, without opening the card's editor", async function () {
    await openBoard(CODE, 1);
    const link = await waitFor(() => centreOf(".kb-test-leaf .kb-item-title a.internal-link"), "no link rendered");
    await tap(link);
    await browser.waitUntil(
      () => browser.executeObsidian(({ app }) => app.workspace.getActiveFile()?.path === "Project plan.md"),
      { timeout: 10_000, timeoutMsg: "the link did not open Project plan" },
    );
    const left = await browser.execute(() => ({
      editors: document.querySelectorAll(".kb-item-edit").length,
      notices: document.querySelectorAll(".kb-draft-notice").length,
    }));
    assert.deepEqual(left, { editors: 0, notices: 0 });
  });

  // A task checkbox in a card's rendered Markdown ticked on screen once taps
  // reached the card, but nothing saved it. It opens the editor instead.
  it("opens a card's editor with a tap on a task checkbox in its text, which does not tick on screen only", async function () {
    await openBoard(CODE, 1);
    const box = await waitFor(() => centreOf(".kb-test-leaf .task-list-item-checkbox"), "no task checkbox rendered");
    const before = await obsidianPage.read(CODE);
    await tap(box);
    await keyboardUp();
    const state = await browser.execute(() => {
      const el = document.activeElement as HTMLTextAreaElement;
      return { cls: el.className, value: el.value, ticked: document.querySelectorAll(".kb-test-leaf .task-list-item-checkbox:checked").length };
    });
    assert.deepEqual(state, { cls: "kb-item-edit", value: "Subtasks\n- [ ] sub task", ticked: 0 });
    assert.equal(await obsidianPage.read(CODE), before, "the tap changed the file");
  });
});
