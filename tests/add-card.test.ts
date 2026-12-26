import { describe, expect, test, vi } from "vitest";
import { FuzzySuggestModal, Modal, Notice, TFile, WorkspaceLeaf, MarkdownView } from "obsidian";
import { fireEvent } from "@testing-library/svelte";
import { ListGoneError, addCardToMarkdown, listTargets, rememberList, startingList, targetLabel } from "../src/addCard";
import type { ListTarget } from "../src/addCard";
import { AddCardModal } from "../src/AddCardModal";
import KanbanBoardPlugin from "../src/main";
import { KanbanView, KANBAN_VIEW_TYPE } from "../src/KanbanView";
import { parseBoard } from "../src/parser";

const doc = (...body: string[]) => ["---", "kanban-plugin: board", "---", "", ...body, ""].join("\n");
const HOME = doc("## To Do", "- [ ] a", "", "## Done");
const WORK = doc("## To Do", "", "## To Do", "- [ ] w");
const boards = (files: Record<string, string>) =>
  listTargets(Object.entries(files).map(([path, md]) => ({ path, board: parseBoard(md) })));

describe("which lists there are", () => {
  test("each board's lists in order; same-named lists and boards told apart; no archive", () => {
    const targets = boards({ "x/Home.md": HOME, "Work.md": WORK, "y/Home.md": doc("## L", "", "---", "", "## Archive", "- [x] z") });
    expect(targets.map((t) => [targetLabel(t), t.nth])).toEqual([
      ["x/Home › To Do", 0],
      ["x/Home › Done", 0],
      ["Work › To Do", 0],
      ["Work › To Do", 1],
      ["y/Home › L", 0],
    ]);
  });
});

describe("which list the dialog starts on", () => {
  const targets = boards({ "Home.md": HOME, "Work.md": WORK });
  const [homeTodo, homeDone, workFirst, workSecond] = targets;

  test("the board in front, on the list last used there or its first", () => {
    expect(startingList(targets, "Home.md", {})).toBe(homeTodo);
    const last = rememberList(rememberList({}, homeDone), workSecond);
    expect(startingList(targets, "Home.md", last)).toBe(homeDone);
    expect(startingList(targets, "Work.md", { lists: { "Work.md": { list: "Gone", nth: 0 } } })).toBe(workFirst);
  });

  test("else the list last used", () => {
    expect(startingList(targets, "Note.md", rememberList({}, workSecond))).toBe(workSecond);
  });

  test("else the only board's first list, or none when there are several", () => {
    expect(startingList(boards({ "Home.md": HOME }), null, {})?.list).toBe("To Do");
    expect(startingList(targets, null, {})).toBeNull();
    expect(startingList(targets, null, { board: "Gone.md", lists: {} })).toBeNull();
    expect(startingList([], null, {})).toBeNull();
  });
});

describe("addCardToMarkdown", () => {
  const [, , , workSecond] = boards({ "Home.md": HOME, "Work.md": WORK });

  test("adds to the right one of two lists of the same name, at either end", () => {
    expect(addCardToMarkdown(WORK, workSecond, "new\nline two", false)).toBe(
      doc("## To Do", "", "## To Do", "- [ ] w", "- [ ] new", "  line two")
    );
    expect(addCardToMarkdown(WORK, workSecond, "new", true)).toBe(doc("## To Do", "", "## To Do", "- [ ] new", "- [ ] w"));
  });

  test("refuses when the list is gone", () => {
    expect(() => addCardToMarkdown(HOME, { ...workSecond, nth: 1 }, "x", false)).toThrow(ListGoneError);
  });
});

