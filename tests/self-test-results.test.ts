import assert from "node:assert/strict";
import { describe, it } from "node:test";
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

  it("stored results are validated; junk is dropped", () => {
    assert.deepEqual(parseSelfTestResults({ c: { [idA]: [1, 2, 20000], bad: [1, 2, 3], ["0".repeat(10)]: [3, 2, 1] }, d: "x" }), { c: { [idA]: { score: 1, total: 2, day: 20000 } } });
    assert.deepEqual(parseSelfTestResults(null), {});
    // A slug that is also an Object property name round-trips.
    assert.deepEqual(parseSelfTestResults({ constructor: { aaaaaaaaaa: [1, 1, 20000] } }), { constructor: { aaaaaaaaaa: { score: 1, total: 1, day: 20000 } } });
    assert.deepEqual(withResult({}, "constructor", idA, { score: 1, total: 2, day: 3 }), { constructor: { [idA]: [1, 2, 3] } });
  });

  it("a new result replaces the last one; the oldest go once the budget is reached, named with null for Clerk's merge", () => {
    assert.deepEqual(withResult(undefined, "c", idA, { score: 2, total: 2, day: 20001 }), { c: { [idA]: [2, 2, 20001] } });
    // Within budget only this score is patched (a save from another tab isn't undone).
    assert.deepEqual(withResult({ c: { aaaaaaaaaa: [1, 1, 19000] } }, "c", idA, { score: 2, total: 2, day: 20001 }), { c: { [idA]: [2, 2, 20001] } });
    const stored = { c: { [idA]: [1, 2, 20000], aaaaaaaaaa: [1, 1, 19000] }, old: { bbbbbbbbbb: [1, 1, 18000] } };
    const patch = withResult(stored, "c", idA, { score: 2, total: 2, day: 20001 }, 50);
    assert.deepEqual(patch, { c: { [idA]: [2, 2, 20001], aaaaaaaaaa: null }, old: null });
    // Room enough: everything else is left as stored (not even rewritten).
    assert.deepEqual(withResult(stored, "c", "cccccccccc", { score: 0, total: 3, day: 20002 }), { c: { cccccccccc: [0, 3, 20002] } });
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
