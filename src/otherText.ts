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
}

/** The old Kanban plugin's settings, which are not the user's text. */
const KANBAN_SETTINGS = /^\s*%%\s*kanban:settings\b/;

/** Entries are divided by blank lines, and a comment or code block is whole. */
function entriesIn(lines: string[]): OtherTextEntry[] {
  const entries: OtherTextEntry[] = [];
  let start = -1;
  const close = (end: number, comment = false) => {
    if (start < 0) return;
    let text = lines.slice(start, end + 1).join("\n");
    if (!KANBAN_SETTINGS.test(text)) {
      if (comment) text = text.replace(/^\s*(?:%%|<!--)/, "").replace(/(?:%%|-->)\s*$/, "").trim();
      entries.push({ text, comment, lines, start, end });
    }
    start = -1;
  };

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === "") {
      close(i - 1);
      continue;
    }
    const closer = trimmed.startsWith("%%") ? "%%" : trimmed.startsWith("<!--") ? "-->" : null;
    if (closer) {
      // `%%% x` and `%% 50% done` open nothing (see opensComment in
      // parser.ts): there the closer is looked for on the same line only.
      const opensMore = closer === "-->" || !trimmed.slice(2).includes("%");
      let end = i;
      let closed = trimmed.slice(closer === "%%" ? 2 : 4).includes(closer);
      while (!closed && opensMore && end + 1 < lines.length) closed = lines[++end].includes(closer);
      if (closed || opensMore) {
        close(i - 1);
        start = i;
        close(end, trimmed !== "%%%" && trimmed !== "%%%%");
        i = end;
        continue;
      }
    }
    if (start < 0) start = i;
    const fence = /^(`{3,}(?!.*`)|~{3,})/.exec(trimmed);
    if (fence) {
      const closing = new RegExp(`^\\${fence[1][0]}{${fence[1].length},}$`);
      while (i + 1 < lines.length && !closing.test(lines[++i].trim()));
    }
  }
  close(lines.length - 1);
  return entries;
}

export function otherText(blocks: ExtraBlock[] | undefined): OtherTextEntry[] {
  return (blocks ?? []).flatMap((block) => entriesIn(block.lines));
}

export function preambleText(board: Board): OtherTextEntry[] {
  return entriesIn(board.preamble ?? []);
}

/**
 * Removes entries from the lines they are in, with the blank lines before
 * them. Text left on both sides is kept apart by a blank line, so that it
 * does not become one paragraph, or part of the card above. Returns what puts
 * everything back.
 */
export function removeOtherText(entries: OtherTextEntry[]): () => void {
  const before = new Map<string[], string[]>();
  for (const { lines } of entries) if (!before.has(lines)) before.set(lines, [...lines]);

  // From the last to the first, so the positions of the rest stay right.
  for (const { lines, start, end } of [...entries].sort((a, b) => b.start - a.start)) {
    let from = start;
    while (from > 0 && lines[from - 1].trim() === "") from--;
    const textAfter = end + 1 < lines.length && lines[end + 1].trim() !== "";
    lines.splice(from, end + 1 - from, ...(textAfter ? [""] : []));
  }

  return () => {
    for (const [lines, old] of before) lines.splice(0, lines.length, ...old);
  };
}
