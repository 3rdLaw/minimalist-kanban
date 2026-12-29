import { browser } from "@wdio/globals";
import { after, before, beforeEach, afterEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import { obsidianPage } from "wdio-obsidian-service";
import {
  BOARD,
  hasNativeInterface,
  dismissKeyboard,
  laneMap,
  longPressDrag,
  menuItem,
  nativeNodes,
  openBoard,
  pressKey,
  KEYCODE,
  screenshot,
  section,
  sortableState,
  tap,
  waitForFile,
  type Pt,
  type Rect,
} from "./helpers";

// How big the small controls are to a finger, and the order of the card's
// menu (docs/MOBILE-E2E.md). The areas are measured by hit-testing the page,
// so a neighbour drawn over one counts against it.

interface Area {
  width: number;
  height: number;
  rect: Rect;
  /** What is hit just outside it, on the text's side. */
  textSide: string;
}

/** The area around `control`'s centre in which a hit lands on it (or its label). */
function hitArea(card: string | null, control: string, textSide: "left" | "right"): Promise<Area> {
  return browser.execute(
    (cardTitle, sel, side) => {
      const scope = cardTitle
        ? Array.from(document.querySelectorAll(".kb-test-leaf .kb-item")).find(
            (c) => c.querySelector(".kb-item-title")?.textContent?.trim() === cardTitle,
          )!
        : document.querySelector(".kb-test-leaf .kb-lane-header")!;
      const el = scope.querySelector<HTMLElement>(sel)!;
      const own = el.closest("label") ?? el;
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const hits = (x: number, y: number) => {
        const h = document.elementFromPoint(x, y);
        return !!h && (h === own || own.contains(h));
      };
      const reach = (dx: number, dy: number) => {
        let d = 0;
        while (d < 100 && hits(cx + dx * (d + 0.5), cy + dy * (d + 0.5))) d += 0.5;
        return d;
      };
      const rect = { left: cx - reach(-1, 0), right: cx + reach(1, 0), top: cy - reach(0, -1), bottom: cy + reach(0, 1) };
      const beyond = document.elementFromPoint(side === "left" ? rect.left - 2 : rect.right + 2, cy);
      return {
        rect,
        width: rect.right - rect.left,
        height: rect.bottom - rect.top,
        textSide: beyond ? `${beyond.tagName}.${beyond.className}` : "nothing",
      };
    },
    card,
    control,
    textSide,
  );
}

async function showCheckboxes(on: boolean): Promise<void> {
  await browser.executeObsidian(async ({ app }, value) => {
    const { plugins } = (app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins;
    const plugin = plugins["minimalist-kanban"] as { settings: Record<string, unknown>; saveSettings(): Promise<void> };
    plugin.settings.showCheckboxes = value;
    await plugin.saveSettings();
  }, on);
}

const cardBox = (title: string) =>
  browser.execute((t) => {
    const card = Array.from(document.querySelectorAll(".kb-test-leaf .kb-item")).find(
      (c) => c.querySelector(".kb-item-title")?.textContent?.trim() === t,
    )!;
    const b = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    };
    const list = card.closest(".kb-lane-items")!;
    return {
      card: b(card),
      checkbox: b(card.querySelector(".kb-item-checkbox")!),
      title: b(card.querySelector(".kb-item-title")!),
      button: b(card.querySelector(".kb-menu-btn")!),
      // Asked for by scrolling: scrollWidth rounds away the fraction of a pixel
      // that is enough to give the list a scrollbar and the board's swipes.
      sideways: (() => {
        list.scrollLeft = 10;
        const moved = list.scrollLeft;
        list.scrollLeft = 0;
        return moved + (list as HTMLElement).offsetHeight - list.clientHeight;
      })(),
    };
  }, title);

async function waitFor<T>(fn: () => Promise<T | null>, what: string): Promise<T> {
  let v: T | null = null;
  await browser.waitUntil(async () => !!(v = await fn()), { timeout: 10_000, interval: 100, timeoutMsg: what });
  return v as T;
}

const isDone = (text: string, card: string) => text.includes(`[x] ${card}`);

describe("Tap areas and the card menu on Android", function () {
  before(async function () {
    assert.ok((await obsidianPage.getPlatform()).isAndroidApp, "not running in the Android app");
    await showCheckboxes(true);
  });

  after(async function () {
    await showCheckboxes(false);
  });

  beforeEach(async function () {
    await obsidianPage.resetVault();
    await openBoard(BOARD, 3);
  });

  afterEach(async function () {
    if (this.currentTest?.state === "failed") {
      await screenshot(`failed-${this.currentTest.title.replace(/[^a-z0-9]+/gi, "-").slice(0, 60)}`).catch(() => {});
    }
    await dismissKeyboard().catch(() => {});
  });

  it("gives the checkbox and the menu buttons an area of about 44px, and leaves the text its own", async function () {
    const box = await hitArea("Buy milk", ".kb-item-checkbox", "right");
    const menu = await hitArea("Buy milk", ".kb-menu-btn", "left");
    const list = await hitArea(null, ".kb-menu-btn", "left");
    console.log("tap areas:", JSON.stringify({ box, menu, list, layout: await cardBox("Buy milk") }));
    await screenshot("tap-areas");
    // A card's stop at the control on the text's side: Android widens them by
    // about 10px there, and the next test taps the text's ends.
    for (const [name, a, width] of [["box", box, 37], ["menu", menu, 36], ["list", list, 44]] as const) {
      assert.ok(Math.abs(a.width - width) <= 1.5, `${name} is ${a.width}px wide`);
      assert.ok(a.height >= 42 && a.height <= 46, `${name} is ${a.height}px high`);
    }
    const layout = await cardBox("Buy milk");
    const title = { left: layout.title.left, right: layout.title.left + layout.title.width };
    assert.ok(box.rect.right <= title.left - 10, "the checkbox's area is too near the text");
    assert.ok(menu.rect.left >= title.right + 5, "the button's area is too near the text");
    assert.equal(layout.sideways, 0, "the list scrolls sideways");
    // As it was with an 18px checkbox: only what a finger hits may change.
    assert.ok(layout.card.height < 58.5, `the card is ${layout.card.height}px high`);
  });

  it("ticks only its own card at the area's edges, and the text's two ends open the editor", async function () {
    const a = (await hitArea("Buy milk", ".kb-item-checkbox", "right")).rect;
    const cy = (a.top + a.bottom) / 2;
    const corners: Pt[] = [
      { x: a.left + 3, y: cy },
      { x: a.right + 5, y: cy }, // the gap before the text
      { x: (a.left + a.right) / 2, y: a.bottom - 3 },
    ];
    let done = false;
    for (const p of corners) {
      await tap(p);
      done = !done;
      await waitForFile(BOARD, (t) => isDone(t, "Buy milk") === done, `the tap at ${p.x},${p.y} did not toggle it`);
    }
    assert.ok(!isDone(await obsidianPage.read(BOARD), "Walk the dog"), "the card below was ticked");
    const { title } = await cardBox("Buy milk");
    const y = title.top + title.height / 2;
    for (const x of [title.left + 1, title.left + title.width - 8]) {
      await tap({ x, y });
      await waitFor(
        () => browser.execute(() => !!document.querySelector(".kb-test-leaf .kb-item-edit") || null),
        `the tap at ${x} opened no editor`,
      );
      await dismissKeyboard();
    }
  });

  it("drags a card by a press on the checkbox's area, without ticking it", async function () {
    const from = (await hitArea("Buy milk", ".kb-item-checkbox", "right")).rect;
    const press = { x: from.right - 4, y: from.bottom - 5 };
    const { card } = await cardBox("Walk the dog");
    await longPressDrag(press, { x: press.x, y: card.top + card.height - 6 });
    const saved = await waitForFile(BOARD, (t) => section(t, "To Do")[0] === "Walk the dog", "not dragged");
    assert.deepEqual(section(saved, "To Do"), ["Walk the dog", "Buy milk"]);

    // A drag that ends where it began, and one within the tap slop.
    const at = (await hitArea("Buy milk", ".kb-item-checkbox", "right")).rect;
    const p = { x: at.right - 4, y: at.bottom - 5 };
    await longPressDrag(p, { x: p.x + 4, y: p.y }, { hold: 400, ms: 100, endHold: 0 });
    await browser.pause(700); // proving nothing happens
    assert.deepEqual(await sortableState(), { dragged: null, active: false });
    assert.equal(await browser.execute(() => document.querySelectorAll(".kb-test-leaf .kb-item-checkbox:checked").length), 0);
    assert.equal(await browser.execute(() => document.querySelectorAll(".kb-test-leaf .kb-item-edit").length), 0);
  });

  it("shows Archive and Delete above the lists, and its heading does nothing", async function () {
    const area = (await hitArea("Buy milk", ".kb-menu-btn", "left")).rect;
    await tap({ x: area.left + 3, y: (area.top + area.bottom) / 2 });
    const del = await waitFor(() => menuItem("Delete card"), "no Delete card");
    const archive = await waitFor(() => menuItem("Archive card"), "no Archive card");
    const heading = await waitFor(() => menuItem("Move to list"), "no heading");
    const first = (await hasNativeInterface())
      ? await waitFor(async () => {
          const r = (await nativeNodes()).filter((n) => n.label === "To Do").map((n) => n.rect.top);
          return r.length ? { x: 0, y: Math.max(...r) } : null;
        }, "no list")
      : await waitFor(() => menuItem("To Do"), "no list");
    await screenshot("card-menu");
    assert.ok(archive.y < del.y && del.y < heading.y && heading.y < first.y, JSON.stringify({ archive, del, heading, first }));
    const before = await laneMap();
    await tap(heading);
    await browser.pause(500); // proving nothing happens
    assert.deepEqual(await laneMap(), before);
    const stillOpen = !!(await menuItem("Move to list"));
    console.log("menu still open after a tap on its heading:", stillOpen);
    assert.ok(stillOpen, "a tap on the heading closed the menu");
    await pressKey(KEYCODE.BACK);
  });
});
