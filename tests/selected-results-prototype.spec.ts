import assert from "node:assert/strict";
import { test } from "vitest";
import { createSession, parse } from "@vchernoy/calc";
import { candidateLink, compare, fingerprint, receiveCandidate } from "../docs/selected-results-prototype";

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

const identity = { origin: "https://example.org", path: "/s/demo/loan", scenario: "mortgage",
  revision: "a".repeat(32), article: "b".repeat(32) };

test("v3 experiment binds path, calculator and inputs before comparing displayed results", () => {
  const source = mortgage(0);
  source.set("principal", 350000);
  const link = candidateLink(source, identity, outputs);
  assert.ok(link && link.length <= 2048 && link.includes("#state=3."));
  const { hash } = new URL(link);
  const receiver = (fee: number) => (values: ReadonlyMap<string, unknown>) => {
    const fresh = mortgage(fee);
    const principal = values.get("principal");
    if (typeof principal !== "number" || fresh.set("principal", principal)) return null;
    return fresh;
  };
  assert.equal(receiveCandidate(hash, identity, outputs, receiver(0)), "same");
  assert.equal(receiveCandidate(hash, identity, outputs, () => mortgage(0)), "invalid");
  assert.equal(receiveCandidate(hash, identity, outputs, () => null), "invalid");
  const edited = { ...identity, article: "c".repeat(32) };
  assert.equal(receiveCandidate(hash, edited, outputs, receiver(0)), "article-changed");
  const revised = { ...edited, revision: "d".repeat(32) };
  assert.equal(receiveCandidate(hash, revised, outputs, receiver(0)), "model-changed");
  assert.equal(receiveCandidate(hash, revised, outputs, receiver(1)), "results-changed");
  assert.equal(receiveCandidate(hash, revised, [["rate", "fixed:1"]], receiver(1)), "unavailable");
  const reject = () => { throw Error("must reject before mounting"); };
  for (const target of [{ ...identity, path: "/other" }, { ...identity, scenario: "other" }]) {
    assert.equal(receiveCandidate(hash, target, outputs, reject), "invalid");
  }
  for (const malformed of [hash.replace("=3.", "=2."), hash.slice(0, -1), hash + ".extra", hash + "="]) {
    assert.equal(receiveCandidate(malformed, identity, outputs, reject), "invalid");
  }
  const long = { ...identity, path: "/" + "a".repeat(1400) };
  assert.equal(candidateLink(source, long, outputs), null);
});
