import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MAX_INPUTS, inputsKey, parseSnapshot, sameInputs, serializeSnapshot } from "../lib/active-inputs";

describe("active inputs (remembered reader values)", () => {
  it("keys by page path and block", () => {
    assert.equal(inputsKey("/offerings/basics/intro", 0), "active-inputs:v1:/offerings/basics/intro:0");
    assert.equal(inputsKey("/s/site/page?x=1#y", 2), "active-inputs:v1:/s/site/page:2");
    assert.equal(inputsKey("", -1), "active-inputs:v1:/:0");
  });

  it("round-trips the TypeBridge snapshot format", () => {
    const values = new Map([["principal", 20000], ["rate", 7.5]]);
    const text = serializeSnapshot(values)!;
    assert.deepEqual(JSON.parse(text), { version: 1, values: [["principal", 20000], ["rate", 7.5]] });
    assert.ok(sameInputs(parseSnapshot(text)!, values));
  });

  it("rejects what isn't a snapshot", () => {
    for (const raw of [null, "", "x", "[]", '{"version":2,"values":[]}', '{"version":1,"values":[["a b",1]]}', '{"version":1,"values":[["a","1"]]}', '{"version":1,"values":[["a",null]]}', '{"version":1,"values":[["a"]]}']) {
      assert.equal(parseSnapshot(raw), null, String(raw));
    }
    const many = JSON.stringify({ version: 1, values: Array.from({ length: MAX_INPUTS + 1 }, (_, i) => [`v${i}`, i]) });
    assert.equal(parseSnapshot(many), null);
    assert.equal(parseSnapshot("x".repeat(9000)), null);
  });

  it("stores nothing when there is nothing to keep", () => {
    assert.equal(serializeSnapshot(new Map()), null);
    assert.equal(serializeSnapshot(new Map([["x", Number.NaN]])), null);
  });

  it("compares values", () => {
    assert.ok(sameInputs(new Map([["a", 1]]), new Map([["a", 1]])));
    assert.ok(!sameInputs(new Map([["a", 1]]), new Map([["a", 2]])));
    assert.ok(!sameInputs(new Map([["a", 1]]), new Map([["a", 1], ["b", 2]])));
    assert.ok(sameInputs(new Map([["xs", [1, 2]]]), new Map([["xs", [1, 2]]])));
    assert.ok(!sameInputs(new Map([["xs", [1, 2]]]), new Map([["xs", [2, 1]]])));
    // Nested numeric record inputs (ActiveMD 0.35.0) compare field by field.
    assert.ok(sameInputs(new Map([["r", { a: 1, b: { c: 2 } }]]), new Map([["r", { b: { c: 2 }, a: 1 }]])));
    assert.ok(!sameInputs(new Map([["r", { a: 1, b: { c: 2 } }]]), new Map([["r", { a: 1, b: { c: 3 } }]])));
    assert.ok(!sameInputs(new Map([["r", { a: 1 }]]), new Map([["r", { a: 1, b: 2 }]])));
    assert.ok(!sameInputs(new Map([["r", { a: 1 }]]), new Map([["r", 1]])));
  });
});
