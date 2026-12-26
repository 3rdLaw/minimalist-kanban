import { FuzzySuggestModal } from "obsidian";
import type { App } from "obsidian";

/** A searchable list opened from a dialog, which gets the focus back after it. */
export class Picker<T> extends FuzzySuggestModal<T> {
  constructor(
    app: App,
    placeholder: string,
    private items: T[],
    private label: (item: T) => string,
    private onPick: (item: T) => void,
    private onDone: () => void
  ) {
    super(app);
    this.setPlaceholder(placeholder);
  }

  getItems() {
    return this.items;
  }

  getItemText(item: T) {
    return this.label(item);
  }

  onChooseItem(item: T) {
    this.onPick(item);
  }

  onClose() {
    super.onClose();
    // After Obsidian has put the focus back where it was.
    window.setTimeout(this.onDone, 0);
  }
}
