/**
 * Keeps `target` in view on a phone while it is being typed into.
 *
 * The keyboard opens after the focus, and Obsidian shrinks the view for it
 * some time later: 0.5s to 2.5s measured in the Android emulator. Whenever
 * one of `observed` resizes (the list as the view shrinks, or the input as it
 * grows), `target` is scrolled into view ("nearest", so nothing moves while
 * it is already visible), rather than at guessed times that a slow keyboard
 * outlasts. In landscape the view does not shrink as far as the keyboard
 * reaches, and this scroll is what brings the input above it.
 *
 * Returns the function that stops following; call it when the edit ends.
 */
export function followKeyboard(
  target: HTMLElement,
  observed: Element[],
  onResize?: () => void
): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  const observer = new ResizeObserver(() => {
    onResize?.();
    target.scrollIntoView({ block: "nearest" });
  });
  for (const el of observed) observer.observe(el);
  return () => observer.disconnect();
}
