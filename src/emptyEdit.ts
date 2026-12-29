import { Notice } from "obsidian";

/**
 * Says why an emptied card or list name shows its old text again. Shown a
 * moment after the edit ends, because removing a focused input blurs it too:
 * the caller cancels it when it unmounts. Not shown when the edit ended
 * because the window lost focus.
 *
 * Returns the function that cancels it.
 */
export function explainEmptyEdit(doc: Document, message: string): () => void {
  const timer = window.setTimeout(() => {
    if (doc.hasFocus()) new Notice(message);
  }, 0);
  return () => window.clearTimeout(timer);
}
