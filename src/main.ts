import { Plugin, WorkspaceLeaf, TFile, MarkdownView, ViewState } from "obsidian";
import { around } from "monkey-around";
import { KanbanView, KANBAN_VIEW_TYPE } from "./KanbanView";
import { KBSettingTab, DEFAULT_SETTINGS } from "./settings";
import { DEFAULT_BOARD_NAME, availablePath } from "./paths";
import type { KBSettings } from "./settings";
import { AddCardModal } from "./AddCardModal";
import { NewBoardModal } from "./NewBoardModal";
import { addCardToMarkdown, listTargets, rememberList } from "./addCard";
import type { LastLists, ListTarget } from "./addCard";
import { parseBoard } from "./parser";

const LAST_LISTS_KEY = "minimalist-kanban-last-lists";

/**
 * Parts of Obsidian that are not in the typings for `minAppVersion`, so each is
 * used only if it is there.
 */
interface OptionalApp {
  /** Public from 1.8.7. Kept on the device, per vault, and not synced. */
  loadLocalStorage?(key: string): unknown;
  saveLocalStorage?(key: string, data: unknown): void;
  /**
   * The menu of the app's icon on the phone's home screen. Internal; the
   * daily note's entry there is made with it. Null on desktop.
   */
  mobileQuickActions?: {
    registerQuickAction?(id: string, action: { title: string; iconName: string; callback: () => void }): void;
    unregisterQuickAction?(id: string): void;
  } | null;
}

/** Moves a header button before its neighbours, unless it is there already. */
function keepLeftmost(button: Element) {
  const { parentElement } = button;
  if (parentElement?.firstElementChild !== button) parentElement?.prepend(button);
}

export default class KanbanBoardPlugin extends Plugin {
  settings: KBSettings = { ...DEFAULT_SETTINGS };
  private bypassRedirectLeaves = new WeakSet<WorkspaceLeaf>();
  /** Most recent intercepted setViewState request per leaf; see patchSetViewState. */
  private redirectSeq = new WeakMap<WorkspaceLeaf, number>();
  /** Text left in the "Add card" dialog when it was closed without adding it. */
  addCardDraft = "";

  async onload() {
    await this.loadSettings();
    this.addSettingTab(new KBSettingTab(this.app, this));

    this.registerView(KANBAN_VIEW_TYPE, (leaf) => new KanbanView(leaf, this));

    this.addCommand({
      id: "create-kanban-board",
      name: "Create new kanban board",
      callback: () => this.openNewBoard(),
    });

    this.addCommand({
      id: "toggle-kanban-view",
      name: "Toggle kanban/Markdown view",
      checkCallback: (checking) => {
        const kanbanView = this.app.workspace.getActiveViewOfType(KanbanView);
        if (kanbanView) {
          if (!checking) void this.toggleView(kanbanView.leaf);
          return true;
        }

        const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (mdView) {
          const file = mdView.file;
          if (file && this.isKanbanFileSync(file.path)) {
            if (!checking) void this.toggleView(mdView.leaf);
            return true;
          }
        }

        return false;
      },
    });

    this.addCommand({
      id: "add-card",
      name: "Add card",
      callback: () => this.openAddCard(),
    });
    this.addHomeScreenAction();

    this.patchSetViewState();
    // Android may kill an app in the background at any time, and a change
    // made just before the user switched away is still waiting out
    // requestSave()'s 2s debounce. Write it as the app is hidden instead
    // (Obsidian 1.15+ does this itself; older versions do not). Only the main
    // window's document is watched: a phone has no other window, and a
    // desktop popout hidden on its own is not at risk of being killed.
    const doc = this.app.workspace.containerEl.ownerDocument;
    this.registerDomEvent(doc, "visibilitychange", () => {
      if (doc.visibilityState === "hidden") this.saveBoardsNow();
    });
    // On Android, Capacitor dispatches `pause` on the document as the app
    // leaves the foreground (the Activity's onPause), 0.4-1.3s before the
    // WebView reports it hidden (measured in the emulator); a kill in
    // between would lose the change. Save then too: the hidden that follows
    // finds nothing pending. The event never fires on desktop.
    this.registerDomEvent(doc, "pause" as keyof DocumentEventMap, () => this.saveBoardsNow());
    this.registerEvent(
      this.app.workspace.on("layout-change", () => this.injectToggleButtons())
    );
  }

