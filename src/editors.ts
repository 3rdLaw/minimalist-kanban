import { getContext, setContext } from "svelte";

/**
 * An inline editor that commits on blur: a card's text or a list's name.
 * The board keeps a registry of them so that closing the view can commit
 * whatever is open on purpose, instead of depending on whether, and when,
 * the browser blurs an input that is being removed.
 */
export interface InlineEditor {
  /** Commits the edit if one is open; does nothing otherwise. */
  commit(): void;
}

const KEY = Symbol("kb-inline-editors");

/** Called by Board.svelte while it initialises. */
export function provideEditors(): Set<InlineEditor> {
  const editors = new Set<InlineEditor>();
  setContext(KEY, editors);
  return editors;
}

/**
 * Called by a component while it initialises. Returns the function that
 * removes the editor again (call it from onDestroy). Outside a board (a
 * component rendered on its own in a test) there is no registry, and this
 * does nothing.
 */
export function registerEditor(editor: InlineEditor): () => void {
  const editors = getContext<Set<InlineEditor> | undefined>(KEY);
  editors?.add(editor);
  return () => {
    editors?.delete(editor);
  };
}
