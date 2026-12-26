import { browser, $ } from "@wdio/globals";
import { before, beforeEach, afterEach, describe, it } from "mocha";
import assert from "node:assert/strict";
import { obsidianPage } from "wdio-obsidian-service";
import {
  BOARD,
  KEYCODE,
  WEBVIEW,
  dismissDraftNotices,
  dismissKeyboard,
  externalEdit,
  inNative,
  openBoard,
  pressKey,
  screenshot,
  section,
  tap,
  waitForFile,
} from "./helpers";
import type { Pt, Rect } from "./helpers";

// The "Add card" command and the "Other text" of a list (docs/MOBILE-E2E.md).

const NOTE = "Meeting notes.md";
const APP = "md.obsidian";

interface Dialog {
  list: string;
  text: string;
  focused: boolean;
  box: Rect;
  listButton: Rect;
  add: Rect;
  /** Where the keyboard starts, or the bottom of the screen. */
  bottom: number;
  keyboard: number;
}

function dialog(): Promise<Dialog | null> {
  return browser.execute(() => {
    const el = document.querySelector<HTMLElement>(".kb-add-card");
    if (!el) return null;
    const rect = (sel: string): Rect => {
      const r = el.querySelector(sel)!.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    };
    const box = el.querySelector("textarea")!;
    const keyboard = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--keyboard-height") || "0");
    return {
      list: el.querySelector(".kb-dialog-choice")!.textContent ?? "",
      text: box.value,
      focused: document.activeElement === box,
      box: rect("textarea"),
      listButton: rect(".kb-dialog-choice"),
      add: rect(".mod-cta"),
      bottom: window.innerHeight - keyboard,
      keyboard,
    };
  });
}

const centre = (r: Rect): Pt => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 });

async function until(ok: (d: Dialog | null) => boolean, what: string, timeout = 15_000): Promise<Dialog | null> {
  let d: Dialog | null = null;
  await browser.waitUntil(async () => ok((d = await dialog())), { timeout, interval: 250, timeoutMsg: what }).catch((e: Error) => {
    throw new Error(`${e.message}: ${JSON.stringify(d)}`);
  });
  return d;
}

/** The dialog's position once two reads agree: it moves as the keyboard opens. */
async function settled(ok: (d: Dialog) => boolean, what: string): Promise<Dialog> {
  let last = "";
  return (await until((d) => {
    const now = JSON.stringify(d);
    const same = now === last;
    last = now;
    return d !== null && same && ok(d);
  }, what))!;
}

/** Centre of the visible element of `selector` with the text `text`. */
function byText(selector: string, text: string): Promise<Pt | null> {
  return browser.execute(
    (sel, t) => {
      const el = Array.from(document.querySelectorAll<HTMLElement>(sel)).find(
        (e) => e.textContent?.trim() === t && e.offsetParent !== null,
      );
      const r = el?.getBoundingClientRect();
      return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
    },
    selector,
    text,
  );
}

async function tapText(selector: string, text: string): Promise<void> {
  let p: Pt | null = null;
  await browser.waitUntil(async () => (p = await byText(selector, text)) !== null, {
    timeout: 10_000,
    timeoutMsg: `no ${selector} "${text}"`,
  });
  await tap(p!);
}

/** From a note, with no board open: the case the command is for. */
async function openFromNote(): Promise<Dialog> {
  await browser.executeObsidian(({ app }) => app.workspace.detachLeavesOfType("kanban-board"));
  await obsidianPage.openFile(NOTE);
  await browser.executeObsidianCommand("minimalist-kanban:add-card");
  const d = await settled((x) => x.list !== "…", "the dialog did not open");
  // A command run by a script is no touch, so Android may not open the keyboard for it.
  if (!(await browser.isKeyboardShown())) await tap(centre(d.box));
  return settled((x) => x.keyboard > 100 && x.focused, "no keyboard for the dialog");
}

