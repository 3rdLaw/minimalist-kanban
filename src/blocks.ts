/**
 * Reads the Markdown of a board line by line and says which block each line
 * belongs to. It is the one place that knows where a card, a comment, a code
 * block and so on begin and end: the parser builds the board from it, the
 * serializer checks with it that what it writes will be read back as it was
 * meant, and otherText.ts divides the text that is not in cards by it.
 *
 * It follows Obsidian's metadata cache, measured in Obsidian 1.15.1 and
 * 1.16.2 (which agree), except where a comment here says otherwise. Those
 * exceptions are all of one kind: a line straight under a card that would be
 * invisible or unreadable in the card is kept out of it, where it is shown
 * under "Other text".
 */

/** A line with nothing on it. Other white space (a no-break space) is text. */
const BLANK = /^[ \t]*$/;
/** A list item as the board reads one: a card, with or without a task box. */
const LIST_ITEM = /^[-*+][ \t]+(?:\[([^[\]])\][ \t]+)?([^ \t][^]*)$/;
/** A list item with no text, or only a task box: not a card. */
const EMPTY_ITEM = /^[-*+](?:[ \t]+\[[^[\]]\])?[ \t]*$/;
const BULLET = /^[-*+](?=[ \t]|$)/;
const NUMBER = /^(\d{1,9})[.)](?=[ \t]|$)/;
const HEADING = /^#{1,6}(?:[ \t]|$)/;
const LIST_NAME = /^##[ \t]+([^ \t][^]*)$/;
const THEMATIC_BREAK = /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
/** A thematic break, or a line only of the characters that would make the text
 * above it a heading (`===`, `--`) or a table (`--|--`). */
const RULE_OR_UNDERLINE = /^(?:(?:\*\s*){3,}|(?:_\s*){3,}|[=\-|:\s]+)$/;
/** The second row of a table, which makes the line above it the first. */
const TABLE_DELIMITER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
/** An HTML tag, comment or declaration, but not a link such as `<https://...>`. */
const HTML = /^<(?:[!?]|\/?[a-zA-Z][\w-]*(?:[\s/>]|$))/;
/** HTML whose block runs to its closing tag, blank lines included. */
const HTML_VERBATIM = /^<(pre|script|style|textarea)(?:[\s>]|$)/i;
/** HTML whose block runs to an empty line, wherever the tag is closed. */
const HTML_BLOCK_TAG =
  /^<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:\s|\/?>|$)/i;
