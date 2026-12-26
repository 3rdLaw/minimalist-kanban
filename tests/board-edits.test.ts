import { describe, expect, test } from "vitest";
import { parseBoard, serializeBoard } from "../src/parser";
import { BlockReader, indentColumns, isBlank } from "../src/blocks";
import { otherText, preambleText, removeOtherText } from "../src/otherText";
import type { Board, Item } from "../src/types";

/**
 * What a board shows must be what its file says. Every edit the board can
 * make is made here to boards with all kinds of other text in them; the board
 * is then saved and read back, and has to have the lists and cards it had in
 * memory, with every word of the file still in it.
 *
 * Reading a file twice cannot show these faults: each of them is a file that
 * reads perfectly well, as another board.
 */

const doc = (...body: string[]) => ["---", "kanban-plugin: board", "---", "", ...body, ""].join("\n");
const shape = (board: Board) => ({
  lanes: board.lanes.map((l) => [l.title, l.items.map((i) => [i.title, i.checked])]),
  archive: board.archive.map((i) => [i.title, i.checked]),
});
const card = (title: string): Item => ({ id: `new-${title}`, title, checked: false });
const words = (text: string) => (text.match(/\bw\d+\b/g) ?? []).sort();

/** Saves a board and checks that the file reads as the board; returns the file. */
function saveAndRead(board: Board, label: string): string {
  const saved = serializeBoard(board);
  const again = parseBoard(saved);
  expect(shape(again), `${label}\nwas saved as\n${saved}`).toEqual(shape(board));
  expect(serializeBoard(again), `${label}: a second save changed the file`).toBe(saved);
  return saved;
}

function edited(body: string[], edit: (board: Board) => void): string {
  const board = parseBoard(doc(...body));
  edit(board);
  return saveAndRead(board, body.join("\n")).slice(doc().length - 1);
}

describe("an edit next to other text", () => {
  const add = (board: Board) => board.lanes[0].items.push(card("new"));

  test.each([
    ["a comment", ["%%", "note"], "%%"],
    ["an HTML comment", ["<!--", "note"], "-->"],
    ["code", ["```js", "x"], "```"],
    ["longer code", ["~~~~", "~~~"], "~~~~"],
    ["math", ["$$", "x"], "$$"],
    ["preformatted text", ["<pre>", "x"], "</pre>"],
  ])("%s that is not closed is closed before anything is written after it", (_name, open, closer) => {
    const body = ["## A", "- [ ] a", "", ...open];
    expect(edited(body, add)).toBe(["", ...body, closer, "- [ ] new", ""].join("\n"));
    edited(body, (b) => b.lanes.push({ id: "z", title: "New", items: [] }));
    edited(body, (b) => b.archive.push(b.lanes[0].items.pop()!));
    edited(["## First", "- [ ] x", "", ...body], (b) => b.lanes.reverse());
    edited(open, (b) => b.lanes.push({ id: "z", title: "New", items: [] }));
    // With nothing after it, it is left as it is.
    expect(edited(body, () => {})).toBe(["", ...body, ""].join("\n"));
  });

  test("HTML that a blank line ends has one before a card", () => {
    expect(edited(["## A", "<div>x</div>"], add)).toBe("\n## A\n<div>x</div>\n\n- [ ] new\n");
  });

  test("text does not join the card it comes to follow", () => {
    const remove = (n: number) => (b: Board) => b.lanes[0].items.splice(n, 1);
    const code = ["## A", "- [ ] z", "- [ ] run", "  ```", "  npm test", "  ```", "Note"];
    expect(edited(code, remove(1))).toBe("\n## A\n- [ ] z\n\nNote\n");
    expect(edited(["## A", "- [ ] # h", "text"], (b) => (b.lanes[0].items[0].title = "h"))).toBe(
      "\n## A\n- [ ] h\n\ntext\n"
    );
    // Two or three spaces mean nothing before text of its own; they would
    // make it the card's.
    expect(edited(["## A", "- [ ] z", "", "### h", "", "  para", "", "- [ ] b"], (b) => {
      removeOtherText([otherText(b.lanes[0].extra)[0]]);
    })).toBe("\n## A\n- [ ] z\n\npara\n\n- [ ] b\n");
    // Four are a code block, which has to keep them.
    expect(edited(["## A", "- [ ] z", "", "### h", "", "    - code", "", "- [ ] b"], (b) => {
      removeOtherText([otherText(b.lanes[0].extra)[0]]);
      expect(otherText(b.lanes[0].extra).map((e) => e.text)).toEqual(["    - code"]);
    })).toBe("\n## A\n- [ ] z\n\n<!-- -->\n\n    - code\n\n- [ ] b\n");
  });

  test("lines that only started no block because of the card above still start none", () => {
    const remove = (b: Board) => b.lanes[0].items.splice(0, 1);
    const drop = (b: Board) => removeOtherText([otherText(b.lanes[0].extra)[0]]);
    edited(["## A", "- [ ] ```", "<pre>", "~~~", "</pre>", "## in the code"], remove);
    edited(["## A", "- [ ] a", "<pre>", "  %%", "x", "</pre>", "", "## in the comment"], remove);
    edited(["## A", "- [ ] ```", "%% %%", "  $$", "| x |", "````", "$$ x $$", "- in the code"], drop);
    edited(["## A", "- [ ] ```", "%% %%", "   $$", "````", "$$ x $$", "- in the code"], drop);
  });

  test("a list named Archive after a rule is still a list", () => {
    const body = ["## A", "- [ ] a", "", "---", "", "## B", "- [ ] b", "", "## C", "- [ ] c"];
    expect(edited(body, (b) => (b.lanes[1].title = "Archive"))).toContain(
      "---\n\n<!-- -->\n\n## Archive\n"
    );
    edited(["## A", "---", "- [ ] a", "", "## Archive", "- [ ] b"], (b) => b.lanes[0].items.pop());
    edited(["***", "", "## B", "- [ ] b"], (b) => (b.lanes[0].title = "archive"));
  });

  test("the separators the board writes are not shown as other text, and go with it", () => {
    const board = parseBoard(doc("## A", "- [ ] z", "", "<!-- -->", "", "    code"));
    const entries = otherText(board.lanes[0].extra);
    expect(entries.map((e) => e.text)).toEqual(["    code"]);
    removeOtherText(entries);
    expect(serializeBoard(board)).toBe(doc("## A", "- [ ] z"));
  });
});

