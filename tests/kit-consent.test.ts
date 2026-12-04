import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import yaml from "yaml";
import { EnrollmentSection } from "../components/offering/EnrollmentSection";
import { buildCheckoutSessionParams, platformCheckoutMetadata } from "../lib/checkout";
import { serializeCreditEnrollment, validateCreditEnrollment } from "../lib/credits";
import { serializeEnrollmentRecord, validateEnrollmentRecord, type EnrollmentRecord } from "../lib/enrollment-records";
import { kitSyncPlan } from "../lib/kit-sync";
import { validateOfferingContent } from "../lib/offerings";

const offeringYaml =
  "title: Spring 2027\nformat: course\nvisibility: public\nmodules:\n  - slug: m\n    title: M\n    lessons:\n      - slug: l\n        title: L\nenrollment:\n  status: open\n  amount: 480\n";

describe("mailing-list consent at checkout", () => {
  const offering = validateOfferingContent(yaml.parse(offeringYaml));
  const params = (newsOptIn?: boolean) =>
    buildCheckoutSessionParams({ offeringSlug: "spring-2027", offering, customer: "acme", userId: "user_123", email: "b@example.com", origin: "https://x.example", nowSeconds: 1_800_000_000, newsOptIn });

  it("carries the buyer's tick through Stripe metadata, and only then", () => {
    const yes = params(true);
    assert.equal(yes.metadata?.news_opt_in, "1");
    assert.equal(platformCheckoutMetadata({ metadata: yes.metadata as Record<string, string> })?.newsOptIn, true);
    const no = params();
    assert.equal(no.metadata?.news_opt_in, undefined);
    assert.equal(platformCheckoutMetadata({ metadata: no.metadata as Record<string, string> })?.newsOptIn, undefined);
    assert.equal(platformCheckoutMetadata({ metadata: { ...(no.metadata as Record<string, string>), news_opt_in: "yes" } })?.newsOptIn, undefined);
  });

  it("records keep newsOptIn: true as proof, and reject anything else", () => {
    const record: EnrollmentRecord = { email: "b@example.com", offering: "spring-2027", paidAt: "2027-03-01T10:00:00.000Z", stripeSession: "cs_test_a1B2c3D4e5F6g7H8i9J0", source: "stripe", newsOptIn: true };
    assert.equal(validateEnrollmentRecord(yaml.parse(serializeEnrollmentRecord(record))).newsOptIn, true);
    assert.throws(() => validateEnrollmentRecord({ ...record, newsOptIn: "yes" }), /newsOptIn/);
    const credit = { creditId: "credit-abcdefghijkl", email: "b@example.com", offering: "spring-2027", enrolledAt: "2027-03-01T10:00:00.000Z", newsOptIn: true as const, source: "credit" as const };
    assert.equal(validateCreditEnrollment(yaml.parse(serializeCreditEnrollment(credit))).newsOptIn, true);
    assert.equal(validateCreditEnrollment(yaml.parse(serializeCreditEnrollment({ ...credit, newsOptIn: undefined }))).newsOptIn, undefined);
  });

  it("shows an unticked box only when the customer has a mailing list", () => {
    const html = (newsletter?: boolean) =>
      renderToStaticMarkup(
        createElement(EnrollmentSection, { offeringSlug: "spring-2027", enrollment: { status: "open", amount: 480, price: "$480" }, viewer: { signedIn: true, enrolled: false, paymentsReady: true, newsletter } })
      );
    const on = html(true);
    assert.match(on, /name="news"/);
    assert.match(on, /Email me about future classes/);
    assert.doesNotMatch(on, /checked/);
    assert.doesNotMatch(html(), /name="news"/);
  });
});

describe("Kit import plan", () => {
  let tmp = "";
  const origCwd = process.cwd();
  const write = (file: string, body: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kitplan-")));
    process.chdir(tmp);
    write(path.join(tmp, "config/sources.yaml"), "customers:\n  - id: acme\n    sources:\n      - dir: acme-content\n      - dir: acme-users\n        enrollments: true\n");
    write(path.join(tmp, "acme-content/content/offerings/spring-2027/offering.yaml"), offeringYaml);
    write(path.join(tmp, "acme-content/content/offerings/spring-2027/m/l.mdx"), "Hi\n");
    write(path.join(tmp, "acme-users/config/students.yaml"), "students:\n  - email: old@example.com\n    offerings: [spring-2027]\n");
    const rec = (session: string, email: string, extra = "") =>
      write(
        path.join(tmp, `acme-users/config/enrollments/2027-03/${session}.yaml`),
        `email: ${email}\noffering: spring-2027\npaidAt: "2027-03-01T10:00:00.000Z"\nstripeSession: ${session}\nsource: stripe\n${extra}`
      );
    rec("cs_test_aaaaaaaaaaaaaaaa", "yes@example.com", "newsOptIn: true\n");
    rec("cs_test_bbbbbbbbbbbbbbbb", "no@example.com");
  });
  afterEach(() => {
    process.chdir(origCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("adds only buyers who asked, unless the owner turns on lists", () => {
    assert.deepEqual([...kitSyncPlan("acme").keys()], ["yes@example.com"]);
    const all = kitSyncPlan("acme", { lists: true });
    assert.ok(all.has("yes@example.com"));
    assert.ok(all.has("old@example.com"));
    assert.ok(!all.has("no@example.com"));
  });
});
