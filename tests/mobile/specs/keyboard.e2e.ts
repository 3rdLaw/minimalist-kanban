import { browser } from "@wdio/globals";
import { before, beforeEach, afterEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import { obsidianPage } from "wdio-obsidian-service";
import {
  nativeNodes,
  hasNativeInterface,
  BOARD,
  LONG,
  dismissDraftNotices,
  dismissKeyboard,
  draftState,
  externalEdit,
  geometry,
  inLane,
  keyboardDown,
  keyboardUp,
  openBoard,
  screenshot,
  section,
  swipe,
  tagFocused,
  tap,
  waitForCard,
  waitForFile,
  applyMutation,
  type Pt,
  type Rect,
  menuItem,
  navigationBar,
} from "./helpers";

// The soft keyboard, typing, menus and notices in the real Android app
// (docs/MOBILE-E2E.md). Text is typed with browser.keys(), which goes through
// chromedriver into the page, not through Gboard; the Gboard test types on
// Gboard's own keys instead.

function rectOf(selector: string): Promise<Rect | null> {
  return browser.execute((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
  }, selector);
}

const centre = (r: Rect): Pt => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 });

/** The centre of the visible element matching `selector` whose text is `text`. */
function byText(selector: string, text: string): Promise<Pt | null> {
  return browser.execute(
    (sel, t) => {
      const el = Array.from(document.querySelectorAll<HTMLElement>(sel)).find(
        (e) => e.textContent?.trim() === t && e.offsetParent !== null,
      );
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    },
    selector,
    text,
  );
}

async function waitFor<T>(fn: () => Promise<T | null | false>, what: string, timeout = 10_000): Promise<T> {
  let v: T | null | false = null;
  await browser.waitUntil(async () => !!(v = await fn()), { timeout, interval: 100, timeoutMsg: what });
  return v as T;
}

/** Taps the ⋮ button on card `title`. */
async function openCardMenu(title: string): Promise<void> {
  const btn = await browser.execute((t) => {
    const card = Array.from(document.querySelectorAll(".kb-test-leaf .kb-item")).find(
      (el) => el.querySelector(".kb-item-title")?.textContent?.trim() === t,
    );
    const r = card?.querySelector(".kb-menu-btn")?.getBoundingClientRect();
    return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height } : null;
  }, title);
  assert.ok(btn, `no menu button on "${title}"`);
  console.log(`menu button on "${title}": ${btn.w}x${btn.h} CSS px`);
  await tap(btn);
  await waitFor(() => menuItem("Delete card"), "card menu did not open");
}

async function tapMenuItem(title: string): Promise<void> {
  const at = await waitFor(() => menuItem(title), `no menu item "${title}"`);
  await tap(at);
}

