import { createProcessor } from "@mdx-js/mdx";
import type { Code, Root } from "mdast";
import remarkDirective from "remark-directive";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { visit } from "unist-util-visit";
import { describe, expect, it } from "vitest";
import { activeBlockAt } from "../lib/active-block-at";
import { startersFor } from "../lib/drafts/starters";

/** The block at the "|" in a page. */
const at = (page: string) => activeBlockAt(page.replace("|", ""), page.indexOf("|"));
const plain = (line: number, source: string, fence = "```", closed = true) => ({ kind: "plain", line, source, closed, fence });

describe("the calculator at the cursor", () => {
  it("finds a block from its first line to its last, edges included", () => {
    const block = plain(2, "a\nb");
    for (const page of [
      "x\n|```active-md\na\nb\n```\ny",
      "x\n```act|ive-md\na\nb\n```\ny",
      "x\n```active-md|\na\nb\n```\ny",
      "x\n```active-md\n|a\nb\n```\ny",
      "x\n```active-md\na\nb|\n```\ny",
      "x\n```active-md\na\nb\n|```\ny",
      "x\n```active-md\na\nb\n```|\ny",
      "x\n```active-md\na\nb\n```|",
    ]) expect(at(page), page).toEqual(block);
    for (const page of ["x|\n```active-md\na\nb\n```\ny", "|x\n```active-md\na\nb\n```", "x\n```active-md\na\nb\n```\n|y", "x\n```active-md\na\nb\n```\n|"]) {
      expect(at(page), page).toBeNull();
    }
    expect(activeBlockAt("", 0)).toBeNull();
  });

  it("a longer fence keeps shorter ones inside", () => {
    expect(at("````active-md\n```calc\nx = |1\n```\n\n:value[x]\n````\n")).toEqual(plain(1, "```calc\nx = 1\n```\n\n:value[x]", "````"));
    expect(at("~~~active-md\n```\n|\n~~~~\n")).toEqual(plain(1, "```\n", "~~~"));
    // An example of the syntax is not a calculator, and neither is another language's block.
    expect(at("`````md\n````active-md\nx|\n````\n`````")).toBeNull();
    expect(at("```calc\n|x = 1\n```")).toBeNull();
    // Too short a fence ends at the first bare one, as on the page.
    expect(at("```active-md\n```calc\nx = 1\n```\n\n:value[x]|\n```")).toBeNull();
  });

  it("tells one block from the next", () => {
    const page = "```active-md\none\n```\n```active-md\ntwo\n```";
    expect(activeBlockAt(page, page.indexOf("one"))).toEqual(plain(1, "one"));
    expect(activeBlockAt(page, page.indexOf("two"))).toEqual(plain(4, "two"));
  });

  it("an unclosed block runs to the end of the page", () => {
    expect(at("a\n````active-md\n```calc\nx = 1\n```\n|")).toEqual(plain(2, "```calc\nx = 1\n```\n", "````", false));
    expect(at("```active-md|")).toEqual(plain(1, "", "```", false));
    expect(at("```active-md\n|")).toEqual(plain(1, "", "```", false));
  });

  it("an empty block", () => {
    expect(at("```active-md\n|```")).toEqual(plain(1, ""));
    expect(at("```active-md\n|\n```")).toEqual(plain(1, ""));
  });

  it("reads any line endings", () => {
    for (const eol of ["\r\n", "\r"]) {
      const page = ["x", "```active-md", "a", "b", "```", "y"].join(eol);
      expect(activeBlockAt(page, page.indexOf("b"))).toEqual(plain(2, `a${eol}b`));
      expect(activeBlockAt(page, page.indexOf("y"))).toBeNull();
      expect(activeBlockAt(page, page.indexOf("x"))).toBeNull();
    }
  });

  it("says what a block needs from the server", () => {
    expect(at('```active-md data="market"\n|\n```')).toEqual({ ...plain(1, ""), kind: "data", name: "market" });
    expect(at('x\n````active-md shared="costs" scenario="a"\n```calc\n|x = 1\n```\n````')).toEqual({ ...plain(2, "```calc\nx = 1\n```", "````"), kind: "shared", name: "costs" });
    expect(at('```active-md shared="costs"\n|x')).toEqual({ ...plain(1, "x", "```", false), kind: "shared", name: "costs" });
    expect(at('```active-md scenario="savings"\nx|\n```')).toEqual(plain(1, "x"));
    expect(at('\n```active-md data=market\n|\n```')).toEqual({ kind: "invalid", line: 2 });
    expect(at('a\n\n<ActiveDocument\n  source="../assets/a>b.md"|\n/>\n')).toEqual({ kind: "file", line: 3 });
    expect(at('```\n```\n<ActiveDocument source="../assets/a.md" />|')).toEqual({ kind: "file", line: 3 });
    expect(at('<ActiveDocument source="../assets/a.md" /> |')).toBeNull();
    expect(at('|a <ActiveDocument source="../assets/a.md" />')).toBeNull();
    expect(at('```mdx\n<ActiveDocument |source="../assets/a.md" />\n```')).toBeNull();
    expect(at('<ActiveDocument |')).toBeNull();
  });

  it("stays fast on a long page of list marks and unclosed tags", () => {
    const started = performance.now();
    for (const text of ["-   ".repeat(20_000), "<ActiveDocument ".repeat(5_000), "- ".repeat(50_000) + "```"]) activeBlockAt(text, text.length);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  // The page's own parser is the judge: same blocks, same text, same lines.
  it("agrees with the page's MDX parser", () => {
    const pages = [
      startersFor("site").find((s) => s.id === "calculator")!.body,
      "A\n\n   ```active-md\n   a\n     b\n  c\n   ```\n\nB",
      "- item\n\n  ````active-md\n  ```calc\n  x = 1\n  ```\n  ````\n\nend",
      "- ```active-md\n  a\n  ```\n- two",
      "1. ~~~active-md\n   a\n   ~~~\n\nB",
      "> ```active-md\n> a\n>\n> > b\n> ```\n\nB",
      "<Details title=\"T\">\n\n```active-md\na\n```\n\n</Details>\n\n    ```active-md\n    deep\n    ```\n",
      ":::tip\n```active-md\nin a box\n```\n:::\n\n```active-md\nafter\n```",
      "a ```active-md inline``` b\n\n```active-md `not a fence`\n\n```active-md\nyes\n```",
      "```js\n~~~active-md\n```\n\n~~~active-md scenario=\"s\"\n```\nx\n``\n~~~ \n",
      "```active-md\r\na\r\n\r\nb\r\n```\r\nend",
      "````active-md\na\n```\nb\n`````\n",
      "\ttext\n\n```active-md\t\n\tx\n```\t\n",
    ];
    for (const page of pages) {
      const tree = createProcessor({ format: "mdx", remarkPlugins: [remarkGfm, remarkDirective, remarkMath] }).parse(page) as Root;
      const expected: { from: number; to: number; line: number; source: string }[] = [];
      visit(tree, "code", (node: Code) => {
        if (node.lang !== "active-md") return;
        const { start, end } = node.position!;
        expected.push({ from: start.offset!, to: end.offset!, line: start.line, source: node.value });
      });
      expect(expected.length, page).toBeGreaterThan(0);
      for (let cursor = 0; cursor <= page.length; cursor++) {
        const block = expected.find((b) => cursor >= b.from && cursor <= b.to);
        const found = activeBlockAt(page, cursor);
        // Spaces and marks around the fences belong to its lines here, and to nothing there.
        if (block) expect(found, `${JSON.stringify(page)} at ${cursor}`).toMatchObject({ kind: "plain", line: block.line, source: block.source, closed: true });
        else if (found) expect(expected.map((b) => b.line)).toContain(found.line);
      }
      expect(new Set([...page].map((_, i) => activeBlockAt(page, i)?.line).filter(Boolean)).size, page).toBe(expected.length);
    }
  });
});
