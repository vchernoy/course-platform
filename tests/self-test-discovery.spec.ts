import { describe, expect, it } from "vitest";
import type { PluggableList } from "unified";
import { lessonRemarkPlugins } from "../lib/mdx-lesson-compile";
import { selfTestsInSource } from "../lib/mdx-self-test-blocks";
import { parseSelfTest } from "../lib/self-test";
import { selfTestId } from "../lib/self-test-results";

const yamlA = "title: Check\nquestions:\n  - question: 2+2?\n    answer: 4\n  - question: Sky blue?\n    answer: true\n";
const idA = selfTestId(JSON.stringify(parseSelfTest(yamlA)));

describe("finding a lesson's self-tests (#18)", () => {
  it("uses the lesson's MDX parser: every fence style that renders, bad ones skipped", () => {
    const src = `# L\n\n\`\`\`selftest\n${yamlA}\`\`\`\n\ntext\n\n\`\`\`selftest\nquestions: nope\n\`\`\`\n`;
    expect(selfTestsInSource(src)).toEqual([{ id: idA, title: "Check", questions: 2 }]);
    expect(selfTestsInSource(`\`\`\`\`selftest\n${yamlA}\`\`\`\`\n\n~~~selftest\n${yamlA}~~~\n`).map((t) => t.id)).toEqual([idA, idA]);
    expect(selfTestsInSource("<Broken")).toEqual([]);
    // With the lesson's plugins, math in the lesson doesn't hide its self-tests.
    const withMath = `Return is $\\text{annual return}$.\n\n\`\`\`selftest\n${yamlA}\`\`\`\n`;
    expect(selfTestsInSource(withMath, [...lessonRemarkPlugins()] as PluggableList).map((t) => t.id)).toEqual([idA]);
  });
});