/** A plugin over a vault of the given files, with the given leaves open. */
function setup(files: Record<string, string>, { active = null as string | null, storage = true } = {}) {
  const vault = new Map(Object.entries(files).map(([path, text]) => [path, { file: Object.assign(new TFile(), { path }), text }]));
  const stored = new Map<string, unknown>();
  const leaves: Record<string, WorkspaceLeaf[]> = {};
  const app = {
    ...(storage && {
      loadLocalStorage: (key: string) => stored.get(key) ?? null,
      saveLocalStorage: (key: string, data: unknown) => void stored.set(key, data),
    }),
    mobileQuickActions: { registerQuickAction: vi.fn(), unregisterQuickAction: vi.fn() } as any,
    metadataCache: { getCache: (path: string) => (vault.has(path) ? { frontmatter: { "kanban-plugin": "board" } } : null) },
    vault: {
      getMarkdownFiles: () => [...vault.values()].map((v) => v.file),
      getAbstractFileByPath: (path: string) => vault.get(path)?.file ?? null,
      cachedRead: async (file: TFile) => vault.get(file.path)!.text,
      process: vi.fn(async (file: TFile, fn: (s: string) => string) => {
        vault.get(file.path)!.text = fn(vault.get(file.path)!.text);
      }),
    },
    workspace: {
      containerEl: document.body,
      on: () => ({}),
      onLayoutReady: (fn: () => void) => fn(),
      getActiveFile: () => (active ? vault.get(active)!.file : null),
      getLeavesOfType: (type: string) => leaves[type] ?? [],
      iterateAllLeaves: () => {},
    },
  };
  const plugin = new (KanbanBoardPlugin as any)() as KanbanBoardPlugin;
  (plugin as any).app = app;
  return { plugin, app, leaves, stored, vault, text: (path: string) => vault.get(path)!.text };
}

async function openDialog(plugin: KanbanBoardPlugin) {
  const modal = new AddCardModal((plugin as any).app, plugin);
  modal.open();
  await vi.waitFor(() => expect(modal.contentEl.querySelector(".kb-dialog-choice")!.textContent).not.toBe("…"));
  const box = modal.contentEl.querySelector("textarea")!;
  return {
    modal,
    box,
    list: modal.contentEl.querySelector<HTMLButtonElement>(".kb-dialog-choice")!,
    add: modal.contentEl.querySelector<HTMLButtonElement>(".mod-cta")!,
    error: () => modal.contentEl.querySelector(".kb-dialog-error")?.textContent,
    enter: (init: KeyboardEventInit = {}) =>
      box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true, ...init })),
    isOpen: () => modal.modalEl.isConnected,
  };
}

