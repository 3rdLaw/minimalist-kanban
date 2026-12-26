import { Board, Lane, Item, ExtraBlock, generateId } from "./types";

const DEFAULT_FRONTMATTER = ["kanban-plugin: board"];
const ARCHIVE_HEADING = /^##\s+archive\s*$/i;
/** Frontmatter delimiters are column-zero only; trailing whitespace is tolerated. */
const FRONTMATTER_DELIM = /^---[ \t]*$/;

/**
 * Board syntax is column-sensitive. CommonMark allows up to three leading
 * spaces on ATX headings, list items, thematic breaks and fences; four or
 * more spaces — or any leading tab — makes the line an indented code block.
 * That is opaque content and must survive a save byte-for-byte, so it is
 * never promoted into a lane, a card or an archive marker.
 */
function isStructural(line: string): boolean {
  const indent = line.length - line.trimStart().length;
  return indent <= 3 && !line.slice(0, indent).includes("\t");
}

interface Fence {
  char: string;
  len: number;
}

/**
 * A fence is a run of at least three backticks or tildes. The closing fence
 * must use the same character, be at least as long as the opener, and carry
 * no info string — otherwise a `~~~` inside a ``` block would end it early
 * and expose the code as board structure. Nor is a backtick run a fence when
 * another backtick follows it on the line (CommonMark): that is inline code,
 * as in "```npm test``` before merging", and starts a paragraph.
 */
function fenceRun(trimmed: string): { fence: Fence; info: string } | null {
  const m = trimmed.match(/^(`{3,}(?!.*`)|~{3,})(.*)$/);
  if (!m) return null;
  return { fence: { char: m[1][0], len: m[1].length }, info: m[2] };
}

function closesFence(open: Fence, run: { fence: Fence; info: string }): boolean {
  return (
    run.fence.char === open.char && run.fence.len >= open.len && run.info.trim() === ""
  );
}

/** A line that opens a `%%` comment: see opensComment. */
const OPENS_PERCENT_COMMENT = /^%%[^%]*$/;

/**
 * A multiline comment hides everything up to its closing delimiter, headings
 * and list items included. Only a comment that starts a line (at the left
 * margin, like an HTML block in CommonMark) and is not closed on that same
 * line opens one; the returned string is the delimiter that closes it.
 * `<!--` closes at the first line containing `-->` (the opening line
 * included, so `<!-->` is already closed), and the rest of that line stays
 * in the comment's block.
 *
 * `%%` follows what Obsidian's metadata cache does (and reading view, where
 * compared), measured in Obsidian 1.12.7, 1.15.1 and 1.16.2. (The editor's
 * syntax highlighting disagrees: it pairs every `%%` in the file, so after
 * `- a %%` it greys out the lines up to the next `%%`, where reading view
 * shows them. The board follows reading view.)
 *
 * - Only a line starting `%%` with no other `%` on it opens a comment, which
 *   closes at the next `%%`. `%% note %%` is a paragraph with an inline
 *   comment, and `%% 50% done`, `%%%` and `%%%%` are plain text. (Obsidian
 *   1.12.7 still opened a comment at a run of three or more, closing at the
 *   same run; by 1.15.1 it does not.)
 * - `%%` anywhere but the start of a line (in a card's text, after a word)
 *   opens nothing beyond its own paragraph, so a later lone `%%` opens a new
 *   comment rather than closing it.
 * - What follows the closing delimiter on its line is read as the start of
 *   a line: `end %% - card` closes the comment and starts a card, and
 *   `end %% %%` opens another comment.
 * - A `%%` that opens inside a list item ends with the item. See ListItem.
 */
function opensComment(trimmed: string): string | null {
  if (trimmed.startsWith("<!--")) return trimmed.includes("-->") ? null : "-->";
  return OPENS_PERCENT_COMMENT.test(trimmed) ? "%%" : null;
}

/** A list item as the board reads one: a card, with or without a task box. */
const LIST_ITEM = /^[-*+]\s+(?:\[([^[\]])\]\s+)?(\S.*)/;
/** A task box with no text: a list item, but not a card. */
const BARE_TASK = /^[-*+]\s+\[[^[\]]\]\s*$/;

/** The width of a line's indentation, counting a tab to the next stop of 4. */
function indentColumns(line: string): number {
  let col = 0;
  for (const ch of line) {
    if (ch === " ") col++;
    else if (ch === "\t") col += 4 - (col % 4);
    else break;
  }
  return col;
}

