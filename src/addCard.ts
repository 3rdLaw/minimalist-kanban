import { parseBoard, serializeBoard } from "./parser";
import { generateId } from "./types";
import type { Board, Lane } from "./types";

/**
 * The logic of the "Add card" command that needs no Obsidian: which lists
 * there are, which one the dialog starts on, and adding a card to a board.
 */

/** A list on a board. Two lists of a board can have the same name. */
export interface ListTarget {
  /** The board's file. */
  path: string;
  /** What the board is called in the dialog. */
  board: string;
  list: string;
  /** Which of the board's lists of this name, from 0. */
  nth: number;
}

export function targetLabel(target: ListTarget): string {
  return `${target.board} › ${target.list}`;
}

/** The lists of the boards given, in the order of the boards and their lists. */
export function listTargets(boards: { path: string; board: Board }[]): ListTarget[] {
  const nameOf = (path: string) => path.replace(/^.*\//, "").replace(/\.md$/i, "");
  const names = boards.map(({ path }) => nameOf(path));
  return boards.flatMap(({ path, board }) => {
    const name = nameOf(path);
    // Two boards of one name are told apart by their folders.
    const label = names.filter((n) => n === name).length > 1 ? path.replace(/\.md$/i, "") : name;
    const seen = new Map<string, number>();
    return board.lanes.map(({ title }) => {
      const nth = seen.get(title) ?? 0;
      seen.set(title, nth + 1);
      return { path, board: label, list: title, nth };
    });
  });
}

export function findList(board: Board, target: Pick<ListTarget, "list" | "nth">): Lane | undefined {
  return board.lanes.filter((lane) => lane.title === target.list)[target.nth];
}

/** The lists cards were last added to, kept per device. */
export interface LastLists {
  /** The board last used. */
  board?: string;
  /** The list last used on each board. */
  lists?: Record<string, { list: string; nth: number }>;
}

export function rememberList(last: LastLists, { path, list, nth }: ListTarget): LastLists {
  return { board: path, lists: { ...last.lists, [path]: { list, nth } } };
}

/**
 * The list the dialog starts on: on the board in front, the one last used
 * there, or its first; else the board and list last used; else the first list
 * of the only board. Null if none of these exists: the user chooses.
 */
export function startingList(
  targets: ListTarget[],
  activePath: string | null,
  last: LastLists
): ListTarget | null {
  const lastOn = (path: string) => {
    const was = last.lists?.[path];
    return targets.find((t) => t.path === path && t.list === was?.list && t.nth === was.nth);
  };
  const active = targets.find((t) => t.path === activePath);
  if (active) return lastOn(active.path) ?? active;
  const recent = last.board === undefined ? undefined : lastOn(last.board);
  if (recent) return recent;
  return targets.length > 0 && targets.every((t) => t.path === targets[0].path) ? targets[0] : null;
}

/** The list a card was meant for is no longer on the board. */
export class ListGoneError extends Error {
  constructor(target: ListTarget) {
    super(`"${target.list}" is no longer on ${target.board}. Choose another list.`);
  }
}

export function insertCard(lane: Lane, title: string, prepend: boolean) {
  const card = { id: generateId(), title, checked: false };
  if (prepend) lane.items.unshift(card);
  else lane.items.push(card);
}

/** A board's file with a card added, as the board itself would save it. */
export function addCardToMarkdown(
  markdown: string,
  target: ListTarget,
  title: string,
  prepend: boolean
): string {
  const board = parseBoard(markdown);
  const lane = findList(board, target);
  if (!lane) throw new ListGoneError(target);
  insertCard(lane, title, prepend);
  return serializeBoard(board);
}
