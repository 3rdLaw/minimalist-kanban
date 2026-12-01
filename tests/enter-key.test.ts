import { describe, test, expect, vi, afterEach } from "vitest";
import { render, fireEvent } from "@testing-library/svelte";
import { tick } from "svelte";
import { Platform } from "obsidian";
import Lane from "../src/Lane.svelte";
import Item from "../src/Item.svelte";
import { enterAddsNewline, isSubmitKey } from "../src/enterKey";

const baseSettings = {
  showCheckboxes: false,
  enterNewline: false,
  mobileEnterNewline: false,
  prependCards: false,
  showArchive: false,
};

afterEach(() => {
  Platform.isMobile = false;
});

/** Every platform x setting combination, with what Enter should do. */
const combos = [false, true].flatMap((isMobile) =>
  [false, true].flatMap((enterNewline) =>
    [false, true].map((mobileEnterNewline) => ({
      isMobile,
      enterNewline,
      mobileEnterNewline,
      // Either setting makes Enter add a line; the mobile one only on mobile.
      newline: enterNewline || (isMobile && mobileEnterNewline),
    }))
  )
);

const label = (c: (typeof combos)[number]) =>
  `${c.isMobile ? "mobile" : "desktop"}, enterNewline=${c.enterNewline}, mobileEnterNewline=${c.mobileEnterNewline}`;

function renderLane(settings: Partial<typeof baseSettings>, onItemAdd = vi.fn()) {
  const result = render(Lane, {
    props: {
      lane: { id: "lane-1", title: "To Do", items: [] },
      settings: { ...baseSettings, ...settings },
      app: {},
      viewComponent: null,
      filePath: "test.md",
      laneIndex: 0,
      laneCount: 1,
      onItemAdd,
    },
  });
  const box = result.container.querySelector(".kb-add-item-input") as HTMLTextAreaElement;
  return { ...result, box, onItemAdd };
}

async function renderEditingItem(settings: Partial<typeof baseSettings>, onEdit = vi.fn()) {
  const result = render(Item, {
    props: {
      item: { id: "item-1", title: "Card", checked: false },
      settings: { ...baseSettings, ...settings },
      app: {},
      viewComponent: null,
      filePath: "test.md",
      onEdit,
    },
  });
  await fireEvent.click(result.container.querySelector(".kb-item-title")!);
  const editor = result.container.querySelector(".kb-item-edit") as HTMLTextAreaElement;
  return { ...result, editor, onEdit };
}

describe("enterAddsNewline", () => {
  for (const c of combos) {
    test(label(c), () => {
      expect(enterAddsNewline(c, c.isMobile)).toBe(c.newline);
    });
  }

  test("isSubmitKey: Enter submits unless it adds a line; then Shift+Enter does", () => {
    expect(isSubmitKey({ key: "Enter", shiftKey: false }, false)).toBe(true);
    expect(isSubmitKey({ key: "Enter", shiftKey: true }, false)).toBe(false);
    expect(isSubmitKey({ key: "Enter", shiftKey: false }, true)).toBe(false);
    expect(isSubmitKey({ key: "Enter", shiftKey: true }, true)).toBe(true);
    expect(isSubmitKey({ key: "a", shiftKey: false }, false)).toBe(false);
  });
});

describe("add-card box, per platform and settings", () => {
  for (const c of combos) {
    test(label(c), async () => {
      Platform.isMobile = c.isMobile;
      const { container, box, onItemAdd } = renderLane(c);

      // Labels the soft keyboard's Enter key with what it will do.
      expect(box.getAttribute("enterkeyhint")).toBe(c.newline ? "enter" : "send");

      // The button only ever shows while the box has focus.
      expect(container.querySelector(".kb-submit-btn")).toBeNull();
      box.focus();
      await tick();
      expect(!!container.querySelector(".kb-submit-btn")).toBe(c.newline);

      await fireEvent.input(box, { target: { value: "One" } });
      await fireEvent.keyDown(box, { key: "Enter" });
      expect(onItemAdd).toHaveBeenCalledTimes(c.newline ? 0 : 1);

      await fireEvent.input(box, { target: { value: "Two" } });
      await fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
      expect(onItemAdd).toHaveBeenCalledTimes(1);
    });
  }
});

