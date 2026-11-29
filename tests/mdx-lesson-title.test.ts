import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { stripDuplicateTitleHeading } from "../lib/mdx-lesson-title";

describe("stripDuplicateTitleHeading", () => {
  it("drops a leading # heading that repeats the lesson title", () => {
    assert.equal(stripDuplicateTitleHeading("# Compounding\n\nBody text.", "Compounding"), "Body text.");
    assert.equal(stripDuplicateTitleHeading("\n\n#  **Risk and  return**  #\nBody", "Risk and return"), "\n\nBody");
    assert.equal(stripDuplicateTitleHeading('import X from "y";\n\n# Roth IRA\n\nText', "roth ira"), 'import X from "y";\n\nText');
  });

  it("keeps headings that differ, are not first, or are not level 1", () => {
    for (const src of ["# Overview\n\nBody", "Intro\n\n# Compounding", "## Compounding\n\nBody", "#Compounding\n\nBody"]) {
      assert.equal(stripDuplicateTitleHeading(src, "Compounding"), src);
    }
  });
});