  async loadSettings() {
    const saved = (await this.loadData()) as Partial<KBSettings> | undefined;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, saved);
  }

  /**
   * data.json changed on disk: Sync brought another device's settings. Without
   * this they would go unseen until a restart, and the next change made here
   * would write the old ones back over them. (Obsidian calls it from 1.5.7.)
   */
  async onExternalSettingsChange() {
    await this.loadSettings();
    this.pushSettings();
  }

  async saveSettings() {
    await this.saveData(this.settings);
    this.pushSettings();
  }

  /** Hands the current settings to every open board. */
  private pushSettings() {
    this.app.workspace.getLeavesOfType(KANBAN_VIEW_TYPE).forEach((leaf) => {
      if (leaf.view instanceof KanbanView) {
        leaf.view.onSettingsChanged();
      }
    });
  }

  /** Writes every open board's pending change now; see saveNow(). */
  saveBoardsNow() {
    for (const leaf of this.app.workspace.getLeavesOfType(KANBAN_VIEW_TYPE)) {
      if (leaf.view instanceof KanbanView) void leaf.view.saveNow();
    }
  }

  private get optionalApp(): OptionalApp {
    return this.app;
  }

  private openAddCard() {
    new AddCardModal(this.app, this).open();
  }

  /** "Add card" in the menu a long press on Obsidian's icon opens. */
  private addHomeScreenAction() {
    const id = "minimalist-kanban-add-card";
    const actions = this.optionalApp.mobileQuickActions;
    if (typeof actions?.registerQuickAction !== "function") return;
    try {
      actions.registerQuickAction(id, {
        title: "Add card",
        iconName: "plus",
        // Chosen while Obsidian was closed, it can come before the workspace.
        callback: () => this.app.workspace.onLayoutReady(() => this.openAddCard()),
      });
      this.register(() => {
        // Under desktop's mobile emulation there is no app to take it out of,
        // and this throws, which would leave the plugin half unloaded.
        try {
          actions.unregisterQuickAction?.(id);
        } catch { /* nothing was registered */ }
      });
    } catch (err) {
      console.warn("Minimalist Kanban: no home screen action", err);
    }
  }

  lastLists(): LastLists {
    const saved = this.optionalApp.loadLocalStorage?.(LAST_LISTS_KEY);
    return saved && typeof saved === "object" ? saved : {};
  }

  private openBoards(path: string): KanbanView[] {
    return this.app.workspace
      .getLeavesOfType(KANBAN_VIEW_TYPE)
      .map((leaf) => leaf.view)
      .filter((view): view is KanbanView => view instanceof KanbanView && view.file?.path === path);
  }

  /** Every list of every board in the vault; an open board's as it is on screen. */
  async boardLists(): Promise<ListTarget[]> {
    const files = this.app.vault
      .getMarkdownFiles()
      .filter((file) => this.isKanbanFileSync(file.path))
      .sort((a, b) => a.path.localeCompare(b.path));
    return listTargets(
      await Promise.all(
        files.map(async (file) => ({
          path: file.path,
          board: this.openBoards(file.path)[0]?.board ?? parseBoard(await this.app.vault.cachedRead(file)),
        }))
      )
    );
  }

  /**
   * Adds a card to a list and saves it. An open board can have changes that
   * are not in the file yet (requestSave() waits 2s), so the card goes through
   * the board; the same goes for an editor with the file open, which is saved
   * first. Throws if the list is gone or the file cannot be written.
   */
  async addCard(target: ListTarget, title: string) {
    const views = this.openBoards(target.path);
    const view = views.find((v) => v.hasUnsavedChange) ?? views[0];
    if (view) {
      await view.addCard(target, title);
    } else {
      const file = this.app.vault.getAbstractFileByPath(target.path);
      if (!(file instanceof TFile)) throw new Error(`${target.path} no longer exists.`);
      for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
        if (leaf.view instanceof MarkdownView && leaf.view.file?.path === file.path) await leaf.view.save();
      }
      await this.app.vault.process(file, (markdown) =>
        addCardToMarkdown(markdown, target, title, this.settings.prependCards)
      );
    }
    this.optionalApp.saveLocalStorage?.(LAST_LISTS_KEY, rememberList(this.lastLists(), target));
  }

  private patchSetViewState() {
    const isBypassed = (leaf: WorkspaceLeaf) => this.bypassRedirectLeaves.has(leaf);
    const checkIsKanban = (path: string) => this.checkIsKanban(path);

    // Deciding whether to redirect can require reading the file, so two view
    // state changes for the same leaf can finish out of order and let an
    // older navigation land on top of a newer one. Each interception takes a
    // token; a request that is no longer the leaf's latest is abandoned.
    const claimLeaf = (leaf: WorkspaceLeaf) => {
      const token = (this.redirectSeq.get(leaf) ?? 0) + 1;
      this.redirectSeq.set(leaf, token);
      return token;
    };
    const stillCurrent = (leaf: WorkspaceLeaf, token: number) =>
      this.redirectSeq.get(leaf) === token;

    type SetViewStateFn = (viewState: ViewState, eState?: unknown) => Promise<void>;

    // monkey-around chains correctly if other plugins patch the same
    // method, regardless of install/uninstall order
    this.register(
      around(WorkspaceLeaf.prototype as unknown as { setViewState: SetViewStateFn }, {
        setViewState(original: SetViewStateFn): SetViewStateFn {
          return async function (
            this: WorkspaceLeaf,
            state: ViewState,
            eState?: unknown
          ): Promise<void> {
            const token = claimLeaf(this);
            if (
              !isBypassed(this) &&
              state.type === "markdown" &&
              state.state?.file
            ) {
              // Don't redirect if already viewing this file as markdown
              // (e.g. toggling source/reading mode)
              const currentFile =
                this.view instanceof MarkdownView ? this.view.file?.path : undefined;
              const alreadyMarkdown =
                this.view instanceof MarkdownView &&
                currentFile === state.state.file;

              if (!alreadyMarkdown) {
                const isKanban = await checkIsKanban(state.state.file as string);
                // A newer request for this leaf started while we were
                // deciding; applying ours now would undo it.
                if (!stillCurrent(this, token)) return;
                if (isKanban) {
                  const newState: ViewState = { ...state, type: KANBAN_VIEW_TYPE };
                  return original.call(this, newState, eState);
                }
              }
            }
            return original.call(this, state, eState);
          };
        },
      })
    );
  }

  private isKanbanFileSync(path: string): boolean {
    const cache = this.app.metadataCache.getCache(path);
    return cache?.frontmatter?.["kanban-plugin"] === "board";
  }

  private async checkIsKanban(path: string): Promise<boolean> {
    if (this.isKanbanFileSync(path)) return true;

    // A file the vault has indexed has known frontmatter, so the answer is
    // already no. Only unindexed files — just created, or opened before the
    // vault finished loading — need the read below. That matters because
    // this sits in front of every markdown navigation: without it, opening
    // any ordinary note awaits a full read of its contents.
    if (this.app.metadataCache.getCache(path)) return false;

    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return false;

    try {
      const content = await this.app.vault.cachedRead(file);
      // Delimiters tolerate trailing spaces; otherwise the lazy match could
      // run past an unrecognized closer and capture body text as frontmatter.
      const fm = content.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
      return /(?:^|\r?\n)kanban-plugin\s*:\s*(?:board|"board"|'board')\s*(?=\r?$|\r?\n)/.test(
        fm?.[1] ?? ""
      );
    } catch {
      return false;
    }
  }

  /**
   * Gives the Markdown view of a board a "Switch to kanban view" action, and
   * takes it away from a Markdown view that has since moved on to a file that
   * is not a board. Runs on every layout change, so it must be idempotent.
   *
   * The switch is kept leftmost in both views. addAction() puts each button
   * before the ones there, and Obsidian adds the bookmark after a board view
   * has made its switch but before a Markdown view is given one, so the two
   * would trade places on every switch. (The bookmark is added on this same
   * event, by a handler registered before ours.)
   */
  private injectToggleButtons() {
    this.app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
      const view = leaf.view;
      if (view instanceof KanbanView) keepLeftmost(view.toggleEl);
      if (!(view instanceof MarkdownView)) return;
      const existing = view.containerEl.querySelector("[data-kb-toggle]");
      const file = view.file;
      if (!file || !this.isKanbanFileSync(file.path)) {
        existing?.remove();
        return;
      }
      if (existing) {
        keepLeftmost(existing);
        return;
      }

      // addAction draws it as the view's own actions are drawn (a
      // `clickable-icon view-action` button), which a hand-made element
      // missed: it sat higher than its neighbours, in link colour.
      const btn = view.addAction("columns-3", "Switch to kanban view", () => {
        void this.toggleView(leaf);
      });
      btn.setAttribute("data-kb-toggle", "1");
    });
  }

  onunload() {
    this.app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
      if (leaf.view instanceof MarkdownView) {
        leaf.view.containerEl.querySelector("[data-kb-toggle]")?.remove();
      }
    });
  }

  async toggleViewFromView(view: KanbanView) {
    await this.toggleView(view.leaf);
  }

  private async toggleView(leaf: WorkspaceLeaf) {
    const view = leaf.view;
    const file = view instanceof KanbanView ? view.file
      : view instanceof MarkdownView ? view.file
      : undefined;
    if (!file) return;

    const isKanban = view instanceof KanbanView;

    this.bypassRedirectLeaves.add(leaf);
    try {
      if (isKanban) {
        await leaf.setViewState({
          type: "markdown",
          state: { file: file.path },
        });
      } else {
        await leaf.setViewState({
          type: KANBAN_VIEW_TYPE,
          state: { file: file.path },
        });
      }
    } finally {
      this.bypassRedirectLeaves.delete(leaf);
    }
  }

  /** Asks for a name and a folder first; see NewBoardModal. */
  private openNewBoard() {
    // The user's "default location for new notes" setting.
    const { path } = this.app.fileManager.getNewFileParent("");
    new NewBoardModal(this.app, path === "/" ? "" : path, (folder, name) =>
      this.createNewBoard(folder, name)
    ).open();
  }

  private async createNewBoard(folder: string, name: string) {
    const content =
      "---\nkanban-plugin: board\n---\n\n## To Do\n\n## In Progress\n\n## Done\n";
    const path = availablePath(this.app.vault, folder, name || DEFAULT_BOARD_NAME);
    const file = await this.app.vault.create(path, content);
    await this.app.workspace.getLeaf(false).openFile(file);
  }
}
