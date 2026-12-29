import { describe, test, expect, vi, beforeEach } from "vitest";
import { render, fireEvent } from "@testing-library/svelte";
import { tick } from "svelte";
import Board from "../src/Board.svelte";
import { Menu, MenuItem, Notice, Platform } from "obsidian";
import SortableMock from "./mocks/sortablejs";
import type { Board as BoardType } from "../src/types";

const defaultSettings = {
  showCheckboxes: false,
  enterNewline: false,
  prependCards: false,
  showArchive: false,
};

function makeApp() {
  return {
    vault: {
      create: vi.fn().mockResolvedValue({ path: "New Note.md" }),
      getAbstractFileByPath: vi.fn().mockReturnValue(null),
      getAllLoadedFiles: vi.fn().mockReturnValue([]),
    },
    workspace: {
      getLeaf: vi.fn().mockReturnValue({
        openFile: vi.fn().mockResolvedValue(undefined),
      }),
    },
    fileManager: {
      generateMarkdownLink: vi.fn().mockReturnValue("[[New Note]]"),
    },
  };
}

function makeBoard(overrides?: Partial<BoardType>): BoardType {
  return {
    lanes: [
      {
        id: "lane-1",
        title: "To Do",
        items: [
          { id: "i1", title: "Task A", checked: false },
          { id: "i2", title: "Task B", checked: false },
        ],
      },
      {
        id: "lane-2",
        title: "Done",
        items: [
          { id: "i3", title: "Task C", checked: false },
        ],
      },
    ],
    archive: [],
    ...overrides,
  };
}

function renderBoard(boardOverrides?: Partial<BoardType>, settingsOverrides = {}) {
  const onChange = vi.fn();
  const result = render(Board, {
    props: {
      board: makeBoard(boardOverrides),
      settings: { ...defaultSettings, ...settingsOverrides },
      app: makeApp(),
      viewComponent: null,
      filePath: "boards/test.md",
      onChange,
    },
  });
  return { ...result, onChange };
}

// ── Rendering ────────────────────────────────────────────

describe("Board rendering", () => {
  test("renders all lanes", () => {
    const { container } = renderBoard();
    expect(container.querySelectorAll(".kb-lane")).toHaveLength(2);
  });

  test("renders lane titles", () => {
    const { container } = renderBoard();
    const titles = container.querySelectorAll(".kb-lane-title");
    expect(titles[0].textContent).toBe("To Do");
    expect(titles[1].textContent).toBe("Done");
  });

  test("renders add-lane button", () => {
    const { container } = renderBoard();
    expect(container.querySelector(".kb-add-lane-btn")).toBeTruthy();
  });

  test("renders items in each lane", () => {
    const { container } = renderBoard();
    const lanes = container.querySelectorAll(".kb-lane");
    expect(lanes[0].querySelectorAll(".kb-item")).toHaveLength(2);
    expect(lanes[1].querySelectorAll(".kb-item")).toHaveLength(1);
  });
});

// ── Task statuses ────────────────────────────────────────

describe("Board task statuses", () => {
  test("a card with a custom status shows unchecked, and checking it writes x", async () => {
    const { container, onChange } = renderBoard(
      {
        lanes: [
          { id: "lane-1", title: "To Do", items: [{ id: "i1", title: "Dropped", checked: false, status: "-" }] },
        ],
      },
      { showCheckboxes: true }
    );
    const checkbox = container.querySelector<HTMLInputElement>(".kb-item-checkbox")!;
    expect(checkbox.checked).toBe(false);
    await fireEvent.change(checkbox);
    const saved = onChange.mock.calls[0][0] as BoardType;
    expect(saved.lanes[0].items[0]).toEqual({ id: "i1", title: "Dropped", checked: true });
  });
});

// ── Lane management ──────────────────────────────────────

describe("Board lane management", () => {
  test("adds a lane on button click", async () => {
    const { container, onChange } = renderBoard();
    await fireEvent.click(container.querySelector(".kb-add-lane-btn")!);

    expect(onChange).toHaveBeenCalled();
    const updatedBoard = onChange.mock.calls[0][0] as BoardType;
    expect(updatedBoard.lanes).toHaveLength(3);
    expect(updatedBoard.lanes[2].title).toBe("New List");
  });

  test("deletes a lane via menu", async () => {
    const { container, onChange } = renderBoard();

    // Click the first lane's menu
    const menuBtns = container.querySelectorAll(".kb-lane-header .kb-menu-btn");
    await fireEvent.click(menuBtns[0]);

    const menu = Menu.instances[Menu.instances.length - 1];
    menu.findItem("Delete list")!._onClick!();

    expect(onChange).toHaveBeenCalled();
    const updatedBoard = onChange.mock.calls[0][0] as BoardType;
    expect(updatedBoard.lanes).toHaveLength(1);
    expect(updatedBoard.lanes[0].title).toBe("Done");
  });
});

// ── Item add with settings ───────────────────────────────

describe("Board item addition", () => {
  test("appends new item by default", async () => {
    const { container, onChange } = renderBoard();
    const textareas = container.querySelectorAll(".kb-add-item-input");
    const firstLaneInput = textareas[0] as HTMLTextAreaElement;

    await fireEvent.input(firstLaneInput, { target: { value: "New task" } });
    await fireEvent.keyDown(firstLaneInput, { key: "Enter" });

    expect(onChange).toHaveBeenCalled();
    const updatedBoard = onChange.mock.calls[0][0] as BoardType;
    const items = updatedBoard.lanes[0].items;
    expect(items[items.length - 1].title).toBe("New task");
  });

  test("prepends new item when prependCards is true", async () => {
    const { container, onChange } = renderBoard(undefined, {
      prependCards: true,
    });
    const textareas = container.querySelectorAll(".kb-add-item-input");
    const firstLaneInput = textareas[0] as HTMLTextAreaElement;

    await fireEvent.input(firstLaneInput, { target: { value: "Prepended" } });
    await fireEvent.keyDown(firstLaneInput, { key: "Enter" });

    expect(onChange).toHaveBeenCalled();
    const updatedBoard = onChange.mock.calls[0][0] as BoardType;
    expect(updatedBoard.lanes[0].items[0].title).toBe("Prepended");
  });
});

// ── Card context menu actions ────────────────────────────

