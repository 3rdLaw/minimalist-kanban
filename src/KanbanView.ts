import { Notice, TextFileView, TFile, WorkspaceLeaf } from "obsidian";
import { flushSync, mount, unmount } from "svelte";
import type { Board } from "./types";
import type KanbanBoardPlugin from "./main";
import { ListGoneError, findList } from "./addCard";
import type { ListTarget } from "./addCard";
import { parseBoard, serializeBoard } from "./parser";
import { reactive } from "./reactive.svelte";
import { reconcileIds } from "./reconcile";
import { getSortable } from "./sortable";
import BoardComponent from "./Board.svelte";

export const KANBAN_VIEW_TYPE = "kanban-board";

const CLOSED_BEFORE_ADDED = "The board was closed before this was added.";

interface BoardProps {
  // `mount()` types its props bag as an index-signature record, and Board.svelte
  // has a plain-JS script so it contributes no prop types of its own.
  [key: string]: unknown;
  board: Board;
  settings: KanbanBoardPlugin["settings"];
  app: KanbanView["app"];
  viewComponent: KanbanView;
  filePath: string;
  onChange: (updatedBoard: Board) => void;
}

interface BoardExports {
  externalUpdate: () => void;
  commitEdits: () => void;
  addCard: (laneId: string, title: string) => void;
}

/** Text the user has typed into the board but not yet committed. */
interface Draft {
  el: HTMLTextAreaElement | HTMLInputElement;
  label: string;
  text: string;
}

export class KanbanView extends TextFileView {
  board: Board = { lanes: [], archive: [] };
  private plugin: KanbanBoardPlugin;
  private component: BoardExports | null = null;
  private props: BoardProps | null = null;
  /** A change requestSave() has been asked to write and save() has not run since. */
  private unsaved = false;

  /** The header button that switches to Markdown. */
  readonly toggleEl: HTMLElement;

  get hasUnsavedChange(): boolean {
    return this.unsaved;
  }

  constructor(leaf: WorkspaceLeaf, plugin: KanbanBoardPlugin) {
    super(leaf);
    this.plugin = plugin;
    this.toggleEl = this.addAction("file-text", "Toggle markdown view", () => {
      void this.plugin.toggleViewFromView(this);
    });
    this.toggleEl.setAttribute("data-kb-toggle", "1");
  }

  getViewType(): string {
    return KANBAN_VIEW_TYPE;
  }

  getDisplayText(): string {
    return this.file?.basename ?? "Kanban Board";
  }

  getIcon(): string {
    return "columns-3";
  }

  getViewData(): string {
    return serializeBoard(this.board);
  }

  /**
   * Obsidian calls this on open (`clear` true) and whenever the file changes
   * underneath the view (`clear` false) — an external edit or a Sync pull.
   * For the latter, if the lanes are unchanged the new board is swapped into
   * the mounted component so the inputs the user is typing in, their focus
   * and the mobile keyboard all survive. Otherwise it remounts, and any
   * uncommitted text whose input was destroyed is handed back in a Notice.
   */
  setViewData(data: string, clear: boolean): void {
    if (this.unsaved) this.alignMergeBase();
    const next = parseBoard(data);
    const drafts = this.collectDrafts();
    const Sortable = getSortable();
    const dragging = Sortable.dragged != null || Sortable.active != null;

    if (!clear && this.component && this.props && !dragging && reconcileIds(this.board, next)) {
      this.props.board = next;
      this.board = this.props.board;
      this.component.externalUpdate();
    } else {
      this.board = next;
      this.renderBoard();
    }
    flushSync();
    // `clear` is a file being opened in this view: Obsidian only calls
    // clear() first when the previous file had unsaved changes.
    this.rescueDrafts(
      drafts,
      clear ? CLOSED_BEFORE_ADDED : "This board changed on disk while you were typing."
    );
  }

  /**
   * When the file changes under an unsaved edit, Obsidian works out the edit
   * by comparing the board's text with the file's as last read, and applies
   * it to the new text. A board writes some lines differently from how it
   * read them (`- a` as `- [ ] a`), and those would count as edits: enough of
   * them, and the other change is overwritten. So the text to compare with is
   * the file's as the board would write it.
   *
   * It is the file's, not the board's: save() writes nothing when the board's
   * text equals it. The field is not in Obsidian's API; without it this does
   * nothing.
   */
  private alignMergeBase() {
    const view = this as { lastSavedData?: unknown };
    if (typeof view.lastSavedData === "string") {
      view.lastSavedData = serializeBoard(parseBoard(view.lastSavedData));
    }
  }

  /** Every write goes through here: the debounced one, saveNow(), and Obsidian's own. */
  save(clear?: boolean): Promise<void> {
    this.unsaved = false;
    return super.save(clear);
  }

  /**
   * Writes a change still waiting out requestSave()'s 2s debounce now, and
   * does nothing if there is none. The plugin calls it when the app goes to
   * the background, where Android may kill it before the debounce runs out.
   * It is the same save() the debounce would run, so it writes the same
   * text; when the debounce does run out, save() finds nothing new to write.
   */
  saveNow(): Promise<void> {
    return this.unsaved ? this.save() : Promise.resolve();
  }

