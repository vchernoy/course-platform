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
import { auditServerActions, loadPolicyChecks, sourceFiles } from "./server-action-audit";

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
  // The outline: add, rename, hide and reorder lessons and pages (lib/admin-outline-actions.ts): who may publish, nobody else.
  "content.structure": canAdminPublishOfferingFromConfig,
};
const SITE_ACTIONS: Record<string, Check> = {
  "content.read": canAdminAccessSiteFromConfig,
  "content.edit": canAdminMutateSiteFromConfig,
  "content.publish": canAdminPublishSiteFromConfig,
  // Create, open, hide and delete pages (lib/admin-site-page-actions.ts): who may publish, nobody else.
  "content.structure": canAdminPublishSiteFromConfig,
};

// [who, offering, read, edit, publish, enrollments, structure]
const OFFERING_MATRIX: [string | undefined, string, boolean, boolean, boolean, boolean, boolean][] = [
  ["owner-a@x.com", "course-a", true, true, true, true, true],
  ["owner-a@x.com", "course-b", false, false, false, false, false],
  ["editor-a@x.com", "course-a", true, true, false, false, false],
  ["editor-a@x.com", "course-b", false, false, false, false, false],
  ["viewer-a@x.com", "course-a", true, false, false, false, false],
  ["mixed@x.com", "course-a", true, false, false, false, false],
  ["owner-b@x.com", "course-a", true, true, false, false, false],
  ["owner-b@x.com", "course-b", true, true, true, true, true],
  ["site-editor@x.com", "course-a", false, false, false, false, false],
  ["platform@x.com", "course-a", true, true, true, true, true],
  ["OWNER-A@X.COM", "course-a", true, true, true, true, true],
  ["stranger@x.com", "course-a", false, false, false, false, false],
  [undefined, "course-a", false, false, false, false, false],
  // Forged slugs never match anything.
  ["platform@x.com", "../course-a", false, false, false, false, false],
];

