import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import yaml from "yaml";
import { EnrollmentSection } from "../components/offering/EnrollmentSection";
import { validateOfferingContent } from "../lib/offerings";
import { mergeStudentsConfigs, studentAccessUntil, studentAllowsOffering, validateStudentsContent } from "../lib/students";

const students = (text: string) => validateStudentsContent(yaml.parse(text));

describe("students.yaml access end dates", () => {
  const cfg = students(`students:
  - email: ann@example.com
    offerings:
      - always-course
      - offering: spring-2027
        until: 2027-06-30
      - { offering: webinar, until: "2027-02-05" }
`);

  it("parses slugs and { offering, until } (quoted or YAML date)", () => {
    assert.deepEqual(cfg.students[0], {
      email: "ann@example.com",
      offerings: ["always-course", "spring-2027", "webinar"],
      until: { "spring-2027": "2027-06-30", webinar: "2027-02-05" },
    });
  });

  it("grants access through the end date (inclusive), not after", () => {
    assert.equal(studentAllowsOffering(cfg, "ann@example.com", "spring-2027", "2027-06-30"), true);
    assert.equal(studentAllowsOffering(cfg, "ann@example.com", "spring-2027", "2027-07-01"), false);
    assert.equal(studentAllowsOffering(cfg, "ann@example.com", "always-course", "2099-01-01"), true);
    assert.equal(studentAllowsOffering(cfg, "ann@example.com", "other", "2027-01-01"), false);
    assert.equal(studentAccessUntil(cfg, "ANN@example.com", "spring-2027"), "2027-06-30");
    assert.equal(studentAccessUntil(cfg, "ann@example.com", "always-course"), null);
  });

  it("merges files with the most generous access (extensions win)", () => {
    const a = students("students:\n  - email: bob@example.com\n    offerings: [{ offering: c, until: 2027-03-01 }, { offering: d, until: 2027-03-01 }]\n");
    const b = students("students:\n  - email: Bob@example.com\n    offerings: [{ offering: c, until: 2027-09-01 }, d]\n");
    const m = mergeStudentsConfigs([a, b]);
    assert.equal(m.students.length, 1);
    assert.equal(studentAccessUntil(m, "bob@example.com", "c"), "2027-09-01");
    assert.equal(studentAccessUntil(m, "bob@example.com", "d"), null);
    assert.equal(studentAllowsOffering(m, "bob@example.com", "c", "2027-08-31"), true);
  });

  it("rejects malformed entries", () => {
    assert.throws(() => students("students:\n  - email: x@example.com\n    offerings: [{ offering: c, until: soon }]\n"), /until must be YYYY-MM-DD/);
    assert.throws(() => students('students:\n  - email: x@example.com\n    offerings: [{ offering: c, until: "2027-02-30" }]\n'), /until must be YYYY-MM-DD/);
    assert.throws(() => students("students:\n  - email: x@example.com\n    offerings: [{ until: 2027-01-01 }]\n"), /offering must be a non-empty string/);
    assert.throws(() => students("students:\n  - email: x@example.com\n    offerings: [{ offering: Bad Slug }]\n"), /invalid offering slug/);
  });
  it("keeps the most generous grant when one student lists the same offering twice", () => {
    const unlimitedFirst = students(
      "students:\n  - email: a@example.com\n    offerings: [spring-2027, { offering: spring-2027, until: 2027-06-30 }]\n"
    );
    assert.deepEqual(unlimitedFirst.students[0], { email: "a@example.com", offerings: ["spring-2027"] });
    const unlimitedLast = students(
      "students:\n  - email: a@example.com\n    offerings: [{ offering: spring-2027, until: 2027-06-30 }, spring-2027]\n"
    );
    assert.equal(studentAccessUntil(unlimitedLast, "a@example.com", "spring-2027"), null);
    const twoDates = students(
      "students:\n  - email: a@example.com\n    offerings:\n      - { offering: spring-2027, until: 2027-09-30 }\n      - { offering: spring-2027, until: 2027-06-30 }\n"
    );
    assert.equal(studentAccessUntil(twoDates, "a@example.com", "spring-2027"), "2027-09-30");
    assert.deepEqual(twoDates.students[0]!.offerings, ["spring-2027"]);
  });
});

