import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseSharedWith, parseSiteAccess } from "../lib/site-audience";

const ACCESS_ERROR = { message: 'site.yaml: "access" must be public, members, group:<id>, or a list of group:<id>' };

describe("who a site is for", () => {
  it("sharedWith: normalized addresses, each once", () => {
    assert.deepEqual(parseSharedWith([" Ann@Example.com ", "bob@example.com", "ann@example.com"], '"sharedWith"', "private", "site"), ["ann@example.com", "bob@example.com"]);
    assert.deepEqual(parseSharedWith([], '"sharedWith"', "private", "site"), []);
    assert.equal(parseSharedWith(undefined, '"sharedWith"', "public", "site"), undefined);
  });

  it("sharedWith: only for something private, also when the list is empty", () => {
    for (const visibility of ["public", "unlisted"] as const) {
      assert.throws(() => parseSharedWith([], '"sharedWith"', visibility, "site"), { message: 'site.yaml: "sharedWith" only applies to a private site (visibility: private)' });
      assert.throws(() => parseSharedWith(["a@example.com"], "pages.x.sharedWith", visibility, "page"), { message: "site.yaml: pages.x.sharedWith only applies to a private page (visibility: private)" });
    }
    // The list itself is checked first.
    assert.throws(() => parseSharedWith(null, "x", "public", "site"), { message: "site.yaml: x must be a list of email addresses" });
  });

  it("sharedWith: an error never repeats the address", () => {
    for (const bad of ["ann at example.com", "ann@example", "a b@example.com", "", null, 7, ["ann@example.com"]]) {
      assert.throws(() => parseSharedWith(["ok@example.com", bad], "x", "private", "site"), { message: "site.yaml: x[1] must be an email address" }, String(bad));
    }
  });

  it("access: public, members or groups, each group once", () => {
    const access = (raw: unknown) => parseSiteAccess(raw, '"access"');
    assert.equal(access(undefined), undefined);
    assert.deepEqual(access(" public "), { kind: "public" });
    assert.deepEqual(access(["members"]), { kind: "members" });
    assert.deepEqual(access("group:alumni"), { kind: "groups", groups: ["alumni"] });
    assert.deepEqual(access(["group:b", " group:a", "group:b"]), { kind: "groups", groups: ["b", "a"] });
  });

  it("access: anything else is an error, never public", () => {
    for (const bad of [null, "", [], [null], {}, true, "Public", "everyone", "group:", "group:Bad Id", "group:__proto__", ["public", "members"], ["public", "group:a"], ["members", "members"], [["public"]]]) {
      assert.throws(() => parseSiteAccess(bad, '"access"'), ACCESS_ERROR, JSON.stringify(bad));
    }
  });
});