describe("Keyboard, menus and notices on Android", function () {
  before(async function () {
    const platform = await obsidianPage.getPlatform();
    assert.ok(platform.isAndroidApp, "not running in the Android app");
  });

  beforeEach(async function () {
    await obsidianPage.resetVault();
  });

  /** Opens a board with no notice left over from an earlier test. */
  async function open(file: string): Promise<void> {
    await openBoard(file, 3);
    await dismissDraftNotices();
  }

  afterEach(async function () {
    if (this.currentTest?.state === "failed") {
      const name = this.currentTest.title.replace(/[^a-z0-9]+/gi, "-").slice(0, 60);
      await screenshot(`failed-${name}`).catch((e) => console.log("no failure screenshot:", e));
    }
    // Text left in an add-card box would be handed back in a draft notice
    // when the next test resets the vault (correctly: that is a remount).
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
    // A menu left open (a failed test) would swallow the next test's taps.
    await browser.execute(() => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))).catch(() => {});
  });

  /**
   * Taps a card low in a long list and checks its editor ends up above the
   * keyboard, caret at the end. `slowMs` holds the board at its full height
   * until that long after the focus, standing in for a phone (or a busy
   * emulator) on which Obsidian shrinks the view late.
   */
  async function editLowCard(slowMs?: number): Promise<void> {
    await open(LONG);
    await keyboardDown();
    // Scroll Backlog to its end with real swipes, so its last cards sit near
    // the bottom of the screen, where the keyboard will come up.
    const items = (await rectOf(".kb-test-leaf .kb-lane-items"))!;
    for (let i = 0; i < 3; i++) {
      const x = items.left + 60;
      await swipe({ x, y: items.bottom - 30 }, { x, y: items.top + 30 });
    }
    const target = await browser.execute(() => {
      const items = document.querySelector(".kb-test-leaf .kb-lane-items")!;
      const cards = Array.from(items.querySelectorAll(".kb-item"));
      const vis = cards.filter((c) => {
        const r = c.getBoundingClientRect();
        const b = items.getBoundingClientRect();
        return r.top >= b.top && r.bottom <= b.bottom;
      });
      const card = vis[vis.length - 1];
      const r = card.getBoundingClientRect();
      return {
        title: card.querySelector(".kb-item-title")!.textContent!.trim(),
        at: { x: r.left + 40, y: r.top + r.height / 2 },
      };
    });
    const down = await geometry();
    assert.ok(target.at.y > down.innerHeight * 0.6, `card "${target.title}" at y=${target.at.y} is not low enough`);

    // Timeline (page clock): the tap, every --keyboard-height change and every
    // scroll of the list, to tell a missed scrollIntoView from a slow keyboard.
    await browser.execute(() => {
      // Listeners from an earlier test on the same page stay attached; only
      // the latest generation may write.
      const w = window as unknown as { __kbTimeline: string[]; __kbGen?: number };
      w.__kbTimeline = [];
      const gen = (w.__kbGen = (w.__kbGen ?? 0) + 1);
      const t0 = { v: 0 };
      const log = (s: string) => {
        if (w.__kbGen === gen) w.__kbTimeline.push(`${Math.round(performance.now() - t0.v)}ms ${s}`);
      };
      document.addEventListener("pointerdown", () => { t0.v = performance.now(); log("pointerdown"); }, { capture: true, once: true });
      document.addEventListener("focusin", (e) => log(`focusin ${(e.target as Element).className}`), { capture: true });
      const items = document.querySelector(".kb-test-leaf .kb-lane-items")!;
      items.addEventListener("scroll", () => log(`list scrollTop ${Math.round(items.scrollTop)}`));
      new MutationObserver(() =>
        log(`keyboard ${getComputedStyle(document.documentElement).getPropertyValue("--keyboard-height")}`),
      ).observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
      // Obsidian shrinks the view some time after it sets --keyboard-height.
      const board = document.querySelector(".kb-test-leaf .kb-board")!;
      new ResizeObserver(() => {
        if (t0.v) log(`board height ${Math.round(board.getBoundingClientRect().height)}`);
      }).observe(board);
    });
    if (slowMs) {
      await browser.execute((ms) => {
        const board = document.querySelector(".kb-test-leaf .kb-board")!;
        const style = document.createElement("style");
        style.id = "kb-test-slow-shrink";
        style.textContent =
          `.kb-test-leaf .kb-board { bottom: auto !important; height: ${board.getBoundingClientRect().height}px !important; }`;
        document.head.appendChild(style);
        document.addEventListener("focusin", () => window.setTimeout(() => style.remove(), ms), {
          capture: true,
          once: true,
        });
      }, slowMs);
    }
    await tap(target.at);
    const up = await keyboardUp();
    if (slowMs) {
      await browser.waitUntil(async () => !(await browser.execute(() => !!document.getElementById("kb-test-slow-shrink"))), {
        timeout: slowMs + 5000,
        timeoutMsg: "the held board height was never released",
      });
    }
    // Item.svelte scrolls the card into view whenever its list resizes for the
    // keyboard; wait until the edit box has stopped moving.
    let last = "";
    let edit!: Rect;
    await browser.waitUntil(
      async () => {
        edit = (await rectOf(".kb-test-leaf .kb-item-edit"))!;
        const key = JSON.stringify(edit);
        const still = key === last;
        last = key;
        return edit && still;
      },
      { timeout: 5000, interval: 400, timeoutMsg: "edit box never settled" },
    );
    const g = await geometry();
    await screenshot("edit-low-card");
    const visibleBottom = g.innerHeight - g.keyboardHeight;
    const caret = await browser.execute(() => {
      const ta = document.activeElement as HTMLTextAreaElement;
      return { cls: ta.className, start: ta.selectionStart, end: ta.selectionEnd, len: ta.value.length, value: ta.value };
    });
    const timeline = await browser.execute(() => (window as unknown as { __kbTimeline: string[] }).__kbTimeline);
    console.log("edit low card timeline:", timeline.filter((l, i, a) => !l.includes(" keyboard ") || !a[i - 1]?.includes(" keyboard ") || !a[i + 1]?.includes(" keyboard ")).join(" | "));
    console.log("edit low card:", JSON.stringify({ target, edit, keyboard: up.keyboardHeight, visibleBottom, caret }));
    assert.match(caret.cls, /kb-item-edit/);
    assert.equal(caret.value, target.title);
    assert.deepEqual([caret.start, caret.end], [caret.len, caret.len], "caret is not at the end of the text");
    assert.deepEqual(g.scrolledAncestors, [], "an ancestor of the board was scrolled");
    assert.ok(edit.top >= g.board.top - 1, `edit box top ${edit.top} above the board ${g.board.top}`);
    // When Obsidian finished shrinking the view, measured from the focus.
    // Item.svelte used to scroll at fixed 500ms and 1000ms, and a later resize
    // left the card under the keyboard. Logged to show what each run exercised.
    const at = (word: string) => timeline.filter((l) => l.includes(word)).map((l) => parseInt(l, 10));
    const focusAt = at("focusin")[0] ?? 0;
    const settled = Math.max(...at("board height")) - focusAt;
    console.log(`board finished shrinking ${settled}ms after the focus`);
    if (slowMs) assert.ok(settled >= slowMs - 50, `the late resize was not forced: the board settled ${settled}ms after the focus`);
    assert.ok(
      edit.bottom <= visibleBottom + 1,
      `edit box bottom ${Math.round(edit.bottom)} is under the keyboard top ${Math.round(visibleBottom)}; ` +
        `the board finished shrinking ${settled}ms after the focus; timeline: ${timeline.join(" | ")}`,
    );
  }

  it("scrolls a card low in a long list into view above the keyboard when it is tapped to edit", async function () {
    await editLowCard();
  });

  // The board is held at full height until 1300ms after the focus, so the
  // view shrinks later than the 1000ms timer Item.svelte used to rely on.
  it("scrolls a card low in a long list into view when the view shrinks for the keyboard late", async function () {
    await editLowCard(1300);
  });

  // A vault write stands in for an Obsidian Sync pull (this is not Sync).
  it("keeps the keyboard up and a half-typed card when an external change leaves the lanes alone", async function () {
    await open(BOARD);
    await tap(await inLane(0, ".kb-add-item-input"));
    const up = await keyboardUp();
    await browser.keys("half typed");
    await tagFocused();
    await externalEdit(BOARD, "- Write tests", "- Write tests\n- remote card");
    await waitForCard("remote card");
    const after = await keyboardUp();
    assert.deepEqual(await draftState(), { probe: true, value: "half typed", drafts: 0 });
    assert.ok(await browser.isKeyboardShown(), "keyboard closed");
    assert.ok(Math.abs(after.keyboardHeight - up.keyboardHeight) < 2, `keyboard ${up.keyboardHeight} -> ${after.keyboardHeight}`);
    // Typing goes on in the same box.
    await browser.keys(" more");
    assert.equal((await draftState()).value, "half typed more");
  });

  it("hands back text a remount destroyed: Copy reaches the Android clipboard and a tap does not dismiss the notice", async function () {
    await open(BOARD);
    await tap(await inLane(0, ".kb-add-item-input"));
    await keyboardUp();
    await browser.keys("rescue me");
    // Renaming a lane changes the lanes, so the board remounts.
    await externalEdit(BOARD, "## In Progress", "## Doing");
    const notice = await waitFor(() => rectOf(".kb-draft-notice"), "no draft notice");
    await screenshot("draft-notice");
    const text = await browser.execute(() => document.querySelector(".kb-draft-notice")!.textContent);
    assert.ok(text?.includes("rescue me"), `notice text: ${text}`);

    // Something else on the clipboard first, so a stale value cannot pass.
    await browser.setClipboard(Buffer.from("not the draft").toString("base64"), "plaintext");
    const copy = await waitFor(() => rectOf(".kb-draft-copy"), "no Copy button");
    await tap(centre(copy));
    const label = await waitFor(
      () => browser.execute(() => {
        const t = document.querySelector(".kb-draft-copy")?.textContent;
        return t && t !== "Copy" ? t : null;
      }),
      "Copy button never reported a result",
    );
    const clip = Buffer.from(await browser.getClipboard("plaintext"), "base64").toString();
    console.log("draft notice:", JSON.stringify({ notice, label, clip }));
    assert.equal(label, "Copied");
    assert.equal(clip, "rescue me", "Android clipboard does not hold the draft");

    // A tap on the text (to select it, or by accident) must not close it.
    const span = await waitFor(() => rectOf(".kb-draft-row span"), "no draft row");
    await tap(centre(span));
    await browser.pause(1000); // proving a non-event: nothing to poll for
    assert.ok(await rectOf(".kb-draft-notice"), "a tap on the notice text dismissed it");

    await tap(centre((await rectOf(".kb-draft-dismiss"))!));
    await browser.waitUntil(async () => !(await rectOf(".kb-draft-notice")), {
      timeout: 5000,
      timeoutMsg: "Dismiss did not close the notice",
    });
  });

  it("accepts a [[link]] suggestion with a tap", async function () {
    await open(BOARD);
    await tap(await inLane(0, ".kb-add-item-input"));
    await keyboardUp();
    await browser.keys("see [[Proj");
    const item = await waitFor(
      () => byText(".kb-link-suggest.is-active .suggestion-title", "Project plan"),
      "no suggestion for Project plan",
    );
    await tap(item);
    await browser.waitUntil(async () => (await draftState()).value === "see [[Project plan]]", {
      timeout: 5000,
      timeoutMsg: "suggestion not inserted",
    });
    assert.ok(await browser.isKeyboardShown(), "accepting the suggestion closed the keyboard");
    assert.equal(await rectOf(".kb-link-suggest.is-active"), null, "popup still open");
  });

  it("shows [[link]] suggestions above the keyboard for a long list's add-card box", async function () {
    await open(LONG);
    await tap(await inLane(0, ".kb-add-item-input"));
    const g = await keyboardUp();
    await browser.keys("[[");
    const popup = await waitFor(() => rectOf(".kb-link-suggest.is-active"), "no suggestion popup");
    const box = (await rectOf(".kb-test-leaf .kb-lane .kb-add-item-input:focus"))!;
    const visibleBottom = g.innerHeight - g.keyboardHeight;
    await screenshot("link-suggest-long-list");
    console.log("link suggest, long list:", JSON.stringify({ popup, box, visibleBottom }));
    assert.ok(
      popup.bottom <= visibleBottom + 1 && popup.top >= 0,
      `popup spans y=${popup.top}..${popup.bottom} but the keyboard starts at ${visibleBottom} ` +
        `(innerHeight ${g.innerHeight}, keyboard ${g.keyboardHeight}, add-card box y=${box.top}..${box.bottom})`,
    );
    // And a suggestion there is accepted with a tap.
    await browser.keys("Proj");
    const item = await waitFor(
      () => byText(".kb-link-suggest.is-active .suggestion-title", "Project plan"),
      "no suggestion for Project plan",
    );
    await tap(item);
    await browser.waitUntil(async () => (await draftState()).value === "[[Project plan]]", {
      timeout: 5000,
      timeoutMsg: "suggestion not inserted",
    });
    assert.ok(await browser.isKeyboardShown(), "accepting the suggestion closed the keyboard");
  });

  it("opens the card menu with a tap and edits from it with the keyboard up", async function () {
    await open(BOARD);
    await openCardMenu("Walk the dog");
    await screenshot("card-menu");
    await tapMenuItem("Edit card");
    await keyboardUp();
    const state = await browser.execute(() => {
      const el = document.activeElement as HTMLTextAreaElement;
      return { cls: el.className, value: el.value };
    });
    assert.deepEqual(state, { cls: "kb-item-edit", value: "Walk the dog" });
    assert.ok(await browser.isKeyboardShown(), "Android reports no soft keyboard");
  });

  // Since 1.16 the header's buttons are native views, laid out in the order of the page's.
  it("keeps the button that switches views left of the bookmark on the board and in Markdown", async function () {
    await open(BOARD);
    await browser.executeObsidian(({ app }, path) => {
      const plugin = (app as unknown as {
        internalPlugins: { getEnabledPluginById(id: string): { addItem(item: object): void } | null };
      }).internalPlugins.getEnabledPluginById("bookmarks");
      if (!plugin) throw new Error("the Bookmarks core plugin is off");
      plugin.addItem({ type: "file", ctime: 0, path });
    }, BOARD);
    const isSwitch = (label: string) => /^(Toggle markdown view|Switch to kanban view)$/.test(label);
    const order = async (): Promise<string[]> => {
      const buttons = (await hasNativeInterface())
        ? (await nativeNodes()).map((n) => ({ label: n.label, left: n.rect.left }))
        : await browser.executeObsidian(({ app, obsidian }) =>
            Array.from(
              app.workspace.getActiveViewOfType(obsidian.View)!.containerEl.querySelectorAll<HTMLElement>(".view-actions > .view-action"),
            )
              .filter((e) => e.offsetParent !== null)
              .map((e) => ({ label: e.getAttribute("aria-label") ?? "", left: e.getBoundingClientRect().left })));
      return buttons
        .sort((a, b) => a.left - b.left)
        .map((b) => (isSwitch(b.label) ? "switch" : /bookmark/i.test(b.label) ? "bookmark" : ""))
        .filter((l, i, all) => l && all.indexOf(l) === i);
    };
    for (const view of ["kanban-board", "markdown", "kanban-board"]) {
      if ((await browser.executeObsidian(({ app, obsidian }) => app.workspace.getActiveViewOfType(obsidian.View)?.getViewType())) !== view) {
        await browser.executeObsidianCommand("minimalist-kanban:toggle-kanban-view");
      }
      let now: string[] = [];
      await browser.waitUntil(async () => (now = await order()).length === 2, { timeout: 10_000, timeoutMsg: `${view}: buttons missing` });
      await screenshot(`header-${view}`);
      assert.deepEqual(now, ["switch", "bookmark"], view);
    }
  });

  it("moves, deletes and undoes from the phone card menu", async function () {
    await open(BOARD);
    // Phones get the lists flat in the menu instead of a submenu.
    await openCardMenu("Buy milk");
    await tapMenuItem("Done");
    let saved = await waitForFile(BOARD, (t) => section(t, "Done").includes("Buy milk"), "Move to list: Done");
    assert.deepEqual(section(saved, "To Do"), ["Walk the dog"]);

    await openCardMenu("Walk the dog");
    await tapMenuItem("Delete card");
    saved = await waitForFile(BOARD, (t) => !t.includes("Walk the dog"), "card not deleted");
    const undo = await waitFor(() => rectOf(".kb-undo-btn"), "no undo toast");
    await screenshot("undo-toast");
    await tap(centre(undo));
    saved = await waitForFile(BOARD, (t) => section(t, "To Do").includes("Walk the dog"), "Undo did not restore the card");
    assert.deepEqual(section(saved, "Done"), ["Buy milk"]);
  });

  // On phones Obsidian floats its navigation bar over the bottom of the
  // view; .is-phone .kb-board's bottom padding keeps the last list content
  // clear of it (docs/MOBILE.md). MOBILE_MUTATION=no-phone-padding drops the
  // padding and must make this fail.
  it("keeps a long list's add-card box clear of the floating navigation bar", async function () {
    await open(LONG);
    await applyMutation();
    await keyboardDown();
    const m = await browser.execute(() => {
      const box = document.querySelector<HTMLElement>(".kb-test-leaf .kb-lane .kb-add-item-input")!;
      const r = box.getBoundingClientRect();
      const probes = [
        [r.left + 4, r.bottom - 4],
        [(r.left + r.right) / 2, (r.top + r.bottom) / 2],
        [r.right - 4, r.bottom - 4],
      ];
      const covered = probes
        .map(([x, y]) => ({ x, y, el: document.elementFromPoint(x, y) }))
        .filter((p) => p.el !== box)
        .map((p) => `(${Math.round(p.x)},${Math.round(p.y)}): ${p.el?.tagName}.${p.el?.className}`);
      return {
        box: { top: r.top, bottom: r.bottom },
        covered,
      };
    });
    const bar = await navigationBar();
    console.log("navigation bar:", JSON.stringify({ ...m, bar }));
    await screenshot("navbar-long-list");
    assert.ok(bar, "no navigation bar found: Obsidian's phone navigation changed, re-check the padding");
    assert.ok(
      m.box.bottom <= bar.top,
      `add-card box bottom ${Math.round(m.box.bottom)} is under the navigation bar (top ${Math.round(bar.top)})`,
    );
    assert.deepEqual(m.covered, [], "the add-card box is covered");
  });
});