describe("a save with no edit", () => {
  const same = (...body: string[]) => edited(["## A", ...body], () => {}).replace("\n## A\n", "").replace(/\n$/, "").split("\n");

  test("moves only the line it has to, not the code after it", () => {
    const code = ["~~~python", "if True:", "  print(42)", "~~~"];
    expect(same("-   task", "  > quote", ...code)).toEqual(["- [ ] task", "", "> quote", ...code]);
    // A code block that has to move does so as a whole.
    expect(same("-   task", "  ~~~", "  a", "    b", "  ~~~")).toEqual(["- [ ] task", "", "~~~", "a", "  b", "~~~"]);
  });

  test("makes no list or card of what follows a comment's closer", () => {
    for (const rest of ["%% ## New", "%% - task"]) {
      expect(same("-   task", "  > quote", "    %% note", rest)).toEqual(["- [ ] task", "", "> quote", "    %% note", rest]);
    }
  });

  test("keeps an example in a code block an example", () => {
    const saved = same("-   task", "  <div>", "  ~~~", "", "- hidden", "~~~", "- live");
    expect(saved).toContain("- hidden");
    expect(saved).toContain("- [ ] live");
  });

  test("keeps the levels of code and lists indented with tabs", () => {
    const python = (...body: string[]) => same("- [ ] a", ...body);
    expect(python("  ~~~python", "  if True:", "\tprint(42)", "  ~~~")).toEqual(["- [ ] a", "  ~~~python", "  if True:", "    print(42)", "  ~~~"]);
    // The tab in the code is the code's.
    expect(python("\t~~~make", "\tall:", "\t\techo", "\t~~~")).toEqual(["- [ ] a", "  ~~~make", "  all:", "  \techo", "  ~~~"]);
    expect(python("  - b", "\t- c")).toEqual(["- [ ] a", "  - b", "    - c"]);
    expect(python("\t1. b", "\t\t- c")).toEqual(["- [ ] a", "  1. b", "      - c"]);
  });

  test("writes text that cannot be kept apart as it is, rather than not at all", () => {
    const board = parseBoard(doc("## A", "- [ ] a"));
    board.lanes[0].extra!.push({ lines: ["- [ ] x", "## y"] });
    expect(serializeBoard(board)).toBe(doc("## A", "- [ ] x", "## y", "- [ ] a"));
  });
});

// ── Generated boards ─────────────────────────────────────

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

