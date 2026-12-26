import { describe, test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseBoard, serializeBoard, setChecked } from "../src/parser";
import type { Board } from "../src/types";

const FM = ["---", "kanban-plugin: board", "---", ""];

function doc(...body: string[]): string {
  return [...FM, ...body, ""].join("\n");
}

// ── parseBoard ───────────────────────────────────────────

describe("parseBoard", () => {
  test("parses empty board (frontmatter only)", () => {
    const board = parseBoard("---\nkanban-plugin: board\n---\n");
    expect(board.lanes).toHaveLength(0);
    expect(board.archive).toHaveLength(0);
  });

  test("parses lanes from ## headings", () => {
    const board = parseBoard(
      "---\nkanban-plugin: board\n---\n\n## To Do\n\n## In Progress\n\n## Done\n"
    );
    expect(board.lanes).toHaveLength(3);
    expect(board.lanes.map((l) => l.title)).toEqual([
      "To Do",
      "In Progress",
      "Done",
    ]);
  });

  test("parses plain list items", () => {
    const board = parseBoard(
      "---\nkanban-plugin: board\n---\n\n## Col\n- Alpha\n- Beta\n"
    );
    expect(board.lanes[0].items).toHaveLength(2);
    expect(board.lanes[0].items[0].title).toBe("Alpha");
    expect(board.lanes[0].items[0].checked).toBe(false);
  });

  test("parses unchecked checkbox items", () => {
    const board = parseBoard(
      "---\nkanban-plugin: board\n---\n\n## Col\n- [ ] Task\n"
    );
    const item = board.lanes[0].items[0];
    expect(item.title).toBe("Task");
    expect(item.checked).toBe(false);
  });

  test("parses checked checkbox items", () => {
    const board = parseBoard(
      "---\nkanban-plugin: board\n---\n\n## Col\n- [x] Done\n- [X] Also done\n"
    );
    expect(board.lanes[0].items[0].checked).toBe(true);
    expect(board.lanes[0].items[1].checked).toBe(true);
  });

  test("parses mixed plain and checkbox items", () => {
    const board = parseBoard(
      "---\nkanban-plugin: board\n---\n\n## Col\n- Plain\n- [ ] Unchecked\n- [x] Checked\n"
    );
    const items = board.lanes[0].items;
    expect(items[0].checked).toBe(false);
    expect(items[1].checked).toBe(false);
    expect(items[2].checked).toBe(true);
  });

  test("parses multi-line items (continuation lines)", () => {
    const md = [
      "---",
      "kanban-plugin: board",
      "---",
      "",
      "## Col",
      "- Line one",
      "  Line two",
      "  Line three",
      "- Next item",
    ].join("\n");
    const items = parseBoard(md).lanes[0].items;
    expect(items).toHaveLength(2);
    expect(items[0].title).toBe("Line one\nLine two\nLine three");
    expect(items[1].title).toBe("Next item");
  });

  test("parses archive section", () => {
    const md = [
      "---",
      "kanban-plugin: board",
      "---",
      "",
      "## Active",
      "- Task",
      "",
      "---",
      "",
      "## Archive",
      "- Old task",
      "- [x] Ancient",
    ].join("\n");
    const board = parseBoard(md);
    expect(board.lanes).toHaveLength(1);
    expect(board.lanes[0].title).toBe("Active");
    expect(board.archive).toHaveLength(2);
    expect(board.archive[0].title).toBe("Old task");
    expect(board.archive[1].checked).toBe(true);
  });

  test("handles board with no archive", () => {
    const board = parseBoard(
      "---\nkanban-plugin: board\n---\n\n## Col\n- Item\n"
    );
    expect(board.archive).toHaveLength(0);
  });

  test("handles empty lanes", () => {
    const board = parseBoard(
      "---\nkanban-plugin: board\n---\n\n## Empty\n\n## Also Empty\n"
    );
    expect(board.lanes).toHaveLength(2);
    expect(board.lanes[0].items).toHaveLength(0);
    expect(board.lanes[1].items).toHaveLength(0);
  });

  test("items before any heading become preamble text, not cards", () => {
    const board = parseBoard(
      "---\nkanban-plugin: board\n---\n\n- Orphan\n\n## Col\n- Real\n"
    );
    expect(board.lanes).toHaveLength(1);
    expect(board.lanes[0].items).toHaveLength(1);
    expect(board.lanes[0].items[0].title).toBe("Real");
    expect(board.preamble).toEqual(["- Orphan"]);
  });

  test("assigns unique ids", () => {
    const board = parseBoard(
      "---\nkanban-plugin: board\n---\n\n## A\n- One\n- Two\n## B\n- Three\n"
    );
    const ids = [
      board.lanes[0].id,
      board.lanes[1].id,
      ...board.lanes[0].items.map((i) => i.id),
      ...board.lanes[1].items.map((i) => i.id),
    ];
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("handles * bullet character", () => {
    const board = parseBoard(
      "---\nkanban-plugin: board\n---\n\n## Col\n* Star bullet\n"
    );
    expect(board.lanes[0].items[0].title).toBe("Star bullet");
  });
});

// ── serializeBoard ───────────────────────────────────────

describe("serializeBoard", () => {
  function makeBoard(overrides?: Partial<Board>): Board {
    return {
      lanes: [
        {
          id: "l1",
          title: "To Do",
          items: [
            { id: "i1", title: "Task A", checked: false },
            { id: "i2", title: "Task B", checked: false },
          ],
        },
      ],
      archive: [],
      ...overrides,
    };
  }

  test("serializes basic board with frontmatter", () => {
    const md = serializeBoard(makeBoard());
    expect(md).toContain("---\nkanban-plugin: board\n---");
    expect(md).toContain("## To Do");
    expect(md).toContain("- [ ] Task A");
    expect(md).toContain("- [ ] Task B");
  });

  test("serializes checkbox items", () => {
    const board = makeBoard({
      lanes: [
        {
          id: "l1",
          title: "Col",
          items: [
            { id: "i1", title: "Open", checked: false },
            { id: "i2", title: "Done", checked: true },
          ],
        },
      ],
    });
    const md = serializeBoard(board);
    expect(md).toContain("- [ ] Open");
    expect(md).toContain("- [x] Done");
  });

  test("serializes multi-line items with indentation", () => {
    const board = makeBoard({
      lanes: [
        {
          id: "l1",
          title: "Col",
          items: [
            {
              id: "i1",
              title: "First\nSecond\nThird",
              checked: false,
            },
          ],
        },
      ],
    });
    const md = serializeBoard(board);
    expect(md).toContain("- [ ] First\n  Second\n  Third");
  });

  test("serializes archive section when present", () => {
    const board = makeBoard({
      archive: [
        { id: "a1", title: "Archived", checked: false },
      ],
    });
    const md = serializeBoard(board);
    expect(md).toContain("---\n\n## Archive\n- [ ] Archived");
  });

  test("omits archive section when empty", () => {
    const md = serializeBoard(makeBoard());
    expect(md).not.toContain("Archive");
    // Should not contain the --- separator for archive
    const lines = md.split("\n");
    const dashLines = lines.filter((l) => l === "---");
    // Only the frontmatter delimiters
    expect(dashLines).toHaveLength(2);
  });
});

// ── Round-trip ───────────────────────────────────────────

describe("round-trip (parse → serialize → parse)", () => {
  test("preserves basic board", () => {
    const original =
      "---\nkanban-plugin: board\n---\n\n## To Do\n- Task one\n- Task two\n\n## Done\n- Finished\n";
    const board = parseBoard(original);
    const serialized = serializeBoard(board);
    const reparsed = parseBoard(serialized);

    expect(reparsed.lanes.map((l) => l.title)).toEqual(
      board.lanes.map((l) => l.title)
    );
    expect(reparsed.lanes[0].items.map((i) => i.title)).toEqual(
      board.lanes[0].items.map((i) => i.title)
    );
  });

  test("preserves multi-line items", () => {
    const original = [
      "---",
      "kanban-plugin: board",
      "---",
      "",
      "## Col",
      "- Line 1",
      "  Line 2",
      "",
    ].join("\n");
    const reparsed = parseBoard(serializeBoard(parseBoard(original)));
    expect(reparsed.lanes[0].items[0].title).toBe("Line 1\nLine 2");
  });

  test("preserves checkbox state", () => {
    const original =
      "---\nkanban-plugin: board\n---\n\n## Col\n- [ ] Open\n- [x] Done\n- Plain\n";
    const reparsed = parseBoard(serializeBoard(parseBoard(original)));
    const items = reparsed.lanes[0].items;
    expect(items[0]).toMatchObject({ checked: false, title: "Open" });
    expect(items[1]).toMatchObject({ checked: true, title: "Done" });
    // Plain bullets are normalized to (unchecked) tasks on save
    expect(items[2]).toMatchObject({ checked: false, title: "Plain" });
  });

  test("preserves archive section", () => {
    const original = [
      "---",
      "kanban-plugin: board",
      "---",
      "",
      "## Active",
      "- Task",
      "",
      "---",
      "",
      "## Archive",
      "- Old",
      "",
    ].join("\n");
    const reparsed = parseBoard(serializeBoard(parseBoard(original)));
    expect(reparsed.lanes).toHaveLength(1);
    expect(reparsed.archive).toHaveLength(1);
    expect(reparsed.archive[0].title).toBe("Old");
  });
});

// ── Structure injection via card text ────────────────────

describe("card text containing structural markers", () => {
  test("card text with a --- line survives round-trip without corrupting the board", () => {
    const board: Board = {
      lanes: [
        {
          id: "l1",
          title: "Col",
          items: [{ id: "i1", title: "progress\n---\nstill here", checked: false }],
        },
        { id: "l2", title: "Other", items: [{ id: "i2", title: "two", checked: false }] },
      ],
      archive: [],
    };
    const reparsed = parseBoard(serializeBoard(board));
    expect(reparsed.lanes).toHaveLength(2);
    expect(reparsed.archive).toHaveLength(0);
    expect(reparsed.lanes[0].items[0].title).toBe("progress\n---\nstill here");
    expect(reparsed.lanes[1].items[0].title).toBe("two");
  });

  test("card text with a ## line does not create a phantom lane", () => {
    const board: Board = {
      lanes: [
        {
          id: "l1",
          title: "Col",
          items: [{ id: "i1", title: "note\n## Not A Lane", checked: false }],
        },
      ],
      archive: [],
    };
    const reparsed = parseBoard(serializeBoard(board));
    expect(reparsed.lanes).toHaveLength(1);
    expect(reparsed.lanes[0].items[0].title).toBe("note\n## Not A Lane");
  });

  test("card text with ## Archive does not start the archive section", () => {
    const board: Board = {
      lanes: [
        {
          id: "l1",
          title: "Col",
          items: [
            { id: "i1", title: "tricky\n---\n## Archive", checked: false },
            { id: "i2", title: "after", checked: false },
          ],
        },
      ],
      archive: [],
    };
    const reparsed = parseBoard(serializeBoard(board));
    expect(reparsed.archive).toHaveLength(0);
    expect(reparsed.lanes[0].items).toHaveLength(2);
    expect(reparsed.lanes[0].items[0].title).toBe("tricky\n---\n## Archive");
  });
});

// ── Content preservation ─────────────────────────────────

describe("content preservation", () => {
  test("preserves extra frontmatter keys", () => {
    const md =
      "---\nkanban-plugin: board\ntags: [project, q2]\naliases: [Sprint Board]\n---\n\n## To Do\n- task\n";
    const out = serializeBoard(parseBoard(md));
    expect(out).toContain("tags: [project, q2]");
    expect(out).toContain("aliases: [Sprint Board]");
    expect(out).toContain("kanban-plugin: board");
  });

  test("adds default frontmatter when the file has none", () => {
    const board = parseBoard("## A\n- x\n");
    expect(board.lanes).toHaveLength(1);
    expect(serializeBoard(board)).toMatch(/^---\nkanban-plugin: board\n---\n/);
  });

  test("frontmatter is only recognized at the start of the document", () => {
    const md = "\n---\nkanban-plugin: board\n---\n\n## A\n- x\n";
    const board = parseBoard(md);
    expect(board.frontmatter).toBeUndefined();
    expect(board.lanes.map((l) => l.title)).toEqual(["A"]);
    // The stray --- block is kept as preamble text
    expect(board.preamble).toContain("kanban-plugin: board");
  });

  test("a --- not followed by ## Archive is a thematic break, not the archive separator", () => {
    const md =
      "---\nkanban-plugin: board\n---\n\n## A\n- one\n\n---\n\n## B\n- two\n";
    const board = parseBoard(md);
    expect(board.lanes.map((l) => l.title)).toEqual(["A", "B"]);
    expect(board.archive).toHaveLength(0);
    // ...and it survives the round-trip
    const out = serializeBoard(board);
    expect(out).toContain("---");
    const reparsed = parseBoard(out);
    expect(reparsed.lanes.map((l) => l.title)).toEqual(["A", "B"]);
  });

  test("code fence content is not parsed as cards or lanes", () => {
    const md = [
      "---",
      "kanban-plugin: board",
      "---",
      "",
      "## Col",
      "- real card",
      "",
      "```js",
      "- not a card",
      "## not a lane",
      "```",
      "",
    ].join("\n");
    const board = parseBoard(md);
    expect(board.lanes).toHaveLength(1);
    expect(board.lanes[0].items).toHaveLength(1);
    const out = serializeBoard(board);
    expect(out).toContain("- not a card");
    expect(out).toContain("## not a lane");
    const reparsed = parseBoard(out);
    expect(reparsed.lanes).toHaveLength(1);
    expect(reparsed.lanes[0].items).toHaveLength(1);
  });

  describe("a line of inline code that starts with three backticks", () => {
    const titles = (board: Board) => board.lanes.map((l) => [l.title, l.items.map((i) => i.title)]);
    // CommonMark: a backtick fence's info string cannot contain a backtick,
    // so this line is a paragraph and opens no code block.
    const inline = "```npm test``` before merging";

    test("hides none of the cards and lists after it, and saves unchanged", () => {
      const md = doc("## Todo", "- [ ] one", "", inline, "", "- [ ] two", "", "## Done", "- [ ] three");
      const board = parseBoard(md);
      expect(titles(board)).toEqual([["Todo", ["one", "two"]], ["Done", ["three"]]]);
      expect(serializeBoard(board)).toBe(md);
    });

    test("a list added after it is still there after a save", () => {
      const board = parseBoard(doc("## Todo", inline));
      board.lanes.push({ id: "new", title: "New List", items: [] });
      expect(titles(parseBoard(serializeBoard(board)))).toEqual([["Todo", []], ["New List", []]]);
    });

    test("does not end a fence, and a tilde fence may have backticks in its info", () => {
      const open = doc("## Todo", "```", inline, "- [ ] code", "```", "- [ ] live");
      expect(titles(parseBoard(open))).toEqual([["Todo", ["live"]]]);
      const tilde = doc("## Todo", "~~~ `js`", "- [ ] code", "~~~", "- [ ] live");
      expect(titles(parseBoard(tilde))).toEqual([["Todo", ["live"]]]);
    });

    test("after a %% comment's closer it starts no fence", () => {
      const md = doc("## Todo", "%%", "- [ ] a", `x %%${inline}`, "- [ ] b");
      expect(titles(parseBoard(md))).toEqual([["Todo", ["b"]]]);
    });

    test("is lazy text of a list item, so it does not end the item's %% comment", () => {
      // Still in the item's comment, the <!-- opens nothing: see ListItem.
      const md = doc("## Todo", "- [ ] x", "  %%", inline, "<!--", "- [ ] y", "-->", "- [ ] z");
      expect(titles(parseBoard(md))[0][1]).toEqual([`x\n%%\n${inline}`, "y", "z"]);
    });
  });

  describe("multiline comments", () => {
    const titles = (board: Board) => board.lanes.map((l) => [l.title, l.items.map((i) => i.title)]);

    test("cards in an HTML comment are not cards, and save unchanged", () => {
      const md = doc("## Todo", "<!--", "- [ ] hidden draft", "-->", "- [ ] visible");
      const board = parseBoard(md);
      expect(titles(board)).toEqual([["Todo", ["visible"]]]);
      expect(serializeBoard(board)).toBe(md);
    });

    test("headings, archive markers and fences in a comment are not structure", () => {
      for (const [open, close] of [["<!--", "-->"], ["%%", "%%"]]) {
        const md = doc(
          "## Todo",
          "- [ ] a",
          open,
          "## Hidden lane",
          "- [ ] hidden",
          "```",
          "---",
          "",
          "## Archive",
          "- [ ] hidden archived",
          close,
          "- [ ] b"
        );
        const board = parseBoard(md);
        expect(titles(board), open).toEqual([["Todo", ["a", "b"]]]);
        expect(board.archive, open).toEqual([]);
        expect(serializeBoard(board), open).toBe(md);
      }
    });

    test("a comment opened and closed on one line hides nothing after it", () => {
      const md = doc(
        "## Todo",
        "<!-- note -->",
        "- [ ] a",
        "%% note %%",
        "- [ ] b",
        "<!-->",
        "- [ ] c",
        "%%% x %%",
        "- [ ] d"
      );
      const board = parseBoard(md);
      expect(titles(board)).toEqual([["Todo", ["a", "b", "c", "d"]]]);
      expect(serializeBoard(board)).toBe(md);
    });

    test("the comment ends on the line holding its closing delimiter", () => {
      const md = doc("## Todo", "<!-- start", "- [ ] hidden", "end --> trailing", "- [ ] live", "%% a", "- [ ] hidden 2", "b %%", "- [ ] live 2");
      const board = parseBoard(md);
      expect(titles(board)).toEqual([["Todo", ["live", "live 2"]]]);
      expect(serializeBoard(board)).toBe(md);
    });

    test("the other comment syntax does not close a comment", () => {
      const md = doc("## Todo", "<!--", "%%", "- [ ] hidden", "-->", "- [ ] live");
      expect(titles(parseBoard(md))).toEqual([["Todo", ["live"]]]);
    });

    test("only a comment at the start of a line opens a block", () => {
      // Inside a card's text, or after other text, a comment is card or
      // paragraph text, as CommonMark has it: it ends with its block.
      const md = doc("## Todo", "- [ ] a <!--", "  - inside a", "text %%", "- [ ] b", "-->");
      const board = parseBoard(md);
      expect(titles(board)).toEqual([["Todo", ["a <!--\n- inside a\ntext %%", "b"]]]);
      expect(serializeBoard(board)).toBe(
        doc("## Todo", "- [ ] a <!--", "  - inside a", "  text %%", "- [ ] b", "-->")
      );
    });

    test("a comment indented as card text stays card text", () => {
      const md = doc("## Todo", "- [ ] a", "  <!--", "  - inside a", "  -->", "- [ ] b");
      const board = parseBoard(md);
      expect(titles(board)).toEqual([["Todo", ["a\n<!--\n- inside a\n-->", "b"]]]);
    });

    test("a comment opener inside a fence is code, not a comment", () => {
      const md = doc("## Todo", "```", "<!--", "%%", "```", "- [ ] live");
      const board = parseBoard(md);
      expect(titles(board)).toEqual([["Todo", ["live"]]]);
      expect(serializeBoard(board)).toBe(md);
    });

    test("an unclosed comment runs to the end of the file and saves unchanged", () => {
      const md = doc("## Todo", "- [ ] a", "", "<!--", "- [ ] hidden", "", "## Hidden", "- [ ] hidden 2");
      const board = parseBoard(md);
      expect(titles(board)).toEqual([["Todo", ["a"]]]);
      const out = serializeBoard(board);
      expect(out).toBe(md);
      expect(serializeBoard(parseBoard(out))).toBe(out);
    });

    test("a comment before the first list is kept in the preamble", () => {
      const md = doc("%%", "## Not a list", "%%", "", "## Todo", "- [ ] a");
      const board = parseBoard(md);
      expect(titles(board)).toEqual([["Todo", ["a"]]]);
      expect(board.preamble).toEqual(["%%", "## Not a list", "%%"]);
      expect(serializeBoard(board)).toBe(md);
    });

    test("moving and archiving the cards around a comment keeps it whole and closed", () => {
      const md = doc("## Todo", "- [ ] before", "<!--", "- [ ] hidden", "-->", "- [ ] after", "", "## Done", "- [ ] x");
      const board = parseBoard(md);
      const [todo, done] = board.lanes;
      const [before, after] = todo.items;
      // The card the comment follows moves to another list; the one after it is archived.
      todo.items = [];
      done.items.push(before);
      board.archive.push(after);

      const out = serializeBoard(board);
      const reparsed = parseBoard(out);
      expect(titles(reparsed)).toEqual([["Todo", []], ["Done", ["x", "before"]]]);
      expect(reparsed.archive.map((i) => i.title)).toEqual(["after"]);
      expect(out).toContain("<!--\n- [ ] hidden\n-->");
      expect(serializeBoard(reparsed)).toBe(out);
    });

    // The `%%` cases below pin what Obsidian 1.12.7's reading view (and its
    // metadata cache, which agrees) shows for the same text in a plain note;
    // see opensComment and ListItem in src/parser.ts. Each also checks that a
    // save is a fixed point.
    const saved = (md: string) => {
      const out = serializeBoard(parseBoard(md));
      expect(serializeBoard(parseBoard(out))).toBe(out);
      return out;
    };

    test("a %% in a card's text does not pair with a later lone %%, which opens a comment", () => {
      // The editor's highlighting pairs them and greys out "a2"; reading view
      // shows "a2" and hides "a3".
      for (const first of ["- [ ] a1 %%", "para %%"]) {
        const md = doc("## Todo", first, "- [ ] a2", "%%", "- [ ] a3");
        const board = parseBoard(md);
        expect(titles(board), first).toEqual([["Todo", first === "para %%" ? ["a2"] : ["a1 %%", "a2"]]]);
        expect(saved(md), first).toBe(md);
      }
    });

    test("a %% in inline code still opens and closes comments", () => {
      // Reading view does not exempt code spans: `%%` in one does not open a
      // comment mid-line (it is not at the start), but closes an open one.
      expect(titles(parseBoard(doc("## Todo", "- [ ] c1 `%%`", "- [ ] c2", "%%", "- [ ] c3")))).toEqual([
        ["Todo", ["c1 `%%`", "c2"]],
      ]);
      const md = doc("## Todo", "%%", "- [ ] g1", "`%%`", "- [ ] g2", "%%", "- [ ] g3");
      expect(titles(parseBoard(md))).toEqual([["Todo", ["g2"]]]);
      expect(saved(md)).toBe(md);
    });

    test("a comment's closing %% inside a fence closes it, and the fence's end opens one", () => {
      const md = doc("## Todo", "%%", "```", "%%", "```", "- [ ] c2", "```");
      expect(titles(parseBoard(md))).toEqual([["Todo", []]]);
      expect(saved(md)).toBe(md);
    });

    test("an unclosed %% comment hides the rest of the file; an unclosed inline %% hides nothing", () => {
      expect(titles(parseBoard(doc("## Todo", "- [ ] e1", "%%", "- [ ] e2", "", "## Next", "- [ ] e3")))).toEqual([
        ["Todo", ["e1"]],
      ]);
      expect(titles(parseBoard(doc("## Todo", "- [ ] e1 %%", "- [ ] e2", "", "## Next", "- [ ] e3")))).toEqual([
        ["Todo", ["e1 %%", "e2"]],
        ["Next", ["e3"]],
      ]);
    });

    test("only a line starting %% with no other % on it opens a comment, closed by the next %%", () => {
      const cases: [string[], string[]][] = [
        // A run of three or more is text (since some Obsidian after 1.12.7).
        [["%%%", "- [ ] a", "%%", "- [ ] b"], ["a"]],
        [["%%%", "- [ ] a", "%%%%", "- [ ] b"], ["a", "b"]],
        [["%%%%", "- [ ] a", "%%", "- [ ] b", "%%", "- [ ] c"], ["a", "c"]],
        [["%%%%%", "- [ ] a"], ["a"]],
        [["%%% x", "- [ ] a"], ["a"]],
        // So is a line with a percentage in it, in every Obsidian measured.
        [["%% 50% done", "- [ ] a", "%%", "- [ ] b"], ["a"]],
        [["%% done 50%", "- [ ] a"], ["a"]],
        [["%% x %%%", "- [ ] a"], ["a"]],
        // A longer run still closes, and what is left of it may open another.
        [["%%", "- [ ] a", "%%%", "- [ ] b"], ["b"]],
        [["%%", "- [ ] a", "x %%% y", "- [ ] b"], ["b"]],
        [["%%", "- [ ] a", "%%%%", "- [ ] b"], []],
        [["%%", "- [ ] a", "%%%%%", "- [ ] b"], ["b"]],
        [["%%", "- [ ] a", "%% %% 5%", "- [ ] b"], ["b"]],
        [["%%", "- [ ] a", "50% x", "- [ ] b", "%%", "- [ ] c"], ["c"]],
        [["%%x", "- [ ] a", "%%", "- [ ] b"], ["b"]],
      ];
      for (const [body, live] of cases) {
        const md = doc("## Todo", ...body);
        expect(titles(parseBoard(md)), body.join(" / ")).toEqual([["Todo", live]]);
        expect(saved(md), body.join(" / ")).toBe(md);
      }
    });

    test("text after the closing %% on its line is read as a line of its own", () => {
      // Plain text stays in the comment's block, byte for byte.
      const tail = doc("## Todo", "- [ ] b1", "%%", "- [ ] b2", "end %% tail", "- [ ] b3");
      expect(titles(parseBoard(tail))).toEqual([["Todo", ["b1", "b3"]]]);
      expect(saved(tail)).toBe(tail);

      // Another comment, or a fence, starts there and keeps the line whole.
      for (const close of ["%%%%", "x %%%%", "x %% %%", "%% %% y"]) {
        const md = doc("## Todo", "%%", "- [ ] a", close, "- [ ] b", "%%", "- [ ] c");
        expect(titles(parseBoard(md)), close).toEqual([["Todo", ["c"]]]);
        expect(saved(md), close).toBe(md);
      }
      const fence = doc("## Todo", "%%", "- [ ] a", "x %%```", "- [ ] b", "```", "- [ ] c");
      expect(titles(parseBoard(fence))).toEqual([["Todo", ["c"]]]);
      expect(saved(fence)).toBe(fence);

      // An indented code block is not a card.
      const code = doc("## Todo", "%%", "- [ ] a", "x %%    - b", "- [ ] c");
      expect(titles(parseBoard(code))).toEqual([["Todo", ["c"]]]);
      expect(saved(code)).toBe(code);
    });

    test("a card or list after the closing %% is live, and is saved on its own line", () => {
      const md = doc("## Todo", "%%", "- [ ] a", "x %%- [ ] b", "  cont", "- [ ] c");
      expect(titles(parseBoard(md))).toEqual([["Todo", ["b\ncont", "c"]]]);
      expect(saved(md)).toBe(doc("## Todo", "%%", "- [ ] a", "x %%", "- [ ] b", "  cont", "- [ ] c"));

      for (const close of ["%% - b", "x %%- b", "x %%  - b", "x %%- b %% y"]) {
        const board = parseBoard(doc("## Todo", "%%", "- [ ] a", close, "- [ ] c"));
        expect(board.lanes[0].items.map((i) => i.title.split(" ")[0]), close).toEqual(["b", "c"]);
      }

      const lane = doc("## Todo", "%%", "- [ ] a", "x %% ## Next", "- [ ] b");
      expect(titles(parseBoard(lane))).toEqual([["Todo", []], ["Next", ["b"]]]);
      expect(saved(lane)).toBe(doc("## Todo", "%%", "- [ ] a", "x %%", "", "## Next", "- [ ] b"));
    });

    test("a %% comment inside a list item ends with the item", () => {
      // Indented to the card's text after a blank line, the comment is the
      // card's: the next card ends it, and the lone %% after that opens one.
      const cases: [string[], string[]][] = [
        [["- [ ] x", "", "  %%", "- [ ] y", "%%", "- [ ] z"], ["x\n\n%%", "y"]],
        [["- [ ] x", "", "   %%", "- [ ] y", "%%", "- [ ] z"], ["x\n\n %%", "y"]],
        [["- [ ] x", "", "  %%%", "- [ ] y", "%%", "- [ ] z"], ["x\n\n%%%", "y"]],
        [["- [ ] x", "", "  %%", "", "- [ ] y", "%%", "- [ ] z"], ["x\n\n%%", "y"]],
        // Closed after a blank line, inside the card.
        [["- [ ] x", "- [ ] y", "  %%", "", "  %%", "- [ ] z"], ["x", "y\n%%\n\n%%", "z"]],
        // What the comment hides is the card's too.
        [["- [ ] x", "", "  %%", "  - [ ] n", "- [ ] y"], ["x\n\n%%\n- [ ] n", "y"]],
        [["- [ ] x", "", "  %%", "", "  more", "- [ ] y"], ["x\n\n%%\n\nmore", "y"]],
        // Less indented than the card's text, it is the file's comment.
        [["- [ ] x", "", " %%", "- [ ] y", "%%", "- [ ] z"], ["x", "z"]],
        [["- [ ] x", " %%", "- [ ] y", "%%", "- [ ] z"], ["x", "z"]],
        // A %% at the margin is a new comment of the file's, even while the
        // card's own is open; so is one after an unindented line.
        [["- [ ] x", "  %%", "%%", "- [ ] y"], ["x\n%%"]],
        [["- [ ] x", "", "  %%", "text", "%%", "- [ ] y"], ["x\n\n%%\ntext"]],
        // An unindented <!-- straight after the card's text is lazy text in
        // the card's comment, not an HTML comment.
        [["- [ ] x", "  %%", "<!--", "- [ ] y", "-->", "- [ ] z"], ["x\n%%", "y", "z"]],
        // An HTML comment in the card ends with it as well.
        [["- [ ] x", "", "  <!--", "- [ ] y", "-->", "- [ ] z"], ["x\n\n<!--", "y", "z"]],
      ];
      for (const [body, live] of cases) {
        const md = doc("## Todo", ...body);
        const label = body.join(" / ");
        expect(titles(parseBoard(md))[0], label).toEqual(["Todo", live]);
        // A save indents the card's lines, the blank ones too.
        expect(saved(md).replace(/^ +$/gm, "").replace(/^ +/gm, ""), label).toBe(md.replace(/^ +/gm, ""));
      }
      const para = doc("## Todo", "- [ ] x", "", "  para", "", "  %%", "- [ ] y", "%%", "- [ ] z");
      expect(titles(parseBoard(para))[0][1]).toEqual(["x\n\npara\n\n%%", "y"]);
      saved(para);
      const lazy = doc("## Todo", "- [ ] x", "  %%", "text", "%%", "- [ ] y");
      expect(titles(parseBoard(lazy))[0][1]).toEqual(["x\n%%\ntext"]);
      saved(lazy);
      // A list name ends the card, and its comment.
      const lane = doc("## Todo", "- [ ] x", "", "  %%", "## H", "- [ ] y", "%%", "- [ ] z");
      expect(titles(parseBoard(lane))).toEqual([
        ["Todo", ["x\n\n%%"]],
        ["H", ["y"]],
      ]);
      saved(lane);
    });

    test("the comment of a card with a wide marker is what it was after a save", () => {
      // "-   x" has its text at column 4, so "  %%" is the file's comment. A
      // save writes the card as "- [ ] x", and the comment without the spaces
      // that would then make it the card's.
      const md = doc("## Todo", "-   x", "", "  %%", "- y", "%%", "- z");
      expect(titles(parseBoard(md))).toEqual([["Todo", ["x", "z"]]]);
      expect(saved(md)).toBe(doc("## Todo", "- [ ] x", "", "%%", "- y", "%%", "- [ ] z"));
    });
  });

  test("text before the first lane is preserved as preamble", () => {
    const md =
      "---\nkanban-plugin: board\n---\n\nSome intro the user wrote.\n\n## To Do\n- task\n";
    const out = serializeBoard(parseBoard(md));
    expect(out).toContain("Some intro the user wrote.");
    // Stable across a second round-trip
    expect(serializeBoard(parseBoard(out))).toBe(out);
  });

  test("unrecognized lines under a lane are preserved", () => {
    const md = [
      "---",
      "kanban-plugin: board",
      "---",
      "",
      "## Col",
      "- card",
      "",
      "### Subheading note",
      "Free paragraph here.",
      "",
    ].join("\n");
    const out = serializeBoard(parseBoard(md));
    expect(out).toContain("### Subheading note");
    expect(out).toContain("Free paragraph here.");
    const reparsed = parseBoard(out);
    expect(reparsed.lanes[0].items).toHaveLength(1);
    expect(serializeBoard(reparsed)).toBe(out);
  });

  test("keeps unrecognized content between the cards it originally separated", () => {
    const md = [
      "---",
      "kanban-plugin: board",
      "---",
      "",
      "## Col",
      "- first",
      "> Supporting callout for first",
      "- second",
    ].join("\n");
    const out = serializeBoard(parseBoard(md));
    expect(out.indexOf("- [ ] first")).toBeLessThan(out.indexOf("> Supporting callout"));
    expect(out.indexOf("> Supporting callout")).toBeLessThan(out.indexOf("- [ ] second"));
  });

  test("preserves blank lines and indentation inside a card", () => {
    const md = [
      "---",
      "kanban-plugin: board",
      "---",
      "",
      "## Col",
      "- first",
      "    indented code",
      "",
      "- second",
    ].join("\n");
    const out = serializeBoard(parseBoard(md));
    expect(out).toContain("- [ ] first\n    indented code\n\n- [ ] second");
  });

  test("preserves headings written after the archive marker", () => {
    const md = [
      "---",
      "kanban-plugin: board",
      "---",
      "",
      "## Col",
      "- active",
      "---",
      "## Archive",
      "- old",
      "## Archive notes",
      "Retain this text.",
    ].join("\n");
    const out = serializeBoard(parseBoard(md));
    expect(out).toContain("## Archive notes");
    expect(out).toContain("Retain this text.");
  });

  test("a card with an interior blank line survives a save/reload cycle", () => {
    // A user can type a blank line between paragraphs while editing a card;
    // the blank continuation must not split the card on re-parse.
    const board = parseBoard("---\nkanban-plugin: board\n---\n\n## Col\n- seed\n");
    board.lanes[0].items[0].title = "para one\n\npara two";
    const out = serializeBoard(board);
    const reparsed = parseBoard(out);
    expect(reparsed.lanes[0].items).toHaveLength(1);
    expect(reparsed.lanes[0].items[0].title).toBe("para one\n\npara two");
    expect(serializeBoard(reparsed)).toBe(out);
  });

  test("a whitespace-only indented line stays inside the card", () => {
    const md = [
      "---",
      "kanban-plugin: board",
      "---",
      "",
      "## Col",
      "- first",
      "  ",
      "  more",
      "- second",
      "",
    ].join("\n");
    const board = parseBoard(md);
    expect(board.lanes[0].items.map((i) => i.title)).toEqual([
      "first\n\nmore",
      "second",
    ]);
    const out = serializeBoard(board);
    expect(out).toContain("- [ ] first\n  \n  more\n- [ ] second");
    expect(serializeBoard(parseBoard(out))).toBe(out);
  });

  test("a hard break (two trailing spaces) survives a save/reload cycle", () => {
    // Two trailing spaces before a newline are a Markdown hard break, on the
    // card's first line as much as on its continuation lines.
    const board = parseBoard(doc("## Col", "- seed"));
    const title = "first  \nsecond  \nthird";
    board.lanes[0].items[0].title = title;
    const out = serializeBoard(board);
    expect(out).toContain("- [ ] first  \n  second  \n  third");
    const reparsed = parseBoard(out);
    expect(reparsed.lanes[0].items[0].title).toBe(title);
    expect(serializeBoard(reparsed)).toBe(out);
  });

  test("the end of a card's first line is kept as written", () => {
    const md = doc("## Col", "- [ ] first  ", "  second", "-   spaced\t", "* [x] done ");
    const board = parseBoard(md);
    expect(board.lanes[0].items.map((i) => i.title)).toEqual([
      "first  \nsecond",
      "spaced\t",
      "done ",
    ]);
    expect(serializeBoard(board)).toBe(
      doc("## Col", "- [ ] first  ", "  second", "- [ ] spaced\t", "- [x] done ")
    );
  });

  test("a list marker followed by only whitespace is not a card", () => {
    const md = doc("## Col", "-   ", "- [ ]   ", "- real");
    const board = parseBoard(md);
    expect(board.lanes[0].items.map((i) => i.title)).toEqual(["real"]);
    expect(serializeBoard(board)).toBe(doc("## Col", "-   ", "- [ ]   ", "- [ ] real"));
  });

  test("tab-indented continuation lines belong to the card", () => {
    const md = "---\nkanban-plugin: board\n---\n\n## Col\n- first\n\tmore\n";
    const board = parseBoard(md);
    expect(board.lanes[0].items[0].title).toBe("first\nmore");
    // Tab indentation normalizes to two spaces on the first save, then stable.
    const out = serializeBoard(board);
    expect(out).toContain("- [ ] first\n  more");
    expect(serializeBoard(parseBoard(out))).toBe(out);
  });

  test("CRLF input parses cleanly and normalizes to LF on save", () => {
    const md =
      "---\r\nkanban-plugin: board\r\n---\r\n\r\n## Col\r\n- first\r\n  second\r\n\r\n> note\r\n";
    const board = parseBoard(md);
    expect(board.lanes[0].items[0].title).toBe("first\nsecond");
    const out = serializeBoard(board);
    expect(out).not.toContain("\r");
    expect(out).toContain("- [ ] first\n  second\n\n> note");
    expect(serializeBoard(parseBoard(out))).toBe(out);
  });

  test("blank lines between preamble paragraphs survive a save", () => {
    const md = [
      "---",
      "kanban-plugin: board",
      "---",
      "",
      "Intro paragraph one.",
      "",
      "Intro paragraph two.",
      "",
      "## Col",
      "- a",
      "",
    ].join("\n");
    const out = serializeBoard(parseBoard(md));
    expect(out).toContain("Intro paragraph one.\n\nIntro paragraph two.");
    expect(serializeBoard(parseBoard(out))).toBe(out);
  });

  test("empty checkbox lines are preserved rather than dropped", () => {
    const md = "---\nkanban-plugin: board\n---\n\n## Col\n- [ ]\n";
    const board = parseBoard(md);
    expect(board.lanes[0].items).toHaveLength(0);
    expect(serializeBoard(board)).toContain("- [ ]");
  });

  test("extra lines in the archive section are preserved", () => {
    const md = [
      "---",
      "kanban-plugin: board",
      "---",
      "",
      "## Col",
      "- card",
      "",
      "---",
      "",
      "## Archive",
      "- old",
      "",
      "a note about the archive",
      "",
    ].join("\n");
    const board = parseBoard(md);
    expect(board.archive).toHaveLength(1);
    expect(board.archiveExtra?.flatMap((block) => block.lines)).toContain(
      "a note about the archive"
    );
    const out = serializeBoard(board);
    expect(out).toContain("a note about the archive");
    expect(serializeBoard(parseBoard(out))).toBe(out);
  });

  // An extra block is anchored to the card above it. When that card is
  // deleted (or moved to another list), the block has no anchor left in its
  // list, and must still be written rather than silently dropped.
  test("a block whose card was deleted is kept in its list", () => {
    const md = doc("## Col", "- first", "", "> about first", "", "- second", "", "## Other", "- x");
    const board = parseBoard(md);
    const [first, second] = board.lanes[0].items;
    expect(board.lanes[0].extra?.find((b) => b.lines.includes("> about first"))?.afterItemId).toBe(
      first.id
    );

    board.lanes[0].items = [second];
    const out = serializeBoard(board);
    expect(out).not.toContain("- [ ] first");
    expect(out).toContain("> about first");
    // Still in its own list, not carried into the next one.
    expect(out.indexOf("> about first")).toBeLessThan(out.indexOf("## Other"));
    expect(out.indexOf("> about first")).toBeGreaterThan(out.indexOf("## Col"));
    expect(serializeBoard(parseBoard(out))).toBe(out);
  });

  test("a block whose card moved to another list stays where it was", () => {
    const md = doc("## Col", "- first", "", "> about first", "", "## Other", "- x");
    const board = parseBoard(md);
    const [first] = board.lanes[0].items;
    board.lanes[0].items = [];
    board.lanes[1].items.push(first);

    const out = serializeBoard(board);
    expect(out).toContain("> about first");
    expect(out.indexOf("> about first")).toBeLessThan(out.indexOf("## Other"));
    expect(out.indexOf("- [ ] first")).toBeGreaterThan(out.indexOf("## Other"));
  });

  test("an archive block whose card was restored is kept in the archive", () => {
    const md = doc(
      "## Col",
      "- card",
      "",
      "---",
      "",
      "## Archive",
      "- old",
      "",
      "a note about old",
    );
    const board = parseBoard(md);
    const [old] = board.archive;
    expect(board.archiveExtra?.find((b) => b.lines.includes("a note about old"))?.afterItemId).toBe(
      old.id
    );

    board.archive = [];
    board.lanes[0].items.push(old);
    const out = serializeBoard(board);
    // The archive section survives for the block alone.
    expect(out).toContain("## Archive");
    expect(out).toContain("a note about old");
    expect(out.indexOf("a note about old")).toBeGreaterThan(out.indexOf("## Archive"));
    expect(serializeBoard(parseBoard(out))).toBe(out);
  });
});

// ── Task statuses ────────────────────────────────────────

describe("task statuses", () => {
  const fixture = (name: string) =>
    readFileSync(join(__dirname, "fixtures", name), "utf8");

  test("a custom status is kept byte-for-byte and stays out of the card text", () => {
    const md = doc("## Col", "- [-] cancelled", "- [/] in progress", "- [>] deferred");
    const board = parseBoard(md);
    expect(board.lanes[0].items.map((i) => i.title)).toEqual([
      "cancelled",
      "in progress",
      "deferred",
    ]);
    // Shown unchecked: only x and X mean done.
    expect(board.lanes[0].items.every((i) => !i.checked)).toBe(true);
    expect(serializeBoard(board)).toBe(md);
  });

  test("[X] is kept as written and counts as checked", () => {
    const md = doc("## Col", "- [X] capital", "- [x] lower");
    const board = parseBoard(md);
    expect(board.lanes[0].items.map((i) => i.checked)).toEqual([true, true]);
    expect(serializeBoard(board)).toBe(md);
  });

  test("toggling a card with a custom status writes x, and toggling back a space", () => {
    const board = parseBoard(doc("## Col", "- [-] cancelled", "- [X] capital"));
    const [cancelled, capital] = board.lanes[0].items;
    setChecked(cancelled, true);
    setChecked(capital, false);
    expect(serializeBoard(board)).toBe(doc("## Col", "- [x] cancelled", "- [ ] capital"));
    setChecked(cancelled, false);
    expect(serializeBoard(board)).toContain("- [ ] cancelled");
  });

  test("a bare custom status with no text is not a card", () => {
    const md = doc("## Col", "- [-]", "- [ ] real");
    const board = parseBoard(md);
    expect(board.lanes[0].items.map((i) => i.title)).toEqual(["real"]);
    expect(serializeBoard(board)).toBe(md);
  });

  test("brackets that are not a one-character status stay card text", () => {
    const board = parseBoard(doc("## Col", "- [[Note]] link", "- [ab] two", "- [] empty"));
    expect(board.lanes[0].items.map((i) => i.title)).toEqual([
      "[[Note]] link",
      "[ab] two",
      "[] empty",
    ]);
  });

  test("an untidy board saves as the expected file, and that file saves unchanged", () => {
    const saved = serializeBoard(parseBoard(fixture("messy-board.md")));
    expect(saved).toBe(fixture("messy-board.saved.md"));
    expect(saved).not.toMatch(/^- \[ \] \[/m);
    expect(serializeBoard(parseBoard(saved))).toBe(saved);
  });
});

// ── Blank lines at the end of a list ─────────────────────

describe("blank lines at the end of a list", () => {
  const BOARD = doc("## A", "- [ ] one", "- [ ] two", "", "## B", "- [ ] three");
  const card = (title: string) => ({ id: `new-${title}`, title, checked: false });

  test("a board saved with no change is unchanged", () => {
    for (const md of [
      BOARD,
      doc("## A", "- [ ] one", "", "", "", "## B"),
      doc("## A", "", "- [ ] one", "> note", "", "## B", "", "## C"),
      doc("## A", "- [ ] one", "", "---", "", "## Archive", "- [x] old", "", "> note"),
    ]) {
      expect(serializeBoard(parseBoard(md))).toBe(md);
    }
  });

  test("an archive section with nothing but blank lines is kept", () => {
    const md = doc("## A", "- [ ] one", "", "---", "", "## Archive", "");
    expect(serializeBoard(parseBoard(md))).toBe(md);
  });

  test("a card added to a list goes right after its last card", () => {
    const board = parseBoard(BOARD);
    board.lanes[0].items.push(card("new"));
    expect(serializeBoard(board)).toBe(
      doc("## A", "- [ ] one", "- [ ] two", "- [ ] new", "", "## B", "- [ ] three")
    );
  });

  test("cards added after each re-read stay together", () => {
    let md = BOARD;
    for (const title of ["added 1", "added 2", "added 3"]) {
      const board = parseBoard(md);
      board.lanes[0].items.push(card(title));
      md = serializeBoard(board);
    }
    expect(md).toBe(
      doc(
        "## A", "- [ ] one", "- [ ] two", "- [ ] added 1", "- [ ] added 2", "- [ ] added 3",
        "", "## B", "- [ ] three"
      )
    );
  });

  test("moving a list's last card to the top leaves the blank line before the next list", () => {
    const board = parseBoard(BOARD);
    const items = board.lanes[0].items;
    items.unshift(items.pop()!);
    expect(serializeBoard(board)).toBe(
      doc("## A", "- [ ] two", "- [ ] one", "", "## B", "- [ ] three")
    );
  });

  test("a card moved into an empty list goes right under its heading", () => {
    const board = parseBoard(doc("## A", "- [ ] one", "", "## Empty", "", "## C", "- [ ] three"));
    board.lanes[1].items.push(board.lanes[0].items.pop()!);
    expect(serializeBoard(board)).toBe(
      doc("## A", "", "## Empty", "- [ ] one", "", "## C", "- [ ] three")
    );
  });

  test("more than one blank line before the next list is kept, after the new card", () => {
    const board = parseBoard(doc("## A", "- [ ] one", "", "", "## B"));
    board.lanes[0].items.push(card("new"));
    expect(serializeBoard(board)).toBe(doc("## A", "- [ ] one", "- [ ] new", "", "", "## B"));
  });

  test("a note after the last card stays with it; the blank line stays at the end", () => {
    const board = parseBoard(doc("## A", "- [ ] one", "> note", "", "## B"));
    board.lanes[0].items.push(card("new"));
    expect(serializeBoard(board)).toBe(doc("## A", "- [ ] one", "> note", "- [ ] new", "", "## B"));
  });

  test("the last list in the file", () => {
    for (const end of [[], [""], ["", "", ""]]) {
      const md = doc("## A", "- [ ] one", ...end);
      const board = parseBoard(md);
      expect(serializeBoard(board)).toBe(md);
      board.lanes[0].items.push(card("new"));
      expect(serializeBoard(board)).toBe(doc("## A", "- [ ] one", "- [ ] new", ...end));
    }
  });

  test("the blank lines at the end of the file stay there when the last list is moved", () => {
    const board = parseBoard(doc("## A", "- [ ] one", "", "## B", "- [ ] two", "", ""));
    board.lanes.reverse();
    expect(serializeBoard(board)).toBe(doc("## B", "- [ ] two", "", "## A", "- [ ] one", "", ""));
  });

  test("a card archived goes right after the last archived card", () => {
    const board = parseBoard(doc("## A", "- [ ] one", "", "---", "", "## Archive", "- [x] old", "", ""));
    board.archive.push(board.lanes[0].items.pop()!);
    expect(serializeBoard(board)).toBe(
      doc("## A", "", "---", "", "## Archive", "- [x] old", "- [ ] one", "", "")
    );
  });
});

describe("text under a card that is not indented as the board writes it", () => {
  const doc = (...body: string[]) => ["---", "kanban-plugin: board", "---", "", ...body, ""].join("\n");
  const read = (...body: string[]) => {
    const md = doc("## Todo", ...body);
    const board = parseBoard(md);
    const once = serializeBoard(board);
    // Whatever a save writes, it is read the same and saved the same again.
    const again = parseBoard(once);
    expect(again.lanes.map((l) => l.items.map((i) => i.title))).toEqual(
      board.lanes.map((l) => l.items.map((i) => i.title))
    );
    expect(serializeBoard(again)).toBe(once);
    const lane = board.lanes[0];
    return { cards: lane.items.map((i) => i.title), other: lane.extra!.flatMap((b) => b.lines), once };
  };

  test("a line straight under a card is its text", () => {
    const { cards, other, once } = read("- [ ] Call Bob", "about the car", " and the van", "- [ ] b");
    expect(cards).toEqual(["Call Bob\nabout the car\nand the van", "b"]);
    expect(other).toEqual([]);
    expect(once).toBe(doc("## Todo", "- [ ] Call Bob", "  about the car", "  and the van", "- [ ] b"));
  });

  test("a line that only looks like a card is its text", () => {
    expect(read("- [ ] a", "-no space").cards).toEqual(["a\n-no space"]);
    expect(read("- [ ] a", "<https://example.com>").cards).toEqual(["a\n<https://example.com>"]);
  });

  test.each([
    ["a heading", ["### Sub"]],
    ["a numbered list", ["1. one"]],
    ["a quote", ["> said"]],
    ["a table", ["| a | b |", "|---|---|", "| 1 | 2 |"]],
    ["a table without outer pipes", ["a | b", "--|--", "1 | 2"]],
    ["a rule", ["---"]],
    ["a rule of asterisks", ["***"]],
    ["an underline that would make the card a heading", ["==="]],
    ["code", ["```", "x", "```"]],
    ["HTML", ["<div>", "x", "</div>"]],
    ["a comment", ["%%", "x", "%%"]],
    ["a comment on one line", ["%% x %%"]],
    ["an HTML comment", ["<!-- x -->"]],
  ])("%s straight under a card is not", (_name, lines) => {
    const { cards, other, once } = read("- [ ] a", ...lines, "- [ ] b");
    expect(cards).toEqual(["a", "b"]);
    expect(other).toEqual(lines);
    expect(once).toBe(doc("## Todo", "- [ ] a", ...lines, "- [ ] b"));
  });

  test("nor is a line after code, a table or a heading in the card, which ends there", () => {
    for (const end of [["  ```", "  x", "  ```"], ["  | a |", "  |---|", "  | 1 |"], ["  ### h"]]) {
      expect(read("- [ ] a", ...end, "after").other).toEqual(["after"]);
    }
  });

  test("text indented under a card after blank lines is its text", () => {
    const { cards, other } = read("- [ ] a", "", "", "  more", "  still", "", "\t- sub", "", "after");
    expect(cards).toEqual(["a\n\n\nmore\nstill\n\n  - sub"]);
    expect(other).toEqual(["", "after"]);
  });

  test("so is whatever is indented under it: a comment, code, a heading, a list", () => {
    expect(read("- [ ] a", "", "  %%", "  x", "  %%").cards).toEqual(["a\n\n%%\nx\n%%"]);
    expect(read("- [ ] a", "", "  ```", "  x", "- [ ] b").cards).toEqual(["a\n\n```\nx", "b"]);
    expect(read("- buy", "", "  - milk", "", "  - eggs", "- z").cards).toEqual(["buy\n\n- milk\n\n- eggs", "z"]);
    expect(read("- a", "", "  ## sub", "", "  more", "- z").cards).toEqual(["a\n\n## sub\n\nmore", "z"]);
    expect(read("- a", "", "  ---", "- z").cards).toEqual(["a\n\n---", "z"]);
    // Code stays code: six columns, or two tabs, which are eight.
    expect(read("- [ ] a", "", "      code").once).toContain("\n      code\n");
    expect(read("- [ ] a", "", "\t\tcode").once).toContain("\n        code\n");
  });

  test("items indented by a tab and by spaces keep their levels", () => {
    expect(read("- x", "\t- y", "\t\t- z").cards).toEqual(["x\n- y\n    - z"]);
    expect(read("- x", "\t- y", "    - z").cards).toEqual(["x\n  - y\n  - z"]);
  });

  test("a card's text starts where its own marker puts it", () => {
    expect(read("  - one", "  - two", "   - three").cards).toEqual(["one", "two", "three"]);
    expect(read("-   a", "  - b", "    - c").cards).toEqual(["a", "b\n- c"]);
    expect(read("-   a", "", "  para").other).toEqual(["", "  para"]);
    const board = parseBoard(doc("## Todo", "  - a", "  ## Next", "  - b", "", " ---", "", " ## Archive", "- [x] d"));
    expect(board.lanes.map((l) => [l.title, l.items.map((i) => i.title)])).toEqual([["Todo", ["a"]], ["Next", ["b"]]]);
    expect(board.archive.map((i) => i.title)).toEqual(["d"]);
  });

  test("the blank lines before other text stay with it", () => {
    const { cards, other } = read("- [ ] a", "", "para", "", "  indented", "- [ ] b");
    expect(cards).toEqual(["a", "b"]);
    expect(other).toEqual(["", "para", "", "  indented"]);
  });

  test("a + item is a card, as a * item is", () => {
    const { cards, once } = read("+ a", "+ [x] b");
    expect(cards).toEqual(["a", "b"]);
    expect(once).toBe(doc("## Todo", "- [ ] a", "- [x] b"));
  });

  test("archived cards are read the same way", () => {
    const board = parseBoard(doc("## Todo", "", "---", "", "## Archive", "- [x] a", "more", "", "  again"));
    expect(board.archive.map((i) => i.title)).toEqual(["a\nmore\n\nagain"]);
  });
});

describe("blocks whose lines are not cards or lists", () => {
  const cards = (...body: string[]) => {
    const md = doc("## Todo", ...body);
    const board = parseBoard(md);
    const saved = serializeBoard(board);
    expect(saved.replaceAll("- [ ] ", "- ")).toBe(md.replaceAll("- [ ] ", "- "));
    expect(board.lanes).toHaveLength(1);
    return board.lanes[0].items.map((i) => i.title);
  };

  const titlesOf = (...body: string[]) => parseBoard(doc("## Todo", ...body)).lanes[0].items.map((i) => i.title);

  test("math, from a line starting $$ to one ending in it", () => {
    expect(cards("$$", "x = a", "- b", "+ c", "$$", "- d")).toEqual(["d"]);
    expect(cards("text", "$$ x", "", "## b", "y $$ ", "- d")).toEqual(["d"]);
    expect(cards("$$", "$$ - b", "- c")).toEqual([]);
    expect(cards("$$ x $$", "- b", "", "$$ 5 $ x", "- c")).toEqual(["b", "c"]);
  });

  test("HTML, to its closing tag or to an empty line", () => {
    expect(cards("<pre>", "## a", "", "- b", "</pre>", "- c")).toEqual(["c"]);
    expect(cards("<ul>", "- a", "</ul>", "- b", "", "- c")).toEqual(["c"]);
    expect(cards("text", "<div>", "- a", "  ", "- b", "", "- c")).toEqual(["c"]);
    expect(cards("<br>", "- a", "", "text", "<br>", "- b")).toEqual(["b"]);
    expect(cards("<b>x</b>", "- a", "", "<https://x.y>", "- b")).toEqual(["a", "b"]);
  });

  test("a numbered item, with what is indented under it", () => {
    expect(cards("1. one", "   - sub", "2. two", "", "   ## sub", "- c")).toEqual(["c"]);
    expect(titlesOf("10. one", "   - a")).toEqual(["a"]);
  });

  test("rules made of list markers", () => {
    expect(cards("* * *", "- a", "- - -", "- b")).toEqual(["a", "b"]);
  });
});

describe("line endings and white space", () => {
  test("a line or paragraph separator is text", () => {
    const md = doc("## Todo", "- [ ] one\u2028two\u2029three", "- [ ] b");
    const board = parseBoard(md);
    expect(board.lanes[0].items[0].title).toBe("one\u2028two\u2029three");
    expect(serializeBoard(board)).toBe(md);
  });

  test("a carriage return alone ends a line, as in Obsidian", () => {
    const board = parseBoard(doc("## Todo", "- one\r- two"));
    expect(board.lanes[0].items.map((i) => i.title)).toEqual(["one", "two"]);
    board.lanes[0].items[0].title = "a\rb";
    expect(serializeBoard(board)).toBe(doc("## Todo", "- [ ] a", "  b", "- [ ] two"));
  });

  test("a no-break space is not an indentation, nor the space after a marker", () => {
    const board = parseBoard(doc("## Todo", "\u00a0- a", "", "-\u00a0b"));
    expect(board.lanes[0].items).toEqual([]);
  });

  test("a byte order mark does not hide the frontmatter", () => {
    expect(serializeBoard(parseBoard("\uFEFF" + doc("## A")))).toBe(doc("## A"));
  });

  test("a tab may follow the ## of a list", () => {
    const board = parseBoard(doc("##\tA", "- [ ] a", "", "---", "", "##\tArchive", "- [x] b"));
    expect(serializeBoard(board)).toBe(doc("## A", "- [ ] a", "", "---", "", "## Archive", "- [x] b"));
  });
});

describe("a board of the older Kanban plugin", () => {
  const md = doc("## A", "", "- [ ] a", "", "", "***", "", "## Archive", "", "- [x] old", "", "", "%% kanban:settings", "```", '{"kanban-plugin":"board"}', "```", "%%");

  test("its archive is the archive, and keeps its rule", () => {
    const board = parseBoard(md);
    expect(board.lanes.map((l) => l.title)).toEqual(["A"]);
    expect(board.archive.map((i) => i.title)).toEqual(["old"]);
    expect(serializeBoard(board)).toBe(md);
    board.archive.push(board.lanes[0].items.pop()!);
    expect(serializeBoard(board).match(/## Archive/g)).toHaveLength(1);
  });
});
