import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MAX_INPUTS, idsKey, inputsKey, parseSnapshot, sameInputs, serializeSnapshot } from "../lib/active-inputs";

describe("active inputs (remembered reader values)", () => {
  it("keys by page path and block", () => {
    assert.equal(inputsKey("/offerings/basics/intro", 0), "active-inputs:v1:/offerings/basics/intro:0");
    assert.equal(inputsKey("/s/site/page?x=1#y", 2), "active-inputs:v1:/s/site/page:2");
    assert.equal(inputsKey("", -1), "active-inputs:v1:/:0");
  });

  it("keeps each signed-in reader's values under their own key, and signed-out keys as they were (#334)", () => {
    assert.equal(inputsKey("/offerings/basics/intro", 0, "aaaa"), "active-inputs:v1:u.aaaa:/offerings/basics/intro:0");
    assert.equal(inputsKey("/s/site/page", "savings", "aaaa"), "active-inputs:v1:u.aaaa:/s/site/page:scenario:savings");
    assert.equal(inputsKey("/s/site/page", "savings"), "active-inputs:v1:/s/site/page:scenario:savings");
    const keys = [undefined, "", "aaaa", "bbbb"].map(scope => inputsKey("/s/site/page", 0, scope));
    assert.equal(new Set(keys).size, keys.length);
    assert.equal(idsKey("/s/site/page?x#y"), "active-inputs:v1:/s/site/page:ids");
    assert.equal(idsKey("/s/site/page", "aaaa"), "active-inputs:v1:u.aaaa:/s/site/page:ids");
  });

  it("round-trips the TypeBridge snapshot format", () => {
    const values = new Map([["principal", 20000], ["rate", 7.5]]);
    const text = serializeSnapshot(values)!;
    assert.deepEqual(JSON.parse(text), { version: 1, values: [["principal", 20000], ["rate", 7.5]] });
    assert.ok(sameInputs(parseSnapshot(text)!, values));
  });

  it("saves strings and nested labels only in version 3", () => {
    const values = new Map<string, import("../lib/active-inputs").InputValue>([
      ["ticker", "SPY"], ["rows", [{ label: "Привет 😀" }]],
    ]);
    const encoded = serializeSnapshot(values)!;
    assert.equal(JSON.parse(encoded).version, 3);
    assert.ok(sameInputs(parseSnapshot(encoded)!, values));
    assert.ok(!sameInputs(values, new Map([...values, ["ticker", "VOO"]])));
    assert.equal(serializeSnapshot(new Map([["a", "😀".repeat(1025)]])), null);
  });

  it("checks UTF-8 size symmetrically and omits large unchanged text defaults", () => {
    const full = "😀".repeat(1024);
    const values = new Map([["a", full], ["b", full]]);
    assert.equal(serializeSnapshot(values), null);
    assert.equal(parseSnapshot(JSON.stringify({ version: 3, values: [...values] })), null);
    const sparse = serializeSnapshot(values, new Map([["a", full]]));
    assert.deepEqual(parseSnapshot(sparse), new Map([["b", full]]));
    for (const version of [1, 2, 3]) {
      assert.equal(parseSnapshot(JSON.stringify({ version, values: [["a", "\ud800"]] })), null);
      if (version < 3) assert.equal(parseSnapshot(JSON.stringify({ version, values: [["a", ["abc"]]] })), null);
    }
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

  it("compares arrays of records and arrays nested inside records by value", () => {
    const defaults = new Map([["rows", [{ x: 1, y: [[3], [4]] }, { x: 2, y: [] }]]]);
    assert.ok(sameInputs(defaults, new Map([["rows", [{ y: [[3], [4]], x: 1 }, { y: [], x: 2 }]]])));
    assert.ok(!sameInputs(defaults, new Map([["rows", [{ x: 1, y: [[4], [3]] }, { x: 2, y: [] }]]])));
    assert.ok(!sameInputs(defaults, new Map([["rows", [{ x: 2, y: [] }, { x: 1, y: [[3], [4]] }]]])));
  });
});

describe("structured reader snapshots", () => {
  it("round-trips records, empty arrays, ordered duplicate lots and numeric inputs together", () => {
    const lot = { fund: 9, qty: 2 };
    const entries = new Map<string, import("../lib/active-inputs").InputValue>([
      ["qty", 1], ["lots", [lot, { fund: 4, qty: 2 }, lot]], ["p", { points: [[1], [2]], extras: [] }],
    ]);
    const raw = serializeSnapshot(entries)!;
    assert.equal(JSON.parse(raw).version, 2);
    assert.deepEqual(parseSnapshot(raw), entries);
  });

  it("keeps scalar edits when unchanged structured defaults exceed the storage limit", () => {
    const big = Array(256).fill(123456789012345);
    const defaults = new Map<string, number | number[]>([["funding", 40], ["a", big], ["b", big], ["c", big]]);
    const changed = new Map(defaults).set("funding", 50);
    assert.equal(serializeSnapshot(changed), null);
    assert.deepEqual(parseSnapshot(serializeSnapshot(changed, defaults)), new Map([["funding", 50]]));
  });

  it("rejects malformed and oversized structures in both directions", () => {
    for (const value of [Array(257).fill(1), "x".repeat(4097), null, [false], { x: null }, { constructor: 1 }, { "a b": 1 },
      Array(9).fill(Array(225).fill(0)), Array(256).fill({ abcdefghijklmnopqrstuvwxyz: 123456789 }),
      Array(40).fill(0).reduce(a => [a], 0)]) {
      assert.equal(serializeSnapshot(new Map([["x", value]])), null);
      assert.equal(parseSnapshot(JSON.stringify({ version: 2, values: [["x", value]] })), null);
    }
    assert.equal(parseSnapshot('{"version":1,"values":[["x",[1]]]}'), null);
    assert.equal(parseSnapshot('{"version":2,"values":[["x",1],["x",2]]}'), null);
    assert.equal(parseSnapshot('{"version":2,"values":[["x",{"__proto__":2}]]}'), null);
    assert.equal(parseSnapshot('{"version":2,"values":[["x",[1e999]]]}'), null);
    assert.equal(serializeSnapshot(new Map([["x", { y: Number.NaN }]])), null);
  });
});