/** `w` stands for a word of its own, so that a lost or doubled one is noticed. */
const LINES = [
  "", "", "", "- [ ] w", "- [ ] w", "- w", "-   w", "  - w", "   - w", "    - w", "\t- w", "* w", "+ [x] w",
  "- # w", "- ```", "-", "- [ ]", "- [/] w", "- w\u2028w", "w\rw", "\u00a0- w",
  "w", "w", "  w", "   w", "    w", "\tw", "\t\tw", "      w", "  ", "w  ",
  "1. w", "2. w", "10) w", "   1. w", "## w", "## w", "##\tw", "  ## w", "##", "## Archive", "# w", "### w",
  "---", "***", "* * *", "- - -", "  ---", "===", "```", "```js", "~~~", "  ```", "    ```", "````", "```w```",
  "%%", "%%", "  %%", "%% w", "w %%", "%% w %%", "%% %%", "w %% - w", "w %% ## w", "w %% ```", "w %% $$", "%% 5% w",
  "<!--", "<!-- w", "-->", "w --> w", "<!-- w -->", "  <!--", "<!-- -->",
  "$$", "$$", "$$ w", "w $$", "$$ w $$", "  $$", "<div>", "</div>", "<pre>", "</pre>", "<pre>w</pre>", "<span>",
  "<b>w</b>", "<br>", "<https://w.w>", "> w", "> - w", "  > w", "    %% w", "%% ## w", "%% - w", "\t```", "\t1. w", "\t  w", "| w | w |", "|---|---|", "w | w", "[^1]: w",
];

function generate(rand: () => number): string {
  const pick = <T,>(from: T[]) => from[Math.floor(rand() * from.length)];
  let word = 0;
  const body: string[] = [];
  if (rand() < 0.8) body.push("## w");
  for (let n = 1 + Math.floor(rand() * 11); n > 0; n--) body.push(pick(LINES));
  if (rand() < 0.2) body.push("", pick(["---", "***"]), "", "## Archive", pick(LINES), pick(LINES));
  const text = body.join("\n").replace(/\bw\b/g, () => `w${word++}`);
  return rand() < 0.5 ? doc(text) : text;
}

const TYPED = ["n1", "n1\n\nn2", "```\nn1", "---", "## n1", "%%\nn1", "<!--", "n1\n- n2\n\n  n3", "# n1", "| n1 |", "$$\nn1", "- n1", "[ ] n1", "\tn1\n\t\tn2"];

/** Every edit a board makes, at a place chosen by `rand`. Returns the words it removes. */
const EDITS: Record<string, (board: Board, rand: () => number) => string[] | null> = {
  "no edit": () => [],
  "add a card": (board, rand) => {
    const lane = board.lanes[Math.floor(rand() * board.lanes.length)];
    if (!lane) return null;
    const title = TYPED[Math.floor(rand() * TYPED.length)].trim();
    lane.items[rand() < 0.5 ? "push" : "unshift"](card(title));
    return [];
  },
  "edit a card": (board, rand) => {
    const item = pickItem(board, rand)?.item;
    if (!item) return null;
    const old = words(item.title);
    item.title = TYPED[Math.floor(rand() * TYPED.length)].trim();
    return old;
  },
  "delete a card": (board, rand) => {
    const at = pickItem(board, rand);
    return at ? words(at.items.splice(at.index, 1)[0].title) : null;
  },
  "move a card": (board, rand) => {
    const at = pickItem(board, rand);
    if (!at || board.lanes.length === 0) return null;
    const [item] = at.items.splice(at.index, 1);
    const to = rand() < 0.3 ? board.archive : board.lanes[Math.floor(rand() * board.lanes.length)].items;
    to.splice(Math.floor(rand() * (to.length + 1)), 0, item);
    return [];
  },
  "add a list": (board, rand) => {
    board.lanes.push({ id: "new", title: rand() < 0.3 ? "Archive" : "New", items: [], extra: [] });
    return [];
  },
  "rename a list": (board, rand) => {
    const lane = board.lanes[Math.floor(rand() * board.lanes.length)];
    if (!lane) return null;
    const old = words(lane.title);
    lane.title = "Archive";
    return old;
  },
  "move a list": (board, rand) => {
    if (board.lanes.length < 2) return null;
    const [lane] = board.lanes.splice(Math.floor(rand() * board.lanes.length), 1);
    board.lanes.splice(Math.floor(rand() * (board.lanes.length + 1)), 0, lane);
    return [];
  },
  "delete a list": (board, rand) => {
    if (board.lanes.length === 0) return null;
    const [lane] = board.lanes.splice(Math.floor(rand() * board.lanes.length), 1);
    return words([lane.title, ...lane.items.map((i) => i.title), ...(lane.extra ?? []).flatMap((b) => b.lines)].join("\n"));
  },
  "remove other text": (board, rand) => {
    const all = [...preambleText(board), ...board.lanes.flatMap((l) => otherText(l.extra)), ...otherText(board.archiveExtra)];
    if (all.length === 0) return null;
    const chosen = rand() < 0.2 ? all : [all[Math.floor(rand() * all.length)]];
    const texts = (from: typeof all) => from.map((e) => e.text.trim());
    const gone = texts(chosen);
    removeOtherText(chosen);
    const left = [...preambleText(board), ...board.lanes.flatMap((l) => otherText(l.extra)), ...otherText(board.archiveExtra)];
    expect(words(texts(left).join("\n"))).toEqual(words(texts(all.filter((e) => !chosen.includes(e))).join("\n")));
    return words(gone.join("\n"));
  },
};