/** The column a card's text starts at, as the board writes and reads it. */
const ITEM_TEXT_COLUMN = 2;

/**
 * The list item a `%%` comment opening on the current line is scoped to.
 * In Obsidian a `%%` that opens inside a list item (on a line indented to
 * the item's text, straight after it or after blank lines) hides the rest
 * of the item and ends with it, at the next line that starts a block of its
 * own (a list item, a heading, a fence or a `%%` at the margin) or at a
 * line outdented from the item's text after a blank line. An outdented line
 * that starts no block and follows no blank line is a lazy continuation of
 * the item and stays in its comment: so `<!--` there opens nothing.
 * Measured in Obsidian 1.12.7.
 *
 * The item's text is taken to start at column 2, where the board writes
 * every card's text and where it reads continuation lines from. Obsidian
 * goes by the item's own marker (`-   x` puts it at column 4), but the
 * first save rewrites that marker as `- [ ] `, and a save must not change
 * what the next one reads.
 */
interface ListItem {
  /** The delimiter that closes the comment open in the item, if any. */
  comment: string | null;
  /** A blank line has been read since the item's last line. */
  blank: boolean;
}

/** See `paused` in parseBoard. */
interface PausedCard {
  item: Item | null;
  blanks: number;
}

/** Whether a line starts a block of its own, which ends a list item's lazy text. */
function startsBlock(line: string, trimmed: string): boolean {
  return (
    isStructural(line) &&
    (fenceRun(trimmed) !== null ||
      OPENS_PERCENT_COMMENT.test(trimmed) ||
      /^(?:[-*+](?:\s|$)|\d{1,9}[.)](?:\s|$)|#{1,6}(?:\s|$)|>)/.test(trimmed))
  );
}

/** A thematic break of `*` or `_`, or a line only of the characters that would
 * make the text above it a heading (`===`, `--`) or a table (`--|--`). */
const RULE_OR_UNDERLINE = /^(?:(?:\*\s*){3,}|(?:_\s*){3,}|[=\-|:\s]+)$/;
/** The second row of a table, which makes the line above it the first. */
const TABLE_DELIMITER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
/** An HTML tag, comment or declaration, but not a link such as `<https://...>`. */
const HTML_BLOCK = /^<(?:[!?]|\/?[a-zA-Z][\w-]*(?:[\s/>]|$))/;

/**
 * Whether an unindented line straight after a card is more of the card's
 * text, as Markdown reads it (a "lazy continuation line"). Only a paragraph
 * can be continued like that, so not after a code block, a table row, a
 * heading or a rule in the card; and only by a line that starts nothing of
 * its own. A comment on a line of its own is not taken: it would be hidden in
 * the card, where among the list's other text it can be seen. Nor is a line
 * that would mean something else once indented under the card.
 */
function continuesCard(item: Item, line: string, trimmed: string, next = ""): boolean {
  if (
    startsBlock(line, trimmed) ||
    trimmed.startsWith("%%") ||
    trimmed.startsWith("-->") ||
    trimmed.startsWith("|") ||
    (trimmed.includes("|") && TABLE_DELIMITER.test(next)) ||
    RULE_OR_UNDERLINE.test(trimmed) ||
    HTML_BLOCK.test(trimmed)
  ) {
    return false;
  }
  let fence: Fence | null = null;
  let last = "";
  for (const titleLine of item.title.split("\n")) {
    last = titleLine.trim();
    const run = fenceRun(last);
    if (fence) {
      if (run && closesFence(fence, run)) {
        fence = null;
        last = "";
      }
    } else if (run) fence = run.fence;
  }
  return (
    !fence && last !== "" && !/^(?:\||#{1,6}\s)/.test(last) && !RULE_OR_UNDERLINE.test(last)
  );
}

/**
 * An indented code block written with tabs, after a card with no list in it.
 * The board takes a tab off and writes two spaces, which would leave too
 * little indentation for it to stay code, so it is not made card text.
 */
function isTabbedCode(item: Item, line: string): boolean {
  return /^\t\s/.test(line) && !/^\s*(?:[-*+]|\d{1,9}[.)])\s/m.test(item.title);
}

/**
 * `---` only starts the archive section when the next non-blank line
 * is an "## Archive" heading. Any other `---` is user content
 * (e.g. a thematic break) and is preserved verbatim.
 */
function isArchiveSeparator(lines: string[], idx: number): boolean {
  for (let j = idx + 1; j < lines.length; j++) {
    const line = lines[j];
    if (line.trim() === "") continue;
    return isStructural(line) && ARCHIVE_HEADING.test(line.trim());
  }
  return false;
}

export function parseBoard(markdown: string): Board {
  // CRLF input is normalized to LF: the serializer joins with "\n", and
  // verbatim-preserved lines or continuation text must not embed stray "\r".
  const lines = markdown.split(/\r?\n/);
  const lanes: Lane[] = [];
  const archive: Item[] = [];
  const preamble: string[] = [];
  const archiveExtra: ExtraBlock[] = [];
  let frontmatter: string[] | undefined;

  let start = 0;
  // Frontmatter is only valid at the very start of the document. Both
  // delimiters must sit at column zero: an indented `---` is ordinary scalar
  // content inside a YAML block, not the end of the block.
  if (lines.length > 0 && FRONTMATTER_DELIM.test(lines[0])) {
    for (let j = 1; j < lines.length; j++) {
      if (FRONTMATTER_DELIM.test(lines[j])) {
        frontmatter = lines.slice(1, j);
        start = j + 1;
        break;
      }
    }
  }

  let currentLane: Lane | null = null;
  let currentItem: Item | null = null;
  let lastItem: Item | null = null;
  let inArchive = false;
  let awaitingArchiveHeading = false;
  let openFence: Fence | null = null;
  /** The delimiter that closes the comment being read, if one is open. */
  let commentCloser: string | null = null;
  /** The list item a `%%` comment opening now would belong to. */
  let listItem: ListItem | null = null;
  /**
   * The card that only blank lines have followed so far, and how many: text
   * indented under it after them is still the card's.
   */
  const paused: PausedCard = { item: null, blanks: 0 };

  const pushExtra = (line: string) => {
    if (line.trim() !== "") paused.item = null;
    const extra = inArchive ? archiveExtra : currentLane?.extra;
    if (extra) {
      const afterItemId = lastItem?.id;
      const previous = extra[extra.length - 1];
      if (previous && previous.afterItemId === afterItemId) previous.lines.push(line);
      else extra.push({ afterItemId, lines: [line] });
    }
    else preamble.push(line);
  };

  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    // Only lines at the left margin (per CommonMark, up to three spaces) can
    // be board syntax. Deeper indentation is content — see isStructural.
    const structural = isStructural(line);

    // Inside a fenced code block nothing is structural — preserve verbatim
    if (openFence) {
      pushExtra(line);
      if (structural) {
        const run = fenceRun(trimmed);
        if (run && closesFence(openFence, run)) openFence = null;
      }
      continue;
    }

    // Inside a multiline comment nothing is structural either: the comment,
    // delimiters included, is one opaque block at its original anchor.
    if (commentCloser) {
      // An unterminated comment runs to the end of the file; the empty
      // element after its final newline is not part of it (see below).
      if (i === lines.length - 1 && line === "") break;
      const at = line.indexOf(commentCloser);
      if (at >= 0) {
        const end = at + commentCloser.length;
        const html = commentCloser === "-->";
        commentCloser = null;
        // After a `%%` comment the rest of the line is read as a line of its
        // own (see opensComment). One that opens a comment or a fence leaves
        // the line whole; one that is a card or a list name is split off
        // onto its own line, as the serializer will write it anyway.
        const rest = html ? "" : line.slice(end);
        const restTrimmed = rest.trim();
        if (restTrimmed !== "" && isStructural(rest)) {
          const reopened = opensComment(restTrimmed);
          const fence = reopened ? null : fenceRun(restTrimmed);
          if (reopened) commentCloser = reopened;
          else if (fence) openFence = fence.fence;
          else if (
            (!inArchive && restTrimmed.startsWith("## ")) ||
            ((inArchive || currentLane) &&
              LIST_ITEM.test(restTrimmed) &&
              !BARE_TASK.test(restTrimmed))
          ) {
            pushExtra(line.slice(0, end));
            lines.splice(i + 1, 0, rest);
            continue;
          }
        }
      }
      pushExtra(line);
      continue;
    }

    // A `%%` comment inside a list item ends with the item (see ListItem).
    if (listItem) {
      const col = indentColumns(line);
      if (trimmed === "") listItem.blank = true;
      else if (col >= ITEM_TEXT_COLUMN) {
        listItem.blank = false;
        const open = listItem.comment;
        if (open) {
          if (line.includes(open)) listItem.comment = null;
        } else if (col - ITEM_TEXT_COLUMN <= 3) {
          const opened = opensComment(trimmed);
          if (opened && opened !== "-->") listItem.comment = opened;
        }
        // Straight after the item, these lines are card text (below). After
        // a blank line they are opaque, and open no comment of the file's.
        if ((open || listItem.comment) && !currentItem) {
          pushExtra(line);
          continue;
        }
      } else if (listItem.comment && !listItem.blank && !startsBlock(line, trimmed)) {
        // A lazy continuation line, still inside the item's comment.
        if (line.includes(listItem.comment)) listItem.comment = null;
        else if (trimmed.startsWith("<!--")) {
          currentItem = null;
          pushExtra(line);
          continue;
        }
      } else listItem = null;
    }

    // Continuation line of the current item. This must run before the
    // structural checks below so card text containing "---", "## " or
    // "```" lines can't corrupt the board on re-parse. A whitespace-only
    // continuation ("  ") is a blank line inside the card — serializeItem
    // emits one for each interior blank title line, so treating it as a
    // card boundary here would split the card on reload.
    if (currentItem && (line.startsWith("\t") || /^\s{2,}/.test(line))) {
      // Remove only the tab or two spaces that make this a list
      // continuation. Any additional indentation is card content (for
      // example, an indented code block) and must survive a save unchanged.
      currentItem.title += "\n" + (line.startsWith("\t") ? line.slice(1) : line.slice(2));
      continue;
    }

    const closer = structural ? opensComment(trimmed) : null;
    if (closer) {
      commentCloser = closer;
      currentItem = null;
      listItem = null;
      pushExtra(line);
      continue;
    }

    const run = structural ? fenceRun(trimmed) : null;
    if (run) {
      openFence = run.fence;
      currentItem = null;
      listItem = null;
      pushExtra(line);
      continue;
    }

    if (structural && trimmed === "---" && !inArchive && isArchiveSeparator(lines, i)) {
      inArchive = true;
      awaitingArchiveHeading = true;
      currentLane = null;
      currentItem = null;
      listItem = null;
      lastItem = null;
      paused.item = null;
      continue;
    }

    // Lane headings
    if (structural && trimmed.startsWith("## ")) {
      currentItem = null;
      paused.item = null;
      listItem = null;
      if (inArchive && awaitingArchiveHeading && ARCHIVE_HEADING.test(trimmed)) {
        // Consume only the archive marker. Any later headings are user content.
        awaitingArchiveHeading = false;
        continue;
      }
      if (inArchive) {
        pushExtra(line);
        continue;
      }
      const title = trimmed.substring(3).trim();
      currentLane = { id: generateId(), title, items: [], extra: [] };
      lanes.push(currentLane);
      lastItem = null;
      continue;
    }

    // A bare "- [ ]" with no text can't be a card — preserve as text
    // (otherwise the regex below would make a card titled "[ ]")
    if (structural && BARE_TASK.test(trimmed)) {
      currentItem = null;
      listItem = { comment: null, blank: false };
      pushExtra(line);
      continue;
    }

    // List item: "- text", "- [ ] text", "- [x] text", or any other
    // one-character task status ("- [-] text"), which Obsidian and the Tasks
    // plugin treat as a custom status. Only the indent is stripped: the end
    // of the line is card text, and two trailing spaces there are a Markdown
    // hard break before the first continuation line.
    const match = structural ? line.trimStart().match(LIST_ITEM) : null;
    if (match) {
      listItem = { comment: null, blank: false };
      // Items before the first lane heading have no home — preserve as text
      if (!inArchive && !currentLane) {
        currentItem = null;
        pushExtra(line);
        continue;
      }
      const checked = match[1] === "x" || match[1] === "X";
      const newItem: Item = { id: generateId(), title: match[2], checked };
      if (match[1] !== undefined && match[1] !== " " && match[1] !== "x") {
        newItem.status = match[1];
      }
      if (inArchive) archive.push(newItem);
      else currentLane!.items.push(newItem);
      currentItem = newItem;
      lastItem = newItem;
      paused.item = null;
      continue;
    }

    if (trimmed === "") {
      // Blank lines inside a lane/archive are meaningful Markdown spacing.
      // Keep them as opaque content at their original anchor.
      // The split produces a final empty element for a trailing newline;
      // serialization supplies that newline itself, so do not turn it into a
      // growing opaque block on every round-trip.
      if (i !== lines.length - 1) {
        if ((currentLane || inArchive) && !(inArchive && awaitingArchiveHeading)) {
          pushExtra(line);
        } else if (!currentLane && !inArchive && preamble.length > 0) {
          // Interior preamble blanks separate paragraphs and must survive.
          // Leading ones are skipped (and trailing ones popped below): that
          // spacing is canonical and owned by serializeBoard.
          preamble.push(line);
        }
      }
      if (currentItem) {
        paused.item = currentItem;
        paused.blanks = 0;
      }
      paused.blanks++;
      currentItem = null;
      continue;
    }

    // Text straight under a card, without the indentation the board writes.
    if (currentItem && continuesCard(currentItem, line, trimmed, lines[i + 1])) {
      currentItem.title += "\n" + line.trimStart();
      continue;
    }

    // Text indented under a card after blank lines: a further paragraph of
    // it. This comes last, so a card, a list or an archive marker written with
    // two or three spaces is still read as one. The blank lines were kept as
    // opaque content when they were read; they are the card's now.
    const resumed = paused.item;
    if (
      resumed &&
      /^(?:\t|\s{2,})/.test(line) &&
      !isTabbedCode(resumed, line) &&
      !trimmed.startsWith("%%") &&
      !trimmed.startsWith("<!--")
    ) {
      const { blanks } = paused;
      const extra = inArchive ? archiveExtra : currentLane!.extra!;
      const block = extra[extra.length - 1];
      block.lines.splice(block.lines.length - blanks);
      if (block.lines.length === 0) extra.pop();
      resumed.title += "\n".repeat(blanks + 1) + (line.startsWith("\t") ? line.slice(1) : line.slice(2));
      currentItem = resumed;
      paused.item = null;
      continue;
    }

    // Anything unrecognized is preserved verbatim and re-emitted on save
    currentItem = null;
    pushExtra(line);
  }

  while (preamble.length > 0 && preamble[preamble.length - 1] === "") preamble.pop();

  for (const lane of lanes) lane.trailing = takeTrailingBlanks(lane.items, lane.extra!);
  const archiveTrailing = takeTrailingBlanks(archive, archiveExtra);

  return { lanes, archive, frontmatter, preamble, archiveExtra, archiveTrailing };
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
  while (cut > 0 && last.lines[cut - 1].trim() === "") cut--;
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
  const titleLines = item.title.split("\n");
  lines.push(prefix + titleLines[0]);
  for (let i = 1; i < titleLines.length; i++) {
    lines.push("  " + titleLines[i]);
  }
}

