import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkCustomerConfig, maskEmails, missingSalesPages } from "../lib/config-check";
import { inAnyDiscountGroup, mayShare } from "../lib/referral-profile";

describe("build-time config check (lib/config-check.ts)", () => {
  let tmp: string;
  const origCwd = process.cwd();
  const put = (rel: string, body: string) => {
    const file = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body, "utf8");
  };
  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "config-check-")));
    process.chdir(tmp);
    put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - dir: acme-users\n");
    put("acme-users/config/admins.yaml", "admins:\n  - email: owner@example.com\n    assignments:\n      - role: owner\n        scope: { type: platform }\n");
    put("acme-users/config/students.yaml", "students:\n  - email: student@example.com\n    offerings: [c]\n");
    put("acme-users/config/discounts.yaml", "discounts:\n  - id: winter\n    label: Winter\n    code: WINTER10\n    percent: 10\n");
  });
  afterEach(() => {
    process.chdir(origCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("good files pass", () => {
    assert.deepEqual(checkCustomerConfig("acme"), []);
  });

  it("an offering scope without a slug fails, naming the file and the entry", () => {
    put("acme-users/config/admins.yaml", "admins:\n  - email: owner@example.com\n    assignments:\n      - role: owner\n        scope: { type: offering }\n");
    const problems = checkCustomerConfig("acme");
    assert.equal(problems.length, 1);
    assert.match(problems[0]!, /^acme admins\.yaml: .*scope\.slug is required when type is offering/);
    assert.ok(!problems[0]!.includes(tmp), "no absolute paths");
  });

  it("each file is checked on its own: bad students and discounts both reported", () => {
    put("acme-users/config/students.yaml", "students:\n  - offerings: [c]\n");
    put("acme-users/config/discounts.yaml", "discounts:\n  - id: winter\n    percent: 500\n");
    const problems = checkCustomerConfig("acme");
    assert.deepEqual(problems.map((p) => p.split(":")[0]), ["acme students.yaml", "acme discounts.yaml"]);
  });

  it("broken YAML fails too", () => {
    put("acme-users/config/admins.yaml", "admins:\n  - email: [unclosed\n");
    const problems = checkCustomerConfig("acme");
    assert.equal(problems.length, 1);
    assert.match(problems[0]!, /^acme admins\.yaml: acme-users\/config\/admins\.yaml: Flow sequence in block collection .* at line 3, column 1:$/);
    put("acme-users/config/discounts.yaml", 'discounts:\n  - code: "WINTER10\n');
    assert.equal(checkCustomerConfig("acme")[1], 'acme discounts.yaml: Missing closing "quote at line 3, column 1:');
  });

  it("referrals.yaml groups must exist in discounts.yaml", () => {
    put("acme-users/config/referrals.yaml", "shareGroups: [alumni]\nnotNewGroups: [alumni, typo]\n");
    put("acme-users/config/discounts.yaml", "groups:\n  alumni:\n    file: groups/alumni.yaml\ndiscounts: []\n");
    put("acme-users/config/groups/alumni.yaml", "- alum@example.com\n");
    assert.deepEqual(checkCustomerConfig("acme"), ["acme referrals.yaml: notNewGroups: group typo is not in discounts.yaml groups"]);
    put("acme-users/config/referrals.yaml", "shareGroups: [alumni]\nnotNewGroups: [alumni]\n");
    assert.deepEqual(checkCustomerConfig("acme"), []);
  });

  it("an offering's salesPage: a missing page is only reported, another customer's site is a mistake", () => {
    put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - dir: acme-users\n  - id: other\n    sources:\n      - dir: other-content\n");
    const offering = (salesPage: string) =>
      `title: C\nformat: course\nmodules:\n  - slug: m1\n    title: M1\n    lessons:\n      - slug: l1\n        title: L1\n${salesPage}`;
    put("acme-users/content/sites/shop/site.yaml", "title: Shop\nvisibility: unlisted\nnavigation:\n  - title: Home\n    page: index\n");
    put("acme-users/content/sites/shop/pages/index.mdx", "# Shop\n");
    put("other-content/content/sites/theirs/site.yaml", "title: Theirs\nvisibility: public\nnavigation: []\n");
    put("other-content/content/sites/theirs/pages/index.mdx", "# Theirs\n");
    put("acme-users/content/offerings/c/offering.yaml", offering("salesPage: { site: shop }\n"));
    const found = () => [checkCustomerConfig("acme"), missingSalesPages("acme")];
    assert.deepEqual(found(), [[], []]);

    put("acme-users/content/offerings/c/offering.yaml", offering("salesPage: { site: nosuch }\n"));
    assert.deepEqual(found(), [[], ["acme offering.yaml: c: salesPage: site nosuch not found"]]);

    put("acme-users/content/offerings/c/offering.yaml", offering("salesPage: { site: shop, page: buy }\n"));
    assert.deepEqual(found(), [[], ["acme offering.yaml: c: salesPage: site shop has no page buy"]]);

    put("acme-users/content/sites/shop/site.yaml", "title: Shop\nvisibility: unlisted\nnavigation:\n  - title: Gone\n    page: gone\n");
    const [config, missing] = found();
    assert.deepEqual(config, []);
    assert.match(missing![0]!, /^acme offering\.yaml: c: salesPage: site shop can't be loaded \(site\.yaml: navigation\[0\] points to missing page file/);
    assert.ok(!missing![0]!.includes(tmp), "no absolute paths");

    put("acme-users/content/offerings/c/offering.yaml", offering("salesPage: { site: theirs }\n"));
    assert.deepEqual(found(), [["acme offering.yaml: c: salesPage: site theirs belongs to another customer"], []]);
    // The name in both customers' sources: nobody knows whose page it is.
    put("acme-users/content/sites/theirs/site.yaml", "title: Ours\nvisibility: public\nnavigation: []\n");
    assert.match(found()[0]![0]!, /^acme offering\.yaml: c: salesPage: Duplicate sites slug "theirs"/);
  });

  it("a group member may share a course they never bought here", () => {
    put("acme-users/config/discounts.yaml", "groups:\n  alumni:\n    file: groups/alumni.yaml\ndiscounts: []\n");
    put("acme-users/config/groups/alumni.yaml", "- Alum@Example.com\n");
    assert.equal(mayShare("acme", "c", { email: "alum@example.com", userId: "u1" }), false, "no shareGroups: only the enrolled");
    assert.equal(mayShare("acme", "c", { email: "student@example.com", userId: "u2" }), true);
    put("acme-users/config/referrals.yaml", "shareGroups: [alumni]\n");
    assert.equal(mayShare("acme", "c", { email: "alum@example.com", userId: "u1" }), true);
    assert.equal(mayShare("acme", "c", { email: "stranger@example.com", userId: "u3" }), false);
    assert.equal(inAnyDiscountGroup("acme", "ALUM@example.com", ["alumni"]), true);
    assert.equal(inAnyDiscountGroup("acme", "alum@example.com", []), false);
    assert.equal(inAnyDiscountGroup("acme", null, ["alumni"]), false);
  });

  it("masks email addresses in messages", () => {
    assert.equal(maskEmails("bad entry jane.doe@gmail.com here"), "bad entry j…@gmail.com here");
    assert.equal(maskEmails("bad entry иван.петров@example.org here"), "bad entry и…@example.org here");
  });
});
