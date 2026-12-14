/**
 * Authorization matrix (#7): action × resource × role, table-driven, on the pure *FromConfig policy
 * functions every admin page and server action goes through. No private repositories or credentials.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  canAdminAccessOfferingFromConfig,
  canAdminAccessSiteFromConfig,
  canAdminMutateOfferingFromConfig,
  canAdminMutateSiteFromConfig,
  canAdminPublishOfferingFromConfig,
  canAdminPublishSiteFromConfig,
  canAdminSeeEnrollmentsFromConfig,
  validateAdminsContent,
} from "../lib/admins";

const config = validateAdminsContent({
  admins: [
    { email: "owner-a@x.com", assignments: [{ role: "owner", scope: { type: "offering", slug: "course-a" } }] },
    { email: "editor-a@x.com", assignments: [{ role: "editor", scope: { type: "offering", slug: "course-a" } }] },
    { email: "viewer-a@x.com", assignments: [{ role: "viewer", scope: { type: "offering", slug: "course-a" } }] },
    // Mixed: owner of a site, viewer of course A. The site role must not spill into the course.
    { email: "mixed@x.com", assignments: [{ role: "owner", scope: { type: "site", slug: "site-s" } }, { role: "viewer", scope: { type: "offering", slug: "course-a" } }] },
    // Owner of B, editor of A: owner rights for B don't make them an owner of A.
    { email: "owner-b@x.com", assignments: [{ role: "owner", scope: { type: "offering", slug: "course-b" } }, { role: "editor", scope: { type: "offering", slug: "course-a" } }] },
    { email: "site-editor@x.com", assignments: [{ role: "editor", scope: { type: "site", slug: "site-s" } }] },
    { email: "platform@x.com", assignments: [{ role: "owner", scope: { type: "platform" } }] },
  ],
});

type Check = (c: typeof config, email: string | undefined, slug: string) => boolean;
const OFFERING_ACTIONS: Record<string, Check> = {
  "content.read": canAdminAccessOfferingFromConfig,
  "content.edit": canAdminMutateOfferingFromConfig,
  "content.publish": canAdminPublishOfferingFromConfig,
  "enrollment.read": canAdminSeeEnrollmentsFromConfig,
};
const SITE_ACTIONS: Record<string, Check> = {
  "content.read": canAdminAccessSiteFromConfig,
  "content.edit": canAdminMutateSiteFromConfig,
  "content.publish": canAdminPublishSiteFromConfig,
};

// [who, offering, read, edit, publish, enrollments]
const OFFERING_MATRIX: [string | undefined, string, boolean, boolean, boolean, boolean][] = [
  ["owner-a@x.com", "course-a", true, true, true, true],
  ["owner-a@x.com", "course-b", false, false, false, false],
  ["editor-a@x.com", "course-a", true, true, false, false],
  ["editor-a@x.com", "course-b", false, false, false, false],
  ["viewer-a@x.com", "course-a", true, false, false, false],
  ["mixed@x.com", "course-a", true, false, false, false],
  ["owner-b@x.com", "course-a", true, true, false, false],
  ["owner-b@x.com", "course-b", true, true, true, true],
  ["site-editor@x.com", "course-a", false, false, false, false],
  ["platform@x.com", "course-a", true, true, true, true],
  ["OWNER-A@X.COM", "course-a", true, true, true, true],
  ["stranger@x.com", "course-a", false, false, false, false],
  [undefined, "course-a", false, false, false, false],
  // Forged slugs never match anything.
  ["platform@x.com", "../course-a", false, false, false, false],
];

// [who, site, read, edit, publish]
const SITE_MATRIX: [string | undefined, string, boolean, boolean, boolean][] = [
  ["mixed@x.com", "site-s", true, true, true],
  ["site-editor@x.com", "site-s", true, true, false],
  ["site-editor@x.com", "site-t", false, false, false],
  ["owner-a@x.com", "site-s", false, false, false],
  ["platform@x.com", "site-s", true, true, true],
  [undefined, "site-s", false, false, false],
];

describe("authorization matrix (#7)", () => {
  for (const [who, slug, ...expected] of OFFERING_MATRIX) {
    it(`offering ${slug} · ${who ?? "signed out"}`, () => {
      assert.deepEqual(Object.values(OFFERING_ACTIONS).map((f) => f(config, who, slug)), expected, Object.keys(OFFERING_ACTIONS).join(", "));
    });
  }
  for (const [who, slug, ...expected] of SITE_MATRIX) {
    it(`site ${slug} · ${who ?? "signed out"}`, () => {
      assert.deepEqual(Object.values(SITE_ACTIONS).map((f) => f(config, who, slug)), expected, Object.keys(SITE_ACTIONS).join(", "));
    });
  }
});

/**
 * Every server action checks who is calling, on the server, before doing anything: an exported
 * action in a "use server" file must call one of the policy checks. A new action without one fails
 * here, so review catches it.
 */
describe("every server action checks authorization", () => {
  const CHECKS = /\b(canAdmin\w+|canViewOffering|isAnyOfferingOwner|canEditOffering\w*|canOwnerActOnContact)\(/;
  const files = fs
    .readdirSync(path.join(process.cwd(), "lib"))
    .filter((f) => f.endsWith(".ts"))
    .map((f) => path.join(process.cwd(), "lib", f))
    .filter((f) => /^\s*["']use server["']/.test(fs.readFileSync(f, "utf8")));
  it("finds the action files", () => assert.ok(files.length >= 5, files.join(", ")));
  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    const actions = [...src.matchAll(/export async function (\w+)\s*\(/g)].map((m) => ({ name: m[1]!, at: m.index! }));
    actions.forEach((a, i) => {
      it(`${path.basename(file)} · ${a.name}`, () => {
        const body = src.slice(a.at, actions[i + 1]?.at ?? src.length);
        assert.match(body, CHECKS, `${a.name} must call a policy check (canAdmin…, canViewOffering, isAnyOfferingOwner, canOwnerActOnContact)`);
      });
    });
  }
});