describe("Board card menu", () => {
  async function openCardMenu(container: HTMLElement, itemIndex = 0) {
    const menuBtns = container.querySelectorAll(".kb-item .kb-menu-btn");
    const before = Menu.instances.length;
    await fireEvent.click(menuBtns[itemIndex]);
    return Menu.instances[before]; // main menu (submenu is created after)
  }

  test("shows card menu with all options", async () => {
    const { container } = renderBoard();
    const menu = await openCardMenu(container);

    expect(menu.findItem("Edit card")).toBeTruthy();
    expect(menu.findItem("New note from card")).toBeTruthy();
    expect(menu.findItem("Duplicate card")).toBeTruthy();
    expect(menu.findItem("Move to top")).toBeTruthy();
    expect(menu.findItem("Move to bottom")).toBeTruthy();
    expect(menu.findItem("Move to list")).toBeTruthy();
    expect(menu.findItem("Archive card")).toBeTruthy();
    expect(menu.findItem("Delete card")).toBeTruthy();
  });

  test("duplicate card clones item after original", async () => {
    const { container, onChange } = renderBoard();
    const menu = await openCardMenu(container, 0);
    menu.findItem("Duplicate card")!._onClick!();

    const updatedBoard = onChange.mock.calls[0][0] as BoardType;
    expect(updatedBoard.lanes[0].items).toHaveLength(3);
    expect(updatedBoard.lanes[0].items[0].title).toBe("Task A");
    expect(updatedBoard.lanes[0].items[1].title).toBe("Task A"); // clone
    expect(updatedBoard.lanes[0].items[1].id).not.toBe("i1"); // new id
  });

  test("move to top moves item to first position", async () => {
    const { container, onChange } = renderBoard();
    // Click menu on second item (index 1 = "Task B")
    const menu = await openCardMenu(container, 1);
    menu.findItem("Move to top")!._onClick!();

    const updatedBoard = onChange.mock.calls[0][0] as BoardType;
    expect(updatedBoard.lanes[0].items[0].title).toBe("Task B");
    expect(updatedBoard.lanes[0].items[1].title).toBe("Task A");
  });

  test("move to bottom moves item to last position", async () => {
    const { container, onChange } = renderBoard();
    // Click menu on first item (index 0 = "Task A")
    const menu = await openCardMenu(container, 0);
    menu.findItem("Move to bottom")!._onClick!();

    const updatedBoard = onChange.mock.calls[0][0] as BoardType;
    expect(updatedBoard.lanes[0].items[0].title).toBe("Task B");
    expect(updatedBoard.lanes[0].items[1].title).toBe("Task A");
  });

  test("archive card moves item to archive", async () => {
    const { container, onChange } = renderBoard();
    const menu = await openCardMenu(container, 0);
    menu.findItem("Archive card")!._onClick!();

    const updatedBoard = onChange.mock.calls[0][0] as BoardType;
    expect(updatedBoard.lanes[0].items).toHaveLength(1);
    expect(updatedBoard.archive).toHaveLength(1);
    expect(updatedBoard.archive[0].title).toBe("Task A");
  });

  test("delete card removes item", async () => {
    const { container, onChange } = renderBoard();
    const menu = await openCardMenu(container, 0);
    menu.findItem("Delete card")!._onClick!();

    const updatedBoard = onChange.mock.calls[0][0] as BoardType;
    expect(updatedBoard.lanes[0].items).toHaveLength(1);
    expect(updatedBoard.lanes[0].items[0].title).toBe("Task B");
  });

  test("move to list submenu lists all lanes", async () => {
    const { container } = renderBoard();
    const menu = await openCardMenu(container, 0);
    const moveItem = menu.findItem("Move to list")!;
    expect(moveItem._submenu).toBeTruthy();

    const subItems = moveItem._submenu!.items.filter(
      (i): i is MenuItem =>
        "_title" in i
    );
    expect(subItems.map((i) => i._title)).toEqual(["To Do", "Done"]);
    // Current lane is checked
    expect(subItems[0]._checked).toBe(true);
    expect(subItems[1]._checked).toBe(false);
  });

  test("move to list transfers item between lanes", async () => {
    const { container, onChange } = renderBoard();
    const menu = await openCardMenu(container, 0);
    const moveItem = menu.findItem("Move to list")!;
    const subItems = moveItem._submenu!.items.filter(
      (i): i is MenuItem =>
        "_title" in i
    );
    // Click "Done" lane
    subItems[1]._onClick!();

    const updatedBoard = onChange.mock.calls[0][0] as BoardType;
    expect(updatedBoard.lanes[0].items).toHaveLength(1); // removed from To Do
    expect(updatedBoard.lanes[1].items).toHaveLength(2); // added to Done
    expect(updatedBoard.lanes[1].items[1].title).toBe("Task A");
  });

  test("new note from card creates file and updates title", async () => {
    const app = makeApp();
    const onChange = vi.fn();
    const { container } = render(Board, {
      props: {
        board: makeBoard(),
        settings: defaultSettings,
        app,
        viewComponent: null,
        filePath: "boards/test.md",
        onChange,
      },
    });

    const menu = await (async () => {
      const menuBtns = container.querySelectorAll(".kb-item .kb-menu-btn");
      const before = Menu.instances.length;
      await fireEvent.click(menuBtns[0]);
      return Menu.instances[before]; // main menu, not submenu
    })();

    await menu.findItem("New note from card")!._onClick!();
    // Wait for async operations
    await new Promise((r) => setTimeout(r, 10));

    expect(app.vault.create).toHaveBeenCalled();
    const createPath = app.vault.create.mock.calls[0][0] as string;
    expect(createPath).toMatch(/^boards\/Task A\.md$/);
    expect(app.workspace.getLeaf).toHaveBeenCalledWith("split");
  });
});

// ── New note from card: filename sanitization ──────────

