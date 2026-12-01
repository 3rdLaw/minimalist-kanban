import type { KBSettings } from "./settings";

/**
 * Whether Enter inserts a new line (rather than submitting) in the add-card
 * box and the inline card editor.
 *
 * Either setting is enough: "Enter key adds new line" applies everywhere, and
 * "Enter key adds new line on mobile" applies on phones and tablets only. So on
 * mobile Enter adds a new line if either is on; on desktop only the first one
 * counts.
 *
 * Whenever this is true, Enter cannot submit, so the components show a submit
 * button (and Shift+Enter, for a hardware keyboard, still submits).
 */
export function enterAddsNewline(
  settings: Pick<KBSettings, "enterNewline" | "mobileEnterNewline">,
  isMobile: boolean
): boolean {
  return Boolean(settings.enterNewline || (isMobile && settings.mobileEnterNewline));
}

/** Whether a keydown submits the text box, given what Enter does. */
export function isSubmitKey(e: Pick<KeyboardEvent, "key" | "shiftKey">, newline: boolean): boolean {
  if (e.key !== "Enter") return false;
  return newline ? e.shiftKey : !e.shiftKey;
}
