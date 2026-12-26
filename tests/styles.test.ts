import { describe, test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// jsdom applies no stylesheet, so rules whose absence is a bug are checked
// in the source. The layout itself is measured by the Android suite.
const css = readFileSync(resolve(import.meta.dirname, "../styles.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  ""
);

/** The declarations of every rule whose selector list includes `selector`. */
function declarationsFor(selector: string): string[] {
  const out: string[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1].split(",").map((s) => s.trim().replace(/\s+/g, " "));
    if (selectors.includes(selector)) out.push(m[2].replace(/\s+/g, " ").trim());
  }
  return out;
}

describe("styles.css", () => {
  // Round 2 of the Android pass, finding 2: placed over a one-line code
  // block, the button covered the code and reached into the next card.
  test("hides a code block's copy button inside a card, on every platform", () => {
    expect(declarationsFor(".kb-item-title button.copy-code-button")).toEqual(["display: none;"]);
    expect(css).not.toMatch(/copy-code-button[^{]*\{[^}]*position\s*:/);
    expect(css).not.toMatch(/\.kb-item-title pre\s*\{/);
  });

  // Obsidian 1.16's native bar on Android is taller and sits higher than the
  // fixed 64px allowed for, so it covered the add-card box of a full list.
  test("clears Obsidian's navigation bar by where Obsidian puts it", () => {
    const [space] = declarationsFor(".is-phone.is-floating-nav .kb-view");
    for (const v of ["--navbar-bottom-offset", "--navbar-height", "--keyboard-height"]) expect(space).toContain(v);
    expect(declarationsFor(".is-phone .kb-board")).toEqual(["padding-bottom: max(64px, var(--kb-nav-space));"]);
    expect(declarationsFor(".is-phone .kb-toast-region")[0]).toContain("var(--kb-nav-space)");
  });
});
