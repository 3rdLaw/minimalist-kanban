import { describe, test, expect, vi } from "vitest";
import { render, fireEvent } from "@testing-library/svelte";
import Lane from "../src/Lane.svelte";
import { Menu, Platform } from "obsidian";
import SortableMock from "./mocks/sortablejs";

const defaultSettings = {
  showCheckboxes: false,
  enterNewline: false,
  prependCards: false,
  showArchive: false,
};

function makeLane(overrides = {}) {
  return {
    id: "lane-1",
    title: "To Do",
    items: [
      { id: "i1", title: "First", checked: false },
      { id: "i2", title: "Second", checked: false },
    ],
    ...overrides,
  };
}

describe("Lane", () => {
  test("renders lane title", () => {
    const { container } = render(Lane, {
      props: { lane: makeLane(), settings: defaultSettings, app: {}, viewComponent: null, filePath: "test.md", laneIndex: 0, laneCount: 1 },
    });
    expect(container.querySelector(".kb-lane-title")!.textContent).toBe(
      "To Do"
    );
  });

  test("renders item count", () => {
    const { container } = render(Lane, {
      props: { lane: makeLane(), settings: defaultSettings, app: {}, viewComponent: null, filePath: "test.md", laneIndex: 0, laneCount: 1 },
    });
    expect(container.querySelector(".kb-lane-count")!.textContent).toBe("2");
  });

  test("renders all items", () => {
    const { container } = render(Lane, {
      props: { lane: makeLane(), settings: defaultSettings, app: {}, viewComponent: null, filePath: "test.md", laneIndex: 0, laneCount: 1 },
    });
    const items = container.querySelectorAll(".kb-item");
    expect(items).toHaveLength(2);
  });

  test("dispatches itemadd on Enter in add-card input", async () => {
    const handler = vi.fn();
    const { container } = render(Lane, {
      props: { lane: makeLane(), settings: defaultSettings, app: {}, viewComponent: null, filePath: "test.md", laneIndex: 0, laneCount: 1, onItemAdd: handler },
    });

    const textarea = container.querySelector(
      ".kb-add-item-input"
    )! as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "New card" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });

    expect(handler).toHaveBeenCalled();
    expect(handler.mock.calls[0][0]).toEqual({
      laneId: "lane-1",
      title: "New card",
    });
  });

  test("clears input after adding item", async () => {
    const { container } = render(Lane, {
      props: { lane: makeLane(), settings: defaultSettings, app: {}, viewComponent: null, filePath: "test.md", laneIndex: 0, laneCount: 1, onItemAdd: vi.fn() },
    });

    const textarea = container.querySelector(
      ".kb-add-item-input"
    )! as HTMLTextAreaElement;
    await fireEvent.input(textarea, { target: { value: "New card" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });

    expect(textarea.value).toBe("");
  });

  test("does not add empty items", async () => {
    const handler = vi.fn();
    const { container } = render(Lane, {
      props: { lane: makeLane(), settings: defaultSettings, app: {}, viewComponent: null, filePath: "test.md", laneIndex: 0, laneCount: 1, onItemAdd: handler },
    });

    const textarea = container.querySelector(".kb-add-item-input")!;
    await fireEvent.input(textarea, { target: { value: "   " } });
    await fireEvent.keyDown(textarea, { key: "Enter" });

    expect(handler).not.toHaveBeenCalled();
  });

  test("ignores Enter during IME composition in add-card input", async () => {
    const handler = vi.fn();
    const { container } = render(Lane, {
      props: { lane: makeLane(), settings: defaultSettings, app: {}, viewComponent: null, filePath: "test.md", laneIndex: 0, laneCount: 1, onItemAdd: handler },
    });

    const textarea = container.querySelector(".kb-add-item-input")!;
    await fireEvent.input(textarea, { target: { value: "日本語" } });
    await fireEvent.keyDown(textarea, { key: "Enter", isComposing: true });

    expect(handler).not.toHaveBeenCalled();
  });

  test("Shift+Enter adds card when enterNewline is true", async () => {
    const handler = vi.fn();
    const { container } = render(Lane, {
      props: {
        lane: makeLane(),
        settings: { ...defaultSettings, enterNewline: true },
        app: {}, viewComponent: null, filePath: "test.md",
        laneIndex: 0,
        laneCount: 1,
        onItemAdd: handler,
      },
    });

    const textarea = container.querySelector(".kb-add-item-input")!;
    await fireEvent.input(textarea, { target: { value: "Card text" } });
    await fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });

    expect(handler).toHaveBeenCalled();
  });

  test("plain Enter does NOT add card when enterNewline is true", async () => {
    const handler = vi.fn();
    const { container } = render(Lane, {
      props: {
        lane: makeLane(),
        settings: { ...defaultSettings, enterNewline: true },
        app: {}, viewComponent: null, filePath: "test.md",
        laneIndex: 0,
        laneCount: 1,
        onItemAdd: handler,
      },
    });

    const textarea = container.querySelector(".kb-add-item-input")!;
    await fireEvent.input(textarea, { target: { value: "Card text" } });
    await fireEvent.keyDown(textarea, { key: "Enter" });

    expect(handler).not.toHaveBeenCalled();
  });

  // ── Lane menu ──────────────────────────────────────────

  test("shows lane menu on triple-dot click", async () => {
    const { container } = render(Lane, {
      props: { lane: makeLane(), settings: defaultSettings, app: {}, viewComponent: null, filePath: "test.md", laneIndex: 0, laneCount: 1 },
    });

    await fireEvent.click(
      container.querySelector(".kb-lane-header .kb-menu-btn")!
    );

    expect(Menu.instances).toHaveLength(1);
    const menu = Menu.instances[0];
    expect(menu.findItem("Edit list name")).toBeTruthy();
    expect(menu.findItem("Delete list")).toBeTruthy();
    expect(menu.showAtMouseEvent).toHaveBeenCalled();
  });

  test("Edit list name menu item triggers title editing", async () => {
    const { container } = render(Lane, {
      props: { lane: makeLane(), settings: defaultSettings, app: {}, viewComponent: null, filePath: "test.md", laneIndex: 0, laneCount: 1 },
    });

    await fireEvent.click(
      container.querySelector(".kb-lane-header .kb-menu-btn")!
    );
    const menu = Menu.instances[0];
    menu.findItem("Edit list name")!._onClick!();

    // Wait for the timeout in startEditTitle
    await new Promise((r) => setTimeout(r, 10));
    const input = container.querySelector(".kb-lane-title-input");
    expect(input).toBeTruthy();
    // Enter commits the name, so the soft keyboard should say so rather
    // than offer to move to a next field.
    expect(input!.getAttribute("enterkeyhint")).toBe("done");
  });

  test("Delete list menu item dispatches lanedelete", async () => {
    const handler = vi.fn();
    const { container } = render(Lane, {
      props: { lane: makeLane(), settings: defaultSettings, app: {}, viewComponent: null, filePath: "test.md", laneIndex: 0, laneCount: 1, onLaneDelete: handler },
    });

    await fireEvent.click(
      container.querySelector(".kb-lane-header .kb-menu-btn")!
    );
    Menu.instances[0].findItem("Delete list")!._onClick!();

    expect(handler).toHaveBeenCalled();
  });

  test("lane menu shows move options when multiple lanes exist", async () => {
    const { container } = render(Lane, {
      props: { lane: makeLane(), settings: defaultSettings, app: {}, viewComponent: null, filePath: "test.md", laneIndex: 1, laneCount: 3 },
    });

    await fireEvent.click(
      container.querySelector(".kb-lane-header .kb-menu-btn")!
    );
    const menu = Menu.instances[0];
    expect(menu.findItem("Move list left")).toBeTruthy();
    expect(menu.findItem("Move list right")).toBeTruthy();
  });

  test("first lane has no Move left option", async () => {
    const { container } = render(Lane, {
      props: { lane: makeLane(), settings: defaultSettings, app: {}, viewComponent: null, filePath: "test.md", laneIndex: 0, laneCount: 2 },
    });

    await fireEvent.click(
      container.querySelector(".kb-lane-header .kb-menu-btn")!
    );
    const menu = Menu.instances[0];
    expect(menu.findItem("Move list left")).toBeFalsy();
    expect(menu.findItem("Move list right")).toBeTruthy();
  });

  test("last lane has no Move right option", async () => {
    const { container } = render(Lane, {
      props: { lane: makeLane(), settings: defaultSettings, app: {}, viewComponent: null, filePath: "test.md", laneIndex: 1, laneCount: 2 },
    });

    await fireEvent.click(
      container.querySelector(".kb-lane-header .kb-menu-btn")!
    );
    const menu = Menu.instances[0];
    expect(menu.findItem("Move list left")).toBeTruthy();
    expect(menu.findItem("Move list right")).toBeFalsy();
  });

  test("Move list left dispatches lanemove with direction -1", async () => {
    const handler = vi.fn();
    const { container } = render(Lane, {
      props: { lane: makeLane(), settings: defaultSettings, app: {}, viewComponent: null, filePath: "test.md", laneIndex: 1, laneCount: 3, onLaneMove: handler },
    });

    await fireEvent.click(
      container.querySelector(".kb-lane-header .kb-menu-btn")!
    );
    Menu.instances[0].findItem("Move list left")!._onClick!();

    expect(handler).toHaveBeenCalled();
    expect(handler.mock.calls[0][0]).toEqual({
      laneId: "lane-1",
      direction: -1,
    });
  });

  test("Move list right dispatches lanemove with direction +1", async () => {
    const handler = vi.fn();
    const { container } = render(Lane, {
      props: { lane: makeLane(), settings: defaultSettings, app: {}, viewComponent: null, filePath: "test.md", laneIndex: 0, laneCount: 3, onLaneMove: handler },
    });

    await fireEvent.click(
      container.querySelector(".kb-lane-header .kb-menu-btn")!
    );
    Menu.instances[0].findItem("Move list right")!._onClick!();

    expect(handler.mock.calls[0][0]).toEqual({
      laneId: "lane-1",
      direction: 1,
    });
  });

  test("single lane has no move options", async () => {
    const { container } = render(Lane, {
      props: { lane: makeLane(), settings: defaultSettings, app: {}, viewComponent: null, filePath: "test.md", laneIndex: 0, laneCount: 1 },
    });

    await fireEvent.click(
      container.querySelector(".kb-lane-header .kb-menu-btn")!
    );
    const menu = Menu.instances[0];
    expect(menu.findItem("Move list left")).toBeFalsy();
    expect(menu.findItem("Move list right")).toBeFalsy();
  });

  // ── SortableJS integration ─────────────────────────────

  test("creates SortableJS instance on mount", () => {
    const initialCount = SortableMock.instances.length;

    render(Lane, {
      props: { lane: makeLane(), settings: defaultSettings, app: {}, viewComponent: null, filePath: "test.md", laneIndex: 0, laneCount: 1 },
    });

    expect(SortableMock.instances.length).toBeGreaterThan(initialCount);
    const instance = SortableMock.instances[SortableMock.instances.length - 1];
    expect(instance.options.group).toBe("kb-items");
    expect(instance.options.filter).toBe(".kb-menu-btn");
  });

  test("dispatches itemmove on SortableJS onEnd (same lane)", async () => {
    const handler = vi.fn();
    const { container } = render(Lane, {
      props: { lane: makeLane(), settings: defaultSettings, app: {}, viewComponent: null, filePath: "test.md", laneIndex: 0, laneCount: 1, onItemMove: handler },
    });

    const itemsEl = container.querySelector(".kb-lane-items")! as HTMLElement;
    const instance = SortableMock.instances[SortableMock.instances.length - 1];

    // Simulate SortableJS onEnd: moved item at index 0 to index 1
    const children = Array.from(itemsEl.children) as HTMLElement[];
    const draggedItem = children[0];
    itemsEl.removeChild(draggedItem);
    itemsEl.appendChild(draggedItem);

    instance.options.onEnd({
      from: itemsEl,
      to: itemsEl,
      oldIndex: 0,
      newIndex: 1,
      item: draggedItem,
    });

    expect(handler).toHaveBeenCalled();
    expect(handler.mock.calls[0][0]).toEqual({
      fromLaneId: "lane-1",
      toLaneId: "lane-1",
      oldIndex: 0,
      newIndex: 1,
    });
  });

  // A tap anywhere on a card opens its editor (Android pass, round 2,
  // finding 4); the click a drag can end in must not. SortableJS's own
  // guard against it is off on Chrome for Android.
  describe("a click that ends a card drag", () => {
    function renderForDrag() {
      const { container } = render(Lane, {
        props: { lane: makeLane(), settings: defaultSettings, app: {}, viewComponent: null, filePath: "test.md", laneIndex: 0, laneCount: 1 },
      });
      const itemsEl = container.querySelector(".kb-lane-items")! as HTMLElement;
      const instance = SortableMock.instances[SortableMock.instances.length - 1];
      const card = itemsEl.querySelector<HTMLElement>(".kb-item")!;
      const drag = () => {
        instance.options.onStart({ item: card, from: itemsEl, oldIndex: 0 });
        instance.options.onEnd({ from: itemsEl, to: itemsEl, oldIndex: 0, newIndex: 0, item: card });
      };
      return { container, card, drag };
    }

    test("does not open the card's editor", async () => {
      const { container, card, drag } = renderForDrag();
      await fireEvent.pointerDown(card);
      drag();
      await fireEvent.click(card);
      expect(container.querySelector(".kb-item-edit")).toBeNull();
    });

    test("nor does one on its text", async () => {
      const { container, card, drag } = renderForDrag();
      await fireEvent.pointerDown(card);
      drag();
      await fireEvent.click(card.querySelector(".kb-item-title")!);
      expect(container.querySelector(".kb-item-edit")).toBeNull();
    });

    test("the next tap on the card opens it", async () => {
      const { container, card, drag } = renderForDrag();
      await fireEvent.pointerDown(card);
      drag();
      await fireEvent.click(card);
      await fireEvent.pointerDown(card);
      await fireEvent.click(card);
      expect(container.querySelector(".kb-item-edit")).toBeTruthy();
    });

    // Native drag and drop (desktop) ends with no click at all, so the mark
    // must not outlive the drag and swallow a later "Edit card", which
    // clicks the card without a press.
    test("a click long after the drag, with no press, opens it", async () => {
      vi.useFakeTimers();
      try {
        const { container, card, drag } = renderForDrag();
        drag();
        vi.advanceTimersByTime(1000);
        await fireEvent.click(card.querySelector(".kb-item-title")!);
        expect(container.querySelector(".kb-item-edit")).toBeTruthy();
      } finally {
        vi.useRealTimers();
      }
    });

    test("a drag of another card leaves this one alone", async () => {
      const { container, drag } = renderForDrag();
      drag();
      const second = container.querySelectorAll<HTMLElement>(".kb-item")[1];
      await fireEvent.click(second);
      expect(second.querySelector(".kb-item-edit")).toBeTruthy();
    });
  });

  test("on mobile, keeps the focused add-card box in view while the list or the box resizes", async () => {
    // In landscape the view does not shrink as far as the keyboard reaches;
    // only scrolling the box into view brings it above the keyboard.
    const observers: { cb: () => void; targets: Element[]; disconnected: boolean }[] = [];
    class FakeResizeObserver {
      rec: { cb: () => void; targets: Element[]; disconnected: boolean };
      constructor(cb: () => void) {
        this.rec = { cb, targets: [], disconnected: false };
        observers.push(this.rec);
      }
      observe(el: Element) { this.rec.targets.push(el); }
      disconnect() { this.rec.disconnected = true; }
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const scroll = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    Platform.isMobile = true;
    try {
      const { container } = render(Lane, {
        props: { lane: makeLane(), settings: defaultSettings, app: {}, viewComponent: null, filePath: "test.md", laneIndex: 0, laneCount: 1 },
      });
      const box = container.querySelector<HTMLTextAreaElement>(".kb-add-item-input")!;
      await fireEvent.focus(box);

      expect(observers).toHaveLength(1);
      expect(observers[0].targets).toEqual([container.querySelector(".kb-lane-items"), box]);
      observers[0].cb(); // the view shrinks for the keyboard
      expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
      expect(scroll.mock.contexts[0]).toBe(box);

      await fireEvent.blur(box);
      expect(observers[0].disconnected).toBe(true);
    } finally {
      Platform.isMobile = false;
      Element.prototype.scrollIntoView = original;
      vi.unstubAllGlobals();
    }
  });

  test("caps the add-card box at a share of the board's height", async () => {
    const { container } = render(Lane, {
      props: { lane: makeLane(), settings: defaultSettings, app: {}, viewComponent: null, filePath: "test.md", laneIndex: 0, laneCount: 1 },
    });
    // jsdom has no layout: give the board a height to measure.
    const board = document.createElement("div");
    board.className = "kb-board";
    Object.defineProperty(board, "clientHeight", { value: 500 });
    container.parentNode!.insertBefore(board, container);
    board.appendChild(container);
    const box = container.querySelector<HTMLTextAreaElement>(".kb-add-item-input")!;
    await fireEvent.focus(box);
    expect(box.style.getPropertyValue("--kb-add-max-height")).toBe("200px");
    board.remove();
  });
});