// [who, site, read, edit, publish, structure]
const SITE_MATRIX: [string | undefined, string, boolean, boolean, boolean, boolean][] = [
  ["mixed@x.com", "site-s", true, true, true, true],
  ["mixed@x.com", "site-t", false, false, false, false],
  ["site-editor@x.com", "site-s", true, true, false, false],
  ["site-editor@x.com", "site-t", false, false, false, false],
  ["owner-a@x.com", "site-s", false, false, false, false],
  ["platform@x.com", "site-s", true, true, true, true],
  ["platform@x.com", "../site-s", false, false, false, false],
  [undefined, "site-s", false, false, false, false],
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

describe("pages with students' personal data check for an owner first", () => {
  const base = "app/admin/offerings/[offeringSlug]";
  for (const [page, load] of [
    ["enrollments/page.tsx", "loadAllEnrollmentRecords(customer)"],
    ["students/page.tsx", "loadRoster(customer"],
    ["students/[person]/page.tsx", "loadCourseRecord(customer"],
  ] as const) {
    it(page, () => {
      const src = fs.readFileSync(path.join(process.cwd(), base, page), "utf8");
      const guard = src.search(/if \(!canAdminSeeEnrollments\(\w+, offeringSlug\)\) forbidden\(\);/);
      assert.ok(guard > 0 && guard < src.indexOf(load), "canAdminSeeEnrollments must refuse before anything is loaded");
    });
  }
});

/**
 * Every server action checks who is calling, on the server: it must call one of the policy checks
 * and act on the result (tests/server-action-audit.ts says exactly what counts). A new action
 * without one, or one that drops the answer, fails here, so review catches it.
 */
describe("every server action checks authorization", () => {
  const root = process.cwd();
  const checks = loadPolicyChecks(root);
  const audited = sourceFiles(root, ["lib", "app", "components"]).map((file) => ({ file, actions: auditServerActions(file, fs.readFileSync(path.join(root, file), "utf8"), checks) }));
  const files = audited.filter((f) => f.actions.length);
  it("finds the action files and the policy checks", () => {
    assert.ok(files.length >= 15, files.map((f) => f.file).join(", "));
    for (const c of ["@/lib/admin-auth#canAdminSeeEnrollments", "@/lib/authz#canViewOffering", "@/lib/contact-access#canAdminActOnContact", "@/lib/my-messages#canOwnerActOnContact"]) assert.ok(checks.has(c), c);
    assert.deepEqual([checks.get("@/lib/authz#canViewOffering"), checks.get("@/lib/admin-auth#canAdminSeeEnrollments")], [{ async: true }, { async: false }]);
  });
  for (const { file, actions } of files) {
    for (const a of actions) it(`${file} · ${a.name}`, () => assert.deepEqual(a.problems, [], `${file}:${a.line} ${a.name}`));
  }
});

describe("the server action audit itself", () => {
  const checks = new Map([
    ["@/lib/admin-auth#canAdminX", { async: false }],
    ["@/lib/authz#canViewOffering", { async: true }],
  ]);
  const IMPORTS = 'import { canAdminX } from "@/lib/admin-auth";\nimport { canViewOffering } from "@/lib/authz";\n';
  const audit = (body: string, file = "lib/sub/x-actions.ts") => auditServerActions(file, body, checks);
  /** One exported action with this body: its problems. */
  const problems = (body: string) => {
    const [a, ...rest] = audit(`"use server";\n${IMPORTS}export async function act(email: string, slug: string) {\n${body}\n}`);
    assert.equal(rest.length, 0);
    return a!.problems.join("; ");
  };

  const accepted: [string, string][] = [
    ["a condition", "if (!email || !canAdminX(email, slug)) return; save();"],
    ["an awaited condition", "if (!(await canViewOffering(email, slug))) return; save();"],
    ["a variable used in a condition", "const ok = canAdminX(email, slug); const go = ok && slug; if (!go) return; save();"],
    ["a variable set later", "let ok = false; ok = await canViewOffering(email, slug); if (!ok) return; save();"],
    ["a ternary", "return canAdminX(email, slug) ? save() : null;"],
    ["a guard", "canAdminX(email, slug) && save();"],
    ["returned", "return canViewOffering(email, slug);"],
    ["every one of a list", "if (![slug].every((s) => canAdminX(email, s))) return; save();"],
    ["an async callback that isn't a condition", "if (!canAdminX(email, slug)) return; await Promise.all([slug].map(async (s) => { if (await canViewOffering(email, s)) save(); }));"],
  ];
  for (const [name, body] of accepted) it(`accepts ${name}`, () => assert.equal(problems(body), ""));

  const refused: [string, string, RegExp][] = [
    ["no check", "save();", /no policy check/],
    ["a check only in a comment or a string", "/* canAdminX(email, slug) */ save('canAdminX(email)');", /no policy check/],
    ["a dropped result", "canAdminX(email, slug); save();", /line 5: the result of canAdminX is ignored/],
    ["a dropped awaited result", "await canViewOffering(email, slug); save();", /canViewOffering is ignored/],
    ["a dropped result next to a used one", "if (!canAdminX(email, slug)) return; await canViewOffering(email, slug); save();", /canViewOffering is ignored/],
    ["a variable nobody reads", "const ok = canAdminX(email, slug); save({ ok: true });", /canAdminX is ignored/],
    ["a missing await", "if (!canViewOffering(email, slug)) return; save();", /canViewOffering is async and isn't awaited/],
    ["an async callback in every()", "if (![slug].every(async (s) => await canViewOffering(email, s))) return; save();", /line 5: canViewOffering is called in an async callback of every\(\)/],
    ["an async callback next to a check that works", "if (!canAdminX(email, slug)) return; save([slug].filter(async (s) => { const ok = await canViewOffering(email, s); return ok; }));", /canViewOffering is called in an async callback of filter\(\)/],
    ["a synchronous check in an async callback", "if (!canAdminX(email, slug)) return; save([slug].find(async function (s) { if (!canAdminX(email, s)) return false; return true; }));", /canAdminX is called in an async callback of find\(\)/],
    ["a result only passed on", "log(canAdminX(email, slug)); save();", /no policy check/],
    ["a check in a function that may never run", "const guard = () => { if (!canAdminX(email, slug)) throw new Error(); }; save();", /no policy check/],
  ];
  for (const [name, body, re] of refused) it(`refuses ${name}`, () => assert.match(problems(body), re));

  it("a function of the same name that isn't the policy check doesn't count; a renamed import does", () => {
    const body = "export async function act(e: string) { if (!canAdminX(e)) return; save(); }";
    assert.equal(audit(`"use server";\nconst canAdminX = (e: string) => true;\n${body}`)[0]!.problems.length, 1);
    assert.equal(audit(`"use server";\nimport { canAdminX } from "./somewhere";\n${body}`)[0]!.problems.length, 1);
    assert.deepEqual(audit(`"use server";\nimport { canAdminX } from "../admin-auth";\n${body}`)[0]!.problems, []);
    assert.deepEqual(audit(`"use server";\nimport { canAdminX as may } from "@/lib/admin-auth";\n${body.replace("canAdminX", "may")}`)[0]!.problems, []);
  });

  it("finds every way to export an action, and refuses one it can't follow", () => {
    const src = `// a comment first
"use server";
${IMPORTS}
export type T = string;
export interface I { a: string }
export async function a() {}
export const b = async () => {};
export const c = async function () {};
export const d = wrap(async () => {});
async function e() {}
const f = async () => {};
async function helper() {}
export { e, f as g };
export { type T as U };
export { h } from "./other";
export * from "./more";
export default async () => {};
`;
    const found = audit(src);
    assert.deepEqual(found.map((x) => x.name), ["a", "b", "c", "d", "e", "g", "h", "*", "default"]);
    assert.ok(found.every((x) => x.problems.length === 1));
    assert.deepEqual(found.filter((x) => /can't be seen/.test(x.problems[0]!)).map((x) => x.name), ["d", "h", "*"]);
    assert.deepEqual(audit(`"use server";\nexport default async function () {}`).map((x) => x.name), ["default"]);
    assert.deepEqual(audit(`"use server";\nexport default async function act() {}`).map((x) => x.name), ["act"]);
  });

  it("finds inline actions in pages and components", () => {
    const page = `${IMPORTS}
export default function Page() {
  async function remove() { "use server"; await save(); }
  const add = async () => { "use server"; if (!canAdminX("e")) return; await save(); };
  return <form action={async () => { "use server"; canAdminX("e"); }}><button onClick={() => remove()} /></form>;
}`;
    assert.deepEqual(
      audit(page, "app/x/page.tsx").map((x) => [x.name, x.problems.length]),
      [["remove", 1], ["add", 0], ["inline action", 1]]
    );
    assert.deepEqual(audit(`export async function notAnAction() { return "use server"; }`), []);
  });
});
