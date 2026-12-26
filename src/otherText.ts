import { BlockReader, keepReading } from "./blocks";
import { SEPARATOR } from "./parser";
import type { Board, ExtraBlock } from "./types";

/**
 * The text in a board's file that is not a list, a card or an archive marker:
 * paragraphs, headings of other levels, tables, code, comments. The parser
 * keeps it where it is (`Lane.extra`, `Board.preamble`, `Board.archiveExtra`);
 * this divides it into the entries the board shows under "Other text", and
 * removes them.
 */
export interface OtherTextEntry {
  /** The text to show; a comment's is without its delimiters. */
  text: string;
  comment: boolean;
  /** Where it is: the array of lines it is in, and its first and last line. */
  lines: string[];
  start: number;
  end: number;
  /** The blank lines and separator before it start here. */
  from: number;
  /** A reader for the lines, to read them again after a removal. */
  reader: BlockReader;
}

/** The old Kanban plugin's settings, which are not the user's text. */
function isKanbanSettings(text: string): boolean {
  if (!/^\s*%%\s*kanban:settings\b/.test(text)) return false;
  const end = text.indexOf("%%", text.indexOf("%%") + 2);
  return end < 0 || text.slice(end + 2).trim() === "";
}

/** A comment that is all on one line, with or without text after it. */
const ONE_LINE_COMMENT = /^\s*%%(?!%{0,2}\s*$).*%%/;

/**
 * Entries are divided by blank lines; a comment is one of its own, and a
 * block that may have blank lines in it (code, a list item) is whole.
 */
function entriesIn(lines: string[], reader: BlockReader): OtherTextEntry[] {
  const atStart = reader.clone();
  const found: { start: number; end: number; comment: boolean }[] = [];
  /** The next line starts an entry, unless it is inside the last one's block. */
  let divided = true;
  /** The entry the list item being read is in. */
  let item = 0;
  lines.forEach((line, i) => {
    const read = reader.read(line, lines[i + 1]);
    const { kind } = read;
    const inItem = (kind === "inside" && read.item) || (kind === "cardText" && !read.lazy);
    if (inItem) found.length = Math.min(found.length, item + 1);
    const last = found[found.length - 1];
    if (kind === "blank") divided = true;
    else if (last && (kind === "inside" || inItem)) {
      last.end = i;
      divided = last.comment;
    } else {
      const comment = kind === "comment" || ONE_LINE_COMMENT.test(line);
      if (divided || comment) found.push({ start: i, end: i, comment });
      else last.end = i;
      divided = comment;
      if (read.item || kind === "card") item = found.length - 1;
    }
  });
  let from = 0;
  return found.flatMap(({ start, end, comment }) => {
    let text = lines.slice(start, end + 1).join("\n");
    if (text.trim() === SEPARATOR) return [];
    const before = from;
    from = end + 1;
    if (isKanbanSettings(text)) return [];
    if (comment) text = text.replace(/^\s*(?:%%|<!--)/, "").replace(/(?:%%|-->)\s*$/, "").trim();
    return [{ text, comment, lines, start, end, from: before, reader: atStart }];
  });
}

export function otherText(blocks: ExtraBlock[] | undefined): OtherTextEntry[] {
  return (blocks ?? []).flatMap(({ lines, afterItemId }) =>
    entriesIn(lines, afterItemId === undefined ? new BlockReader("list") : BlockReader.afterCard("list"))
  );
}

export function preambleText(board: Board): OtherTextEntry[] {
  return entriesIn(board.preamble ?? [], new BlockReader("preamble"));
}

/**
 * Removes entries from the lines they are in, with the blank lines before
 * them. Text left on both sides is kept apart by a blank line, so that it
 * does not become one paragraph, or by a separator where the entry was all
 * that kept what follows from being read as something else. (The serializer
 * keeps it from becoming part of the card above.) Returns what puts
 * everything back.
 */
export function removeOtherText(entries: OtherTextEntry[]): () => void {
  const before = new Map<string[], string[]>();
  for (const { lines } of entries) if (!before.has(lines)) before.set(lines, [...lines]);

  // From the last to the first, so the positions of the rest stay right.
  for (const { lines, from, end, reader } of [...entries].sort((a, b) => b.start - a.start)) {
    const upTo = (line: number) => {
      const read = reader.clone();
      for (let i = 0; i < line; i++) read.read(lines[i], lines[i + 1]);
      return read;
    };
    const was = upTo(end + 1);
    const after = lines.slice(end + 1);
    const ways = [[], [SEPARATOR], ["", SEPARATOR, ""]];
    // Not where it would end a list item that the text on both sides is in.
    if (after.length > 0 && after[0].trim() !== "") ways.unshift([""]);
    const kept = ways.map((between) => {
      const now = upTo(from);
      for (const line of between) now.read(line);
      const rest = keepReading(was, now, after);
      return { same: rest.same, lines: [...between, ...rest.lines] };
    });
    const rest = (kept.find(({ same }) => same) ?? kept[0]).lines;
    lines.splice(from, lines.length, ...rest);
  }

  return () => {
    for (const [lines, old] of before) lines.splice(0, lines.length, ...old);
  };
}
