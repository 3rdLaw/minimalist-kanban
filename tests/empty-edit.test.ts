import { afterEach, beforeEach, describe, test, expect, vi } from "vitest";
import { fireEvent, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { Notice, TFile } from "obsidian";
import Item from "../src/Item.svelte";
import Lane from "../src/Lane.svelte";
import { KanbanView } from "../src/KanbanView";
import { DEFAULT_SETTINGS } from "../src/settings";

// A cleared card or list name keeps its old text; a Notice says so, once, and
// only when the person ended the edit themselves (src/emptyEdit.ts).

const common = { settings: { ...DEFAULT_SETTINGS }, app: {}, viewComponent: null, filePath: "test.md" };

interface Case {
  /** Mounts it with this text in the file, and opens its editor. */
  open(text: string): Promise<{ box: HTMLTextAreaElement | HTMLInputElement; saved: ReturnType<typeof vi.fn>; unmount(): void }>;
  message: string;
  title: string;
  editor: string;
  /** Its line in the board's file. */
  line: string;
}

const cases: Record<string, Case> = {
  "a card": {
    async open(text) {
      const saved = vi.fn();
      const { container, unmount } = render(Item, {
        props: { ...common, item: { id: "i", title: text, checked: false }, onEdit: saved },
      });
      await fireEvent.click(container.querySelector(".kb-item")!);
      return { box: container.querySelector<HTMLTextAreaElement>(".kb-item-edit")!, saved, unmount };
    },
    message: 'A card can\'t be empty. To remove it, use "Delete card" in its menu.',
    title: ".kb-item-title",
    editor: ".kb-item-edit",
    line: "- [ ] Task A",
  },
  "a list name": {
    async open(text) {
      const saved = vi.fn();
      const { container, unmount } = render(Lane, {
        props: { ...common, lane: { id: "l", title: text, items: [] }, laneIndex: 0, laneCount: 1, onLaneRename: saved },
      });
      await fireEvent.click(container.querySelector(".kb-lane-title")!);
      return { box: container.querySelector<HTMLInputElement>(".kb-lane-title-input")!, saved, unmount };
    },
    message: 'A list needs a name. To remove it, use "Delete list" in its menu.',
    title: ".kb-lane-title",
    editor: ".kb-lane-title-input",
    line: "## To Do",
  },
};

const messages = () => Notice.instances.map((n) => n.noticeEl.textContent);
/** Longer than the notice waits. */
const settle = () => new Promise((r) => setTimeout(r, 20));

describe.each(Object.entries(cases))("clearing %s", (_name, c) => {
  let focused = true;
  beforeEach(() => {
    focused = true;
    vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  });
  afterEach(() => vi.restoreAllMocks());

  test.each(["", "  ", " \t "])("to %j keeps the text and says why", async (value) => {
    const { box, saved } = await c.open("Old");
    await fireEvent.input(box, { target: { value } });
    await fireEvent.blur(box);
    await settle();
    expect(saved).not.toHaveBeenCalled();
    expect(messages()).toEqual([c.message]);
  });

  test("says it once when Enter ends the edit and the box is blurred too", async () => {
    const { box } = await c.open("Old");
    box.focus();
    await fireEvent.input(box, { target: { value: "" } });
    await fireEvent.keyDown(box, { key: "Enter" });
    await fireEvent.blur(box);
    await settle();
    expect(messages()).toEqual([c.message]);
  });

  test("says nothing when Escape cancels the edit", async () => {
    const { box } = await c.open("Old");
    box.focus();
    await fireEvent.input(box, { target: { value: "" } });
    await fireEvent.keyDown(box, { key: "Escape" });
    await fireEvent.blur(box);
    await settle();
    expect(messages()).toEqual([]);
  });

  test("says nothing when nothing was typed, or the text was changed", async () => {
    const first = await c.open("Old");
    await fireEvent.blur(first.box);
    const second = await c.open("Old");
    await fireEvent.input(second.box, { target: { value: "New" } });
    await fireEvent.blur(second.box);
    await settle();
    expect(second.saved).toHaveBeenCalledTimes(1);
    expect(messages()).toEqual([]);
  });

  test("says nothing when it was empty already", async () => {
    const { box } = await c.open("");
    await fireEvent.input(box, { target: { value: " " } });
    await fireEvent.blur(box);
    await settle();
    expect(messages()).toEqual([]);
  });

  test("says nothing when the window lost focus", async () => {
    const { box } = await c.open("Old");
    await fireEvent.input(box, { target: { value: "" } });
    focused = false;
    await fireEvent.blur(box);
    await settle();
    expect(messages()).toEqual([]);
  });

  test("says nothing when it is removed, though that blurs the box", async () => {
    const { box, unmount } = await c.open("Old");
    await fireEvent.input(box, { target: { value: "" } });
    await fireEvent.blur(box);
    unmount();
    await settle();
    expect(messages()).toEqual([]);
  });

  describe("in a board", () => {
    const MD = "---\nkanban-plugin: board\n---\n\n## To Do\n- [ ] Task A\n";

    async function clearIn() {
      const view = new KanbanView({} as never, { settings: { ...DEFAULT_SETTINGS } } as never);
      view.file = Object.assign(new TFile(), { path: "Board.md", basename: "Board" });
      document.body.append(view.contentEl);
      view.setViewData(MD, true);
      await fireEvent.click(view.contentEl.querySelector(c.title)!);
      const box = view.contentEl.querySelector<HTMLInputElement>(c.editor)!;
      box.focus();
      await fireEvent.input(box, { target: { value: "" } });
      return { view, box };
    }

    test("closing the view says nothing, and the text stays", async () => {
      const { view } = await clearIn();
      await view.onClose();
      await settle();
      expect(messages()).toEqual([]);
      expect(view.getViewData()).toContain(c.line);
    });

    // The cleared box is no draft: there is no text in it to hand back.
    test("a change from outside that replaces the board says nothing", async () => {
      const { view } = await clearIn();
      view.setViewData("---\nkanban-plugin: board\n---\n\n## Other\n- [ ] B\n\n## Two\n", false);
      await tick();
      await settle();
      expect(messages()).toEqual([]);
      view.contentEl.remove();
    });
  });
});
