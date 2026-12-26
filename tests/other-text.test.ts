import { describe, expect, test } from "vitest";
import { parseBoard, serializeBoard } from "../src/parser";
import { otherText, preambleText, removeOtherText } from "../src/otherText";

const doc = (...body: string[]) => ["---", "kanban-plugin: board", "---", "", ...body, ""].join("\n");
const read = (...body: string[]) => {
  const board = parseBoard(doc("## Todo", ...body));
  return { board, entries: () => otherText(board.lanes[0].extra) };
};
const shown = (...body: string[]) => read(...body).entries().map((e) => (e.comment ? `(${e.text})` : e.text));

describe("otherText", () => {
  test("a board of cards has none", () => {
    expect(shown("- [ ] a", "  more", "", "- [ ] b", "", "")).toEqual([]);
  });

  test("every line that is not in a card is shown, in order", () => {
    expect(
      shown("intro", "", "- [ ] a", "### Sub", "1. one", "2. two", "- [ ] b", "", "para", "goes on", "", "| x |", "|---|")
    ).toEqual(["intro", "### Sub\n1. one\n2. two", "para\ngoes on", "| x |\n|---|"]);
  });

  test("a comment is one entry however many lines, without its delimiters", () => {
    expect(shown("- [ ] a", "%%", "one", "", "- [ ] two", "%%", "- [ ] b", "<!-- x", "", "y -->", "text")).toEqual([
      "(one\n\n- [ ] two)",
      "(x\n\ny)",
      "text",
    ]);
    expect(shown("- [ ] a", "%% one line %%", "<!-- and one -->")).toEqual(["(one line)", "(and one)"]);
  });

  test("a comment in the middle of a paragraph divides it", () => {
    expect(shown("before", "%%", "c", "%%", "after")).toEqual(["before", "(c)", "after"]);
  });

  test("a line of %% that opens no comment is text", () => {
    expect(shown("%% 50% done", "- [ ] a")).toEqual(["%% 50% done"]);
    expect(shown("%%%", "", "text")).toEqual(["%%%", "text"]);
  });

  test("a code block is whole, with the comment markers and blank lines in it", () => {
    expect(shown("```js", "a", "", "%%", "```", "after")).toEqual(["```js\na\n\n%%\n```\nafter"]);
  });

  test("the old Kanban plugin's settings are not shown", () => {
    expect(shown("- [ ] a", "", "%% kanban:settings", "```", "{}", "```", "%%")).toEqual([]);
  });

  test("text above the first list", () => {
    const board = parseBoard(doc("Intro.", "", "- [ ] orphan", "", "## Todo"));
    expect(preambleText(board).map((e) => e.text)).toEqual(["Intro.", "- [ ] orphan"]);
  });
});

describe("removeOtherText", () => {
  const remove = (index: number, ...body: string[]) => {
    const { board, entries } = read(...body);
    const before = serializeBoard(board);
    const undo = removeOtherText([entries()[index]]);
    const after = serializeBoard(board);
    undo();
    expect(serializeBoard(board)).toBe(before);
    // What is left is read as it was.
    const cards = (md: string) => parseBoard(md).lanes[0].items.map((i) => i.title);
    expect(cards(after)).toEqual(cards(before));
    return after;
  };

  test("takes the entry and the blank line before it", () => {
    expect(remove(0, "- [ ] a", "", "para", "", "- [ ] b")).toBe(doc("## Todo", "- [ ] a", "", "- [ ] b"));
    expect(remove(0, "- [ ] a", "%%", "c", "%%", "- [ ] b")).toBe(doc("## Todo", "- [ ] a", "- [ ] b"));
    expect(remove(1, "- [ ] a", "", "one", "", "two")).toBe(doc("## Todo", "- [ ] a", "", "one"));
  });

  test("what is left does not join the card above, or the text before", () => {
    expect(remove(0, "- [ ] a", "%% c %%", "text")).toBe(doc("## Todo", "- [ ] a", "", "text"));
    expect(remove(1, "- [ ] a", "", "x", "%% c %%", "y")).toBe(doc("## Todo", "- [ ] a", "", "x", "", "y"));
  });

  test("all at once, across cards", () => {
    const { board, entries } = read("intro", "", "- [ ] a", "", "x", "", "y", "- [ ] b", "<!-- z -->");
    const before = serializeBoard(board);
    const undo = removeOtherText(entries());
    expect(entries()).toEqual([]);
    expect(parseBoard(serializeBoard(board)).lanes[0].items.map((i) => i.title)).toEqual(["a", "b"]);
    undo();
    expect(serializeBoard(board)).toBe(before);
  });
});
