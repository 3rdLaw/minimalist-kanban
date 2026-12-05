/**
 * Which cards were just dragged, so that the click a drag can end in does
 * not open the card's editor.
 *
 * SortableJS starts a card drag on the first move after its 150ms touch
 * delay (at once with a mouse), and with touch it runs its own drag rather
 * than native drag and drop. On Chrome for Android a gesture that moved only
 * within the tap slop still ends in a click, and SortableJS's own guard
 * against that click is turned off there. Lane.svelte marks the card when a
 * drag starts and when it ends; Item.svelte ignores a click on a marked
 * card, and forgets the mark when a new press starts on it.
 */

/** A click this long after the drag ended is not part of it. */
const CLICK_AFTER_DRAG_MS = 600;

/** Card element -> when its drag ended, or null while it is still going on. */
const drags = new WeakMap<Element, number | null>();

export function cardDragStarted(card: Element): void {
  drags.set(card, null);
}

export function cardDragEnded(card: Element): void {
  if (drags.has(card)) drags.set(card, Date.now());
}

/** A new press on the card: whatever happened before is not this gesture. */
export function forgetCardDrag(card: Element): void {
  drags.delete(card);
}

/** Whether a click on `card` now is the end of a drag. */
export function clickEndsCardDrag(card: Element): boolean {
  if (!drags.has(card)) return false;
  const ended = drags.get(card);
  drags.delete(card);
  return ended === null || ended === undefined || Date.now() - ended < CLICK_AFTER_DRAG_MS;
}
