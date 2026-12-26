import { Modal, Notice, Platform } from "obsidian";
import type { App } from "obsidian";
import { ListGoneError, startingList, targetLabel } from "./addCard";
import type { ListTarget } from "./addCard";
import { enterAddsNewline, isSubmitKey } from "./enterKey";
import { LinkSuggest } from "./LinkSuggest";
import type KanbanBoardPlugin from "./main";
import { Picker } from "./Picker";

/** The "Add card" dialog: a text box and the list the card goes to. */
export class AddCardModal extends Modal {
  private plugin: KanbanBoardPlugin;
  private textEl!: HTMLTextAreaElement;
  private listEl!: HTMLButtonElement;
  private addEl!: HTMLButtonElement;
  private errorEl!: HTMLElement;
  private linkSuggest!: LinkSuggest;
  private targets: ListTarget[] = [];
  private target: ListTarget | null = null;
  /** The boards are being read, or a card saved: Add waits for neither twice. */
  private loading: Promise<void> = Promise.resolve();
  private saving = false;

  constructor(app: App, plugin: KanbanBoardPlugin) {
    super(app);
    this.plugin = plugin;
  }

  onOpen() {
    const { contentEl, plugin } = this;
    const newline = enterAddsNewline(plugin.settings, Platform.isMobile);
    this.modalEl.addClass("kb-add-card");
    this.titleEl.setText("Add card");

    this.textEl = contentEl.createEl("textarea", {
      cls: "kb-dialog-text",
      attr: { rows: 3, "aria-label": "Card text", enterkeyhint: newline ? "enter" : "send", dir: "auto" },
    });
    // Text left when the dialog was last closed without adding it.
    this.textEl.value = plugin.addCardDraft;
    this.textEl.addEventListener("keydown", (e) => {
      if (e.isComposing || this.linkSuggest.handleKeydown(e)) return;
      if (isSubmitKey(e, newline)) {
        e.preventDefault();
        void this.submit();
      }
    });

    const row = contentEl.createDiv({ cls: "kb-dialog-row" });
    row.createSpan({ text: "Add to" });
    this.listEl = row.createEl("button", { cls: "kb-dialog-choice", text: "…" });
    this.listEl.disabled = true;
    this.listEl.addEventListener("click", () => this.chooseList());

    this.errorEl = contentEl.createDiv({ cls: "kb-dialog-error", attr: { role: "alert" } });

    const footer = contentEl.createDiv({ cls: "kb-dialog-footer" });
    this.addEl = footer.createEl("button", { cls: "mod-cta", text: "Add" });
    this.addEl.addEventListener("click", () => void this.submit());

    this.linkSuggest = new LinkSuggest(this.app, "");
    this.linkSuggest.attach(this.textEl);
    this.loading = this.loadLists();
    this.focusText();
  }

  /** Escape and Android's back button close the link suggestions first. */
  close() {
    if (this.linkSuggest?.isShowing) this.linkSuggest.close();
    else super.close();
  }

  onClose() {
    this.plugin.addCardDraft = this.textEl.value.trim() ? this.textEl.value : "";
    this.linkSuggest.destroy();
    this.contentEl.empty();
  }

  private focusText() {
    this.textEl.focus();
    const end = this.textEl.value.length;
    this.textEl.setSelectionRange(end, end);
  }

  private async loadLists() {
    this.targets = await this.plugin.boardLists();
    const active = this.app.workspace.getActiveFile()?.path ?? null;
    this.setTarget(startingList(this.targets, active, this.plugin.lastLists()));
    if (this.targets.length === 0) {
      this.showError("There is no kanban board with a list to add to.");
    }
  }

  private setTarget(target: ListTarget | null) {
    this.target = target;
    this.listEl.setText(target ? targetLabel(target) : "Choose a list");
    this.listEl.disabled = this.targets.length === 0;
    this.addEl.disabled = this.targets.length === 0;
    if (target) this.linkSuggest.setSourcePath(target.path);
  }

  private showError(message: string) {
    this.errorEl.setText(message);
    // Closed while the card was being saved: say it where it can be seen.
    if (message && !this.modalEl.isConnected) new Notice(message);
  }

  private chooseList() {
    const pick = (target: ListTarget) => {
      this.setTarget(target);
      this.showError("");
    };
    new Picker(this.app, "Choose a list", this.targets, targetLabel, pick, () => this.focusText()).open();
  }

  private async submit() {
    if (!this.textEl.value.trim()) {
      this.focusText();
      return;
    }
    if (this.saving) return;
    this.saving = true;
    try {
      await this.loading;
      if (this.targets.length === 0) return;
      if (!this.target) {
        this.chooseList();
        return;
      }
      // As it is now: more may have been typed while the lists were read.
      // From here on it is being written, and anything typed would be lost.
      const text = this.textEl.value;
      if (!text.trim()) return;
      this.textEl.readOnly = true;
      await this.plugin.addCard(this.target, text.trim());
      this.textEl.value = "";
      this.linkSuggest.close();
      // Closed meanwhile, the dialog kept the text as the draft. By now that
      // may be another card's.
      if (this.plugin.addCardDraft === text) this.plugin.addCardDraft = "";
      if (this.modalEl.isConnected) this.close();
    } catch (err) {
      // The text stays, here or as the draft if the dialog is gone already.
      if (err instanceof ListGoneError) {
        this.targets = await this.plugin.boardLists();
        this.setTarget(null);
      }
      this.showError(
        err instanceof ListGoneError
          ? err.message
          : `The card was not saved: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      this.textEl.readOnly = false;
      this.saving = false;
    }
  }
}