/** Any other tag alone on its line, whose block also runs to an empty line. */
const HTML_LONE_TAG =
  /^(?:<[a-z][a-z0-9-]*(?:\s+[a-z_:][\w.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?>|<\/[a-z][a-z0-9-]*\s*>)\s*$/i;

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
function fenceRun(text: string): { fence: Fence; info: string } | null {
  const m = text.match(/^(`{3,}(?!.*`)|~{3,})([^]*)$/);
  return m && { fence: { char: m[1][0], len: m[1].length }, info: m[2] };
}

function closesFence(open: Fence, text: string): boolean {
  const run = fenceRun(text);
  return !!run && run.fence.char === open.char && run.fence.len >= open.len && BLANK.test(run.info);
}

/**
 * A line that opens a `%%` comment: one starting `%%` with no other `%` on
 * it. `%% note %%` is a paragraph with an inline comment, and `%% 50% done`,
 * `%%%` and `%%%%` are plain text. (Obsidian 1.12.7 still opened a comment at
 * a run of three or more, closing at the same run.)
 *
 * - The comment closes at the next `%%`, wherever that is on its line. What
 *   follows it there is read as a line of its own: `end %% - card` closes the
 *   comment and starts a card, and `end %% %%` opens another comment.
 * - `%%` anywhere but the start of a line (in a card's text, after a word)
 *   opens nothing beyond its own paragraph, so a later lone `%%` opens a new
 *   comment rather than closing it. (The editor's syntax highlighting
 *   disagrees: it pairs every `%%` in the file. Reading view does not, and
 *   the board follows reading view.)
 */
const OPENS_PERCENT_COMMENT = /^%%[^%]*$/;

/** Math opens at a line starting `$$` with no other `$`, and closes at the
 * end of a line: `$$ - x` closes nothing. */
const OPENS_MATH = /^\${2,}[^$]*$/;
const CLOSES_MATH = /\$\$[ \t]*$/;

/** A block that runs until something closes it, whatever is in between. */
type OpenBlock =
  | { type: "fence"; fence: Fence }
  | { type: "comment" | "html"; closer: string }
  | { type: "math" }
  /** HTML that ends at an empty line; one with only spaces does not end it. */
  | { type: "tag" };

/** The list item the lines being read may belong to. */
interface ListItem {
  /** The column its text starts at: lines indented that far are its own. */
  column: number;
  card: boolean;
  /** A line that is not the card's has come straight after it (see `text`). */
  left: boolean;
  /** Its last line so far, and the fence and comment open in it, if any. */
  last: string;
  fence: Fence | null;
  comment: boolean;
}

export type LineKind =
  /** Nothing on it, and not inside a block. */
  | "blank"
  /** A card's first line; `status` and `text` say what is on it. */
  | "card"
  /** A further line of the card, indented to its text or (`lazy`) not. */
  | "cardText"
  /** A list's name (`text`). */
  | "list"
  | "rule"
  /** The first line of a comment; the rest of it is `inside`. */
  | "comment"
  /** A further line of a block that is not a card. */
  | "inside"
  /** Anything else. */
  | "text";

export interface Line {
  kind: LineKind;
  text?: string;
  status?: string;
  lazy?: boolean;
  /** For a card: the column its text starts at. */
  column?: number;
  /** The first line of a list item that is not a card, or a further one. */
  item?: boolean;
  /** What follows a comment's closing `%%` on the line, still to be read. */
  rest?: string;
}

/** The part of a board a line is in, which decides what is structure there. */
export type Section = "preamble" | "list" | "archive";

/** Whether a line is a card, a card's text or a list there, or other text. */
export function isBoardLine({ kind }: Line, section: Section): boolean {
  if (kind === "list") return section !== "archive";
  return (kind === "card" || kind === "cardText") && section !== "preamble";
}

export function isBlank(line: string): boolean {
  return BLANK.test(line);
}

/** The width of a line's indentation, counting a tab to the next stop of 4. */
export function indentColumns(line: string): number {
  let col = 0;
  for (const ch of line) {
    if (ch === " ") col++;
    else if (ch === "\t") col += 4 - (col % 4);
    else break;
  }
  return col;
}

export function stripIndent(line: string): string {
  return line.replace(/^[ \t]+/, "");
}

/**
 * Markdown allows up to three leading spaces before a heading, a list item, a
 * rule or a fence. Four or more, or any leading tab, make an indented code
 * block (or more of the paragraph above), which is never structure.
 */
function isStructural(line: string): boolean {
  return /^ {0,3}(?![ \t])/.test(line);
}

function trimEnd(text: string): string {
  let end = text.length;
  while (end > 0 && (text[end - 1] === " " || text[end - 1] === "\t")) end--;
  return text.slice(0, end);
}

export class BlockReader {
  private open: OpenBlock | null = null;
  private item: ListItem | null = null;
  private afterBlank = true;
  /** The last line was a paragraph's, which some blocks cannot interrupt. */
  private paragraph = false;

  constructor(private section: Section) {}

  /** A reader for other text that starts on the line after a card. */
  static afterCard(section: Section): BlockReader {
    const reader = new BlockReader(section);
    reader.read("- x");
    if (reader.item) reader.item.left = true;
    return reader;
  }

  enter(section: Section) {
    this.section = section;
  }

  clone(): BlockReader {
    const copy = new BlockReader(this.section);
    copy.open = this.open && { ...this.open };
    copy.item = this.item && { ...this.item };
    copy.afterBlank = this.afterBlank;
    copy.paragraph = this.paragraph;
    return copy;
  }

  /** The next line is in a code block, or closes it. */
  get inFence(): boolean {
    return this.open?.type === "fence";
  }

  /**
   * The line that has to be written before anything else can follow, if a
   * block is open that would take it in.
   */
  closing(): string | null {
    const { open } = this;
    if (!open) return null;
    switch (open.type) {
      case "fence":
        return open.fence.char.repeat(open.fence.len);
      case "math":
        return "$$";
      case "tag":
        return "";
      default:
        return open.closer;
    }
  }

  /** What the next line can be taken into, to compare two readers by. */
  state(): string {
    return `${this.closing()} ${this.item && !this.item.left ? this.item.column : ""}`;
  }

  /** Reads a line; `next` is the one after it. */
  read(line: string, next = ""): Line {
    if (this.open) return this.inside(line, this.open);
    if (BLANK.test(line)) {
      if (this.item?.left) this.item = null;
      this.afterBlank = true;
      this.paragraph = false;
      return { kind: "blank" };
    }

    const { item } = this;
    // A line indented to the item's text is the item's, whatever is on it. A
    // block that opens in an item ends with it, so what is open in there never
    // matters to the lines after it.
    if (item && !item.left && indentColumns(line) >= item.column) {
      this.follow(item, line);
      return item.card ? { kind: "cardText" } : { kind: "inside", item: true };
    }
    return (isStructural(line) && this.start(line)) || this.text(line, next);
  }

  private inside(line: string, open: OpenBlock): Line {
    if (open.type === "tag") {
      if (line !== "") return { kind: "inside" };
      this.close();
      this.afterBlank = true;
      return { kind: "blank" };
    }
    if (open.type === "fence") {
      if (isStructural(line) && closesFence(open.fence, stripIndent(line))) this.close();
      return { kind: "inside" };
    }
    if (open.type === "math") {
      if (CLOSES_MATH.test(line)) this.close();
      return { kind: "inside" };
    }
    const at = line.toLowerCase().indexOf(open.closer);
    if (at < 0) return { kind: "inside" };
    this.close();
    if (open.closer !== "%%") return { kind: "inside" };

    const rest = line.slice(at + 2);
    if (BLANK.test(rest)) return { kind: "inside" };
    const before = this.clone();
    const read = this.read(rest);
    if ((read.kind === "card" || read.kind === "list") && isBoardLine(read, this.section)) {
      // It is written on a line of its own, and is to be read as one.
      Object.assign(this, before);
      return { kind: "inside", rest };
    }
    return { kind: "inside" };
  }

  private close(): void {
    this.open = null;
    this.item = null;
    this.afterBlank = false;
    this.paragraph = false;
  }

  /** The block a line starts, if it starts one. */
  private start(line: string): Line | null {
    const text = stripIndent(line);
    const { item, paragraph } = this;
    // Straight after an item, these are more of its paragraph, in Obsidian.
    const lazy = item !== null && !this.afterBlank;

    const begin = (kind: LineKind, open: OpenBlock | null = null): Line => {
      this.close();
      this.open = open;
      return { kind };
    };

    if (OPENS_PERCENT_COMMENT.test(text)) return begin("comment", { type: "comment", closer: "%%" });
    // Obsidian shows the cards in an HTML comment that comes straight after
    // an item. The board hides them: it is what the comment was written for,
    // and what CommonMark does. Inside a card's own comment it is only text.
    if (text.startsWith("<!--") && !(lazy && item.comment)) {
      return begin("comment", text.includes("-->") ? null : { type: "comment", closer: "-->" });
    }
    const run = fenceRun(text);
    if (run) return begin("text", { type: "fence", fence: run.fence });
    if (!lazy) {
      if (OPENS_MATH.test(text)) return begin("text", { type: "math" });
      const html = this.html(text);
      if (html !== undefined) return begin("text", html);
    }
    if (HEADING.test(text)) {
      const name = text.match(LIST_NAME);
      return name ? { ...begin("list"), text: trimEnd(name[1]) } : begin("text");
    }
    if (THEMATIC_BREAK.test(text)) return begin("rule");

    const indent = line.length - text.length;
    const marker = text.match(BULLET) ?? text.match(NUMBER);
    // A paragraph is only interrupted by a list that starts at 1, and not by
    // an item with nothing in it.
    const interrupts =
      !paragraph || item || ((marker?.[1] ?? "1") === "1" && !BLANK.test(text.slice(marker?.[0].length)));
    if (marker && interrupts) {
      const after = text.slice(marker[0].length);
      const spaces = indentColumns(" ".repeat(indent + marker[0].length) + after) - indent - marker[0].length;
      const card = marker[1] === undefined ? text.match(LIST_ITEM) : null;
      const isCard = card !== null && !EMPTY_ITEM.test(text);
      begin("text");
      this.item = {
        column: indent + marker[0].length + (BLANK.test(after) || spaces > 4 ? 1 : spaces),
        card: isCard,
        left: false,
        last: "",
        fence: null,
        comment: false,
      };
      this.follow(this.item, isCard ? card[2] : after);
      if (!isCard) return { kind: "text", item: true };
      return { kind: "card", status: card[1], text: card[2], column: this.item.column };
    }
    return null;
  }

  /** The HTML block a line starts, null if it also ends it. */
  private html(text: string): OpenBlock | null | undefined {
    const until = (closer: string): OpenBlock | null =>
      text.toLowerCase().includes(closer) ? null : { type: "html", closer };
    const verbatim = text.match(HTML_VERBATIM);
    if (verbatim) return until(`</${verbatim[1].toLowerCase()}>`);
    if (text.startsWith("<?")) return until("?>");
    if (text.startsWith("<![CDATA[")) return until("]]>");
    if (/^<![a-z]/i.test(text)) return until(">");
    if (HTML_BLOCK_TAG.test(text) || (!this.paragraph && HTML_LONE_TAG.test(text))) return { type: "tag" };
    return undefined;
  }

  /** A line that starts no block. */
  private text(line: string, next: string): Line {
    const { item } = this;
    if (item && !this.afterBlank && !item.left) {
      const text = stripIndent(line);
      if (item.card && continuesCard(item, text, next)) {
        this.follow(item, text);
        return { kind: "cardText", lazy: true };
      }
      // Other text, though Obsidian has it in the item: the item has ended
      // for the board, but it is not yet the start of a paragraph.
      if (item.card) item.left = true;
    } else if (!item?.left) this.item = null;
    this.afterBlank = false;
    this.paragraph = true;
    return { kind: "text" };
  }

  private follow(item: ListItem, line: string) {
    const text = trimEnd(stripIndent(line));
    this.afterBlank = false;
    this.paragraph = false;
    item.last = text;
    if (item.fence) {
      if (closesFence(item.fence, text)) {
        item.fence = null;
        item.last = "";
      }
    } else item.fence = fenceRun(text)?.fence ?? null;
    if (item.comment) item.comment = !text.includes("%%");
    else item.comment = OPENS_PERCENT_COMMENT.test(text);
  }
}

/**
 * Lines that were read by `was`, as they have to be written where `now` is to
 * read them the same. What comes before a line matters to it: straight under
 * a card, a tag, a `$$` or a `<pre>` starts no block, and `2.` starts no list
 * in a paragraph. Where that has changed, a blank line before or after the
 * line is put in if it helps; `same` is false if for some line it does not.
 */
export function keepReading(
  was: BlockReader,
  now: BlockReader,
  lines: string[]
): { lines: string[]; same: boolean } {
  was = was.clone();
  now = now.clone();
  let same = true;
  const kept = lines.flatMap((line, i) => {
    const { kind, rest } = was.read(line, lines[i + 1]);
    // What comes after the last line is seen to when it is written.
    const last = i === lines.length - 1;
    for (const written of last ? [[line], ["", line]] : [[line], ["", line], [line, ""], ["", line, ""]]) {
      const reader = now.clone();
      const reads = written.map((text) => reader.read(text, lines[i + 1]));
      const { kind: newKind, rest: newRest } = reads[written.indexOf(line)];
      if (newKind === kind && newRest === rest && (last || reader.state() === was.state())) {
        now = reader;
        return written;
      }
    }
    same = false;
    now.read(line, lines[i + 1]);
    return [line];
  });
  return { lines: kept, same };
}

/**
 * Whether an unindented line straight after a card is more of the card's
 * text, as Markdown reads it (a "lazy continuation line"). Only a paragraph
 * can be continued like that, so not after a code block, a table row, a
 * heading or a rule in the card. A comment on a line of its own is not taken:
 * it would be hidden in the card, where among the list's other text it can be
 * seen. Nor is a line that would mean something else once indented under the
 * card, as a save writes it.
 */
function continuesCard(item: ListItem, text: string, next: string): boolean {
  if (
    text.startsWith("%%") ||
    text.startsWith("-->") ||
    text.startsWith(">") ||
    text.startsWith("|") ||
    (text.includes("|") && TABLE_DELIMITER.test(next)) ||
    RULE_OR_UNDERLINE.test(text) ||
    HTML.test(text)
  ) {
    return false;
  }
  return (
    !item.fence &&
    item.last !== "" &&
    !/^(?:\||#{1,6}\s)/.test(item.last) &&
    !RULE_OR_UNDERLINE.test(item.last)
  );
}