describe("inline card editor, per platform and settings", () => {
  for (const c of combos) {
    test(label(c), async () => {
      Platform.isMobile = c.isMobile;
      const { container, editor, onEdit } = await renderEditingItem(c);

      expect(editor.getAttribute("enterkeyhint")).toBe(c.newline ? "enter" : "done");
      expect(!!container.querySelector(".kb-submit-btn")).toBe(c.newline);

      await fireEvent.input(editor, { target: { value: "Changed" } });
      await fireEvent.keyDown(editor, { key: "Enter" });
      // Enter-submit commits by blurring the editor.
      if (!c.newline) await fireEvent.blur(editor);
      expect(onEdit).toHaveBeenCalledTimes(c.newline ? 0 : 1);
    });
  }
});

describe("submit button", () => {
  test("adds the card, clears the box and keeps focus in it", async () => {
    Platform.isMobile = true;
    const { container, box, onItemAdd } = renderLane({ mobileEnterNewline: true });
    box.focus();
    await tick();
    await fireEvent.input(box, { target: { value: "line one\nline two" } });

    const btn = container.querySelector(".kb-submit-btn") as HTMLButtonElement;
    // A press must not move focus: on a phone that would close the keyboard.
    expect(await fireEvent.pointerDown(btn)).toBe(false);
    expect(await fireEvent.mouseDown(btn)).toBe(false);
    await fireEvent.click(btn);

    expect(onItemAdd).toHaveBeenCalledWith({ laneId: "lane-1", title: "line one\nline two" });
    expect(box.value).toBe("");
    expect(document.activeElement).toBe(box);
    expect(container.querySelector(".kb-submit-btn")).toBeTruthy();
  });

  test("does not add an empty or whitespace-only card", async () => {
    Platform.isMobile = true;
    const { container, box, onItemAdd } = renderLane({ mobileEnterNewline: true });
    box.focus();
    await tick();
    const btn = () => container.querySelector(".kb-submit-btn") as HTMLButtonElement;

    expect(btn().classList.contains("is-empty")).toBe(true);
    await fireEvent.click(btn());
    await fireEvent.input(box, { target: { value: "  \n " } });
    await fireEvent.click(btn());
    expect(onItemAdd).not.toHaveBeenCalled();
    // The unsent text stays where it was.
    expect(box.value).toBe("  \n ");
  });

  test("hides when the box loses focus", async () => {
    Platform.isMobile = true;
    const { container, box } = renderLane({ mobileEnterNewline: true });
    box.focus();
    await tick();
    expect(container.querySelector(".kb-submit-btn")).toBeTruthy();
    box.blur();
    await tick();
    expect(container.querySelector(".kb-submit-btn")).toBeNull();
  });

  test("shows on desktop when the existing Enter setting is on (no other way to submit by tap)", async () => {
    const { container, box } = renderLane({ enterNewline: true });
    box.focus();
    await tick();
    expect(container.querySelector(".kb-submit-btn")).toBeTruthy();
  });

  test("commits an inline edit, keeping line breaks", async () => {
    Platform.isMobile = true;
    const { container, editor, onEdit } = await renderEditingItem({ mobileEnterNewline: true });
    await fireEvent.input(editor, { target: { value: "first\nsecond" } });
    const btn = container.querySelector(".kb-submit-btn") as HTMLButtonElement;
    expect(await fireEvent.pointerDown(btn)).toBe(false);
    expect(await fireEvent.mouseDown(btn)).toBe(false);
    // The click commits by blurring the editor, as Enter-submit does.
    editor.focus();
    await fireEvent.click(btn);
    expect(onEdit).toHaveBeenCalledWith({ itemId: "item-1", title: "first\nsecond" });
    expect(container.querySelector(".kb-item-edit")).toBeNull();
  });

  test("an inline edit emptied to whitespace keeps the old title", async () => {
    Platform.isMobile = true;
    const { container, editor, onEdit } = await renderEditingItem({ mobileEnterNewline: true });
    await fireEvent.input(editor, { target: { value: "   " } });
    editor.focus();
    await fireEvent.click(container.querySelector(".kb-submit-btn")!);
    expect(onEdit).not.toHaveBeenCalled();
  });

  test("Enter during IME composition neither submits nor is affected", async () => {
    const { box, onItemAdd } = renderLane({});
    await fireEvent.input(box, { target: { value: "かな" } });
    await fireEvent.keyDown(box, { key: "Enter", isComposing: true });
    expect(onItemAdd).not.toHaveBeenCalled();
  });
});
