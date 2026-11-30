import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import yaml from "yaml";
import { Announcements } from "../components/course/Announcements";
import { announcementState, announcementsForViewer, validateAnnouncementsContent } from "../lib/announcements";

const file = validateAnnouncementsContent(
  yaml.parse(`announcements:
  - id: moved
    date: 2027-01-12
    title: Lesson 3 moves to Sunday
    body: "Same time, **9:00 PT**."
    until: 2027-01-18
  - id: homework
    date: "2027-01-20T09:00:00-08:00"
    title: Homework for Saturday
  - id: secret
    date: 2027-01-01
    title: Not yet
    draft: true
`)
);

describe("announcements", () => {
  it("parses dates; until a date alone lasts through that day", () => {
    assert.deepEqual(file.map((a) => a.id), ["moved", "homework", "secret"]);
    assert.equal(file[0]!.untilMs, Date.parse("2027-01-19T00:00:00Z"));
    assert.equal(announcementState(file[0]!, Date.parse("2027-01-18T23:59:00Z")), "shown");
    assert.equal(announcementState(file[0]!, Date.parse("2027-01-19T00:00:00Z")), "expired");
    assert.equal(announcementState(file[1]!, Date.parse("2027-01-20T16:59:00Z")), "scheduled");
    assert.equal(announcementState(file[2]!, Date.parse("2030-01-01T00:00:00Z")), "draft");
    // An expired draft is gone for editors too.
    const [old] = validateAnnouncementsContent({ announcements: [{ id: "x", date: "2027-01-01", until: "2027-01-02", title: "T", draft: true }] });
    assert.equal(announcementState(old!, Date.parse("2027-01-05T00:00:00Z")), "expired");
    assert.deepEqual(announcementsForViewer([old!], { showUnreleased: true, nowMs: Date.parse("2027-01-05T00:00:00Z") }), []);
  });

  it("students see shown ones, newest first; editors also drafts and scheduled; expired are gone", () => {
    const now = Date.parse("2027-01-15T00:00:00Z");
    assert.deepEqual(announcementsForViewer(file, { showUnreleased: false, nowMs: now }).map((a) => a.id), ["moved"]);
    assert.deepEqual(announcementsForViewer(file, { showUnreleased: true, nowMs: now }).map((a) => [a.id, a.state]), [["homework", "scheduled"], ["moved", "shown"], ["secret", "draft"]]);
    const later = Date.parse("2027-02-01T00:00:00Z");
    assert.deepEqual(announcementsForViewer(file, { showUnreleased: false, nowMs: later }).map((a) => a.id), ["homework"]);
  });

  it("rejects mistakes with a message naming the field; empty files are fine", () => {
    const bad = (s: string) => () => validateAnnouncementsContent(yaml.parse(s));
    assert.throws(bad("announcements:\n  - id: Bad Id\n    date: 2027-01-01\n    title: T\n"), /\[0\]\.id/);
    assert.throws(bad("announcements:\n  - id: a\n    title: T\n"), /\[0\]\.date/);
    assert.throws(bad("announcements:\n  - id: a\n    date: 2027-01-05\n    title: T\n    until: 2027-01-01\n"), /until must be after date/);
    assert.throws(bad("announcements:\n  - id: a\n    date: 2027-01-05\n    title: T\n  - id: a\n    date: 2027-01-05\n    title: T\n"), /used twice/);
    assert.deepEqual(validateAnnouncementsContent(yaml.parse("announcements:\n")), []);
    assert.deepEqual(validateAnnouncementsContent(null), []);
  });

  it("renders, with Draft / Scheduled marks only on unreleased ones", () => {
    const html = renderToStaticMarkup(
      createElement(Announcements, {
        items: [
          { id: "a", title: "Lesson 3 moves", date: "2027-01-12", state: "shown" },
          { id: "b", title: "Soon", date: "2027-01-20", state: "scheduled" },
        ],
      })
    );
    assert.match(html, /Lesson 3 moves/);
    assert.equal((html.match(/data-release=/g) ?? []).length, 1);
    assert.equal(renderToStaticMarkup(createElement(Announcements, { items: [] })), "");
  });
});
