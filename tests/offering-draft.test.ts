import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hasOfferingLanding, isPublicOfferingLanding, offeringReleased, validateOfferingContent } from "../lib/offerings";

const base = { title: "T", format: "course", visibility: "public", modules: [{ slug: "m", title: "M", lessons: [{ slug: "l", title: "L" }] }] };

describe("offering-level draft and opensAt (#73)", () => {
  it("validates draft and opensAt on the offering", () => {
    assert.equal(validateOfferingContent({ ...base, draft: true }).draft, true);
    assert.equal(validateOfferingContent({ ...base, opensAt: "2027-03-01T09:00:00-08:00" }).opensAt, "2027-03-01T09:00:00-08:00");
    assert.equal(validateOfferingContent({ ...base, opensAt: new Date("2027-03-01T00:00:00Z") }).opensAt, "2027-03-01");
    assert.throws(() => validateOfferingContent({ ...base, draft: "yes" }), /draft must be true or false/);
    assert.throws(() => validateOfferingContent({ ...base, opensAt: "next week" }), /opensAt/);
    assert.equal(validateOfferingContent(base).draft, undefined);
  });

  it("a draft or scheduled offering has no public landing until it opens", () => {
    const now = Date.parse("2027-02-01T00:00:00Z");
    const draft = validateOfferingContent({ ...base, draft: true });
    const later = validateOfferingContent({ ...base, opensAt: "2027-03-01" });
    const open = validateOfferingContent(base);
    assert.equal(offeringReleased(draft, now), false);
    assert.equal(isPublicOfferingLanding(draft, now), false);
    assert.equal(hasOfferingLanding(draft), true); // the team still sees it, marked
    assert.equal(isPublicOfferingLanding(later, now), false);
    assert.equal(isPublicOfferingLanding(later, Date.parse("2027-03-01T00:00:01Z")), true);
    assert.equal(isPublicOfferingLanding(open, now), true);
    // Draft wins over a past opensAt.
    assert.equal(offeringReleased(validateOfferingContent({ ...base, draft: true, opensAt: "2020-01-01" }), now), false);
    // A private offering has no landing either way.
    assert.equal(hasOfferingLanding(validateOfferingContent({ ...base, visibility: "private" })), false);
  });
});
