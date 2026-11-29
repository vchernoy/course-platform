import { test } from "node:test";
import assert from "node:assert/strict";
import yaml from "yaml";
import { modulesForLanding, offeringForViewer, parseOpensAt, releaseState } from "../lib/offering-release";
import { validateOfferingContent } from "../lib/offerings";

const NOW = Date.parse("2027-01-05T12:00:00Z");

function offering(src: string) {
  return validateOfferingContent(yaml.parse(src));
}

const SAMPLE = `
title: T
format: course
modules:
  - slug: m1
    title: Lesson 1
    lessons:
      - { slug: a, title: A }
      - { slug: b, title: B, draft: true }
  - slug: m2
    title: Lesson 2
    opensAt: 2027-01-10
    lessons:
      - { slug: c, title: C }
  - slug: m3
    title: Lesson 3
    draft: true
    lessons:
      - { slug: d, title: D }
  - slug: m4
    title: Lesson 4
    lessons:
      - { slug: e, title: E, opensAt: "2027-01-01T09:00:00-08:00" }
`;

test("parseOpensAt accepts dates and date-times with an offset only", () => {
  assert.equal(parseOpensAt("2027-01-10"), Date.parse("2027-01-10T00:00:00Z"));
  assert.equal(parseOpensAt("2027-01-10T09:00:00-08:00"), Date.parse("2027-01-10T17:00:00Z"));
  assert.equal(parseOpensAt("2027-01-10T09:00Z"), Date.parse("2027-01-10T09:00:00Z"));
  for (const bad of ["2027-02-30", "2027-01-10T09:00", "next week", "", "2027-1-10"]) {
    assert.equal(parseOpensAt(bad), null, bad);
  }
});

test("offering.yaml accepts draft and opensAt on modules and lessons, including unquoted YAML dates", () => {
  const o = offering(SAMPLE);
  assert.equal(o.modules[0]!.lessons[1]!.draft, true);
  assert.equal(o.modules[1]!.opensAt, "2027-01-10");
  assert.equal(o.modules[2]!.draft, true);
  assert.equal(o.modules[3]!.lessons[0]!.opensAt, "2027-01-01T09:00:00-08:00");
  assert.equal(o.modules[0]!.lessons[0]!.draft, undefined);
  assert.throws(() => offering(SAMPLE.replace("draft: true }", 'draft: "yes" }')), /draft must be true or false/);
  assert.throws(() => offering(SAMPLE.replace("opensAt: 2027-01-10", "opensAt: tomorrow")), /opensAt must be a date/);
});

test("releaseState: drafts win, the later opensAt of module and page applies", () => {
  assert.deepEqual(releaseState({}, {}, NOW), { state: "open" });
  assert.deepEqual(releaseState({ draft: true }, { opensAt: "2026-01-01" }, NOW), { state: "draft" });
  assert.deepEqual(releaseState({ opensAt: "2027-01-01" }, { opensAt: "2027-02-01" }, NOW), { state: "scheduled", opensAt: "2027-02-01" });
  assert.deepEqual(releaseState({ opensAt: "2027-02-01" }, { opensAt: "2027-01-01" }, NOW), { state: "scheduled", opensAt: "2027-02-01" });
  assert.deepEqual(releaseState({}, { opensAt: "2027-01-05" }, NOW), { state: "open" });
});

test("students see only released pages; modules without any disappear", () => {
  const v = offeringForViewer(offering(SAMPLE), { showUnreleased: false, nowMs: NOW });
  assert.deepEqual(v.modules.map((m) => [m.slug, m.lessons.map((l) => l.slug)]), [["m1", ["a"]], ["m4", ["e"]]]);
  assert.ok(v.modules.every((m) => m.lessons.every((l) => l.release === undefined)));
});

test("owners and editors see every page, with unreleased ones marked", () => {
  const v = offeringForViewer(offering(SAMPLE), { showUnreleased: true, nowMs: NOW });
  const marks = v.modules.flatMap((m) => m.lessons.map((l) => [l.slug, l.release?.state ?? "open"]));
  assert.deepEqual(marks, [["a", "open"], ["b", "draft"], ["c", "scheduled"], ["d", "draft"], ["e", "open"]]);
});

test("a scheduled page opens on its own once the time passes", () => {
  const later = Date.parse("2027-01-10T00:00:00Z");
  const v = offeringForViewer(offering(SAMPLE), { showUnreleased: false, nowMs: later });
  assert.deepEqual(v.modules.map((m) => m.slug), ["m1", "m2", "m4"]);
});

test("the public syllabus hides drafts but lists scheduled lessons", () => {
  const mods = modulesForLanding(offering(SAMPLE));
  assert.deepEqual(mods.map((m) => [m.slug, m.lessons.map((l) => l.slug)]), [["m1", ["a"]], ["m2", ["c"]], ["m4", ["e"]]]);
});
