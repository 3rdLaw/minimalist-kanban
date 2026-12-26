import type { Vault } from "obsidian";

/**
 * The first of `name.md`, `name 1.md`, `name 2.md`, ... in `folder` ("" for
 * the vault root) that no file or folder in the vault already has, ignoring
 * case. Android, macOS, Windows and iOS store files case-insensitively, so
 * creating `one.md` next to `One.md` fails there ("File already exists"),
 * while `getAbstractFileByPath` is case-sensitive and does not see the clash.
 */
export function availablePath(vault: Vault, folder: string, name: string): string {
  const taken = new Set(vault.getAllLoadedFiles().map((file) => file.path.toLowerCase()));
  const pathFor = (n: number) => {
    const base = n === 0 ? name : `${name} ${n}`;
    return folder ? `${folder}/${base}.md` : `${base}.md`;
  };
  let n = 0;
  while (taken.has(pathFor(n).toLowerCase()) || vault.getAbstractFileByPath(pathFor(n))) n++;
  return pathFor(n);
}

/** What a new board is called when it is given no name. */
export const DEFAULT_BOARD_NAME = "Kanban Board";

/**
 * Why a new board cannot have this name, or null. An empty name is fine: the
 * board gets the default one, numbered if that is taken.
 */
export function boardNameProblem(vault: Vault, folder: string, name: string): string | null {
  if (!name) return null;
  // What Obsidian refuses, and what some systems it syncs to do or links cannot hold.
  if (/[\\/:*?"<>|#^[\]]/.test(name)) return 'A name cannot contain any of \\ / : * ? " < > | # ^ [ ]';
  if (name.startsWith(".")) return "A name cannot start with a dot: Obsidian would not show the file.";
  const path = folder ? `${folder}/${name}.md` : `${name}.md`;
  return availablePath(vault, folder, name) === path ? null : `There is already a file called "${name}" there.`;
}
