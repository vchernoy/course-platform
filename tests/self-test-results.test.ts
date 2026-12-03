import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { selfTestsInSource } from "../lib/mdx-self-test-blocks";
import { parseSelfTest } from "../lib/self-test";
import { parseSelfTestResults, selfTestId, selfTestReport, withResult } from "../lib/self-test-results";

const yamlA = "title: Check\nquestions:\n  - question: 2+2?\n    answer: 4\n  - question: Sky blue?\n    answer: true\n";
const idA = selfTestId(JSON.stringify(parseSelfTest(yamlA)));

describe("saved self-test results (#18)", () => {
  it("ids follow the content: same questions, same id; edited questions, new id", () => {
    assert.match(idA, /^[0-9a-f]{10}$/);
    assert.equal(selfTestId(JSON.stringify(parseSelfTest(yamlA + "\n"))), idA);
    assert.notEqual(selfTestId(JSON.stringify(parseSelfTest(yamlA.replace("2+2", "3+3")))), idA);
  });

  it("finds a lesson's self-tests (bad ones are skipped)", () => {
    const src = `# L\n\n\`\`\`selftest\n${yamlA}\`\`\`\n\ntext\n\n\`\`\`selftest\nquestions: nope\n\`\`\`\n`;
    assert.deepEqual(selfTestsInSource(src), [{ id: idA, title: "Check", questions: 2 }]);
  });

  it("stored results are validated; junk is dropped", () => {
    assert.deepEqual(parseSelfTestResults({ c: { [idA]: [1, 2, 20000], bad: [1, 2, 3], ["0".repeat(10)]: [3, 2, 1] }, d: "x" }), { c: { [idA]: { score: 1, total: 2, day: 20000 } } });
    assert.deepEqual(parseSelfTestResults(null), {});
  });

  it("a new result replaces the last one; the oldest go once the budget is reached, named with null for Clerk's merge", () => {
    assert.deepEqual(withResult(undefined, "c", idA, { score: 2, total: 2, day: 20001 }), { c: { [idA]: [2, 2, 20001] } });
    const stored = { c: { [idA]: [1, 2, 20000], aaaaaaaaaa: [1, 1, 19000] }, old: { bbbbbbbbbb: [1, 1, 18000] } };
    const patch = withResult(stored, "c", idA, { score: 2, total: 2, day: 20001 }, 50);
    assert.deepEqual(patch, { c: { [idA]: [2, 2, 20001], aaaaaaaaaa: null }, old: null });
    // Room enough: everything stays.
    assert.deepEqual(withResult(stored, "c", "cccccccccc", { score: 0, total: 3, day: 20002 }).old, { bbbbbbbbbb: [1, 1, 18000] });
  });

  it("the owners' report: students, average, all right", () => {
    const r = selfTestReport(
      [
        { c: { [idA]: { score: 2, total: 2, day: 5 } } },
        { c: { [idA]: { score: 1, total: 2, day: 7 } }, other: { [idA]: { score: 0, total: 2, day: 9 } } },
        {},
      ],
      "c"
    );
    assert.deepEqual(r.get(idA), { id: idA, students: 2, averagePercent: 75, perfect: 1, lastDay: 7 });
  });
});
