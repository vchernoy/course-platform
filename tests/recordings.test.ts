import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createLessonVideoPlayer } from "../components/mdx/VideoPlayer";
import { validateVideosContent } from "../lib/offering-videos";
import { validateOfferingContent, type OfferingMeta } from "../lib/offerings";
import { isLimitedVideo, recordingsOpen, recordingsUntil, viewerRecordings } from "../lib/recordings";
import { mergeStudentsConfigs, studentRecordingGrants, studentsFromEnrollmentRecords, validateStudentsContent } from "../lib/students";

const base = { title: "T", format: "course", endDate: "2027-04-26", modules: [{ slug: "m", title: "M", lessons: [{ slug: "l", title: "L" }] }] };
const course = (access: Record<string, unknown>) => validateOfferingContent({ ...base, access }) as OfferingMeta;

describe("time-limited recordings (#37)", () => {
  it("offering.yaml: access.recordings and access.from, with clear errors", () => {
    assert.deepEqual(course({ recordings: "4 months" }).access, { recordings: { count: 4, unit: "month" } });
    assert.equal(course({ recordings: "90 days", from: "joined" }).access?.from, "joined");
    assert.throws(() => course({ recordings: "soon" }), /access.recordings/);
    assert.throws(() => course({ recordings: "4 months", from: "unknown" }), /access.from/);
    assert.throws(() => course({ from: "end" }), /needs access.recordings/);
    assert.throws(() => validateOfferingContent({ ...base, endDate: undefined, access: { recordings: "4 months" } }), /needs endDate/);
    assert.doesNotThrow(() => validateOfferingContent({ ...base, endDate: undefined, access: { recordings: "4 months", from: "joined" } }));
  });

  it("requires a valid start date for the start rule except on an unscheduled waitlist", () => {
    const access = { recordings: "4 months", from: "start" };
    const pending = validateOfferingContent({ ...base, access, enrollment: { status: "waitlist" } });
    assert.deepEqual(viewerRecordings("student@example.com", pending, { students: [] }, "spring", {
      canEdit: false, today: "2027-01-01",
    }), { until: null, open: false });
    assert.throws(() => validateOfferingContent({ ...base, access, enrollment: { status: "open", amount: 480 } }), /needs startDate/);
    assert.throws(() => validateOfferingContent({
      ...base, startDate: "2027-02-30", access, enrollment: { status: "waitlist" },
    }), /needs startDate/);
  });

  it("counts four calendar months from the start for early, late and just-paid students", () => {
    const c = validateOfferingContent({
      ...base, startDate: "2027-01-31", endDate: undefined, access: { recordings: "4 months", from: "start" },
    });
    for (const joined of ["2026-12-20", "2027-03-20"]) {
      assert.equal(recordingsUntil(c, [{ joined }], null), "2027-05-31");
    }
    const students = { students: [] };
    assert.deepEqual(viewerRecordings("new@example.com", c, students, "spring", {
      canEdit: false, today: "2027-05-31", justPaid: true,
    }), { until: "2027-05-31", open: true });
    assert.deepEqual(viewerRecordings("new@example.com", c, students, "spring", {
      canEdit: false, today: "2027-06-01", justPaid: true,
    }), { until: "2027-05-31", open: false });
  });

  it("the issue's example: early and late joiners, a manual date", () => {
    const c = course({ recordings: "4 months" });
    assert.equal(recordingsUntil(c, [{ joined: "2027-02-20" }], null), "2027-08-26");
    assert.equal(recordingsUntil(c, [{ joined: "2027-05-20" }], null), "2027-09-20");
    assert.equal(recordingsUntil(c, [{ recordingsUntil: "2027-10-31" }], null), "2027-10-31");
    // A manual date also cuts.
    assert.equal(recordingsUntil(c, [{ joined: "2027-05-20", recordingsUntil: "2027-06-01" }], null), "2027-06-01");
    // No joined date: from the course's end, so existing students need no changes.
    assert.equal(recordingsUntil(c, [{}], null), "2027-08-26");
    assert.equal(recordingsUntil(c, [], null), "2027-08-26");
  });

  it("each `from` rule", () => {
    const late = [{ joined: "2027-05-20" }];
    const early = [{ joined: "2027-02-20" }];
    assert.equal(recordingsUntil(course({ recordings: "4 months", from: "end" }), late, null), "2027-08-26");
    assert.equal(recordingsUntil(course({ recordings: "4 months", from: "joined" }), early, null), "2027-06-20");
    assert.equal(recordingsUntil(course({ recordings: "4 months", from: "joined" }), [{}], null), "2027-08-26");
    assert.equal(recordingsUntil(course({ recordings: "6 weeks", from: "later-of-end-or-joined" }), late, null), "2027-07-01");
  });

  it("until (the whole course) caps recordings; no access.recordings means not limited separately", () => {
    const c = course({ recordings: "4 months" });
    assert.equal(recordingsUntil(c, [{ joined: "2027-05-20" }], "2027-07-01"), "2027-07-01");
    assert.equal(recordingsUntil(c, [{ joined: "2027-05-20" }], "2028-01-01"), "2027-09-20");
    assert.equal(recordingsUntil(course({ course: "1 year" }), [{ joined: "2027-05-20" }], "2028-05-20"), null);
  });

  it("dates are inclusive UTC days", () => {
    assert.equal(recordingsOpen("2027-09-20", "2027-09-20"), true);
    assert.equal(recordingsOpen("2027-09-20", "2027-09-21"), false);
    assert.equal(recordingsOpen(null, "2099-01-01"), true);
  });

  it("students.yaml: joined and recordingsUntil per enrollment; merging keeps every grant, so the most generous wins", () => {
    const manual = validateStudentsContent({
      students: [{ email: "Pat@x.com", offerings: [{ offering: "spring", joined: "2027-02-20" }, "other"] }],
    });
    assert.deepEqual(manual.students[0]!.recordings, { spring: [{ joined: "2027-02-20" }] });
    assert.throws(() => validateStudentsContent({ students: [{ email: "a@x.com", offerings: [{ offering: "spring", joined: "soon" }] }] }), /joined/);
    const paid = studentsFromEnrollmentRecords([{ email: "pat@x.com", offering: "spring", paidAt: "2027-05-20T10:00:00Z", stripeSession: "cs_test_x", source: "stripe" }]);
    const merged = mergeStudentsConfigs([manual, paid]);
    assert.deepEqual(studentRecordingGrants(merged, "pat@x.com", "spring"), [{ joined: "2027-02-20" }, { joined: "2027-05-20" }]);
    assert.equal(recordingsUntil(course({ recordings: "4 months" }), studentRecordingGrants(merged, "pat@x.com", "spring"), null), "2027-09-20");
    // Slugs that are also Object property names are just slugs.
    const odd = mergeStudentsConfigs([
      validateStudentsContent({ students: [{ email: "a@x.com", offerings: ["constructor"] }, { email: "b@x.com", offerings: [{ offering: "constructor", joined: "2027-05-20" }] }] }),
    ]);
    assert.deepEqual(studentRecordingGrants(odd, "a@x.com", "constructor"), [{}]);
    assert.deepEqual(studentRecordingGrants(odd, "b@x.com", "constructor"), [{ joined: "2027-05-20" }]);
    // Plain rows stay plain (nothing extra in the merged config).
    assert.equal(mergeStudentsConfigs([validateStudentsContent({ students: [{ email: "a@x.com", offerings: ["spring"] }] })]).students[0]!.recordings, undefined);
  });

  it("videos.yaml: Bunny limited by default, others open; limited overrides; the youtube provider", () => {
    const v = validateVideosContent({
      videos: {
        rec: { provider: "bunny", libraryId: 123, videoId: "c5bf84e8-1111-2222-3333-444455556666" },
        bonus: { provider: "bunny", libraryId: "123", videoId: "c5bf84e8-1111-2222-3333-444455556667", limited: false },
        intro: { provider: "youtube", videoId: "dQw4w9WgXcQ" },
        paid: { provider: "vimeo", videoId: "1", limited: true },
      },
    });
    assert.deepEqual([v.rec!, v.bonus!, v.intro!, v.paid!].map(isLimitedVideo), [true, false, false, true]);
    assert.throws(() => validateVideosContent({ videos: { x: { provider: "youtube", videoId: "https://youtu.be/x" } } }), /YouTube/);
    assert.throws(() => validateVideosContent({ videos: { x: { provider: "youtube", videoId: "dQw4w9WgXcQ", limited: "yes" } } }), /limited/);
  });

  it("after the date: limited videos show 'available until' and no player; open videos still play", () => {
    const videos = validateVideosContent({
      videos: {
        rec: { provider: "bunny", libraryId: 123, videoId: "c5bf84e8-1111-2222-3333-444455556666" },
        intro: { provider: "youtube", videoId: "dQw4w9WgXcQ" },
      },
    });
    const Player = createLessonVideoPlayer(videos, undefined, { until: "2027-09-20", open: false });
    const rec = renderToStaticMarkup(createElement(() => Player({ assetId: "rec" })));
    assert.match(rec, /This recording was available until Sep 20, 2027\./);
    assert.doesNotMatch(rec, /<iframe|mediadelivery/);
    const intro = renderToStaticMarkup(createElement(() => Player({ assetId: "intro" })));
    assert.match(intro, /<iframe[^>]+youtube-nocookie\.com\/embed\/dQw4w9WgXcQ/);
    const open = createLessonVideoPlayer(videos, undefined, { until: "2027-09-20", open: true });
    assert.match(renderToStaticMarkup(createElement(() => open({ assetId: "rec" }))), /<iframe/);
  });

  it("owners and editors are never limited; students are", () => {
    const c = course({ recordings: "4 months" });
    const students = validateStudentsContent({ students: [{ email: "pat@x.com", offerings: [{ offering: "spring", joined: "2027-05-20" }] }] });
    assert.equal(viewerRecordings("pat@x.com", c, students, "spring", { canEdit: true, today: "2030-01-01" }), undefined);
    assert.deepEqual(viewerRecordings("pat@x.com", c, students, "spring", { canEdit: false, today: "2027-09-21" }), { until: "2027-09-20", open: false });
    assert.equal(viewerRecordings("pat@x.com", course({}), students, "spring", { canEdit: false, today: "2030-01-01" }), undefined);
    // Bought an old course moments ago, before the record is deployed: counted from today.
    assert.deepEqual(viewerRecordings("new@x.com", c, students, "spring", { canEdit: false, today: "2028-01-10", justPaid: true }), { until: "2028-05-10", open: true });
    assert.deepEqual(viewerRecordings("new@x.com", c, students, "spring", { canEdit: false, today: "2028-01-10" }), { until: "2027-08-26", open: false });
    // Buying again after the old access ran out: the old `until` doesn't cap the new purchase.
    const expired = validateStudentsContent({ students: [{ email: "back@x.com", offerings: [{ offering: "spring", joined: "2027-02-01", until: "2027-06-01" }] }] });
    assert.deepEqual(viewerRecordings("back@x.com", c, expired, "spring", { canEdit: false, today: "2028-01-10", justPaid: true }), { until: "2028-05-10", open: true });
  });
});
