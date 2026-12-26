import { BlockReader, indentColumns, isBlank, isBoardLine, keepReading, stripIndent } from "./blocks";
import type { Section } from "./blocks";
import { Board, Lane, Item, ExtraBlock, generateId } from "./types";

const DEFAULT_FRONTMATTER = ["kanban-plugin: board"];
/** The rule above "## Archive". The older Kanban plugin writes `***`. */
const DEFAULT_ARCHIVE_RULE = "---";
/** Frontmatter delimiters are column-zero only; trailing whitespace is tolerated. */
const FRONTMATTER_DELIM = /^---[ \t]*$/;

/**
 * Written where a blank line is not enough to keep two things apart: an
 * indented code block from the card above it, and a list named "Archive" from
 * a rule, which together would start the archive.
 */
export const SEPARATOR = "<!-- -->";

function isArchiveName(name: string): boolean {
  return /^archive$/i.test(name.trim());
}

/**
 * A rule only starts the archive section when the next non-blank line is an
 * "## Archive" heading. Any other is user content and is preserved verbatim.
 */
function isArchiveSeparator(lines: string[], idx: number): boolean {
  const next = lines.slice(idx + 1).find((line) => !isBlank(line));
  if (next === undefined) return false;
  const { kind, text } = new BlockReader("list").read(next);
  return kind === "list" && isArchiveName(text!);
}

/** A card's lines after its first, as they are in the file. */
interface CardLines {
  item: Item;
  column: number;
  lines: { line: string; lazy?: boolean }[];
}

/**
 * Takes off the indentation that makes the lines the card's. What is left is
 * the card's text: code, say, or an item of a list in it. All the lines have
 * to move by the same number of columns, or the levels of a list and the
 * structure of code would change.
 *
 * Where every line is indented with tabs, one is taken off each, as the level
 * it stands for. Not where some are indented with spaces, which are fewer
 * columns; nor from an indented code block, which would not be indented
 * enough to stay one. There it is the columns up to the card's text.
 */
function finishCard({ item, column, lines }: CardLines) {
  const reader = new BlockReader("preamble");
  let inList = false;
  let byTab = true;
  const read = lines.map(({ line, lazy }, i) => {
    const text = stripIndent(line);
    if (lazy || isBlank(line)) {
      reader.read(lazy ? text : "");
      return { line, lazy, text, inFence: false };
    }
    const inFence = reader.inFence;
    reader.read(text);
    inList ||= !inFence && /^(?:[-*+]|\d{1,9}[.)])[ \t]/.test(text);
    const code = /^\t[ \t]/.test(line) && !inFence && !inList && i > 0 && isBlank(lines[i - 1].line);
    if (!line.startsWith("\t") || code) byTab = false;
    return { line, lazy, text, inFence };
  });
  for (const { line, lazy, text, inFence } of read) {
    let own = text;
    if (!lazy && !isBlank(line)) {
      // As a save writes it: what is after the two spaces is kept to the byte.
      if (column === 2 && line.startsWith("  ")) own = line.slice(2);
      // Tabs in code are the code's. Others would stand at other columns once
      // the text is moved.
      else if (byTab && inFence) own = line.slice(1);
      else own = " ".repeat(indentColumns(line) - (byTab ? 4 : column)) + text;
    }
    item.title += "\n" + own;
  }
}

