import { describe, test, expect, vi, afterEach, afterAll } from "vitest";
import KanbanBoardPlugin from "../src/main";
import { KanbanView, KANBAN_VIEW_TYPE } from "../src/KanbanView";
import { FuzzySuggestModal, MarkdownView, Modal, TFile, TFolder, TextFileView, WorkspaceLeaf } from "obsidian";
import { fireEvent } from "@testing-library/svelte";
import { DEFAULT_SETTINGS } from "../src/settings";

function tfile(path: string): TFile {
  return Object.assign(new TFile(), {
    path,
    basename: path.replace(/^.*\//, "").replace(/\.md$/, ""),
  });
}

const KANBAN_CACHE = { frontmatter: { "kanban-plugin": "board" } };

function makeApp() {
  return {
    metadataCache: {
      getCache: vi.fn().mockReturnValue(null),
    },
    vault: {
      getAbstractFileByPath: vi.fn().mockReturnValue(null),
      getAllLoadedFiles: vi.fn().mockReturnValue([] as { path: string }[]),
      cachedRead: vi.fn().mockResolvedValue(""),
      create: vi.fn(async (path: string, _content?: string) => tfile(path)),
    },
    workspace: {
      containerEl: document.body,
      on: vi.fn().mockReturnValue({}),
      getLeaf: vi.fn().mockReturnValue({ openFile: vi.fn().mockResolvedValue(undefined) }),
      getActiveViewOfType: vi.fn().mockReturnValue(null),
      getLeavesOfType: vi.fn().mockReturnValue([]),
      iterateAllLeaves: vi.fn(),
    },
    fileManager: {
      getNewFileParent: vi.fn().mockReturnValue({ path: "/" }),
    },
  };
}

const loadedPlugins: KanbanBoardPlugin[] = [];

async function makePlugin(app = makeApp(), { load = false } = {}) {
  const plugin = new (KanbanBoardPlugin as any)() as KanbanBoardPlugin;
  (plugin as any).app = app;
  if (load) {
    await plugin.onload();
    loadedPlugins.push(plugin);
  }
  return { plugin, app };
}

afterEach(() => {
  // Undo the monkey-around patch on the shared WorkspaceLeaf.prototype
  for (const plugin of loadedPlugins.splice(0)) {
    for (const [uninstall] of ((plugin as any).register as ReturnType<typeof vi.fn>).mock.calls) {
      uninstall();
    }
  }
});

describe("onload", () => {
  test("registers the view, commands, and settings tab", async () => {
    const { plugin } = await makePlugin(makeApp(), { load: true });
    expect((plugin as any).registerView).toHaveBeenCalledWith(
      KANBAN_VIEW_TYPE,
      expect.any(Function)
    );
    expect((plugin as any).addCommand).toHaveBeenCalledTimes(3);
    expect((plugin as any).addSettingTab).toHaveBeenCalled();
  });

  test("merges saved settings over defaults", async () => {
    const { plugin } = await makePlugin();
    ((plugin as any).loadData as ReturnType<typeof vi.fn>).mockResolvedValue({
      showCheckboxes: true,
    });
    await plugin.loadSettings();
    expect(plugin.settings.showCheckboxes).toBe(true);
    expect(plugin.settings.enterNewline).toBe(false);
    expect(plugin.settings.prependCards).toBe(false);
  });

  test("data.json from before the mobile Enter setting loads with it off", async () => {
    const { plugin } = await makePlugin();
    ((plugin as any).loadData as ReturnType<typeof vi.fn>).mockResolvedValue({
      showCheckboxes: false,
      enterNewline: true,
      prependCards: false,
      showArchive: true,
    });
    await plugin.loadSettings();
    expect(plugin.settings.mobileEnterNewline).toBe(false);
    expect(plugin.settings.enterNewline).toBe(true);
    expect(plugin.settings.showArchive).toBe(true);
  });
});

describe("checkIsKanban", () => {
  test("true when the metadata cache has the frontmatter key", async () => {
    const { plugin, app } = await makePlugin();
    app.metadataCache.getCache.mockReturnValue(KANBAN_CACHE);
    await expect((plugin as any).checkIsKanban("Board.md")).resolves.toBe(true);
    expect(app.vault.cachedRead).not.toHaveBeenCalled();
  });

  test("falls back to reading file content on cache miss", async () => {
    const { plugin, app } = await makePlugin();
    app.vault.getAbstractFileByPath.mockReturnValue(tfile("Board.md"));
    app.vault.cachedRead.mockResolvedValue(
      "---\nkanban-plugin: board\n---\n\n## A\n"
    );
    await expect((plugin as any).checkIsKanban("Board.md")).resolves.toBe(true);
  });

  test("recognizes CRLF and quoted board frontmatter on a cache miss", async () => {
    const { plugin, app } = await makePlugin();
    app.vault.getAbstractFileByPath.mockReturnValue(tfile("Board.md"));
    app.vault.cachedRead.mockResolvedValue(
      "---\r\nkanban-plugin: \"board\"\r\n---\r\n\r\n## A\r\n"
    );
    await expect((plugin as any).checkIsKanban("Board.md")).resolves.toBe(true);
  });

  test("accepts trailing spaces on frontmatter delimiters", async () => {
    const { plugin, app } = await makePlugin();
    app.vault.getAbstractFileByPath.mockReturnValue(tfile("Board.md"));
    app.vault.cachedRead.mockResolvedValue(
      "--- \nkanban-plugin: board\n--- \n\n## A\n"
    );
    await expect((plugin as any).checkIsKanban("Board.md")).resolves.toBe(true);
  });

  test("does not capture body text past a space-padded frontmatter closer", async () => {
    const { plugin, app } = await makePlugin();
    app.vault.getAbstractFileByPath.mockReturnValue(tfile("Note.md"));
    // "--- " closes the frontmatter; the body mention of kanban-plugin and
    // the later "---" rule must not be swept into the frontmatter capture.
    app.vault.cachedRead.mockResolvedValue(
      "---\ntitle: x\n--- \n\nkanban-plugin: board\n\n---\n"
    );
    await expect((plugin as any).checkIsKanban("Note.md")).resolves.toBe(false);
  });

  test("does not treat a frontmatter comment as a board declaration", async () => {
    const { plugin, app } = await makePlugin();
    app.vault.getAbstractFileByPath.mockReturnValue(tfile("Note.md"));
    app.vault.cachedRead.mockResolvedValue("---\n# kanban-plugin: board\n---\n");
    await expect((plugin as any).checkIsKanban("Note.md")).resolves.toBe(false);
  });

  test("false when content has no kanban frontmatter", async () => {
    const { plugin, app } = await makePlugin();
    app.vault.getAbstractFileByPath.mockReturnValue(tfile("Note.md"));
    app.vault.cachedRead.mockResolvedValue("---\ntags: [x]\n---\nJust a note\n");
    await expect((plugin as any).checkIsKanban("Note.md")).resolves.toBe(false);
  });

  test("false when the path does not resolve to a file", async () => {
    const { plugin } = await makePlugin();
    await expect((plugin as any).checkIsKanban("Missing.md")).resolves.toBe(false);
  });

  test("trusts the metadata cache for indexed non-board files without reading", async () => {
    const { plugin, app } = await makePlugin();
    app.vault.getAbstractFileByPath.mockReturnValue(tfile("Note.md"));
    app.vault.cachedRead.mockResolvedValue("---\nkanban-plugin: board\n---\n");
    // An indexed note with frontmatter that isn't ours. The cache is
    // authoritative, so the (contradicting) file content is never read.
    app.metadataCache.getCache.mockReturnValue({ frontmatter: { tags: ["x"] } });
    await expect((plugin as any).checkIsKanban("Note.md")).resolves.toBe(false);
    expect(app.vault.cachedRead).not.toHaveBeenCalled();
  });

  test("trusts the metadata cache for indexed files with no frontmatter", async () => {
    const { plugin, app } = await makePlugin();
    app.vault.getAbstractFileByPath.mockReturnValue(tfile("Note.md"));
    app.vault.cachedRead.mockResolvedValue("---\nkanban-plugin: board\n---\n");
    app.metadataCache.getCache.mockReturnValue({});
    await expect((plugin as any).checkIsKanban("Note.md")).resolves.toBe(false);
    expect(app.vault.cachedRead).not.toHaveBeenCalled();
  });
});

describe("setViewState redirect", () => {
  test("redirects markdown view state to the kanban view for board files", async () => {
    const { app } = await makePlugin(makeApp(), { load: true });
    app.metadataCache.getCache.mockReturnValue(KANBAN_CACHE);

    const leaf = new WorkspaceLeaf();
    await leaf.setViewState({ type: "markdown", state: { file: "Board.md" } });

    expect(leaf.lastViewState.type).toBe(KANBAN_VIEW_TYPE);
    expect(leaf.lastViewState.state.file).toBe("Board.md");
  });

  test("leaves non-board markdown files alone", async () => {
    await makePlugin(makeApp(), { load: true });

    const leaf = new WorkspaceLeaf();
    await leaf.setViewState({ type: "markdown", state: { file: "Note.md" } });

    expect(leaf.lastViewState.type).toBe("markdown");
  });

  test("an in-flight redirect never overwrites a newer navigation", async () => {
    const { app } = await makePlugin(makeApp(), { load: true });
    app.vault.getAbstractFileByPath.mockImplementation((p: string) => tfile(p));

    // "Board.md" is not indexed yet, so deciding requires a read we control.
    let releaseBoardRead!: (content: string) => void;
    app.vault.cachedRead.mockImplementation(
      (file: TFile) =>
        file.path === "Board.md"
          ? new Promise<string>((resolve) => {
              releaseBoardRead = resolve;
            })
          : Promise.resolve("Just a note\n")
    );

    const leaf = new WorkspaceLeaf();
    const first = leaf.setViewState({ type: "markdown", state: { file: "Board.md" } });
    const second = leaf.setViewState({ type: "markdown", state: { file: "Other.md" } });
    await second;

    expect(leaf.lastViewState.state.file).toBe("Other.md");

    // The slow read finishes last and must not resurrect the older request.
    releaseBoardRead("---\nkanban-plugin: board\n---\n");
    await first;

    expect(leaf.lastViewState.state.file).toBe("Other.md");
    expect(leaf.lastViewState.type).toBe("markdown");
  });

  test("leaves non-markdown view states alone", async () => {
    const { app } = await makePlugin(makeApp(), { load: true });
    app.metadataCache.getCache.mockReturnValue(KANBAN_CACHE);

    const leaf = new WorkspaceLeaf();
    await leaf.setViewState({ type: "graph", state: { file: "Board.md" } });

    expect(leaf.lastViewState.type).toBe("graph");
  });

  test("does not redirect when the file is already open as markdown (mode toggle)", async () => {
    const { app } = await makePlugin(makeApp(), { load: true });
    app.metadataCache.getCache.mockReturnValue(KANBAN_CACHE);

    const leaf = new WorkspaceLeaf();
    const mdView = new MarkdownView(leaf);
    mdView.file = tfile("Board.md");
    leaf.view = mdView;
    await leaf.setViewState({ type: "markdown", state: { file: "Board.md" } });

    expect(leaf.lastViewState.type).toBe("markdown");
  });

  test("unloading restores the original setViewState", async () => {
    const { plugin, app } = await makePlugin(makeApp(), { load: true });
    app.metadataCache.getCache.mockReturnValue(KANBAN_CACHE);

    for (const [uninstall] of ((plugin as any).register as ReturnType<typeof vi.fn>).mock.calls) {
      uninstall();
    }
    loadedPlugins.length = 0;

    const leaf = new WorkspaceLeaf();
    await leaf.setViewState({ type: "markdown", state: { file: "Board.md" } });
    expect(leaf.lastViewState.type).toBe("markdown");
  });
});

describe("toggleView", () => {
  test("switches a markdown view of a board file to the kanban view", async () => {
    const { plugin, app } = await makePlugin(makeApp(), { load: true });
    app.metadataCache.getCache.mockReturnValue(KANBAN_CACHE);

    const leaf = new WorkspaceLeaf();
    const mdView = new MarkdownView(leaf);
    mdView.file = tfile("Board.md");
    leaf.view = mdView;

    await (plugin as any).toggleView(leaf);

    expect(leaf.lastViewState).toEqual({
      type: KANBAN_VIEW_TYPE,
      state: { file: "Board.md" },
    });
  });

  test("switches a kanban view back to markdown, bypassing the redirect", async () => {
    const { plugin, app } = await makePlugin(makeApp(), { load: true });
    // Redirect would normally bounce this straight back to kanban
    app.metadataCache.getCache.mockReturnValue(KANBAN_CACHE);

    const leaf = new WorkspaceLeaf();
    const kanbanView = new KanbanView(leaf as any, plugin);
    (kanbanView as any).file = tfile("Board.md");
    leaf.view = kanbanView;

    await (plugin as any).toggleView(leaf);

    expect(leaf.lastViewState).toEqual({
      type: "markdown",
      state: { file: "Board.md" },
    });
  });
});

describe("the new board dialog", () => {
  async function dialog(app = makeApp()) {
    const { plugin } = await makePlugin(app, { load: true });
    const commands = ((plugin as any).addCommand as ReturnType<typeof vi.fn>).mock.calls.map(([c]) => c);
    commands.find((c) => c.id === "create-kanban-board").callback();
    const [modal] = Modal.instances;
    const el = modal.contentEl;
    const name = el.querySelector("input")!;
    return {
      app,
      name,
      folder: el.querySelector<HTMLButtonElement>(".kb-dialog-choice")!,
      error: () => el.querySelector(".kb-dialog-error")?.textContent,
      isOpen: () => modal.modalEl.isConnected,
      create: async (text = "") => {
        name.value = text;
        await fireEvent.keyDown(name, { key: "Enter" });
        await new Promise((r) => setTimeout(r, 0));
      },
      made: () => app.vault.create.mock.calls.map(([path]) => path),
    };
  }

  test("left as it is, makes a board of the default name and lists, and opens it", async () => {
    const d = await dialog();
    expect([d.name.placeholder, d.folder.textContent]).toEqual(["Kanban Board", "Vault root"]);
    await d.create();
    const [path, content] = d.app.vault.create.mock.calls[0];
    expect(path).toBe("Kanban Board.md");
    expect(content).toBe("---\nkanban-plugin: board\n---\n\n## To Do\n\n## In Progress\n\n## Done\n");
    expect(d.app.workspace.getLeaf().openFile).toHaveBeenCalled();
    expect(d.isOpen()).toBe(false);
  });

  test("numbers the default name when it is taken, whatever its case", async () => {
    const app = makeApp();
    app.vault.getAllLoadedFiles.mockReturnValue([{ path: "kanban board.md" }, { path: "Kanban Board 1.md" }]);
    const d = await dialog(app);
    await d.create();
    expect(d.made()).toEqual(["Kanban Board 2.md"]);
  });

  test("starts on the user's folder for new notes, and takes a name with or without .md", async () => {
    const app = makeApp();
    app.fileManager.getNewFileParent.mockReturnValue({ path: "Projects/Boards" });
    const d = await dialog(app);
    expect(d.folder.textContent).toBe("Projects/Boards");
    await d.create(" Roadmap.md ");
    expect(d.made()).toEqual(["Projects/Boards/Roadmap.md"]);
  });

  test("another folder can be chosen", async () => {
    const app = makeApp();
    const folder = (path: string) => Object.assign(new (TFolder as any)() as TFolder, { path });
    app.vault.getAllLoadedFiles.mockReturnValue([folder("/"), folder("Work"), tfile("Work/a.md"), folder("Home")]);
    const d = await dialog(app);
    d.folder.click();
    const picker = Modal.instances[1] as FuzzySuggestModal<string>;
    expect(picker.getItems().map((f) => picker.getItemText(f))).toEqual(["Vault root", "Home", "Work"]);
    picker.onChooseItem("Work", new MouseEvent("click"));
    expect(d.folder.textContent).toBe("Work");
    await d.create("Sprint");
    expect(d.made()).toEqual(["Work/Sprint.md"]);
  });

  test("says why a name will not do, and makes nothing", async () => {
    const app = makeApp();
    app.vault.getAllLoadedFiles.mockReturnValue([{ path: "roadmap.md" }]);
    const d = await dialog(app);
    for (const [name, why] of [["a/b", "cannot contain"], [".hidden", "start with a dot"], ["Roadmap", "already a file"]]) {
      await d.create(name);
      expect(d.error()).toContain(why);
    }
    app.vault.create.mockRejectedValueOnce(new Error("disk full"));
    await d.create("Fine");
    expect(d.error()).toBe("The board was not created: disk full");
    expect([d.isOpen(), d.name.value]).toEqual([true, "Fine"]);
  });
});

describe("saveSettings", () => {
  test("persists settings and notifies open kanban views", async () => {
    const { plugin, app } = await makePlugin();
    const leaf = new WorkspaceLeaf();
    const view = new KanbanView(leaf as any, plugin);
    const spy = vi.spyOn(view, "onSettingsChanged");
    leaf.view = view;
    app.workspace.getLeavesOfType.mockReturnValue([leaf]);

    await plugin.saveSettings();

    expect((plugin as any).saveData).toHaveBeenCalledWith(plugin.settings);
    expect(spy).toHaveBeenCalled();
  });
});

describe("onExternalSettingsChange", () => {
  test("takes settings synced from another device, and the next save keeps them", async () => {
    const { plugin, app } = await makePlugin();
    let disk: Record<string, unknown> = { showArchive: false };
    (plugin as any).loadData = vi.fn(async () => structuredClone(disk));
    (plugin as any).saveData = vi.fn(async (data: object) => { disk = structuredClone(data) as typeof disk; });
    await plugin.loadSettings();
    const leaf = new WorkspaceLeaf();
    const view = new KanbanView(leaf as any, plugin);
    const spy = vi.spyOn(view, "onSettingsChanged");
    leaf.view = view;
    app.workspace.getLeavesOfType.mockReturnValue([leaf]);

    disk = { ...disk, showArchive: true };
    await plugin.onExternalSettingsChange();
    expect(plugin.settings.showArchive).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    // Reading what sync wrote must not write it back.
    expect((plugin as any).saveData).not.toHaveBeenCalled();

    plugin.settings.showCheckboxes = true;
    await plugin.saveSettings();
    expect(disk).toMatchObject({ showArchive: true, showCheckboxes: true });
  });
});

describe("injectToggleButtons", () => {
  function markdownLeaf(app: ReturnType<typeof makeApp>, path: string) {
    const leaf = new WorkspaceLeaf();
    const mdView = new MarkdownView(leaf);
    mdView.file = tfile(path);
    leaf.view = mdView;
    app.workspace.iterateAllLeaves.mockImplementation((cb: (l: WorkspaceLeaf) => void) =>
      cb(leaf)
    );
    return { leaf, mdView };
  }

  test("adds a toggle action to markdown views of board files, exactly once", async () => {
    const { plugin, app } = await makePlugin();
    app.metadataCache.getCache.mockReturnValue(KANBAN_CACHE);
    const { mdView } = markdownLeaf(app, "Board.md");
    const addAction = vi.spyOn(mdView, "addAction");

    (plugin as any).injectToggleButtons();
    (plugin as any).injectToggleButtons();

    expect(addAction).toHaveBeenCalledTimes(1);
    expect(addAction).toHaveBeenCalledWith("columns-3", "Switch to kanban view", expect.any(Function));
    expect(mdView.containerEl.querySelectorAll("[data-kb-toggle]")).toHaveLength(1);
  });

  test("the action switches the leaf to the kanban view", async () => {
    const { plugin, app } = await makePlugin();
    app.metadataCache.getCache.mockReturnValue(KANBAN_CACHE);
    const { leaf, mdView } = markdownLeaf(app, "Board.md");

    (plugin as any).injectToggleButtons();
    await fireEvent.click(mdView.containerEl.querySelector("[data-kb-toggle]")!);

    expect(leaf.lastViewState).toMatchObject({ type: KANBAN_VIEW_TYPE, state: { file: "Board.md" } });
  });

  test("skips markdown views of non-board files", async () => {
    const { plugin, app } = await makePlugin();
    const { mdView } = markdownLeaf(app, "Note.md");

    (plugin as any).injectToggleButtons();

    expect(mdView.containerEl.querySelector("[data-kb-toggle]")).toBeNull();
  });

  test("removes the action once the view shows a file that is not a board", async () => {
    const { plugin, app } = await makePlugin();
    app.metadataCache.getCache.mockReturnValue(KANBAN_CACHE);
    const { mdView } = markdownLeaf(app, "Board.md");
    (plugin as any).injectToggleButtons();

    mdView.file = tfile("Note.md");
    app.metadataCache.getCache.mockReturnValue(null);
    (plugin as any).injectToggleButtons();

    expect(mdView.containerEl.querySelector("[data-kb-toggle]")).toBeNull();
  });

  test("unloading the plugin removes the action", async () => {
    const { plugin, app } = await makePlugin();
    app.metadataCache.getCache.mockReturnValue(KANBAN_CACHE);
    const { mdView } = markdownLeaf(app, "Board.md");
    (plugin as any).injectToggleButtons();

    plugin.onunload();

    expect(mdView.containerEl.querySelector("[data-kb-toggle]")).toBeNull();
  });
});

describe("saving when the app goes to the background", () => {
  const MD = "---\nkanban-plugin: board\n---\n\n## To Do\n- [ ] Task A\n";

  function boardView() {
    const view = new KanbanView({} as any, { settings: { ...DEFAULT_SETTINGS } } as any);
    (view as any).file = tfile("Board.md");
    view.setViewData(MD, true);
    return view;
  }

  /** Loads the plugin with `views` open; returns its handler for `event` on the document. */
  async function load(views: KanbanView[], event = "visibilitychange") {
    const app = makeApp();
    app.workspace.getLeavesOfType.mockImplementation((type: string) =>
      type === KANBAN_VIEW_TYPE ? views.map((view) => ({ view })) : []
    );
    const { plugin } = await makePlugin(app, { load: true });
    const calls = ((plugin as any).registerDomEvent as ReturnType<typeof vi.fn>).mock.calls;
    const handler = (type: string) => {
      const call = calls.find(([el, t]) => el === document && t === type);
      expect(call).toBeDefined();
      return call![2] as () => void;
    };
    return Object.assign(handler(event), { on: handler });
  }

  let visibility: DocumentVisibilityState = "visible";
  const visibilityState = vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  const save = vi.spyOn(TextFileView.prototype, "save");
  afterEach(() => {
    visibility = "visible";
    save.mockClear();
  });
  afterAll(() => {
    visibilityState.mockRestore();
    save.mockRestore();
  });

  test("writes a board with an unsaved change at once, and only once", async () => {
    const view = boardView();
    const requestSave = vi.spyOn(view, "requestSave");
    await fireEvent.click(view.contentEl.querySelector(".kb-add-lane-btn")!);
    expect(requestSave).toHaveBeenCalled();
    const onVisibility = await load([view]);

    visibility = "hidden";
    onVisibility();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.instances[0]).toBe(view);

    // Nothing new since: hidden again writes nothing.
    onVisibility();
    expect(save).toHaveBeenCalledTimes(1);
  });

  test("writes nothing for a board without unsaved changes", async () => {
    const onVisibility = await load([boardView()]);
    visibility = "hidden";
    onVisibility();
    expect(save).not.toHaveBeenCalled();
  });

  test("does nothing when the app becomes visible", async () => {
    const view = boardView();
    await fireEvent.click(view.contentEl.querySelector(".kb-add-lane-btn")!);
    const onVisibility = await load([view]);
    onVisibility();
    expect(save).not.toHaveBeenCalled();
  });

  test("a save the debounce ran clears the unsaved change", async () => {
    const view = boardView();
    await fireEvent.click(view.contentEl.querySelector(".kb-add-lane-btn")!);
    await view.save();
    save.mockClear();
    const onVisibility = await load([view]);
    visibility = "hidden";
    onVisibility();
    expect(save).not.toHaveBeenCalled();
  });

  test("Android's pause writes a board with an unsaved change at once", async () => {
    const view = boardView();
    await fireEvent.click(view.contentEl.querySelector(".kb-add-lane-btn")!);
    const onPause = await load([view], "pause");
    // Capacitor's pause comes while the document still reports visible.
    onPause();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.instances[0]).toBe(view);
  });

  test("pause writes nothing for a board without unsaved changes", async () => {
    const onPause = await load([boardView()], "pause");
    onPause();
    expect(save).not.toHaveBeenCalled();
  });

  test("hidden after pause writes nothing more", async () => {
    const view = boardView();
    await fireEvent.click(view.contentEl.querySelector(".kb-add-lane-btn")!);
    const onPause = await load([view], "pause");
    const onVisibility = onPause.on("visibilitychange");
    onPause();
    visibility = "hidden";
    onVisibility();
    expect(save).toHaveBeenCalledTimes(1);
  });
});
