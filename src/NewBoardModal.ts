import { Modal, TFolder } from "obsidian";
import type { App } from "obsidian";
import { DEFAULT_BOARD_NAME, boardNameProblem } from "./paths";
import { Picker } from "./Picker";

const folderLabel = (path: string) => path || "Vault root";

/**
 * Asks what to call a new board and where to put it. Both can be left as they
 * are: the default name, in the folder Obsidian puts new notes in.
 */
export class NewBoardModal extends Modal {
  private nameEl!: HTMLInputElement;
  private folderEl!: HTMLButtonElement;
  private errorEl!: HTMLElement;
  private creating = false;

  constructor(
    app: App,
    /** The folder's path; "" is the vault's root. */
    private folder: string,
    private create: (folder: string, name: string) => Promise<void>
  ) {
    super(app);
  }

  onOpen() {
    const { contentEl } = this;
    this.modalEl.addClass("kb-new-board");
    this.titleEl.setText("New kanban board");

    this.nameEl = contentEl.createEl("input", {
      type: "text",
      cls: "kb-dialog-text",
      attr: { placeholder: DEFAULT_BOARD_NAME, "aria-label": "Board name", enterkeyhint: "done", dir: "auto" },
    });
    this.nameEl.addEventListener("input", () => this.errorEl.setText(""));
    this.nameEl.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      void this.submit();
    });

    const row = contentEl.createDiv({ cls: "kb-dialog-row" });
    row.createSpan({ text: "Folder" });
    this.folderEl = row.createEl("button", { cls: "kb-dialog-choice", text: folderLabel(this.folder) });
    this.folderEl.addEventListener("click", () => this.chooseFolder());

    this.errorEl = contentEl.createDiv({ cls: "kb-dialog-error", attr: { role: "alert" } });

    const footer = contentEl.createDiv({ cls: "kb-dialog-footer" });
    footer
      .createEl("button", { cls: "mod-cta", text: "Create" })
      .addEventListener("click", () => void this.submit());

    this.nameEl.focus();
  }

  onClose() {
    this.contentEl.empty();
  }

  private chooseFolder() {
    const folders = this.app.vault
      .getAllLoadedFiles()
      .filter((file) => file instanceof TFolder)
      .map(({ path }) => (path === "/" ? "" : path))
      .sort((a, b) => a.localeCompare(b));
    const pick = (path: string) => {
      this.folder = path;
      this.folderEl.setText(folderLabel(path));
      this.errorEl.setText("");
    };
    new Picker(this.app, "Choose a folder", folders, folderLabel, pick, () => this.nameEl.focus()).open();
  }

  private async submit() {
    if (this.creating) return;
    const name = this.nameEl.value.trim().replace(/\.md$/i, "");
    const problem = boardNameProblem(this.app.vault, this.folder, name);
    if (problem) {
      this.errorEl.setText(problem);
      this.nameEl.focus();
      return;
    }
    this.creating = true;
    try {
      await this.create(this.folder, name);
      this.close();
    } catch (err) {
      this.errorEl.setText(`The board was not created: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.creating = false;
    }
  }
}
