export interface Item {
  id: string;
  title: string;
  /** Done: the task status is `x` or `X`. */
  checked: boolean;
  /**
   * The status character as written, when it is not what `checked` alone
   * would write (`x` or a space): `X`, or a custom status such as `-` or `/`.
   * Kept so a save does not rewrite it; setting `checked` clears it.
   */
  status?: string;
}

/**
 * Markdown which the board UI does not interpret.  It is anchored to the
 * preceding card so saving a board does not move a note or callout past later
 * cards in the same lane.
 */
export interface ExtraBlock {
  afterItemId?: string;
  lines: string[];
}

export interface Lane {
  id: string;
  title: string;
  items: Item[];
  /** Unrecognized markdown under this lane, preserved in document order. */
  extra?: ExtraBlock[];
}

export interface Board {
  lanes: Lane[];
  archive: Item[];
  /** Raw frontmatter lines (between the `---` delimiters), preserved verbatim. */
  frontmatter?: string[];
  /** Unrecognized lines between the frontmatter and the first lane heading. */
  preamble?: string[];
  /** Unrecognized markdown in the archive section, preserved in document order. */
  archiveExtra?: ExtraBlock[];
}

let counter = 0;
export function generateId(): string {
  return `kb-${Date.now().toString(36)}-${(counter++).toString(36)}`;
}
