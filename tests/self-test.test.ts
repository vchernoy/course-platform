import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isCorrect, isSelfTestData, parseNumberAnswer, parseSelfTest, score } from "../lib/self-test";

const sample = `
title: Lesson 1 check
questions:
  - question: What does compounding mean?
    choices: [Returns earn further returns, Only the principal grows]
    answer: returns earn further returns
    explanation: Reinvested returns grow too.
  - question: Which accounts are tax-advantaged?
    choices: [Roth IRA, Taxable brokerage, HSA]
    answer: [HSA, Roth IRA]
  - question: Bonds never lose value.
    answer: false
  - question: $1,000 at 10% for 2 years?
    answer: 1210
    tolerance: 0.5
    unit: dollars
`;

describe("parseSelfTest", () => {
  it("infers each question type and turns answers into choice indexes", () => {
    const t = parseSelfTest(sample);
    assert.equal(t.title, "Lesson 1 check");
    assert.deepEqual(t.questions.map((q) => q.type), ["single", "multi", "truefalse", "number"]);
    assert.deepEqual(t.questions[0], {
      type: "single",
      question: "What does compounding mean?",
      choices: ["Returns earn further returns", "Only the principal grows"],
      answer: 0,
      explanation: "Reinvested returns grow too.",
    });
    assert.deepEqual((t.questions[1] as { answer: number[] }).answer, [0, 2]);
    assert.deepEqual(t.questions[3], { type: "number", question: "$1,000 at 10% for 2 years?", answer: 1210, tolerance: 0.5, unit: "dollars" });
    assert.ok(isSelfTestData(JSON.parse(JSON.stringify(t))));
  });

  it("accepts a bare list and an explicit type", () => {
    const t = parseSelfTest("- question: Pick one\n  type: multi\n  choices: [a, b]\n  answer: b\n");
    assert.deepEqual(t.questions[0], { type: "multi", question: "Pick one", choices: ["a", "b"], answer: [1] });
  });

  it("explains authoring mistakes", () => {
    const bad: [string, RegExp][] = [
      ["questions: []", /at least one question/],
      ["title: [", /not valid YAML/],
      ["questions:\n  - question: Q\n    choices: [a, b]\n    answer: c", /question 1: answer "c" is not one of the choices/],
      ["questions:\n  - question: Q\n    choices: [a]\n    answer: a", /at least 2 options/],
      ["questions:\n  - question: Q\n    choices: [a, A]\n    answer: a", /must be different/],
      ["questions:\n  - question: Q\n    type: truefalse\n    answer: yes please", /true or false/],
      ["questions:\n  - question: Q\n    answer: 5\n    tolerance: -1", /tolerance/],
      ["questions:\n  - question: Q", /type must be one of/],
      ["questions:\n  - choices: [a, b]\n    answer: a", /question 1: question is required/],
    ];
    for (const [src, re] of bad) assert.throws(() => parseSelfTest(src), re, src);
  });
});

describe("grading", () => {
  const t = parseSelfTest(sample);
  it("scores each type", () => {
    assert.equal(score(t, [0, [2, 0], false, "1,210.40"]), 4);
    assert.equal(score(t, [1, [0], true, "1211"]), 0);
    assert.equal(score(t, [null, null, null, null]), 0);
  });
  it("multi-select needs exactly the right set", () => {
    const q = t.questions[1]!;
    assert.equal(isCorrect(q, [0, 2, 2]), true);
    assert.equal(isCorrect(q, [0, 1, 2]), false);
    assert.equal(isCorrect(q, []), false);
  });
  it("reads typed numbers leniently but not loosely", () => {
    assert.equal(parseNumberAnswer(" $1 210.5 "), 1210.5);
    assert.equal(parseNumberAnswer("8%"), 8);
    assert.equal(parseNumberAnswer("-0.25"), -0.25);
    assert.equal(parseNumberAnswer("12abc"), null);
    assert.equal(parseNumberAnswer(""), null);
    const exact = parseSelfTest("- question: Q\n  answer: 0.3\n").questions[0]!;
    assert.equal(isCorrect(exact, String(0.1 + 0.2)), true);
    assert.equal(isCorrect(exact, "0.31"), false);
    // Rounding slack never widens the author's tolerance, for large or tiny answers.
    const big = parseSelfTest("- question: Q\n  answer: 1000000000\n").questions[0]!;
    assert.equal(isCorrect(big, "1000000000"), true);
    assert.equal(isCorrect(big, "1000000001"), false);
    const tiny = parseSelfTest("- question: Q\n  answer: 1e-10\n").questions[0]!;
    assert.equal(isCorrect(tiny, "0.0000000001"), true);
    assert.equal(isCorrect(tiny, "0"), false);
    const ranged = parseSelfTest("- question: Q\n  answer: 100\n  tolerance: 0.5\n").questions[0]!;
    assert.equal(isCorrect(ranged, "100.5"), true);
    assert.equal(isCorrect(ranged, "100.51"), false);
  });
  it("rejects malformed component data", () => {
    assert.equal(isSelfTestData({ questions: [{ type: "single", question: "Q", choices: ["a", "b"], answer: 5 }] }), false);
    assert.equal(isSelfTestData({ questions: [{ type: "eval", question: "Q" }] }), false);
    assert.equal(isSelfTestData(null), false);
  });
});