describe("newNoteFromCard filename sanitization", () => {
  async function triggerNewNote(cardTitle: string, filePath = "Kanban.md", app = makeApp()) {
    const onChange = vi.fn();
    const { container } = render(Board, {
      props: {
        board: {
          lanes: [
            {
              id: "lane-1",
              title: "L",
              items: [{ id: "i1", title: cardTitle, checked: false }],
            },
          ],
          archive: [],
        },
        settings: defaultSettings,
        app,
        viewComponent: null,
        filePath,
        onChange,
      },
    });

    const menuBtns = container.querySelectorAll(".kb-item .kb-menu-btn");
    const before = Menu.instances.length;
    await fireEvent.click(menuBtns[0]);
    const menu = Menu.instances[before];
    await menu.findItem("New note from card")!._onClick!();
    await new Promise((r) => setTimeout(r, 10));
    return Object.assign(app, { onChange });
  }

  test("uses only the first line of a multi-line title", async () => {
    const app = await triggerNewNote("First line\nSecond line");
    expect(app.vault.create.mock.calls[0][0]).toBe("First line.md");
  });

  test("moves the full card text into the note", async () => {
    const app = await triggerNewNote("Meeting #work\nImportant [[details]]");
    expect(app.vault.create).toHaveBeenCalledWith(
      "Meeting work.md",
      "Meeting #work\nImportant [[details]]"
    );
    const board = app.onChange.mock.calls[0][0] as BoardType;
    expect(board.lanes[0].items[0].title).toBe("[[New Note]]");
  });

  test("starts the note empty when the card is just its name", async () => {
    const app = await triggerNewNote("  Plain card ");
    expect(app.vault.create).toHaveBeenCalledWith("Plain card.md", "");
  });

  test("removes characters that break Obsidian links", async () => {
    const app = await triggerNewNote("[draft] C# plan ^v2");
    expect(app.vault.create.mock.calls[0][0]).toBe("draft C plan v2.md");
  });

  test("reports a failed create and leaves the card alone", async () => {
    const app = makeApp();
    app.vault.create = vi.fn().mockRejectedValue(new Error("File name is too long"));
    const before = Notice.instances.length;
    const { onChange } = await triggerNewNote("Doomed card", "Kanban.md", app);

    expect(app.workspace.getLeaf).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(Notice.instances.length).toBe(before + 1);
    expect(Notice.instances[before].noticeEl.textContent).toBe(
      "Couldn't create Doomed card.md: File name is too long"
    );
  });

  test("extracts text from wikilinks", async () => {
    const app = await triggerNewNote("See [[My Note]]");
    expect(app.vault.create.mock.calls[0][0]).toBe("See My Note.md");
  });

  test("uses display text from piped wikilinks", async () => {
    const app = await triggerNewNote("Ref [[target|Display Name]]");
    // Sanitization strips everything between [[ and | (keeping only the target)
    expect(app.vault.create.mock.calls[0][0]).toBe("Ref target.md");
  });

  test("extracts text from embeds", async () => {
    const app = await triggerNewNote("![[Embedded]]");
    expect(app.vault.create.mock.calls[0][0]).toBe("Embedded.md");
  });

  test("extracts text from markdown links", async () => {
    const app = await triggerNewNote("Check [this link](https://example.com)");
    expect(app.vault.create.mock.calls[0][0]).toBe("Check this link.md");
  });

  test("strips # from hashtags", async () => {
    const app = await triggerNewNote("Task with #urgent tag");
    expect(app.vault.create.mock.calls[0][0]).toBe("Task with urgent tag.md");
  });

  test("removes filesystem-illegal characters", async () => {
    const app = await triggerNewNote('Bad: chars / and \\ and * "quoted" <x>|');
    const path = app.vault.create.mock.calls[0][0] as string;
    expect(path).not.toMatch(/[\\/:*?"<>|]/);
    expect(path).toContain("Bad chars");
  });

  test("collapses whitespace", async () => {
    const app = await triggerNewNote("Too    many     spaces");
    expect(app.vault.create.mock.calls[0][0]).toBe("Too many spaces.md");
  });

  test("falls back to 'Untitled' for empty sanitized titles", async () => {
    const app = await triggerNewNote("///***");
    expect(app.vault.create.mock.calls[0][0]).toBe("Untitled.md");
  });

  test("a note whose name differs only in case counts as taken", async () => {
    const app = makeApp();
    // Case-sensitive lookups miss it, as on a case-insensitive file system
    // where creating "one.md" next to "One.md" then fails.
    app.vault.getAllLoadedFiles.mockReturnValue([{ path: "deep/One.md" }, { path: "deep/ONE 1.md" }]);
    await triggerNewNote("one", "deep/Kanban.md", app);
    expect(app.vault.create.mock.calls[0][0]).toBe("deep/one 2.md");
  });

  test("places note in same folder as kanban file", async () => {
    const app = await triggerNewNote("My Card", "deep/folder/Kanban.md");
    expect(app.vault.create.mock.calls[0][0]).toBe("deep/folder/My Card.md");
  });

  test("appends counter when filename already exists", async () => {
    const app = makeApp();
    // First lookup returns a truthy value (collision), second returns null
    let callCount = 0;
    app.vault.getAbstractFileByPath = vi.fn(() => {
      callCount++;
      return callCount === 1 ? ({ path: "Existing.md" } as any) : null;
    });

    const { container } = render(Board, {
      props: {
        board: {
          lanes: [
            {
              id: "lane-1",
              title: "L",
              items: [{ id: "i1", title: "Existing", checked: false }],
            },
          ],
          archive: [],
        },
        settings: defaultSettings,
        app,
        viewComponent: null,
        filePath: "Kanban.md",
        onChange: vi.fn(),
      },
    });

    const menuBtns = container.querySelectorAll(".kb-item .kb-menu-btn");
    await fireEvent.click(menuBtns[0]);
    const menu = Menu.instances[Menu.instances.length - 1];
    await menu.findItem("New note from card")!._onClick!();
    await new Promise((r) => setTimeout(r, 10));

    expect(app.vault.create).toHaveBeenCalledWith("Existing 1.md", "");
  });
});

// ── Mobile behavior ──────────────────────────────────────

describe("Board mobile behavior", () => {
  test("flattens Move to list on mobile (Platform.isPhone)", async () => {
    Platform.isPhone = true;
    const { container } = renderBoard();

    const menuBtns = container.querySelectorAll(".kb-item .kb-menu-btn");
    await fireEvent.click(menuBtns[0]);
    const menu = Menu.instances[Menu.instances.length - 1];

    // On phone, "Move to list" should NOT create a submenu
    const moveItem = menu.findItem("Move to list")!;
    expect(moveItem._submenu).toBeNull();

    // Lane titles should be added directly to the main menu
    const mainItems = menu.items.filter(
      (i): i is MenuItem =>
        "_title" in i
    );
    const laneItems = mainItems.filter(
      (i) => i._title === "To Do" || i._title === "Done"
    );
    expect(laneItems).toHaveLength(2);

    // ...under a heading, after everything else: on a board with many lists
    // they would push Archive and Delete off the screen.
    expect(moveItem._isLabel).toBe(true);
    expect(moveItem._disabled).toBe(true);
    expect(moveItem._onClick).toBeNull();
    expect(mainItems.map((i) => i._title).slice(-5)).toEqual([
      "Archive card", "Delete card", "Move to list", "To Do", "Done",
    ]);

    Platform.isPhone = false; // reset
  });

  test("puts Delete before the lists in an archived card's menu on a phone", async () => {
    Platform.isPhone = true;
    const { container } = renderBoard(
      { archive: [{ id: "a1", title: "Archived A", checked: false }] },
      { showArchive: true }
    );
    await fireEvent.click(container.querySelector(".kb-archive-lane .kb-menu-btn")!);
    const menu = Menu.instances[Menu.instances.length - 1];
    const items = menu.items.filter((i): i is MenuItem => "_title" in i);
    expect(items.map((i) => i._title)).toEqual([
      "Restore card", "Delete card", "Restore to list", "To Do", "Done",
    ]);
    expect(menu.findItem("Restore to list")!._isLabel).toBe(true);

    Platform.isPhone = false; // reset
  });

  test("keeps the submenu, in its place and not a heading, on desktop", async () => {
    const { container } = renderBoard();
    await fireEvent.click(container.querySelector(".kb-item .kb-menu-btn")!);
    const menu = [...Menu.instances].reverse().find((m) => m.findItem("Edit card"))!; // the submenu is one too
    const titles = menu.items.filter((i): i is MenuItem => "_title" in i).map((i) => i._title);
    expect(titles.slice(-3)).toEqual(["Move to list", "Archive card", "Delete card"]);
    expect(menu.findItem("Move to list")!._isLabel).toBe(false);
    expect(menu.findItem("Move to list")!._disabled).toBe(false);
  });
});

// ── Undocumented API fallback ────────────────────────────

/**
 * `MenuItem.setSubmenu()` is not in Obsidian's published typings. It works
 * today, but if a future release drops it the menus must degrade to the flat
 * list rather than throw.
 */
describe("submenu feature detection", () => {
  type MockMenuItem = MenuItem;

  function titlesOf(menu: Menu) {
    return menu.items
      .filter((i): i is MockMenuItem => "_title" in i)
      .map((i) => i._title);
  }

  test("falls back to a flat menu when setSubmenu is unavailable", async () => {
    const original = MenuItem.prototype.setSubmenu;
    // Simulate an Obsidian build without the undocumented method.
    delete (MenuItem.prototype as Partial<MockMenuItem>).setSubmenu;
    try {
      const { container, onChange } = renderBoard();
      const menuBtns = container.querySelectorAll(".kb-item .kb-menu-btn");
      await fireEvent.click(menuBtns[0]);
      const menu = Menu.instances[Menu.instances.length - 1];

      expect(menu.findItem("Move to list")!._submenu).toBeNull();
      expect(titlesOf(menu)).toEqual(expect.arrayContaining(["To Do", "Done"]));

      // ...and the flattened entries still move the card.
      menu.findItem("Done")!._onClick!();
      const updated = onChange.mock.calls[0][0] as BoardType;
      expect(updated.lanes[0].items.map((i) => i.title)).toEqual(["Task B"]);
      expect(updated.lanes[1].items.map((i) => i.title)).toEqual(["Task C", "Task A"]);
    } finally {
      MenuItem.prototype.setSubmenu = original;
    }
  });

  test("falls back for the archive Restore to list menu too", async () => {
    const original = MenuItem.prototype.setSubmenu;
    delete (MenuItem.prototype as Partial<MockMenuItem>).setSubmenu;
    try {
      const { container } = renderBoard(
        { archive: [{ id: "a1", title: "Archived A", checked: false }] },
        { showArchive: true }
      );
      await fireEvent.click(container.querySelector(".kb-archive-lane .kb-menu-btn")!);
      const menu = Menu.instances[Menu.instances.length - 1];

      expect(menu.findItem("Restore to list")!._submenu).toBeNull();
      expect(titlesOf(menu)).toEqual(expect.arrayContaining(["To Do", "Done"]));
    } finally {
      MenuItem.prototype.setSubmenu = original;
    }
  });
});

// ── Drag and drop ────────────────────────────────────────

describe("Board drag and drop", () => {
  test("reorders items within a lane via SortableJS", async () => {
    const { container, onChange } = renderBoard();

    const laneItemsEl = container.querySelectorAll(".kb-lane-items")[0];
    const sortable = SortableMock.instances.find(
      (s) => s.el === laneItemsEl
    )!;
    expect(sortable).toBeTruthy();

    // Simulate SortableJS having reordered: moved item at 0 to 1
    const children = Array.from(laneItemsEl.children) as HTMLElement[];
    const draggedItem = children[0];
    laneItemsEl.removeChild(draggedItem);
    laneItemsEl.appendChild(draggedItem);

    sortable.options.onEnd({
      from: laneItemsEl,
      to: laneItemsEl,
      oldIndex: 0,
      newIndex: 1,
      item: draggedItem,
    });

    expect(onChange).toHaveBeenCalled();
    const updatedBoard = onChange.mock.calls[0][0] as BoardType;
    expect(updatedBoard.lanes[0].items.map((i) => i.title)).toEqual([
      "Task B",
      "Task A",
    ]);
  });

  test("moves item between lanes via SortableJS", async () => {
    const { container, onChange } = renderBoard();

    const laneItemsEls = container.querySelectorAll(".kb-lane-items");
    const fromEl = laneItemsEls[0];
    const toEl = laneItemsEls[1];
    const sortable = SortableMock.instances.find((s) => s.el === fromEl)!;

    // Simulate SortableJS moving first item from lane-1 to lane-2 at position 0
    const draggedItem = fromEl.children[0] as HTMLElement;
    fromEl.removeChild(draggedItem);
    toEl.insertBefore(draggedItem, toEl.children[0]);

    sortable.options.onEnd({
      from: fromEl,
      to: toEl,
      oldIndex: 0,
      newIndex: 0,
      item: draggedItem,
    });

    expect(onChange).toHaveBeenCalled();
    const updatedBoard = onChange.mock.calls[0][0] as BoardType;
    expect(updatedBoard.lanes[0].items.map((i) => i.title)).toEqual([
      "Task B",
    ]);
    expect(updatedBoard.lanes[1].items.map((i) => i.title)).toEqual([
      "Task A",
      "Task C",
    ]);
  });

  test("reorders lanes via board-level SortableJS", async () => {
    const { container, onChange } = renderBoard();

    const boardEl = container.querySelector(".kb-board")!;
    const boardSortable = SortableMock.instances.find(
      (s) => s.el === boardEl
    )!;
    expect(boardSortable).toBeTruthy();
    expect(boardSortable.options.handle).toBe(".kb-lane-drag-handle");

    // Simulate moving lane at index 0 to index 1
    const lanes = Array.from(boardEl.querySelectorAll(".kb-lane"));
    const draggedLane = lanes[0];
    boardEl.removeChild(draggedLane);
    boardEl.insertBefore(draggedLane, boardEl.querySelector(".kb-add-lane"));

    boardSortable.options.onEnd({
      oldIndex: 0,
      newIndex: 1,
      item: draggedLane,
    });

    expect(onChange).toHaveBeenCalled();
    const updatedBoard = onChange.mock.calls[0][0] as BoardType;
    expect(updatedBoard.lanes.map((l) => l.title)).toEqual(["Done", "To Do"]);
  });

  test("SortableJS filter prevents drag on menu buttons", () => {
    renderBoard();

    const itemSortables = SortableMock.instances.filter(
      (s) => s.options.draggable === ".kb-item"
    );
    expect(itemSortables.length).toBeGreaterThan(0);
    itemSortables.forEach((s) => {
      expect(s.options.filter).toBe(".kb-menu-btn");
      expect(s.options.preventOnFilter).toBe(false);
    });
  });

  test("SortableJS has touch delay for mobile", () => {
    renderBoard();

    const itemSortables = SortableMock.instances.filter(
      (s) => s.options.draggable === ".kb-item"
    );
    itemSortables.forEach((s) => {
      expect(s.options.delay).toBe(150);
      expect(s.options.delayOnTouchOnly).toBe(true);
    });
  });

  test("each board's lists share a drag group that no other board joins", () => {
    const before = SortableMock.instances.length;
    renderBoard();
    const first = SortableMock.instances.slice(before).filter((s) => s.options.draggable === ".kb-item");
    const mid = SortableMock.instances.length;
    renderBoard();
    const second = SortableMock.instances.slice(mid).filter((s) => s.options.draggable === ".kb-item");

    expect(first.length).toBeGreaterThan(1);
    expect(new Set(first.map((s) => s.options.group)).size).toBe(1);
    expect(new Set(second.map((s) => s.options.group)).size).toBe(1);
    expect(second[0].options.group).not.toBe(first[0].options.group);
  });

  test("board-level SortableJS excludes the archive lane from lane dragging", () => {
    renderBoard({ archive: [{ id: "a1", title: "Old", checked: false }] }, { showArchive: true });

    const laneSortable = SortableMock.instances.find(
      (s) => s.options.handle === ".kb-lane-drag-handle"
    )!;
    expect(laneSortable.options.draggable).toBe(".kb-lane:not(.kb-archive-lane)");
  });
});

// ── Archive lane ────────────────────────────────────────

describe("Archive lane", () => {
  const archivedItems = [
    { id: "a1", title: "Archived A", checked: false },
    { id: "a2", title: "Archived B", checked: false },
  ];

  function openArchiveMenu(container: HTMLElement, index = 0) {
    const archiveLane = container.querySelector(".kb-archive-lane")!;
    const menuBtns = archiveLane.querySelectorAll(".kb-menu-btn");
    const before = Menu.instances.length;
    fireEvent.click(menuBtns[index]);
    return Menu.instances[before];
  }

  test("hidden when showArchive is false", () => {
    const { container } = renderBoard({ archive: archivedItems });
    expect(container.querySelector(".kb-archive-lane")).toBeNull();
  });

  test("hidden when archive is empty", () => {
    const { container } = renderBoard({ archive: [] }, { showArchive: true });
    expect(container.querySelector(".kb-archive-lane")).toBeNull();
  });

  test("visible when showArchive is true and archive has items", () => {
    const { container } = renderBoard(
      { archive: archivedItems },
      { showArchive: true }
    );
    const lane = container.querySelector(".kb-archive-lane");
    expect(lane).toBeTruthy();
    expect(lane!.querySelectorAll(".kb-item")).toHaveLength(2);
  });

  test("shows item count badge", () => {
    const { container } = renderBoard(
      { archive: archivedItems },
      { showArchive: true }
    );
    const count = container.querySelector(".kb-archive-lane .kb-lane-count");
    expect(count!.textContent).toBe("2");
  });

  test("restore card moves item to last lane (append)", async () => {
    const { container, onChange } = renderBoard(
      { archive: [...archivedItems] },
      { showArchive: true }
    );
    const menu = await openArchiveMenu(container);
    menu.findItem("Restore card")!._onClick!();

    const updated = onChange.mock.calls[0][0] as BoardType;
    expect(updated.archive).toHaveLength(1);
    const lastLane = updated.lanes[updated.lanes.length - 1];
    expect(lastLane.items[lastLane.items.length - 1].title).toBe("Archived A");
  });

  test("restore card respects prependCards setting", async () => {
    const { container, onChange } = renderBoard(
      { archive: [...archivedItems] },
      { showArchive: true, prependCards: true }
    );
    const menu = await openArchiveMenu(container);
    menu.findItem("Restore card")!._onClick!();

    const updated = onChange.mock.calls[0][0] as BoardType;
    const lastLane = updated.lanes[updated.lanes.length - 1];
    expect(lastLane.items[0].title).toBe("Archived A");
  });

  test("restore to list moves item to chosen lane", async () => {
    const { container, onChange } = renderBoard(
      { archive: [...archivedItems] },
      { showArchive: true }
    );
    const menu = await openArchiveMenu(container);
    const restoreToList = menu.findItem("Restore to list")!;
    const subItems = restoreToList._submenu!.items.filter(
      (i): i is MenuItem =>
        "_title" in i
    );
    // Restore to first lane ("To Do")
    subItems[0]._onClick!();

    const updated = onChange.mock.calls[0][0] as BoardType;
    expect(updated.archive).toHaveLength(1);
    expect(updated.lanes[0].items[updated.lanes[0].items.length - 1].title).toBe("Archived A");
  });

  test("restore to list respects prependCards setting", async () => {
    const { container, onChange } = renderBoard(
      { archive: [...archivedItems] },
      { showArchive: true, prependCards: true }
    );
    const menu = await openArchiveMenu(container);
    const restoreToList = menu.findItem("Restore to list")!;
    const subItems = restoreToList._submenu!.items.filter(
      (i): i is MenuItem =>
        "_title" in i
    );
    subItems[0]._onClick!();

    const updated = onChange.mock.calls[0][0] as BoardType;
    expect(updated.lanes[0].items[0].title).toBe("Archived A");
  });

  test("delete from archive removes item permanently", async () => {
    const { container, onChange } = renderBoard(
      { archive: [...archivedItems] },
      { showArchive: true }
    );
    const menu = await openArchiveMenu(container);
    menu.findItem("Delete card")!._onClick!();

    const updated = onChange.mock.calls[0][0] as BoardType;
    expect(updated.archive).toHaveLength(1);
    expect(updated.archive[0].title).toBe("Archived B");
  });

  test("no restore options when board has zero lanes", async () => {
    const { container } = renderBoard(
      { lanes: [], archive: [...archivedItems] },
      { showArchive: true }
    );
    const menu = await openArchiveMenu(container);
    expect(menu.findItem("Restore card")).toBeUndefined();
    expect(menu.findItem("Restore to list")).toBeUndefined();
    // Delete should still be available
    expect(menu.findItem("Delete card")).toBeTruthy();
  });

  test("no restore-to-list when board has only one lane", async () => {
    const { container } = renderBoard(
      {
        lanes: [{ id: "lane-1", title: "Only", items: [] }],
        archive: [...archivedItems],
      },
      { showArchive: true }
    );
    const menu = await openArchiveMenu(container);
    expect(menu.findItem("Restore card")).toBeTruthy();
    expect(menu.findItem("Restore to list")).toBeUndefined();
  });

  test("archive card from lane menu moves item to archive", async () => {
    const { container, onChange } = renderBoard();
    const menuBtns = container.querySelectorAll(".kb-item .kb-menu-btn");
    const before = Menu.instances.length;
    await fireEvent.click(menuBtns[0]);
    const menu = Menu.instances[before];
    menu.findItem("Archive card")!._onClick!();

    const updated = onChange.mock.calls[0][0] as BoardType;
    expect(updated.lanes[0].items).toHaveLength(1);
    expect(updated.archive).toHaveLength(1);
    expect(updated.archive[0].title).toBe("Task A");
  });

  test("mobile flattens restore-to-list submenu", async () => {
    Platform.isPhone = true;
    const { container } = renderBoard(
      { archive: [...archivedItems] },
      { showArchive: true }
    );
    const menu = await openArchiveMenu(container);
    const restoreItem = menu.findItem("Restore to list")!;
    expect(restoreItem._submenu).toBeNull();

    // Lane titles added directly to main menu
    const mainItems = menu.items.filter(
      (i): i is MenuItem =>
        "_title" in i
    );
    const laneItems = mainItems.filter(
      (i) => i._title === "To Do" || i._title === "Done"
    );
    expect(laneItems).toHaveLength(2);
    Platform.isPhone = false;
  });
});

// ── Lane title editing ──────────────────────────────────

describe("Lane title editing", () => {
  test("clicking lane title enters edit mode", async () => {
    const { container } = renderBoard();
    const title = container.querySelector(".kb-lane-title")!;
    await fireEvent.click(title);

    await new Promise((r) => setTimeout(r, 10));
    expect(container.querySelector(".kb-lane-title-input")).toBeTruthy();
  });

  test("Enter key finishes lane title edit", async () => {
    const { container, onChange } = renderBoard();
    const title = container.querySelector(".kb-lane-title")!;
    await fireEvent.click(title);
    await new Promise((r) => setTimeout(r, 10));

    const input = container.querySelector(".kb-lane-title-input")! as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Renamed" } });
    await fireEvent.keyDown(input, { key: "Enter" });
    await fireEvent.blur(input);

    expect(onChange).toHaveBeenCalled();
    const updated = onChange.mock.calls[0][0] as BoardType;
    expect(updated.lanes[0].title).toBe("Renamed");
  });

  test("Escape key cancels lane title edit", async () => {
    const { container, onChange } = renderBoard();
    const title = container.querySelector(".kb-lane-title")!;
    await fireEvent.click(title);
    await new Promise((r) => setTimeout(r, 10));

    const input = container.querySelector(".kb-lane-title-input")!;
    await fireEvent.keyDown(input, { key: "Escape" });

    // Should exit edit mode without saving
    expect(container.querySelector(".kb-lane-title-input")).toBeNull();
  });

  test("Enter and Escape during IME composition keep the editor open", async () => {
    const { container, onChange } = renderBoard();
    await fireEvent.click(container.querySelector(".kb-lane-title")!);
    await new Promise((r) => setTimeout(r, 10));

    const input = container.querySelector(".kb-lane-title-input")! as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "日本語" } });
    await fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    await fireEvent.keyDown(input, { key: "Escape", isComposing: true });

    expect(container.querySelector(".kb-lane-title-input")).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(onChange).not.toHaveBeenCalled();
  });

  test("Escape after typing does not mutate lane.title", async () => {
    const board = makeBoard();
    const originalTitle = board.lanes[0].title;
    const onChange = vi.fn();
    const { container } = render(Board, {
      props: {
        board,
        settings: defaultSettings,
        app: makeApp(),
        viewComponent: null,
        filePath: "boards/test.md",
        onChange,
      },
    });

    await fireEvent.click(container.querySelector(".kb-lane-title")!);
    await new Promise((r) => setTimeout(r, 10));

    const input = container.querySelector(".kb-lane-title-input")! as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "Garbage typed input" } });
    await fireEvent.keyDown(input, { key: "Escape" });

    // Original title preserved in board state
    expect(board.lanes[0].title).toBe(originalTitle);
    // No save fired
    expect(onChange).not.toHaveBeenCalled();
    // Display reflects original title, not the typed draft
    await new Promise((r) => setTimeout(r, 10));
    const titleEl = container.querySelector(".kb-lane-title");
    expect(titleEl?.textContent).toBe(originalTitle);
  });
});