describe("Add card on Android", function () {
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
    await browser.execute("mobile: activateApp", { appId: APP }).catch(() => {});
    await browser.switchContext(WEBVIEW).catch(() => {});
    await browser.execute(() => {
      const box = document.querySelector<HTMLTextAreaElement>(".kb-add-card textarea");
      if (box) box.value = "";
      document.querySelectorAll<HTMLElement>(".modal-container .modal-bg").forEach((b) => b.click());
    }).catch(() => {});
    await dismissDraftNotices().catch(() => {});
    await dismissKeyboard().catch(() => {});
  });

  it("shows its text box, list and Add button above the keyboard, and adds the card with a tap", async function () {
    const d = await openFromNote();
    await screenshot("add-card-dialog");
    for (const [name, r] of Object.entries({ box: d.box, list: d.listButton, add: d.add })) {
      assert.ok(r.top >= 0 && r.bottom <= d.bottom, `${name} is not clear of the keyboard: ${JSON.stringify(d)}`);
    }
    await browser.keys("From the phone");
    await tap(centre(d.listButton));
    await tapText(".suggestion-item", "Board › Done");
    const chosen = await settled((x) => x.list === "Board › Done" && x.focused, "the list was not chosen");
    assert.equal(chosen.text, "From the phone");
    await tap(centre(chosen.add));
    await until((x) => x === null, "the dialog did not close");
    const saved = await waitForFile(BOARD, (t) => t.includes("From the phone"), "card never saved");
    assert.deepEqual(section(saved, "Done"), ["From the phone"]);
    await keyboardDownNoBoard();
  });

  it("Enter on the keyboard adds the card; Back closes the link suggestions first, then the dialog, and keeps the text", async function () {
    await openFromNote();
    await browser.keys("see [[Proj");
    const popup = () => browser.execute(() => {
      const el = document.querySelector(".kb-link-suggest.is-active");
      if (!el) return "none";
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + 10)) ? "on top" : "covered";
    });
    await browser.waitUntil(async () => (await popup()) !== "none", { timeout: 10_000, timeoutMsg: "no suggestions" });
    assert.equal(await popup(), "on top");

    // Back first closes the keyboard, which is Android's doing.
    await pressKey(KEYCODE.BACK);
    if (await browser.isKeyboardShown()) await browser.hideKeyboard();
    for (let i = 0; i < 3 && (await dialog()); i++) {
      const before = await popup();
      await pressKey(KEYCODE.BACK);
      if (before !== "none") {
        await browser.waitUntil(async () => (await popup()) === "none", { timeout: 5000, timeoutMsg: "suggestions stayed" });
        assert.ok(await dialog(), "Back closed the dialog with the suggestions");
      } else {
        await until((x) => x === null, "Back did not close the dialog", 5000);
      }
    }
    assert.equal(await dialog(), null);

    const again = await openFromNote();
    assert.equal(again.text, "see [[Proj");
    await browser.keys(" x");
    await pressKey(KEYCODE.ENTER);
    await until((x) => x === null, "Enter did not add the card");
    await waitForFile(BOARD, (t) => t.includes("- [ ] see [[Proj x"), "card never saved");
  });

  it("New kanban board: its name, folder and Create button are above the keyboard, and a tap creates it", async function () {
    await obsidianPage.openFile(NOTE);
    await browser.executeObsidianCommand("minimalist-kanban:create-kanban-board");
    const rects = () => browser.execute(() =>
      [".kb-new-board input", ".kb-new-board .kb-dialog-choice", ".kb-new-board .mod-cta"].map((sel) => {
        const r = document.querySelector(sel)?.getBoundingClientRect();
        return r ? { top: r.top, bottom: r.bottom, left: r.left, right: r.right } : null;
      }));
    await browser.waitUntil(async () => (await rects())[0] !== null, { timeout: 10_000, timeoutMsg: "the dialog did not open" });
    if (!(await browser.isKeyboardShown())) await tap(centre((await rects())[0]!));
    let last = "";
    let bottom = 0;
    await browser.waitUntil(
      async () => {
        const was = last;
        bottom = await browser.execute(() =>
          window.innerHeight - parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--keyboard-height") || "0"));
        last = JSON.stringify([bottom, await rects()]);
        return last === was && (await browser.isKeyboardShown());
      },
      { timeout: 15_000, interval: 400, timeoutMsg: "the dialog never settled above a keyboard" },
    );
    await screenshot("new-board-dialog");
    const now = await rects();
    for (const r of now) assert.ok(r!.top >= 0 && r!.bottom <= bottom, `under the keyboard (${bottom}): ${JSON.stringify(now)}`);
    await browser.keys("Phone board");
    await tap(centre(now[2]!));
    await waitForFile("Phone board.md", (t) => t.includes("kanban-plugin: board"), "the board was not created");
  });

  it("opens from the menu of Obsidian's icon on the home screen", async function () {
    await obsidianPage.openFile(NOTE);
    await pressKey(KEYCODE.HOME);
    await inNative(async () => {
      await browser.waitUntil(async () => (await browser.getCurrentPackage()) !== APP, {
        timeout: 10_000,
        timeoutMsg: "Home did not show the launcher",
      });
      const { width, height } = await browser.getWindowSize();
      // The app drawer: the home screen's own Obsidian icon, where there is one,
      // is the launcher's suggestion. A swipe made before the launcher has settled
      // does nothing, so it is made again until the drawer shows.
      const x = String(Math.round(width / 2));
      const icon = $('//*[contains(@resource-id, "apps_view")]//*[@text="Obsidian"]');
      await browser.waitUntil(
        async () => {
          if (await icon.isExisting()) return true;
          await browser.execute("mobile: shell", {
            command: "input",
            args: ["swipe", x, String(Math.round(height * 0.6)), x, String(Math.round(height * 0.1)), "250"],
          });
          return icon.waitForExist({ timeout: 2500 }).catch(() => false);
        },
        { timeout: 20_000, timeoutMsg: "the app drawer did not open" },
      );
      // The drawer is still sliding when the icon is first found.
      let at = "";
      await browser.waitUntil(
        async () => {
          const was = at;
          at = JSON.stringify(await icon.getLocation());
          return at === was;
        },
        { timeout: 10_000, interval: 400, timeoutMsg: "the app drawer kept moving" },
      );
      await browser.execute("mobile: longClickGesture", { elementId: await icon.elementId, duration: 1200 });
      const entry = $('android=new UiSelector().text("Add card")');
      await entry.waitForExist({ timeout: 10_000 });
      await browser.saveScreenshot(`${import.meta.dirname}/../artifacts/icon-menu.png`);
      await entry.click();
      await browser.waitUntil(async () => (await browser.getCurrentPackage()) === APP, {
        timeout: 15_000,
        timeoutMsg: "Obsidian did not come to the front",
      });
    });
    const d = await settled((x) => x.list !== "…", "the dialog did not open");
    assert.equal(d.focused, true);
    console.log(`from the icon: keyboard ${d.keyboard}`);
  });

  it("shows other text under a list, and a tap removes it and a tap on Undo puts it back", async function () {
    await openBoard(BOARD, 3);
    await externalEdit(BOARD, "- Walk the dog\n", "- Walk the dog\n\n%%\nnot a card\n%%\n");
    await tapText(".kb-test-leaf .kb-other-text-toggle", "Other text (1)");
    const button = await browser.waitUntil(
      () => browser.execute(() => {
        const r = document.querySelector(".kb-test-leaf .kb-other-text-remove")?.getBoundingClientRect();
        return r ? { top: r.top, bottom: r.bottom, left: r.left, right: r.right } : null;
      }),
      { timeout: 5000, timeoutMsg: "the entry did not open" },
    ) as Rect;
    await screenshot("other-text");
    console.log("remove button:", JSON.stringify(button));
    assert.ok(button.bottom - button.top >= 32 && button.right - button.left >= 32, `too small to tap: ${JSON.stringify(button)}`);
    await tap(centre(button));
    await waitForFile(BOARD, (t) => !t.includes("not a card"), "the comment was not removed");
    await tapText(".kb-test-leaf .kb-undo-btn", "Undo");
    await waitForFile(BOARD, (t) => t.includes("%%\nnot a card\n%%"), "Undo did not put it back");
  });
});

/** keyboardDown() reads the board under test; here a note is in front. */
async function keyboardDownNoBoard(): Promise<void> {
  await browser.waitUntil(async () => !(await browser.isKeyboardShown()), { timeout: 10_000, timeoutMsg: "the keyboard stayed" });
}