describe("offering.yaml enrollment", () => {
  const offering = (enrollment: unknown) =>
    validateOfferingContent({ title: "T", format: "course", enrollment, modules: [{ slug: "m", title: "M", lessons: [{ slug: "l", title: "L" }] }] });

  it("accepts open/closed/waitlist with https links", () => {
    assert.deepEqual(offering({ status: "open", price: "$299", paymentUrl: "https://buy.stripe.com/test_123", note: "Recordings for 3 months" }).enrollment, {
      status: "open",
      price: "$299",
      note: "Recordings for 3 months",
      paymentUrl: "https://buy.stripe.com/test_123",
    });
    assert.equal(offering({ status: "closed" }).enrollment?.status, "closed");
    assert.equal(offering({ status: "waitlist", waitlistUrl: "https://forms.example.com/w" }).enrollment?.waitlistUrl, "https://forms.example.com/w");
  });

  it("rejects missing or unsafe links and unknown status", () => {
    assert.throws(() => offering({ status: "open" }), /paymentUrl is required/);
    assert.throws(() => offering({ status: "open", paymentUrl: "http://buy.stripe.com/x" }), /https URL/);
    assert.throws(() => offering({ status: "open", paymentUrl: "javascript:alert(1)" }), /https URL/);
    assert.throws(() => offering({ status: "waitlist", waitlistUrl: "mailto:me@example.com" }), /https URL/);
    assert.throws(() => offering({ status: "soon" }), /status must be/);
  });
});

describe("EnrollmentSection", () => {
  const html = (enrollment?: Parameters<typeof EnrollmentSection>[0]["enrollment"]) =>
    renderToStaticMarkup(createElement(EnrollmentSection, { offeringSlug: "spring-2027", enrollment }));

  it("open: links to checkout with the price and explains what happens next", () => {
    const h = html({ status: "open", price: "$299", paymentUrl: "https://buy.stripe.com/test_123", note: "Recordings for 3 months" });
    assert.match(h, /<a href="https:\/\/buy\.stripe\.com\/test_123"[^>]*>Pay &amp; enroll · \$299<\/a>/);
    assert.match(h, /same email you used at checkout/);
    assert.match(h, /Recordings for 3 months/);
    assert.match(h, /sign-in\?redirect_url=%2Fofferings%2Fspring-2027/);
  });

  it("closed, waitlist and not configured", () => {
    assert.match(html({ status: "closed", price: "$299" }), /Enrollment closed/);
    assert.match(html({ status: "closed", price: "$299" }), /Price <\/span>\$299/);
    assert.match(html({ status: "waitlist", waitlistUrl: "https://forms.example.com/w" }), /href="https:\/\/forms\.example\.com\/w"[^>]*>Join the waitlist/);
    // Without its own link: "soon", or a link to the page's notify-me form when there is one.
    assert.match(html({ status: "waitlist" }), /Enrollment opens soon/);
    // Signed in: no "Already enrolled? Sign in".
    assert.match(html({ status: "waitlist" }), /Already enrolled\? Sign in/);
    assert.doesNotMatch(renderToStaticMarkup(createElement(EnrollmentSection, { offeringSlug: "spring-2027", enrollment: { status: "waitlist" }, signedIn: true })), /Sign in/);
    assert.match(html(undefined), /Enrollment opens soon/);
    assert.doesNotMatch(html(undefined), /<a href="https/);
  });

  it("access paused by a payment dispute: a note with who to write to, no second Pay button", () => {
    const viewer = { signedIn: true, enrolled: false, paymentsReady: true, pausedContact: "help@example.com" };
    const h = renderToStaticMarkup(createElement(EnrollmentSection, { offeringSlug: "spring-2027", enrollment: { status: "open", amount: 480, price: "$480" }, viewer }));
    assert.match(h, /Access to this course is paused/);
    assert.match(h, /help@example\.com/);
    assert.doesNotMatch(h, /<form|Pay &amp; enroll/);
  });
});
