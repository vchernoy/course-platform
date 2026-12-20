import assert from "node:assert/strict";
import { test } from "vitest";
import { createSession, parse } from "@vchernoy/calc";
import { compare, fingerprint } from "../docs/selected-results-prototype";

const outputs = [["payment", "fixed:2"], ["rate", "percent:1"]] as const;
const versions = { article: "intro", model: "original" };
function mortgage(fee: number) {
  return createSession(parse([{ id: "mortgage", text: `
input principal = 400000
rate = 0.065
r = rate / 12
payment = principal * r / (1 - (1 + r) ^ -360) + ${fee}
` }]));
}

test("restore gate, displayed cents and distinct revision messages", () => {
  const stamp = fingerprint(mortgage(0), outputs);
  assert.ok(stamp);
  const sent = { ...versions, ...stamp };
  const next = { article: "revised", model: "updated" };
  assert.equal(compare(false, sent, next, stamp), "invalid");
  assert.equal(compare(true, sent, versions, stamp), "same");
  assert.equal(compare(true, sent, { ...versions, article: "new" }, stamp), "article-changed");
  const sameCents = fingerprint(mortgage(0.00001), [...outputs].reverse());
  assert.deepEqual(sameCents, stamp);
  assert.equal(compare(true, sent, next, sameCents), "model-changed");
  assert.equal(compare(true, sent, next, fingerprint(mortgage(0.01), outputs)), "results-changed");
  assert.equal(compare(true, sent, versions, fingerprint(mortgage(1), outputs)), "results-changed");
  assert.equal(compare(true, sent, next, fingerprint(mortgage(0), [["payment", "int"]])), "unavailable");
  assert.equal(compare(true, sent, next, null), "unavailable");
  assert.deepEqual(Object.keys(stamp).sort(), ["results", "schema"]);
});

test("no inputs, expressions, unknown names, ambiguous or unsupported outputs", () => {
  const s = mortgage(0);
  for (const key of ["principal", "missing", "payment * 2"]) {
    assert.equal(fingerprint(s, [[key, "int"]]), null);
  }
  assert.equal(fingerprint(s, []), null);
  assert.equal(fingerprint(s, [...outputs, ...outputs]), null);
  assert.equal(fingerprint(s, [["payment", "compact"]]), null);
  assert.equal(fingerprint(s, [["payment", "fixed:7"]]), null);
});
