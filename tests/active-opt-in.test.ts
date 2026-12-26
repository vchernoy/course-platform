import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inputsKey, sameInputs, type InputValue } from "../lib/active-inputs";
import { optInKey, optInRevokedKey, parseOptIn, readOptInConsent, serializeOptIn } from "../lib/active-opt-in";

const grant = "12345678-1234-4321-9abc-123456789abc";
describe("explicit local calculator consent", () => {
  it("separates the opt-in record by reader, page and named block, not by position or old namespace", () => {
    const path = "/s/example/estimator";
    const key = optInKey(path, "federal-tax");
    assert.equal(optInKey(path + "?x=1#state=x", "federal-tax"), key);
    const keys = [key, optInKey(path, "federal-tax", "reader-a"), optInKey(path, "federal-tax", "reader-b"),
      optInKey(path, "other"), optInKey("/s/example/ru/estimator", "federal-tax"), inputsKey(path, "federal-tax"), inputsKey(path, 0)];
    assert.equal(new Set(keys).size, keys.length);
  });
  it("keeps explicit consent when resetting and round-trips a validated full snapshot", () => {
    const defaults = new Map<string, InputValue>([["amount", 0], ["rows", [{ item: "Test", value: 1 }]]]);
    assert.deepEqual(parseOptIn(serializeOptIn(grant, defaults, defaults)), { grant, values: null });
    const values = new Map([...defaults, ["amount", 12345]]);
    const parsed = parseOptIn(serializeOptIn(grant, values, defaults));
    assert.equal(parsed?.grant, grant);
    assert.ok(parsed?.values && sameInputs(parsed.values, values));
  });
  it("revalidates a grant when the revoked record and marker disappear between reads", () => {
    const key = optInKey("/s/example/tax", "tax");
    const marker = optInRevokedKey(key, grant);
    const defaults = new Map([["amount", 0]]);
    const record = serializeOptIn(grant, new Map([["amount", 31415]]), defaults)!;
    const later = serializeOptIn("01234567-0123-4123-8abc-012345678abc", defaults, defaults)!;
    for (const replacement of [null, later]) {
      const records = new Map([[key, record], [marker, "1"]]);
      const storage = { getItem(name: string) {
        if (name === marker) {
          // Model the cooperating cleanup after the first read, not an
          // attacker changing application code: remove record, then marker.
          records.delete(key);
          records.delete(marker);
          if (replacement) records.set(key, replacement);
        }
        return records.get(name) ?? null;
      }};
      assert.equal(readOptInConsent(storage, key), null);
    }
    const updated = serializeOptIn(grant, new Map([["amount", 27182]]), defaults)!;
    let reads = 0;
    assert.deepEqual(readOptInConsent({getItem(name) {
      return name === key ? (++reads === 1 ? record : updated) : null;
    }}, key), {grant, values: new Map([["amount", 31415]]), revoked: false});
    assert.deepEqual(readOptInConsent({getItem(name) { return name === key ? record : "1"; }}, key),
      {grant, values: new Map([["amount", 31415]]), revoked: true});
    // Both marker and generation revalidation failures fail closed.
    for (const deniedRead of [2, 3]) {
      let count = 0;
      assert.equal(readOptInConsent({getItem(name) {
        if (++count === deniedRead) throw Error("synthetic storage denial");
        return name === key ? record : null;
      }}, key), null);
    }
  });
  it("rejects malformed consent, invalid snapshots, and over-budget values without falling back to sparse snapshots", () => {
    const defaults = new Map([["a", "😀".repeat(1024)], ["b", ""]]);
    const values = new Map([...defaults, ["b", "😀".repeat(1024)]]);
    assert.equal(serializeOptIn(grant, values, defaults), null);
    assert.equal(serializeOptIn("bad", defaults, defaults), null);
    for (const raw of [null, "", "[]", "x".repeat(18000), JSON.stringify({version: 2, grant, snapshot: null}),
      JSON.stringify({version: 1, grant: "invalid", snapshot: null}),
      JSON.stringify({version: 1, grant}), JSON.stringify({version: 1, grant, snapshot: []}),
      JSON.stringify({version: 1, grant, snapshot: '{"version":1,"values":[["a",null]]}'}),
      JSON.stringify({version: 1, values: [["a", 123]]})]) assert.equal(parseOptIn(raw), null);
  });
});