export function parseBoard(markdown: string): Board {
  // Every kind of line ending is normalized to LF: the serializer joins with
  // "\n", and text that is kept as it is must not embed a stray "\r".
  const lines = markdown.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  // What follows the last line ending is not a line.
  if (lines[lines.length - 1] === "") lines.pop();

  const lanes: Lane[] = [];
  const archive: Item[] = [];
  const preamble: string[] = [];
  const archiveExtra: ExtraBlock[] = [];
  let archiveRule: string | undefined;
  let frontmatter: string[] | undefined;

  let start = 0;
  // Frontmatter is only valid at the very start of the document. Both
  // delimiters must sit at column zero: an indented `---` is ordinary scalar
  // content inside a YAML block, not the end of the block.
  if (lines.length > 0 && FRONTMATTER_DELIM.test(lines[0])) {
    const end = lines.findIndex((line, i) => i > 0 && FRONTMATTER_DELIM.test(line));
    if (end > 0) {
      frontmatter = lines.slice(1, end);
      start = end + 1;
    }
  }

  let section = "preamble" as Section;
  const reader = new BlockReader(section);
  let currentLane: Lane | null = null;
  let lastItem: Item | null = null;
  let card: CardLines | null = null;
  /** The blank lines read since the card's last line: its own if it goes on. */
  let blanks = 0;

  const extraBlocks = () => (section === "archive" ? archiveExtra : currentLane!.extra!);
  const pushExtra = (line: string) => {
    if (section === "preamble") {
      preamble.push(line);
      return;
    }
    const extra = extraBlocks();
    const afterItemId = lastItem?.id;
    const previous = extra[extra.length - 1];
    if (previous && previous.afterItemId === afterItemId) previous.lines.push(line);
    else extra.push({ afterItemId, lines: [line] });
  };
  const endCard = () => {
    if (card) finishCard(card);
    card = null;
  };
  const enter = (next: Section) => {
    section = next;
    reader.enter(next);
    lastItem = null;
  };

  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    const read = reader.read(line, lines[i + 1]);

    if (read.rest !== undefined) {
      // A card or a list right after a comment's closing `%%`: it gets a line
      // of its own, as the serializer will write it anyway.
      pushExtra(line.slice(0, line.length - read.rest.length));
      lines.splice(i + 1, 0, read.rest);
      continue;
    }

    if (read.kind === "blank") {
      // Blank lines in a list are kept where they are. Those that start or
      // end the preamble are not: that spacing is the serializer's.
      if (section !== "preamble" || preamble.length > 0) pushExtra(line);
      blanks++;
      continue;
    }

    if (isBoardLine(read, section)) {
      if (read.kind === "cardText") {
        // The blank lines before it were kept as other text when they were
        // read. They are the card's now.
        if (blanks > 0) {
          const extra = extraBlocks();
          const block = extra[extra.length - 1];
          for (const blank of block.lines.splice(block.lines.length - blanks)) card!.lines.push({ line: blank });
          if (block.lines.length === 0) extra.pop();
        }
        card!.lines.push({ line, lazy: read.lazy });
      } else {
        endCard();
        if (read.kind === "list") {
          enter("list");
          currentLane = { id: generateId(), title: read.text!, items: [], extra: [] };
          lanes.push(currentLane);
        } else {
          // Only the indentation is taken off the first line: the end of it is
          // card text too, where two spaces are a hard break. Obsidian and the
          // Tasks plugin treat any one-character task status as a task.
          const { status, text } = read;
          const item: Item = { id: generateId(), title: text!, checked: status === "x" || status === "X" };
          if (status !== undefined && status !== " " && status !== "x") item.status = status;
          (section === "archive" ? archive : currentLane!.items).push(item);
          card = { item, column: read.column!, lines: [] };
          lastItem = item;
        }
      }
      blanks = 0;
      continue;
    }

    endCard();
    blanks = 0;
    if (read.kind === "rule" && section !== "archive" && isArchiveSeparator(lines, i)) {
      archiveRule = line.trim();
      enter("archive");
      // The heading is part of the marker. Any after it are user content.
      while (isBlank(lines[++i]));
      reader.read(lines[i]);
      continue;
    }
    // Anything else is preserved verbatim and written where it was.
    pushExtra(line);
  }
  endCard();

  for (const lane of lanes) lane.trailing = takeTrailingBlanks(lane.items, lane.extra!);
  const archiveTrailing = takeTrailingBlanks(archive, archiveExtra);
  // The blank lines at the end of the file are not the last list's: they stay
  // there when the list is moved.
  const end = archiveRule === undefined ? lanes[lanes.length - 1]?.trailing?.splice(0) : undefined;

  return { lanes, archive, frontmatter, preamble: withoutEndBlanks(preamble), archiveExtra, archiveRule, archiveTrailing, end };
}

/**
 * Removes the blank lines that end a lane (or the archive) from its opaque
 * blocks and returns them. As parsed, the blank line before the next
 * heading is an opaque block anchored to the lane's last card, and a card
 * added or moved to the end would be written after it, separated from the
 * list (and with a fresh blank line before the next heading, so the list
 * grew double-spaced). Kept apart, they are written after the lane's last
 * card whichever card that is.
 */
function takeTrailingBlanks(items: Item[], extra: ExtraBlock[]): string[] {
  const last = extra[extra.length - 1];
  // Only a block anchored to the last card (or, in a lane with no cards, to
  // the heading) is at the end of the lane.
  if (!last || last.afterItemId !== items[items.length - 1]?.id) return [];
  let cut = last.lines.length;
  while (cut > 0 && isBlank(last.lines[cut - 1])) cut--;
  const trailing = last.lines.splice(cut);
  if (last.lines.length === 0) extra.pop();
  return trailing;
}

/**
 * Checks or unchecks a card. A status the board does not show (`X`, `-`, ...)
 * is replaced: checking writes `x`, unchecking a space.
 */
export function setChecked(item: Item, checked: boolean) {
  item.checked = checked;
  delete item.status;
}

function serializeItem(lines: string[], item: Item) {
  const prefix = `- [${item.status ?? (item.checked ? "x" : " ")}] `;
  const titleLines = item.title.split(/\r\n|\r|\n/);
  lines.push(prefix + titleLines[0]);
  for (let i = 1; i < titleLines.length; i++) {
    lines.push("  " + titleLines[i]);
  }
}

/**
 * Writes a board's lines, reading each as the next parse will. What is
 * written can change how its neighbours are read (a code block that was at the
 * end of the file takes in a card added after it, a note joins the card it
 * comes to follow), so each part is checked where it ends up, and kept apart
 * from the one before it if it has to be. Where nothing has to be, the text is
 * written as it was read.
 */
class BoardWriter {
  readonly lines: string[] = [];
  private reader = new BlockReader("preamble");
  private lastText = "";

