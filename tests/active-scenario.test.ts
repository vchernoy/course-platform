import assert from "node:assert/strict";
import { test } from "node:test";
import { readScenario, scenarioLink } from "../lib/active-scenario";
import { type InputValue } from "../lib/active-inputs";
import { validateSiteContent } from "../lib/sites";
import { sitePageView } from "../lib/site-access";

const origin = "https://example.org";
const path = "/s/demo/fees";
const revision = "a".repeat(32);

test("scenarios preserve nested values, order, duplicates and Unicode, with an exact path binding", () => {
  const values = new Map<string, InputValue>([["n", 5], ["group", []], ["lots", [{ name: "日本語" }, { name: "日本語" }]], ["title", "Δ $💡"]]);
  const url = new URL(scenarioLink(origin, path, revision, values)!);
  assert.equal(url.pathname, path);
  assert.equal(url.search, "");
  assert.deepEqual(readScenario(path, url.hash), { revision, values });
  assert.equal(readScenario(path + "-other", url.hash), null);
  assert.equal(scenarioLink(origin, path, revision, new Map([["s", "😀".repeat(520)]])), null);
});

test("invalid scenario payloads and dangerous record keys are rejected", () => {
  const encode = (fields: unknown[]) => "#state=1." + Buffer.from(JSON.stringify(fields)).toString("base64url");
  for (const raw of ["#state=2.bad", "#state=1.%", "#state=1." + "a".repeat(2100),
    encode([path, revision, [["x", 42], ["x", 43]]]), encode([path, revision, [["x", { constructor: 1 }]]]),
    encode([path, revision, [["x", 42]], "extra"]), encode([path, "bad", [["x", 42]]])]) {
    assert.equal(readScenario(path, raw), null);
  }
});

test("only existing article navigation entries may opt in and restricted views remain ineligible", () => {
  const site = (shareInputs: unknown) => validateSiteContent({
    title: "T", visibility: "public", navigation: [{ title: "Articles", page: "articles" }],
    articleNavigation: { index: "articles", pages: ["fees", "private", "draft", "members", "hidden"], shareInputs },
    pages: { private: { visibility: "private" }, draft: { draft: true }, members: { access: "members" }, hidden: { visibility: "unlisted" } },
  });
  for (const invalid of [["articles"], ["fees", "fees"], ["payment"], true]) assert.throws(() => site(invalid), /shareInputs/);
  const enabled = site(["fees", "private", "draft", "members", "hidden"]);
  assert.deepEqual(enabled.articleNavigation?.shareInputs?.filter(p => sitePageView(enabled, p, { isTeam: true }, Date.now())?.indexable), ["fees"]);
});

test("stable links require an authored ID and revision fingerprints", () => {
  const target = { scenario: "retire-2", article: "e".repeat(32) };
  const values = new Map([["n", 42]]);
  const hash = new URL(scenarioLink(origin, path, revision, values, target)!).hash;
  assert.match(hash, /^#state=2\./);
  assert.deepEqual(readScenario(path, hash), { revision, values, target });
  assert.equal(readScenario(path, hash.replace("state=2", "state=1")), null);
  assert.equal(readScenario(path + "/other", hash), null);
  for (const scenario of ["", "é", "name/", "a".repeat(65)]) {
    assert.equal(scenarioLink(origin, path, revision, values, { ...target, scenario }), null);
  }
});
