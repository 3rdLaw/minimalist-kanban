import { describe, test, expect, vi } from "vitest";
import { render, fireEvent } from "@testing-library/svelte";
import { tick } from "svelte";
import { MarkdownRenderer, Platform } from "obsidian";
import { cardDragEnded, cardDragStarted } from "../src/cardDrag";
import Item from "../src/Item.svelte";

const defaultSettings = {
  showCheckboxes: false,
  enterNewline: false,
  prependCards: false,
  showArchive: false,
};

const mockApp = {};
const mockFilePath = "test.md";

function makeItem(overrides = {}) {
  return {
    id: "item-1",
    title: "Test card",
    checked: false,
    ...overrides,
  };
}

function renderItem(itemOverrides = {}, settingsOverrides = {}, extraProps = {}) {
  return render(Item, {
    props: {
      item: makeItem(itemOverrides),
      settings: { ...defaultSettings, ...settingsOverrides },
      app: mockApp,
      viewComponent: null,
      filePath: mockFilePath,
      ...extraProps,
    },
  });
}

describe("Item", () => {
  // MarkdownRenderer.render is asynchronous, so the text lands a microtask later.
  test("renders item title", async () => {
    const { container } = renderItem();
    await tick();
    expect(container.querySelector(".kb-item-title")!.textContent).toBe(
      "Test card"
    );
  });

  test("takes the title's direction from its text", () => {
    const { container } = renderItem({ title: "שלום עולם" });
    expect(container.querySelector(".kb-item-title")!.getAttribute("dir")).toBe("auto");
  });

  test("renders multi-line title with whitespace preserved", async () => {
    const { container } = renderItem({ title: "Line 1\nLine 2" });
    await tick();
    const el = container.querySelector(".kb-item-title")!;
    expect(el.textContent).toBe("Line 1\nLine 2");
    expect(el.classList.contains("kb-item-blocks")).toBe(false);
  });

  test("shows checkbox when setting enabled", () => {
    const { container } = renderItem(
      { checked: true },
      { showCheckboxes: true }
    );
    const checkbox = container.querySelector(
      ".kb-item-checkbox"
    ) as HTMLInputElement;
    expect(checkbox).toBeTruthy();
    expect(checkbox.checked).toBe(true);
  });

  test("hides checkbox when setting disabled", () => {
    const { container } = renderItem({}, { showCheckboxes: false });
    expect(container.querySelector(".kb-item-checkbox")).toBeNull();
  });

  test("enters edit mode on title click", async () => {
    const { container } = renderItem();
    await fireEvent.click(container.querySelector(".kb-item-title")!);
    expect(container.querySelector(".kb-item-edit")).toBeTruthy();
  });

  // Android pass, round 2, finding 4: only the line of text opened the
  // editor, and on a phone most of a short card is the ⋮ button's height.
  describe("a click on the card", () => {
    test("anywhere on its body opens the editor", async () => {
      const { container } = renderItem();
      await fireEvent.click(container.querySelector(".kb-item")!);
      expect(container.querySelector(".kb-item-edit")).toBeTruthy();
    });

    test("on the ⋮ button opens the menu, not the editor", async () => {
      const onShowMenu = vi.fn();
      const { container } = renderItem({}, {}, { onShowMenu });
      await fireEvent.click(container.querySelector(".kb-menu-btn svg")!);
      expect(onShowMenu).toHaveBeenCalledTimes(1);
      expect(container.querySelector(".kb-item-edit")).toBeNull();
    });

    test("on its checkbox ticks it, and does not open the editor", async () => {
      const onEdit = vi.fn();
      const { container } = renderItem({}, { showCheckboxes: true }, { onEdit });
      await fireEvent.click(container.querySelector(".kb-item-checkbox")!);
      expect(onEdit).toHaveBeenCalledWith({ itemId: "item-1", title: "Test card", checked: true });
      expect(container.querySelector(".kb-item-edit")).toBeNull();
    });

    // The label is wider than the box: it is the tap area on a phone.
    test("beside its checkbox ticks it, unless the click is the end of a drag", async () => {
      const onEdit = vi.fn();
      const { container } = renderItem({}, { showCheckboxes: true }, { onEdit });
      const area = container.querySelector(".kb-item-check")!;
      const card = container.querySelector(".kb-item")!;
      cardDragStarted(card);
      cardDragEnded(card);
      await fireEvent.click(area);
      expect(onEdit).not.toHaveBeenCalled();
      await fireEvent.click(area);
      expect(onEdit).toHaveBeenCalledTimes(1);
      expect(container.querySelector(".kb-item-edit")).toBeNull();
    });

    test("on a link or a button in the rendered Markdown does not open the editor; on a tag or a task checkbox it does", async () => {
      const spy = vi
        .spyOn(MarkdownRenderer, "render")
        .mockImplementation((_app, _md, el: HTMLElement) => {
          const p = el.createEl("p");
          p.createEl("a", { cls: "footnote-link", href: "#fn-1", text: "1" });
          p.createEl("a", { cls: "tag", href: "#todo", text: "#todo" });
          const ul = el.createEl("ul");
          ul.createEl("li").createEl("input", { cls: "task-list-item-checkbox", type: "checkbox" });
          el.createEl("button", { text: "x" });
          return Promise.resolve();
        });
      try {
        const cases: [string, boolean][] = [
          ["a.footnote-link", false],
          [".kb-item-title > button", false],
          ["a.tag", true],
          // Nothing would save a tick there, so it must not look ticked.
          [".task-list-item-checkbox", true],
        ];
        for (const [sel, opens] of cases) {
          const { container, unmount } = renderItem({ title: "mixed" });
          await new Promise((r) => setTimeout(r, 10));
          await fireEvent.click(container.querySelector(sel)!);
          expect(!!container.querySelector(".kb-item-edit"), sel).toBe(opens);
          unmount();
        }
      } finally {
        spy.mockRestore();
      }
    });

    test("in the open editor keeps the text being typed", async () => {
      const { container } = renderItem();
      await fireEvent.click(container.querySelector(".kb-item")!);
      const textarea = container.querySelector<HTMLTextAreaElement>(".kb-item-edit")!;
      await fireEvent.input(textarea, { target: { value: "typed" } });
      await fireEvent.click(textarea);
      await fireEvent.click(container.querySelector(".kb-item")!);
      expect(container.querySelector<HTMLTextAreaElement>(".kb-item-edit")!.value).toBe("typed");
    });
  });

  test("dispatches edit event on Enter (default settings)", async () => {
    const handler = vi.fn();
    const { container } = renderItem({}, {}, { onEdit: handler });

    await fireEvent.click(container.querySelector(".kb-item-title")!);
    const textarea = container.querySelector(".kb-item-edit")! as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "Updated" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });
    await fireEvent.blur(textarea);

    expect(handler).toHaveBeenCalled();
    expect(handler.mock.calls[0][0].title).toBe("Updated");
  });

  test("Enter inserts newline when enterNewline is true", async () => {
    const { container } = renderItem({}, { enterNewline: true });
    await fireEvent.click(container.querySelector(".kb-item-title")!);
    const textarea = container.querySelector(".kb-item-edit")! as HTMLTextAreaElement;

    const prevented = await fireEvent.keyDown(textarea, { key: "Enter" });
    expect(container.querySelector(".kb-item-edit")).toBeTruthy();
  });

  test("Shift+Enter submits when enterNewline is true", async () => {
    const handler = vi.fn();
    const { container } = renderItem({}, { enterNewline: true }, { onEdit: handler });

    await fireEvent.click(container.querySelector(".kb-item-title")!);
    const textarea = container.querySelector(".kb-item-edit")! as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "New value" } });
    await fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });
    await fireEvent.blur(textarea);

    expect(handler).toHaveBeenCalled();
  });

  test("cancels edit on Escape", async () => {
    const handler = vi.fn();
    const { container } = renderItem({}, {}, { onEdit: handler });

    await fireEvent.click(container.querySelector(".kb-item-title")!);
    const textarea = container.querySelector(".kb-item-edit")!;
    await fireEvent.keyDown(textarea, { key: "Escape" });

    expect(container.querySelector(".kb-item-edit")).toBeNull();
    expect(handler).not.toHaveBeenCalled();
  });

  test("ignores Enter during IME composition", async () => {
    const { container } = renderItem();

    await fireEvent.click(container.querySelector(".kb-item-title")!);
    const textarea = container.querySelector(".kb-item-edit")!;

    await fireEvent.keyDown(textarea, { key: "Enter", isComposing: true });
    expect(container.querySelector(".kb-item-edit")).toBeTruthy();
  });

  test("renders menu button", () => {
    const { container } = renderItem();
    expect(container.querySelector(".kb-menu-btn")).toBeTruthy();
  });

  test("removes the link-suggest popup when unmounted mid-edit", async () => {
    const { container, unmount } = renderItem();
    await fireEvent.click(container.querySelector(".kb-item-title")!);
    // LinkSuggest attaches in a setTimeout after edit mode opens
    await new Promise((r) => setTimeout(r, 10));
    expect(document.body.querySelector(".kb-link-suggest")).toBeTruthy();

    unmount();
    expect(document.body.querySelector(".kb-link-suggest")).toBeNull();
  });

  test("dispatches showmenu event on menu button click", async () => {
    const handler = vi.fn();
    const { container } = renderItem({}, {}, { onShowMenu: handler });

    await fireEvent.click(container.querySelector(".kb-menu-btn")!);
    expect(handler).toHaveBeenCalled();
    expect(handler.mock.calls[0][0].itemId).toBe("item-1");
  });

  test("keeps non-paragraph blocks when rendering mixed content", async () => {
    // A card like "intro\n- point" renders as <p> + <ul>; the inline <p>
    // unwrapping must not discard the list.
    const spy = vi
      .spyOn(MarkdownRenderer, "render")
      .mockImplementation((_app, _md, el: HTMLElement) => {
        const p = document.createElement("p");
        p.textContent = "intro";
        const ul = document.createElement("ul");
        const li = document.createElement("li");
        li.textContent = "point";
        ul.appendChild(li);
        el.appendChild(p);
        el.appendChild(ul);
        return Promise.resolve();
      });
    try {
      const { container } = renderItem({ title: "intro\n- point" });
      await new Promise((r) => setTimeout(r, 10));
      const el = container.querySelector(".kb-item-title")!;
      expect(el.querySelector("ul li")?.textContent).toBe("point");
      expect(el.textContent).toContain("intro");
      // Laid out as blocks, not as pre-wrapped text (styles.css).
      expect(el.classList.contains("kb-item-blocks")).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  test("retries rendering after a failed render", async () => {
    const spy = vi
      .spyOn(MarkdownRenderer, "render")
      .mockImplementationOnce(() => Promise.reject(new Error("render failed")));
    try {
      const { container, rerender } = renderItem({ title: "hello" });
      // Let the rejected render settle.
      await new Promise((r) => setTimeout(r, 10));
      // Any later update pass must retry rather than stay blank forever.
      await rerender({ settings: { ...defaultSettings } });
      await tick();
      await new Promise((r) => setTimeout(r, 10));
      const el = container.querySelector(".kb-item-title")!;
      expect(el.textContent).toBe("hello");
    } finally {
      spy.mockRestore();
    }
  });

  // ── Ctrl+Click link navigation ────────────────────────

  test("Ctrl+Click on card with wikilink opens link in new tab", async () => {
    const openLinkText = vi.fn();
    const { container } = render(Item, {
      props: {
        item: makeItem({ title: "Check [[My Note]]" }),
        settings: defaultSettings,
        app: { workspace: { openLinkText } },
        viewComponent: null,
        filePath: mockFilePath,
      },
    });

    // Wait for async renderMarkdown
    await new Promise((r) => setTimeout(r, 10));

    const link = container.querySelector("a.internal-link")!;
    expect(link).toBeTruthy();

    // Ctrl+Click on the link itself
    await fireEvent.click(link, { ctrlKey: true });

    expect(openLinkText).toHaveBeenCalledWith("My Note", mockFilePath, "tab");
  });

  test("plain click on link opens in same pane", async () => {
    const openLinkText = vi.fn();
    const { container } = render(Item, {
      props: {
        item: makeItem({ title: "Check [[My Note]]" }),
        settings: defaultSettings,
        app: { workspace: { openLinkText } },
        viewComponent: null,
        filePath: mockFilePath,
      },
    });

    await new Promise((r) => setTimeout(r, 10));

    const link = container.querySelector("a.internal-link")!;
    await fireEvent.click(link);

    expect(openLinkText).toHaveBeenCalledWith("My Note", mockFilePath, false);
  });

  test("Ctrl+Click on card without links enters edit mode", async () => {
    const { container } = renderItem({ title: "No links here" });
    await new Promise((r) => setTimeout(r, 10));

    await fireEvent.click(container.querySelector(".kb-item-title")!, { ctrlKey: true });
    expect(container.querySelector(".kb-item-edit")).toBeTruthy();
  });

  // Obsidian's renderer adds a copy button to each code block. A tap on it
  // copied the code and also opened the editor.
  test("a click on a button inside the rendered Markdown does not open the editor", async () => {
    const spy = vi
      .spyOn(MarkdownRenderer, "render")
      .mockImplementation((_app, _md, el: HTMLElement) => {
        const pre = el.createEl("pre");
        pre.createEl("code", { text: "const x = 1;" });
        pre.createEl("button", { cls: "copy-code-button" });
        return Promise.resolve();
      });
    try {
      const { container } = renderItem({ title: "```\nconst x = 1;\n```" });
      await new Promise((r) => setTimeout(r, 10));

      await fireEvent.click(container.querySelector(".kb-item-title .copy-code-button")!);
      expect(container.querySelector(".kb-item-edit")).toBeNull();

      // The code itself still opens it.
      await fireEvent.click(container.querySelector(".kb-item-title code")!);
      expect(container.querySelector(".kb-item-edit")).toBeTruthy();
    } finally {
      spy.mockRestore();
    }
  });

  test("does not dispatch edit when title unchanged", async () => {
    const handler = vi.fn();
    const { container } = renderItem({}, {}, { onEdit: handler });

    await fireEvent.click(container.querySelector(".kb-item-title")!);
    const textarea = container.querySelector(".kb-item-edit")!;
    await fireEvent.blur(textarea);

    expect(handler).not.toHaveBeenCalled();
  });

  test("does not dispatch edit when a title read with trailing spaces is unchanged", async () => {
    const handler = vi.fn();
    const { container } = renderItem({ title: "Test card  " }, {}, { onEdit: handler });

    await fireEvent.click(container.querySelector(".kb-item-title")!);
    const textarea = container.querySelector(".kb-item-edit")!;
    await fireEvent.blur(textarea);

    expect(handler).not.toHaveBeenCalled();
  });

  // ── Focus behavior on edit ────────────────────────────

  test("selects all text on desktop when entering edit mode", async () => {
    const { container } = renderItem({ title: "Hello world" });
    await fireEvent.click(container.querySelector(".kb-item-title")!);
    // Wait for setTimeout in startEdit
    await new Promise((r) => setTimeout(r, 10));

    const textarea = container.querySelector(".kb-item-edit")! as HTMLTextAreaElement;
    expect(textarea.selectionStart).toBe(0);
    expect(textarea.selectionEnd).toBe("Hello world".length);
  });

  // ── Checkbox toggle ───────────────────────────────────

  test("toggling checkbox dispatches edit with new checked state", async () => {
    const handler = vi.fn();
    const { container } = renderItem(
      { checked: false },
      { showCheckboxes: true },
      { onEdit: handler }
    );

    const checkbox = container.querySelector(".kb-item-checkbox")!;
    await fireEvent.change(checkbox);

    expect(handler).toHaveBeenCalled();
    expect(handler.mock.calls[0][0]).toMatchObject({
      itemId: "item-1",
      title: "Test card",
      checked: true,
    });
  });

  test("unchecking a checked item dispatches edit with checked=false", async () => {
    const handler = vi.fn();
    const { container } = renderItem(
      { checked: true },
      { showCheckboxes: true },
      { onEdit: handler }
    );

    await fireEvent.change(container.querySelector(".kb-item-checkbox")!);

    expect(handler.mock.calls[0][0].checked).toBe(false);
  });

  test("on mobile, scrolls the card into view whenever its list resizes while the keyboard opens", async () => {
    // The keyboard shrinks the view some time after the focus; the card has
    // to follow that resize, not fixed delays.
    const observers: { cb: () => void; target: Element | null; disconnected: boolean }[] = [];
    class FakeResizeObserver {
      rec: { cb: () => void; target: Element | null; disconnected: boolean };
      constructor(cb: () => void) {
        this.rec = { cb, target: null, disconnected: false };
        observers.push(this.rec);
      }
      observe(el: Element) { this.rec.target = el; }
      disconnect() { this.rec.disconnected = true; }
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const scroll = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    const list = document.createElement("div");
    list.className = "kb-lane-items";
    document.body.appendChild(list);
    Platform.isMobile = true;
    try {
      const { container } = render(Item, {
        target: list,
        props: {
          item: makeItem(), settings: defaultSettings, app: mockApp,
          viewComponent: null, filePath: mockFilePath,
        },
      });
      await fireEvent.click(container.querySelector(".kb-item-title")!);
      await new Promise((r) => setTimeout(r, 10));

      expect(observers).toHaveLength(1);
      expect(observers[0].target).toBe(list);
      observers[0].cb(); // the view shrinks for the keyboard
      expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
      expect(scroll.mock.contexts[0]).toBe(list.querySelector(".kb-item"));

      // Leaving the editor stops following.
      await fireEvent.blur(list.querySelector(".kb-item-edit")!);
      expect(observers[0].disconnected).toBe(true);
    } finally {
      Platform.isMobile = false;
      Element.prototype.scrollIntoView = original;
      vi.unstubAllGlobals();
      list.remove();
    }
  });

  test("places cursor at end on mobile when entering edit mode", async () => {
    Platform.isMobile = true;
    try {
      const { container } = renderItem({ title: "Hello world" });
      await fireEvent.click(container.querySelector(".kb-item-title")!);
      await new Promise((r) => setTimeout(r, 10));

      const textarea = container.querySelector(".kb-item-edit")! as HTMLTextAreaElement;
      expect(textarea.selectionStart).toBe("Hello world".length);
      expect(textarea.selectionEnd).toBe("Hello world".length);
    } finally {
      Platform.isMobile = false;
    }
  });
});