function pickItem(board: Board, rand: () => number) {
  const lists = [...board.lanes.map((l) => l.items), board.archive].filter((items) => items.length > 0);
  if (lists.length === 0) return null;
  const items = lists[Math.floor(rand() * lists.length)];
  const index = Math.floor(rand() * items.length);
  return { items, index, item: items[index] };
}

/** FUZZ_BOARDS raises the number of boards, FUZZ_SEED picks others. */
const BOARDS = Number(process.env.FUZZ_BOARDS ?? 4000);
const SEED = Number(process.env.FUZZ_SEED ?? 1);

describe("generated boards", () => {
  test.each(Object.keys(EDITS))("%s, save, and read back", { timeout: 600_000 }, (name) => {
    let made = 0;
    for (let seed = SEED; seed < SEED + BOARDS; seed++) {
      const rand = random(seed);
      const markdown = generate(rand);
      const board = parseBoard(markdown);
      const removed = EDITS[name](board, rand);
      if (!removed) continue;
      made++;
      const label = `seed ${seed}, ${name}:\n${JSON.stringify(markdown)}`;
      const saved = saveAndRead(board, label);
      expect([...words(saved), ...removed].sort(), `${label}\nlost or doubled text in\n${saved}`).toEqual(words(markdown));
    }
    expect(made).toBeGreaterThan(BOARDS / 10);
  });

  test("a save keeps the indentation of code, lists and other text", { timeout: 600_000 }, () => {
    for (let seed = SEED; seed < SEED + BOARDS; seed++) {
      const body = generate(random(seed)).replace(doc().slice(0, -1), "");
      if (/^---/.test(body)) continue;
      const label = `seed ${seed}:\n${JSON.stringify(body)}`;
      const board = parseBoard(doc(body));
      const saved = serializeBoard(board).split("\n");

      // A card's own lines all move by the same number of columns.
      const reader = new BlockReader("preamble");
      const lines = body.split(/\r|\n/);
      const columns = new Map<string, number>();
      for (let i = 0; i < lines.length; i++) {
        const { kind, lazy, rest } = reader.read(lines[i], lines[i + 1]);
        if (rest !== undefined) lines.splice(i + 1, 0, rest);
        else if (kind === "list") reader.enter("list");
        else if (kind === "cardText" && !lazy) for (const w of words(lines[i])) columns.set(w, indentColumns(lines[i]));
      }
      for (const { title } of board.lanes.flatMap((l) => l.items)) {
        const moved = title.split("\n").slice(1).flatMap((line) =>
          words(line).filter((w) => columns.has(w)).map((w) => columns.get(w)! - indentColumns(line))
        );
        expect(new Set(moved).size, `${label}\n${title}`).toBeLessThan(2);
      }

      // Other text is written as it was, but for the line that would join the
      // card above it, and the rest of a code block that line opens.
      for (const { lines: block } of board.lanes.flatMap((l) => l.extra ?? [])) {
        const first = block.findIndex((line) => !isBlank(line));
        if (/^ +(?:```|~~~)/.test(block[first])) continue;
        for (const line of block.slice(first + 1)) {
          if (words(line).length > 0) expect(saved, label).toContain(line);
        }
      }
    }
  });

  test("all the text is on the board", { timeout: 600_000 }, () => {
    for (let seed = SEED; seed < SEED + BOARDS; seed++) {
      const markdown = generate(random(seed));
      const board = parseBoard(markdown);
      const shown = [
        ...(board.frontmatter ?? []),
        ...board.lanes.flatMap((l) => [l.title, ...l.items.map((i) => i.title), ...otherText(l.extra).map((e) => e.text)]),
        ...board.archive.map((i) => i.title),
        ...[...preambleText(board), ...otherText(board.archiveExtra)].map((e) => e.text),
      ];
      expect(words(shown.join("\n")), `seed ${seed}:\n${JSON.stringify(markdown)}`).toEqual(words(markdown));
    }
  });
});
