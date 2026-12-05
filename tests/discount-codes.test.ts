import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import yaml from "yaml";
import {
  activeDiscountCodes,
  discountCodePath,
  discountCodeStopPath,
  newDiscountCodeId,
  serializeDiscountCode,
  serializeDiscountCodeStop,
  validateDiscountCode,
  validateDiscountCodeStop,
  type AdminDiscountCode,
} from "../lib/discount-codes";
import { loadDiscountsForCustomer, quoteForBuyer } from "../lib/discounts-load";
import { writeDiscountCode, writeDiscountCodeStop } from "../lib/enrollment-writer";
import { loadOffering } from "../lib/offerings";

const code = (over: Partial<AdminDiscountCode> = {}): AdminDiscountCode => ({
  id: "code-aaaaaaaaaaaa",
  code: "WINTER10",
  percent: 10,
  offerings: ["c"],
  maxUsesPerUser: 1,
  fromOffering: "c",
  createdAt: "2027-01-01T10:00:00.000Z",
  by: "owner@x.com",
  source: "platform",
  ...over,
});

describe("discounts and promo codes made in the admin", () => {
  it("validated like discounts.yaml rules and round-tripped", () => {
    const c = validateDiscountCode(code({ code: "winter10", label: "Winter", emails: ["Pat@Mail.net"], from: "2027-01-01", until: "2027-01-31", amount: 19.99 }));
    assert.equal(c.code, "WINTER10");
    assert.deepEqual(c.emails, ["pat@mail.net"]);
    assert.deepEqual(validateDiscountCode(yaml.parse(serializeDiscountCode(c))), c);
    assert.equal(discountCodePath(c.id), "config/discount-codes/code-aaaaaaaaaaaa.yaml");
    assert.equal(discountCodeStopPath(c.id), "config/discount-code-stops/code-aaaaaaaaaaaa.yaml");
    assert.match(newDiscountCodeId(), /^code-[a-z0-9]{12}$/);
    assert.throws(() => validateDiscountCode(code({ code: "AB" })), /code/);
    assert.throws(() => validateDiscountCode(code({ percent: undefined })), /percent or amount/);
    assert.throws(() => validateDiscountCode(code({ percent: 120 })), /percent/);
    assert.throws(() => validateDiscountCode(code({ emails: ["nope"] })), /email/);
    assert.throws(() => validateDiscountCode(code({ offerings: ["../x"] })), /valid name/);
    assert.throws(() => validateDiscountCode(code({ offerings: ["d"] })), /fromOffering/);
    assert.throws(() => validateDiscountCode(code({ from: "2027-02-01", until: "2027-01-01" })), /ends before/);
    assert.throws(() => validateDiscountCode(code({ id: "credit-aaaaaaaaaaaa" })), /id/);
    const stop = { id: "code-aaaaaaaaaaaa", at: "2027-01-10T00:00:00.000Z", by: "owner@x.com", source: "platform" as const };
    assert.deepEqual(validateDiscountCodeStop(yaml.parse(serializeDiscountCodeStop(stop))), stop);
  });

  it("a taken id or code is skipped (first made wins); a stop ends it", () => {
    const { loaded, skipped } = activeDiscountCodes(
      [
        code({ id: "code-bbbbbbbbbbbb", createdAt: "2027-01-02T00:00:00.000Z" }),
        code(),
        code({ id: "code-cccccccccccc", code: "YAMLCODE" }),
        code({ id: "code-dddddddddddd", code: undefined, emails: ["pat@mail.net"], from: "2027-02-01" }),
      ],
      [{ id: "code-dddddddddddd", at: "2027-01-15T00:00:00.000Z", by: "owner@x.com", source: "platform" }],
      { ids: new Set(), codes: new Set(["YAMLCODE"]) }
    );
    assert.deepEqual(loaded.map((c) => c.id), ["code-aaaaaaaaaaaa", "code-dddddddddddd"]);
    assert.deepEqual(skipped.map((s) => s.id), ["code-cccccccccccc", "code-bbbbbbbbbbbb"]);
    // Stopped before it started: never works.
    const d = loaded[1]!;
    assert.equal(d.stoppedAt, "2027-01-15T00:00:00.000Z");
    assert.equal(d.rule.endsMs, d.rule.startsMs);
  });

  describe("with the platform's loaders", () => {
    let tmp: string;
    const origCwd = process.cwd();
    const put = (rel: string, body: string) => {
      const file = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body, "utf8");
    };
    beforeEach(() => {
      tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "discount-codes-")));
      process.chdir(tmp);
      put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - dir: acme-content\n      - dir: acme-users\n        enrollments: true\n");
      put(
        "acme-content/content/offerings/c/offering.yaml",
        "title: C\nformat: course\nvisibility: public\nenrollment:\n  status: open\n  amount: 480\n  currency: usd\nmodules:\n  - slug: m\n    title: M\n    lessons:\n      - slug: l\n        title: L\n"
      );
      put("acme-content/content/offerings/c/m/l.mdx", "Hi\n");
      put("acme-users/config/discounts.yaml", "discounts:\n  - id: spring\n    code: SPRING\n    percent: 5\n");
    });
    afterEach(() => {
      process.chdir(origCwd);
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    it("a saved code works at checkout next to discounts.yaml; a stop turns it off", async () => {
      const now = Date.parse("2027-01-05T00:00:00.000Z");
      assert.equal(await writeDiscountCode("acme", code({ amount: 30, percent: undefined, code: "THIRTY" })), "created");
      // The same code as discounts.yaml: skipped, discounts.yaml still loads.
      await writeDiscountCode("acme", code({ id: "code-bbbbbbbbbbbb", code: "SPRING" }));
      const loaded = loadDiscountsForCustomer("acme");
      assert.deepEqual(loaded.config.discounts.map((d) => d.id), ["spring", "code-aaaaaaaaaaaa"]);
      const offering = loadOffering("c");
      assert.equal(quoteForBuyer("c", offering, "pat@mail.net", ["thirty"], now)!.totalMinor, 45000);
      // A limit per person needs to know who: signed out, the price shows without it.
      assert.equal(quoteForBuyer("c", offering, null, ["THIRTY"], now)!.totalMinor, 48000);
      // Automatic, for one email only.
      await writeDiscountCode("acme", code({ id: "code-cccccccccccc", code: undefined, emails: ["pat@mail.net"], percent: 50 }));
      assert.equal(quoteForBuyer("c", offering, "pat@mail.net", [], now)!.totalMinor, 24000);
      assert.equal(quoteForBuyer("c", offering, "kim@mail.net", [], now)!.totalMinor, 48000);
      await writeDiscountCodeStop("acme", { id: "code-cccccccccccc", at: "2027-01-04T00:00:00.000Z", by: "owner@x.com", source: "platform" });
      assert.equal(quoteForBuyer("c", offering, "pat@mail.net", [], now)!.totalMinor, 48000);
      assert.equal(await writeDiscountCode("acme", code({ amount: 30, percent: undefined, code: "THIRTY" })), "exists");
    });
  });
});