  /**
   * Adds a card as the board's own add-card box does, and writes it at once.
   * The board stays mounted, so text being typed on it stays too.
   */
  async addCard(target: ListTarget, title: string): Promise<void> {
    const lane = findList(this.board, target);
    if (!lane || !this.component) throw new ListGoneError(target);
    this.component.addCard(lane.id, title);
    flushSync();
    // The card is on the board now. If writing it fails, Obsidian has said so
    // and kept a backup, and the board's next save writes it.
    await this.saveNow().catch(() => {});
  }

  /**
   * Obsidian calls this when the view moves to another file, from inside
   * save(): the text it writes has already been taken from the board, so an
   * edit committed now would not reach the file it was typed for. Open
   * editors are handed back instead.
   */
  clear(): void {
    this.teardown(false);
    this.board = { lanes: [], archive: [] };
  }

  /**
   * The view is closing (its tab closed, or the Markdown toggle). An open
   * card or list-name edit is committed, as Done would, and written now,
   * before the next view reads the file. Only what cannot be committed (a
   * half-typed add-card box) is handed back.
   */
  async onClose(): Promise<void> {
    this.teardown(true);
    // A failed write has already been reported by Obsidian's own notice,
    // which also keeps a backup of the text; closing goes on regardless.
    if (this.unsaved) await this.save().catch(() => {});
  }

  /**
   * Unmounts outside the normal render cycle. With `commit`, open inline
   * editors are committed first, while the component can still save, and
   * flushed so they are gone before the inputs are collected; otherwise any
   * text still in an input is handed back rather than lost.
   */
  private teardown(commit: boolean) {
    if (commit && this.component) {
      this.component.commitEdits();
      flushSync();
    }
    const drafts = this.collectDrafts();
    this.destroyComponent();
    this.rescueDrafts(drafts, CLOSED_BEFORE_ADDED);
  }

  /**
   * Obsidian calls this when the open file is renamed or moved; the view
   * keeps its content, so the mounted board (and any text being typed in it)
   * stays. Links and new notes resolve against the board's path, so the new
   * one is handed down to it.
   */
  async onRename(file: TFile): Promise<void> {
    await super.onRename(file);
    if (this.props) this.props.filePath = file.path;
  }

  onSettingsChanged() {
    if (this.props) {
      this.props.settings = this.plugin.settings;
    }
  }

  private renderBoard() {
    this.destroyComponent();
    this.contentEl.empty();
    this.contentEl.addClass("kb-view");

    const props: BoardProps = reactive<BoardProps>({
      board: this.board,
      settings: this.plugin.settings,
      app: this.app,
      viewComponent: this,
      filePath: this.file?.path || "",
      onChange: (updatedBoard: Board) => {
        // A component being torn down can still fire: removing a focused
        // input blurs it, which commits an inline edit. Its board is the one
        // being replaced, so accepting it would put the old board back on
        // disk over the change that caused the remount.
        if (this.props !== props) return;
        this.board = updatedBoard;
        if (!this.unsaved) this.alignMergeBase();
        this.unsaved = true;
        this.requestSave();
      },
    });
    this.props = props;

    this.component = mount(BoardComponent, {
      target: this.contentEl,
      props: this.props,
    }) as unknown as BoardExports;
  }

  private collectDrafts(): Draft[] {
    const drafts: Draft[] = [];
    this.contentEl
      .querySelectorAll<HTMLTextAreaElement | HTMLInputElement>("[data-draft-label]")
      .forEach((el) => {
        const text = el.value.trim();
        if (text && text !== (el.dataset.draftOriginal ?? "").trim()) {
          drafts.push({ el, label: el.dataset.draftLabel ?? "", text });
        }
      });
    return drafts;
  }

  /**
   * Shows any draft whose input no longer exists, in a Notice that only its
   * own Dismiss button closes: it holds the only copy of the text.
   */
  private rescueDrafts(drafts: Draft[], intro: string) {
    const lost = drafts.filter((d) => !this.contentEl.contains(d.el));
    if (lost.length === 0) return;

    // Built as a fragment rather than by filling `noticeEl`, which is
    // deprecated, while its replacement `messageEl` needs Obsidian 1.8.7.
    const fragment = createFragment();
    const el = fragment.createDiv({ cls: "kb-draft-notice" });
    // Obsidian hides a notice on any click inside it; this one must survive
    // selecting its text or a stray tap. (Swipe-to-dismiss on phones remains.)
    el.addEventListener("click", (e) => e.stopPropagation());
    el.createDiv().textContent = `${intro} Unsaved text:`;
    for (const draft of lost) {
      const row = el.createDiv({ cls: "kb-draft-row" });
      row.createSpan().textContent = `${draft.label}: ${draft.text}`;
      const btn = row.createEl("button", { cls: "kb-draft-copy" });
      btn.textContent = "Copy";
      btn.addEventListener("click", () => {
        navigator.clipboard.writeText(draft.text).then(
          () => { btn.textContent = "Copied"; },
          () => { btn.textContent = "Copy failed — select the text"; }
        );
      });
    }
    const dismiss = el.createEl("button", { cls: "kb-draft-dismiss" });
    dismiss.textContent = "Dismiss";
    const notice = new Notice(fragment, 0);
    dismiss.addEventListener("click", () => notice.hide());
  }

  private destroyComponent() {
    if (this.component) {
      // Cleared first, so the dying component's onChange is ignored.
      this.props = null;
      const component = this.component;
      this.component = null;
      void unmount(component);
    }
  }
}