// ── A board with no lists ───────────────────────────────

describe("A board with no lists", () => {
  test("says so and how to add one, beside any text the file has, until a list is added", async () => {
    const { container } = renderBoard({ lanes: [], preamble: ["- [ ] a card under no list"] });
    expect(container.querySelector(".kb-no-lists")!.textContent).toContain("This board has no lists yet.");
    expect(container.querySelector(".kb-above-lists")!.textContent).toContain("Text above the lists (1)");
    await fireEvent.click(container.querySelector(".kb-add-lane-btn")!);
    expect(container.querySelector(".kb-no-lists")).toBeNull();
  });

  test("is not said of a board that has lists", () => {
    expect(renderBoard().container.querySelector(".kb-no-lists")).toBeNull();
  });
});

// ── Other text ──────────────────────────────────────────

describe("Other text", () => {
  const withText = (): Partial<BoardType> => {
    const board = makeBoard();
    board.preamble = ["Intro"];
    board.lanes[0].extra = [{ afterItemId: "i1", lines: ["para", "", "%%", "two", "lines", "%%"] }];
    return board;
  };
  const toggles = (c: HTMLElement) =>
    [...c.querySelectorAll<HTMLElement>(".kb-other-text > .kb-other-text-toggle")];
  const bodies = (c: HTMLElement) => [...c.querySelectorAll(".kb-other-text-body")].map((e) => e.textContent);

  test("is a closed line under a list that has some, and nothing under one that has none", async () => {
    const { container } = renderBoard(withText());
    expect(toggles(container).map((t) => t.textContent!.trim())).toEqual(["Other text (2)", "Text above the lists (1)"]);
    expect(bodies(container)).toEqual([]);
    await fireEvent.click(toggles(container)[0]);
    expect(bodies(container)).toEqual(["para", "Commenttwo\nlines"]);
  });

  test("an entry can be removed, and put back by Undo", async () => {
    const { container, onChange } = renderBoard(withText());
    await fireEvent.click(toggles(container)[0]);
    await fireEvent.click(container.querySelector("[aria-label='Remove comment']")!);
    expect(bodies(container)).toEqual(["para"]);
    expect(onChange.mock.lastCall![0].lanes[0].extra[0].lines).toEqual(["para"]);
    expect(container.querySelector(".kb-undo-message")!.textContent).toBe("Comment removed");
    await fireEvent.click(container.querySelector(".kb-undo-btn")!);
    expect(bodies(container)).toEqual(["para", "Commenttwo\nlines"]);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  test("all of a list's can be removed at once; the text above the lists by itself", async () => {
    const { container, onChange } = renderBoard(withText());
    await fireEvent.click(toggles(container)[0]);
    const all = [...container.querySelectorAll("button")].find((b) => b.textContent === "Remove all")!;
    await fireEvent.click(all);
    expect(toggles(container)).toHaveLength(1);
    await fireEvent.click(toggles(container)[0]);
    await fireEvent.click(container.querySelector("[aria-label='Remove text']")!);
    expect(onChange.mock.lastCall![0].preamble).toEqual([]);
    expect(toggles(container)).toHaveLength(0);
  });
});

// ── Undo toast ──────────────────────────────────────────

/** The board's undo toast, once Svelte has drawn it; null when none is shown. */
async function undoToast(container: HTMLElement) {
  await tick();
  return container.querySelector<HTMLElement>(".kb-undo-toast");
}

async function clickUndo(container: HTMLElement) {
  const toast = await undoToast(container);
  expect(toast).toBeTruthy();
  await fireEvent.click(toast!.querySelector(".kb-undo-btn")!);
}

describe("Undo toast", () => {
  async function openCardMenu(container: HTMLElement, itemIndex = 0) {
    const menuBtns = container.querySelectorAll(".kb-item .kb-menu-btn");
    const before = Menu.instances.length;
    await fireEvent.click(menuBtns[itemIndex]);
    return Menu.instances[before];
  }

  test("delete card shows undo toast with Undo button", async () => {
    const { container } = renderBoard();
    const menu = await openCardMenu(container, 0);
    menu.findItem("Delete card")!._onClick!();

    const toast = await undoToast(container);
    expect(toast).toBeTruthy();
    expect(toast!.textContent).toContain("Card deleted");
    expect(toast!.querySelector(".kb-undo-btn")).toBeTruthy();
  });

  // Round 2 of the Android pass, finding 3: an Obsidian Notice sits over the
  // view header on a phone for its seven seconds. The toast is the board's
  // own, drawn in the view outside the scrolling lists (styles.css puts it
  // at the bottom).
  test("the toast is drawn in the view, outside the lists, and is not a Notice", async () => {
    const { container } = renderBoard();
    const menu = await openCardMenu(container, 0);
    menu.findItem("Delete card")!._onClick!();

    const toast = (await undoToast(container))!;
    expect(Notice.instances).toHaveLength(0);
    expect(toast.closest(".kb-board")).toBeNull();
    const region = toast.closest(".kb-toast-region")!;
    expect(region.parentElement).toBe(container.querySelector(".kb-board")!.parentElement);
    // Announced as it appears, and its actions are ordinary buttons.
    expect(region.getAttribute("role")).toBe("status");
    const undo = toast.querySelector<HTMLButtonElement>(".kb-undo-btn")!;
    expect(undo.tagName).toBe("BUTTON");
    expect(undo.tabIndex).toBe(0);
    expect(toast.querySelector(".kb-undo-dismiss")!.getAttribute("aria-label")).toBe("Dismiss");
  });

  test("the toast goes after seven seconds and its undo with it", async () => {
    vi.useFakeTimers();
    try {
      const { container, onChange } = renderBoard();
      const menu = await openCardMenu(container, 0);
      menu.findItem("Delete card")!._onClick!();
      const calls = onChange.mock.calls.length;

      vi.advanceTimersByTime(6900);
      expect(await undoToast(container)).toBeTruthy();
      vi.advanceTimersByTime(100);
      expect(await undoToast(container)).toBeNull();
      expect(onChange.mock.calls.length).toBe(calls);
    } finally {
      vi.useRealTimers();
    }
  });

  test("Dismiss closes the toast without undoing", async () => {
    const { container, onChange } = renderBoard();
    const menu = await openCardMenu(container, 0);
    menu.findItem("Delete card")!._onClick!();
    const calls = onChange.mock.calls.length;

    await fireEvent.click((await undoToast(container))!.querySelector(".kb-undo-dismiss")!);

    expect(await undoToast(container)).toBeNull();
    expect(onChange.mock.calls.length).toBe(calls);
  });

  test("clicking Undo restores the deleted card and closes the toast", async () => {
    const { container, onChange } = renderBoard();
    const menu = await openCardMenu(container, 0);
    menu.findItem("Delete card")!._onClick!();

    // The board reflects the deletion
    let updated = onChange.mock.calls[onChange.mock.calls.length - 1][0] as BoardType;
    expect(updated.lanes[0].items).toHaveLength(1);

    await clickUndo(container);

    // Board is restored
    updated = onChange.mock.calls[onChange.mock.calls.length - 1][0] as BoardType;
    expect(updated.lanes[0].items).toHaveLength(2);
    expect(updated.lanes[0].items.map((i) => i.title)).toEqual(["Task A", "Task B"]);
    expect(await undoToast(container)).toBeNull();
  });

  test("delete lane shows undo toast and restores on click", async () => {
    const { container, onChange } = renderBoard();
    const menuBtns = container.querySelectorAll(".kb-lane-header .kb-menu-btn");
    await fireEvent.click(menuBtns[0]);
    Menu.instances[Menu.instances.length - 1].findItem("Delete list")!._onClick!();

    expect((await undoToast(container))!.textContent).toContain('"To Do" deleted');

    let updated = onChange.mock.calls[onChange.mock.calls.length - 1][0] as BoardType;
    expect(updated.lanes).toHaveLength(1);

    await clickUndo(container);

    updated = onChange.mock.calls[onChange.mock.calls.length - 1][0] as BoardType;
    expect(updated.lanes).toHaveLength(2);
    expect(updated.lanes[0].title).toBe("To Do");
    expect(updated.lanes[0].items).toHaveLength(2);
  });

  test("archive card shows undo toast and restores on click", async () => {
    const { container, onChange } = renderBoard();
    const menu = await openCardMenu(container, 0);
    menu.findItem("Archive card")!._onClick!();

    expect((await undoToast(container))!.textContent).toContain("Card archived");

    let updated = onChange.mock.calls[onChange.mock.calls.length - 1][0] as BoardType;
    expect(updated.archive).toHaveLength(1);

    await clickUndo(container);

    updated = onChange.mock.calls[onChange.mock.calls.length - 1][0] as BoardType;
    expect(updated.archive).toHaveLength(0);
    expect(updated.lanes[0].items).toHaveLength(2);
  });

  test("delete from archive shows undo toast and restores on click", async () => {
    const archivedItems = [
      { id: "a1", title: "Archived A", checked: false },
    ];
    const { container, onChange } = renderBoard(
      { archive: archivedItems },
      { showArchive: true }
    );
    const archiveBtn = container.querySelector(".kb-archive-lane .kb-menu-btn") as HTMLElement;
    const before = Menu.instances.length;
    await fireEvent.click(archiveBtn);
    const menu = Menu.instances[before];
    menu.findItem("Delete card")!._onClick!();

    expect((await undoToast(container))!.textContent).toContain("Card deleted");

    let updated = onChange.mock.calls[onChange.mock.calls.length - 1][0] as BoardType;
    expect(updated.archive).toHaveLength(0);

    await clickUndo(container);

    updated = onChange.mock.calls[onChange.mock.calls.length - 1][0] as BoardType;
    expect(updated.archive).toHaveLength(1);
    expect(updated.archive[0].title).toBe("Archived A");
  });

  test("undo only reverses its own action — other changes made meanwhile are kept", async () => {
    const { container, onChange } = renderBoard();
    const menu = await openCardMenu(container, 0);
    menu.findItem("Delete card")!._onClick!();

    // While the toast is visible, add a card to the second lane
    const inputs = container.querySelectorAll(".kb-add-item-input");
    const doneInput = inputs[1] as HTMLTextAreaElement;
    await fireEvent.input(doneInput, { target: { value: "Added later" } });
    await fireEvent.keyDown(doneInput, { key: "Enter" });

    await clickUndo(container);

    const updated = onChange.mock.calls[onChange.mock.calls.length - 1][0] as BoardType;
    // Deleted card came back at its original position...
    expect(updated.lanes[0].items.map((i) => i.title)).toEqual(["Task A", "Task B"]);
    // ...and the card added after the delete is still there
    expect(updated.lanes[1].items.map((i) => i.title)).toEqual(["Task C", "Added later"]);
  });

  test("undo restores a card deleted from the middle at its original index", async () => {
    const { container, onChange } = renderBoard({
      lanes: [
        {
          id: "lane-1",
          title: "To Do",
          items: [
            { id: "i1", title: "First", checked: false },
            { id: "i2", title: "Middle", checked: false },
            { id: "i3", title: "Last", checked: false },
          ],
        },
      ],
    });
    const menu = await openCardMenu(container, 1);
    menu.findItem("Delete card")!._onClick!();

    await clickUndo(container);

    const updated = onChange.mock.calls[onChange.mock.calls.length - 1][0] as BoardType;
    expect(updated.lanes[0].items.map((i) => i.title)).toEqual(["First", "Middle", "Last"]);
  });

  // As with the Notice it replaces: the second toast takes the first's
  // place, with its own seven seconds, and the first undo is not offered.
  test("a second destructive action replaces the prior toast and restarts the timeout", async () => {
    vi.useFakeTimers();
    try {
      const { container, onChange } = renderBoard();
      const menu1 = await openCardMenu(container, 0);
      menu1.findItem("Delete card")!._onClick!();
      const first = (await undoToast(container))!;

      vi.advanceTimersByTime(5000);
      const menu2 = await openCardMenu(container, 0); // Task B is now index 0
      menu2.findItem("Delete card")!._onClick!();

      const second = (await undoToast(container))!;
      expect(second).not.toBe(first);
      expect(first.isConnected).toBe(false);
      expect(container.querySelectorAll(".kb-undo-toast")).toHaveLength(1);

      vi.advanceTimersByTime(5000);
      expect(await undoToast(container)).toBe(second);

      // Its Undo restores only the second card.
      await fireEvent.click(second.querySelector(".kb-undo-btn")!);
      const updated = onChange.mock.calls[onChange.mock.calls.length - 1][0] as BoardType;
      expect(updated.lanes[0].items.map((i) => i.title)).toEqual(["Task B"]);

      vi.advanceTimersByTime(7000);
      expect(await undoToast(container)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test("the toast goes when the board is destroyed", async () => {
    vi.useFakeTimers();
    try {
      const { container, unmount } = renderBoard();
      const menu = await openCardMenu(container, 0);
      menu.findItem("Delete card")!._onClick!();
      expect(await undoToast(container)).toBeTruthy();

      unmount();
      expect(container.querySelector(".kb-undo-toast")).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

// ── Undo conflicts ──────────────────────────────────────

/**
 * An undo closure runs up to seven seconds after its action, so the board
 * may have moved on. Restoring an archived card by hand and then clicking
 * the archive toast's Undo used to insert the card a second time: on a
 * one-lane board that puts a duplicate key into a keyed {#each} (Svelte
 * throws), and on a multi-lane board it persists the card in two lanes.
 */
describe("Undo conflicts", () => {
  type MockMenuItem = MenuItem;

  function liveIds(board: BoardType) {
    return [
      ...board.lanes.flatMap((l) => l.items.map((i) => i.id)),
      ...board.archive.map((i) => i.id),
    ];
  }

  async function archiveFirstCard(container: HTMLElement) {
    const before = Menu.instances.length;
    await fireEvent.click(container.querySelectorAll(".kb-item .kb-menu-btn")[0]);
    Menu.instances[before].findItem("Archive card")!._onClick!();
    await tick();
  }

  async function openArchiveMenu(container: HTMLElement) {
    const before = Menu.instances.length;
    await fireEvent.click(container.querySelector(".kb-archive-lane .kb-menu-btn")!);
    return Menu.instances[before];
  }

  test("restoring an archived card retires the archive undo", async () => {
    const { container, onChange } = renderBoard(
      {
        lanes: [
          {
            id: "lane-1",
            title: "To Do",
            items: [{ id: "i1", title: "Task A", checked: false }],
          },
        ],
      },
      { showArchive: true }
    );
    await archiveFirstCard(container);
    expect(await undoToast(container)).toBeTruthy();

    (await openArchiveMenu(container)).findItem("Restore card")!._onClick!();

    expect(await undoToast(container)).toBeNull();
  });

  test("archive → restore → Undo does not duplicate the card", async () => {
    const { container, onChange } = renderBoard(
      {
        lanes: [
          {
            id: "lane-1",
            title: "To Do",
            items: [{ id: "i1", title: "Task A", checked: false }],
          },
        ],
      },
      { showArchive: true }
    );
    await archiveFirstCard(container);
    const btn = (await undoToast(container))!.querySelector<HTMLButtonElement>(".kb-undo-btn")!;

    (await openArchiveMenu(container)).findItem("Restore card")!._onClick!();
    await tick();

    // The toast is gone from the UI by now; clicking the stale button is the
    // worst case the guard inside the closure has to survive.
    btn.click();
    await tick();

    const updated = onChange.mock.calls[onChange.mock.calls.length - 1][0] as BoardType;
    expect(liveIds(updated)).toEqual(["i1"]);
    expect(updated.lanes[0].items).toHaveLength(1);
    expect(updated.archive).toHaveLength(0);
  });

  test("archive → restore to another list → Undo does not duplicate the card", async () => {
    const { container, onChange } = renderBoard(undefined, { showArchive: true });
    await archiveFirstCard(container);
    const btn = (await undoToast(container))!.querySelector<HTMLButtonElement>(".kb-undo-btn")!;

    const restoreItem = (await openArchiveMenu(container)).findItem("Restore to list")!;
    const subItems = restoreItem._submenu!.items.filter(
      (i): i is MockMenuItem => "_title" in i
    );
    // Restore into "Done", not the lane it was archived from.
    subItems[1]._onClick!();
    await tick();

    btn.click();
    await tick();

    const updated = onChange.mock.calls[onChange.mock.calls.length - 1][0] as BoardType;
    expect(liveIds(updated).filter((id) => id === "i1")).toHaveLength(1);
    expect(updated.lanes[0].items.map((i) => i.title)).toEqual(["Task B"]);
    expect(updated.lanes[1].items.map((i) => i.title)).toEqual(["Task C", "Task A"]);
  });

  test("deleting an archived card retires the archive undo", async () => {
    const { container, onChange } = renderBoard(
      {
        lanes: [
          {
            id: "lane-1",
            title: "To Do",
            items: [{ id: "i1", title: "Task A", checked: false }],
          },
        ],
      },
      { showArchive: true }
    );
    await archiveFirstCard(container);
    const first = (await undoToast(container))!;

    (await openArchiveMenu(container)).findItem("Delete card")!._onClick!();

    // A fresh "Card deleted" toast replaced it; the old one must be inert.
    const second = (await undoToast(container))!;
    expect(second).not.toBe(first);
    expect(first.isConnected).toBe(false);
    first.querySelector<HTMLButtonElement>(".kb-undo-btn")!.click();
    await tick();

    const updated = onChange.mock.calls[onChange.mock.calls.length - 1][0] as BoardType;
    expect(liveIds(updated)).toEqual([]);
  });
});
