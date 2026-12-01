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