describe("the dialog", () => {
  test("Enter saves the card to the file and closes; the list is remembered", async () => {
    const s = setup({ "Home.md": HOME });
    const d = await openDialog(s.plugin);
    expect(d.list.textContent).toBe("Home › To Do");
    d.box.value = "  Call Bob\nabout the car ";
    d.enter({ shiftKey: true });
    expect(d.isOpen()).toBe(true);
    d.enter();
    await vi.waitFor(() => expect(d.isOpen()).toBe(false));
    expect(s.text("Home.md")).toBe(doc("## To Do", "- [ ] a", "- [ ] Call Bob", "  about the car", "", "## Done"));
    expect(s.plugin.lastLists().board).toBe("Home.md");
    expect(s.plugin.addCardDraft).toBe("");
    expect(Notice.instances).toHaveLength(0);
  });

  test("without a text it stays; a second Enter while saving adds no second card", async () => {
    const s = setup({ "Home.md": HOME });
    const d = await openDialog(s.plugin);
    d.enter();
    expect(d.isOpen()).toBe(true);
    d.box.value = "once";
    d.enter();
    d.enter();
    d.add.click();
    await vi.waitFor(() => expect(d.isOpen()).toBe(false));
    expect(s.text("Home.md").match(/once/g)).toHaveLength(1);
  });

  /** Makes the next write wait for the function returned. */
  function holdWrite(s: ReturnType<typeof setup>) {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const write = s.app.vault.process.getMockImplementation()!;
    s.app.vault.process.mockImplementationOnce(async (file, fn) => {
      await held;
      await write(file, fn);
    });
    return release;
  }

  test("the box takes no typing while the card is written, and does again if that fails", async () => {
    const s = setup({ "Home.md": HOME });
    const d = await openDialog(s.plugin);
    const release = holdWrite(s);
    d.box.value = "first";
    d.enter();
    await vi.waitFor(() => expect(s.app.vault.process).toHaveBeenCalled());
    expect(d.box.readOnly).toBe(true);
    release();
    await vi.waitFor(() => expect(d.isOpen()).toBe(false));

    const again = await openDialog(s.plugin);
    s.app.vault.process.mockRejectedValueOnce(new Error("disk full"));
    again.box.value = "second";
    again.enter();
    await vi.waitFor(() => expect(again.error()).toContain("disk full"));
    expect([again.box.readOnly, again.box.value]).toEqual([false, "second"]);
  });

  test("text typed while the lists are still being read is part of the card", async () => {
    const s = setup({ "Home.md": HOME });
    const modal = new AddCardModal((s.plugin as any).app, s.plugin);
    modal.open();
    const box = modal.contentEl.querySelector("textarea")!;
    box.value = "first";
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
    box.value = "first plus new words";
    await vi.waitFor(() => expect(modal.modalEl.isConnected).toBe(false));
    expect(s.text("Home.md")).toContain("- [ ] first plus new words\n");
  });

  test("a draft from a dialog opened during the write is not cleared by the first one", async () => {
    const s = setup({ "Home.md": HOME });
    const first = await openDialog(s.plugin);
    const release = holdWrite(s);
    first.box.value = "first";
    first.enter();
    await vi.waitFor(() => expect(s.app.vault.process).toHaveBeenCalled());
    first.modal.close();
    const second = await openDialog(s.plugin);
    second.box.value = "another card";
    second.modal.close();
    release();
    await vi.waitFor(() => expect(s.text("Home.md")).toContain("- [ ] first\n"));
    await vi.waitFor(() => expect(s.plugin.lastLists().board).toBe("Home.md"));
    await Promise.resolve();
    expect(s.plugin.addCardDraft).toBe("another card");
  });

  test("text left on closing is there the next time", async () => {
    const s = setup({ "Home.md": HOME });
    const first = await openDialog(s.plugin);
    first.box.value = "half a thought";
    first.modal.close();
    expect((await openDialog(s.plugin)).box.value).toBe("half a thought");
  });

  test("with no list to start on, Add asks for one, and then adds there", async () => {
    const s = setup({ "Home.md": HOME, "Work.md": WORK });
    const d = await openDialog(s.plugin);
    expect(d.list.textContent).toBe("Choose a list");
    d.box.value = "new";
    d.add.click();
    await vi.waitFor(() => expect(Modal.instances).toHaveLength(2));
    const picker = Modal.instances[1] as FuzzySuggestModal<ListTarget>;
    expect(picker.getItems().map((t) => picker.getItemText(t))).toEqual([
      "Home › To Do", "Home › Done", "Work › To Do", "Work › To Do",
    ]);
    picker.close();
    picker.onChooseItem(picker.getItems()[1], new MouseEvent("click"));
    expect(d.list.textContent).toBe("Home › Done");
    d.add.click();
    await vi.waitFor(() => expect(d.isOpen()).toBe(false));
    expect(s.text("Home.md")).toContain("## Done\n- [ ] new\n");
  });

  test("a list gone since is reported, with the text kept and nothing written", async () => {
    const s = setup({ "Home.md": HOME });
    const d = await openDialog(s.plugin);
    d.box.value = "keep me";
    const changed = doc("## Doing");
    s.vault.get("Home.md")!.text = changed;
    d.enter();
    await vi.waitFor(() => expect(d.error()).toContain('"To Do" is no longer on Home'));
    expect([d.isOpen(), d.box.value, d.list.textContent, s.text("Home.md")]).toEqual([true, "keep me", "Choose a list", changed]);
  });

  test("a failed write is reported in the dialog, or in a notice once it is closed", async () => {
    const s = setup({ "Home.md": HOME });
    const d = await openDialog(s.plugin);
    d.box.value = "keep me";
    s.app.vault.process.mockRejectedValueOnce(new Error("disk full"));
    d.enter();
    await vi.waitFor(() => expect(d.error()).toBe("The card was not saved: disk full"));
    s.app.vault.process.mockRejectedValueOnce(new Error("disk full"));
    d.enter();
    d.modal.close();
    await vi.waitFor(() => expect(Notice.instances).toHaveLength(1));
    expect(s.plugin.addCardDraft).toBe("keep me");
  });

  test("with no boards it says so", async () => {
    const d = await openDialog(setup({}).plugin);
    expect(d.error()).toContain("no kanban board");
    expect(d.add.disabled).toBe(true);
  });

  test("works where Obsidian has no per-device storage", async () => {
    const s = setup({ "Home.md": HOME }, { storage: false });
    const d = await openDialog(s.plugin);
    d.box.value = "x";
    d.enter();
    await vi.waitFor(() => expect(d.isOpen()).toBe(false));
    expect(s.text("Home.md")).toContain("- [ ] x");
  });
});

