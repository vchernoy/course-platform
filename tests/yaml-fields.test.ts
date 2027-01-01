import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { definedFields, parseMessenger, parseVisibility, requireObject, requireRoot, requireText, requireTitle } from "../lib/yaml-fields";

const message = (run: () => unknown): string => {
  try {
    run();
  } catch (e) {
    return (e as Error).message;
  }
  return assert.fail("no error");
};

describe("rules shared by offering.yaml and site.yaml", () => {
  it("name the file and what is wrong", () => {
    assert.equal(message(() => requireRoot(null, "site.yaml")), "site.yaml: root must be a mapping (object). Got: null");
    assert.equal(message(() => requireRoot("text", "offering.yaml")), "offering.yaml: root must be a mapping (object). Got: text");
    assert.equal(message(() => requireTitle(" ", "site.yaml")), 'site.yaml: "title" is required and must be a non-empty string');
    assert.equal(message(() => requireObject(1, "navigation[0]", "site.yaml")), "site.yaml: navigation[0] must be an object");
    assert.equal(message(() => requireText(2027, "lessons[0].slug", "offering.yaml")), "offering.yaml: lessons[0].slug must be a non-empty string");
    assert.equal(message(() => parseVisibility("secret", "pages.fees.visibility", "site.yaml")), "site.yaml: pages.fees.visibility must be one of: private | public | unlisted");
    assert.equal(message(() => parseMessenger("https://evil.example", "offering.yaml")), 'offering.yaml: "messenger" must be a Messenger link like m.me/YourPage or m.me/YourPage?ref=Support');
  });

  it("return the value without spaces around it", () => {
    assert.equal(requireTitle(" T ", "site.yaml"), "T");
    assert.equal(requireText(" a ", "x", "site.yaml"), "a");
    assert.equal(parseVisibility(" unlisted ", "x", "site.yaml"), "unlisted");
    assert.equal(parseMessenger(" m.me/Page ", "site.yaml"), "https://m.me/Page");
  });

  it("only a missing visibility or Messenger link counts as not set: null, an empty text and other types are errors", () => {
    assert.equal(parseVisibility(undefined, "x", "site.yaml"), undefined);
    assert.equal(parseMessenger(undefined, "site.yaml"), undefined);
    for (const bad of [null, "", false, 0, [], ["public"], {}, "Public", "constructor"]) {
      assert.throws(() => parseVisibility(bad, "x", "site.yaml"), /must be one of/, String(bad));
      assert.throws(() => parseMessenger(bad, "site.yaml"), /"messenger"/, String(bad));
    }
  });

  it("definedFields leaves out what isn't set, and keeps the order, false, 0, null and empty lists", () => {
    const fields = definedFields<Record<string, unknown>>({ b: 1, gone: undefined, a: false, n: null, zero: 0, list: [] });
    assert.deepEqual(Object.entries(fields), [["b", 1], ["a", false], ["n", null], ["zero", 0], ["list", []]]);
  });
});