/** Push opaque Markdown blocks at the same card-relative position. */
function serializeExtra(
  lines: string[],
  extra: ExtraBlock[] | undefined,
  afterItemId: string | undefined
) {
  for (const block of extra ?? []) {
    if (block.afterItemId === afterItemId) lines.push(...block.lines);
  }
}

export function serializeBoard(board: Board): string {
  const lines: string[] = [];
  lines.push("---", ...(board.frontmatter ?? DEFAULT_FRONTMATTER), "---", "");

  if (board.preamble && board.preamble.length > 0) {
    lines.push(...board.preamble, "");
  }

  for (const lane of board.lanes) {
    lines.push(`## ${lane.title}`);
    serializeExtra(lines, lane.extra, undefined);
    for (const item of lane.items) {
      serializeItem(lines, item);
      serializeExtra(lines, lane.extra, item.id);
    }
    // Keep opaque blocks even if their former card was deleted or moved.
    for (const block of lane.extra ?? []) {
      if (block.afterItemId && !lane.items.some((item) => item.id === block.afterItemId)) {
        lines.push(...block.lines);
      }
    }
    lines.push(...(lane.trailing ?? []));
    if (lines[lines.length - 1] !== "") lines.push("");
  }

  const archiveExtra = board.archiveExtra ?? [];
  const archiveTrailing = board.archiveTrailing ?? [];
  if (board.archive.length > 0 || archiveExtra.length > 0 || archiveTrailing.length > 0) {
    lines.push("---", "", "## Archive");
    serializeExtra(lines, archiveExtra, undefined);
    for (const item of board.archive) {
      serializeItem(lines, item);
      serializeExtra(lines, archiveExtra, item.id);
    }
    for (const block of archiveExtra) {
      if (block.afterItemId && !board.archive.some((item) => item.id === block.afterItemId)) {
        lines.push(...block.lines);
      }
    }
    lines.push(...archiveTrailing);
    if (lines[lines.length - 1] !== "") lines.push("");
  }

  return lines.join("\n");
}