describe("where the card is written", () => {
  const target = boards({ "Home.md": HOME })[0];

  test("an open board takes it, keeping its unsaved change and the text being typed", async () => {
    const s = setup({ "Home.md": HOME });
    const view = new KanbanView({} as WorkspaceLeaf, s.plugin);
    view.app = (s.plugin as any).app;
    view.file = s.vault.get("Home.md")!.file;
    const save = vi.spyOn(view, "save");
    view.setViewData(HOME, true);
    s.leaves[KANBAN_VIEW_TYPE] = [Object.assign(new WorkspaceLeaf(), { view })];
    // A change made on the board, still waiting out requestSave()'s delay.
    const done = view.contentEl.querySelectorAll<HTMLTextAreaElement>(".kb-add-item-input")[1];
    await fireEvent.input(done, { target: { value: "unsaved" } });
    await fireEvent.keyDown(done, { key: "Enter" });
    expect([view.hasUnsavedChange, save.mock.calls.length]).toEqual([true, 0]);
    const box = view.contentEl.querySelector<HTMLTextAreaElement>(".kb-add-item-input")!;
    box.value = "typing";

    await s.plugin.addCard(target, "new");
    expect(s.app.vault.process).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
    expect(view.getViewData()).toBe(doc("## To Do", "- [ ] a", "- [ ] new", "", "## Done", "- [ ] unsaved"));
    expect(view.contentEl.querySelector(".kb-add-item-input")).toBe(box);
    expect(box.value).toBe("typing");
    await expect(s.plugin.addCard({ ...target, list: "Gone" }, "x")).rejects.toThrow(ListGoneError);
  });

  test("an editor with the file open is saved before the file is changed", async () => {
    const s = setup({ "Home.md": HOME });
    const view = Object.assign(Object.create(MarkdownView.prototype) as MarkdownView, {
      file: s.vault.get("Home.md")!.file,
      save: async () => { s.vault.get("Home.md")!.text = HOME.replace("- [ ] a", "- [ ] edited"); },
    });
    s.leaves.markdown = [Object.assign(new WorkspaceLeaf(), { view })];
    await s.plugin.addCard(target, "new");
    expect(s.text("Home.md")).toContain("- [ ] edited\n- [ ] new\n");
  });
});

describe("the home screen action", () => {
  test("opens the dialog, and goes when the plugin does", async () => {
    const s = setup({ "Home.md": HOME });
    await s.plugin.onload();
    const [id, action] = s.app.mobileQuickActions.registerQuickAction.mock.calls[0];
    expect(action.title).toBe("Add card");
    action.callback();
    expect(Modal.instances[0]).toBeInstanceOf(AddCardModal);
    for (const [undo] of (s.plugin as any).register.mock.calls) undo();
    expect(s.app.mobileQuickActions.unregisterQuickAction).toHaveBeenCalledWith(id);
  });

  test("does not stop the plugin unloading when Obsidian cannot take it out", async () => {
    const s = setup({});
    s.app.mobileQuickActions.unregisterQuickAction = () => { throw new TypeError("no native app"); };
    await s.plugin.onload();
    for (const [undo] of (s.plugin as any).register.mock.calls) expect(undo).not.toThrow();
  });

  test("is left out where Obsidian has none", async () => {
    for (const actions of [null, undefined, {}]) {
      const s = setup({});
      s.app.mobileQuickActions = actions;
      await expect(s.plugin.onload()).resolves.toBeUndefined();
      for (const [undo] of (s.plugin as any).register.mock.calls) undo();
    }
  });
});