  private section: Section = "preamble";

  private enter(section: Section) {
    this.section = section;
    this.reader.enter(section);
  }

  push(...lines: string[]) {
    lines.forEach((line, i) => {
      this.lines.push(line);
      const { kind } = this.reader.read(line, lines[i + 1]);
      if (kind !== "blank") this.lastText = kind;
    });
  }

  /** Before anything new: ends a block that would take it in. */
  private close() {
    for (let closer = this.reader.closing(); closer !== null; closer = this.reader.closing()) this.push(closer);
  }

  private blankLine() {
    this.close();
    if (this.lines.length > 0 && this.lines[this.lines.length - 1] !== "") this.push("");
  }

  card(item: Item) {
    this.close();
    const lines: string[] = [];
    serializeItem(lines, item);
    this.push(...lines);
  }

  list(title: string) {
    this.blankLine();
    if (isArchiveName(title) && this.lastText === "rule") this.push(SEPARATOR, "");
    this.enter("list");
    this.push(`## ${title}`);
  }

  archive(rule: string) {
    this.blankLine();
    this.push(rule, "", "## Archive");
    this.enter("archive");
  }

  /** Text that is not a list or a card, which must not become one here. */
  other(lines: string[]) {
    this.close();
    const blank = isBlank(lines[0] ?? "") ? [] : [""];
    const ways = [
      () => lines,
      () => [...blank, ...lines],
      () => [...blank, ...outdented(lines)],
      () => [...blank, ...keepReading(BlockReader.afterCard(this.section), this.reader, lines).lines],
      () => ["", SEPARATOR, ...(blank.length > 0 ? [""] : []), ...lines],
      // An item with nothing in it, for lines to follow as they did the card.
      // The second one's text would start so far in that no line of a block
      // that can be structure is inside it.
      () => [...blank, " -", ...lines],
      () => [...blank, "10.", ...lines],
    ];
    const way = ways.find((written) => this.staysOther(written())) ?? ways[0];
    this.push(...way());
  }

  private staysOther(lines: string[]): boolean {
    const reader = this.reader.clone();
    return lines.every((line, i) => {
      const read = reader.read(line, lines[i + 1]);
      // `rest` is a card or a list that the parser would split off.
      return !isBoardLine(read, this.section) && read.rest === undefined;
    });
  }
}

function withoutEndBlanks(lines: string[]): string[] {
  let end = lines.length;
  while (end > 0 && isBlank(lines[end - 1])) end--;
  return lines.slice(0, end);
}

/**
 * Takes the one to three spaces that mean nothing off the first line, which
 * decides where the card above ends, and off the code in a block it opens.
 */
function outdented(lines: string[]): string[] {
  const first = lines.findIndex((line) => !isBlank(line));
  const indent = indentColumns(lines[first] ?? "");
  if (indent === 0 || indent > 3) return lines;
  const reader = new BlockReader("preamble");
  const spaces = new RegExp(`^ {1,${indent}}`);
  let moves = false;
  return lines.map((line, i) => {
    if (i === first) moves = true;
    const moved = moves ? line.replace(spaces, "") : line;
    reader.read(line);
    moves &&= reader.inFence;
    return moved;
  });
}

/** The cards of a list or the archive, with the text around them. */
function writeCards(writer: BoardWriter, items: Item[], extra: ExtraBlock[] = [], trailing: string[] = []) {
  const write = (blocks: ExtraBlock[]) => blocks.forEach((block) => writer.other(block.lines));
  write(extra.filter((block) => block.afterItemId === undefined));
  for (const item of items) {
    writer.card(item);
    write(extra.filter((block) => block.afterItemId === item.id));
  }
  // A block whose card was deleted or moved away stays in its list.
  const ids = new Set(items.map((item) => item.id));
  write(extra.filter((block) => block.afterItemId !== undefined && !ids.has(block.afterItemId)));
  writer.push(...trailing);
}

export function serializeBoard(board: Board): string {
  const { lanes, archive, preamble = [], archiveExtra = [], archiveTrailing = [], end = [] } = board;
  const writer = new BoardWriter();
  const hasArchive =
    archive.length > 0 || archiveExtra.some((block) => block.lines.length > 0) || archiveTrailing.length > 0;

  // The blank lines around it are not its own; removing text can leave some.
  const first = preamble.findIndex((line) => !isBlank(line));
  if (first >= 0) writer.other(withoutEndBlanks(preamble.slice(first)));
  lanes.forEach((lane, i) => {
    writer.list(lane.title);
    const last = i === lanes.length - 1 && !hasArchive;
    writeCards(writer, lane.items, lane.extra, last ? end : lane.trailing);
  });
  if (hasArchive) {
    writer.archive(board.archiveRule ?? DEFAULT_ARCHIVE_RULE);
    writeCards(writer, archive, archiveExtra, archiveTrailing);
  }

  const frontmatter = ["---", ...(board.frontmatter ?? DEFAULT_FRONTMATTER), "---"];
  return [...frontmatter, ...(writer.lines.length > 0 ? ["", ...writer.lines] : []), ""].join("\n");
}
