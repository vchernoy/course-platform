/**
 * The admin's structural edits end to end, on a content folder of their own: who may make them, the
 * content check before pages open, and what is written. Real planning, checks and writes; only the
 * signed-in person and admins.yaml are fakes.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ email: undefined as string | undefined }));
vi.mock("next/navigation", () => ({
  forbidden: () => {
    throw new Error("FORBIDDEN");
  },
}));
vi.mock("@/lib/authz", () => ({ getCurrentUserEmail: async () => state.email }));
vi.mock("@/lib/admins", async (orig) => {
  const real = await orig<typeof import("@/lib/admins")>();
  const scope = (type: string, slug: string) => ({ type, slug });
  const config = real.validateAdminsContent({
    admins: [
      { email: "owner@example.com", assignments: [{ role: "owner", scope: scope("offering", "c") }, { role: "owner", scope: scope("site", "s") }] },
      { email: "editor@example.com", assignments: [{ role: "editor", scope: scope("offering", "c") }, { role: "editor", scope: scope("site", "s") }] },
      { email: "viewer@example.com", assignments: [{ role: "viewer", scope: scope("offering", "c") }] },
      { email: "other-owner@example.com", assignments: [{ role: "owner", scope: scope("offering", "d") }] },
      { email: "site-owner@example.com", assignments: [{ role: "owner", scope: scope("site", "s") }] },
    ],
  });
  return { ...real, loadAdminsForCustomer: () => config };
});

import { saveOutlineAction } from "@/lib/admin-outline-actions";
import { loadOutline } from "@/lib/admin-outline";
import { createSitePageAction, hideSitePageAction } from "@/lib/admin-site-page-actions";
import { notAllowedMessage } from "@/lib/drafts/publish-messages";
import type { OutlineLesson } from "@/lib/outline";

const cwd = process.cwd();
let dir: string;
const put = (file: string, body: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), body);
};
const read = (file: string) => fs.readFileSync(path.join(dir, file), "utf8");
const COURSE = "title: C\nformat: course\nmodules:\n  - slug: m\n    title: M\n    lessons:\n      - { slug: a, title: A }\n      - { slug: b, title: B, draft: true }\n";
const SITE = "title: S\nvisibility: public\nnavigation: []\n";
const YAML = "content/offerings/c/offering.yaml";
const save = (change: (o: OutlineLesson[]) => void, slug = "c") => {
  const { outline, hash } = loadOutline("c");
  change(outline);
  return saveOutlineAction(slug, outline, hash);
};
const rename = (o: OutlineLesson[]) => void (o[0]!.pages[0]!.title = "Renamed");

beforeEach(() => {
  vi.stubEnv("VERCEL", "");
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "structure-")));
  put("config/sources.yaml", "customers:\n  - id: demo\n    sources: [{self: true}]\n");
  put(YAML, COURSE);
  put("content/offerings/d/offering.yaml", COURSE.replace("title: C", "title: D"));
  put("content/offerings/c/m/a.mdx", "Hello.\n");
  put("content/offerings/c/m/b.mdx", "Hello.\n");
  put("content/sites/s/site.yaml", SITE);
  put("content/sites/s/pages/index.mdx", "# S\n");
  process.chdir(dir);
  state.email = "owner@example.com";
});
afterEach(() => {
  process.chdir(cwd);
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("saving a course's outline", () => {
  it("is for the owners of that course; everyone else is refused and nothing is written", async () => {
    // An answer, not a 403 page: that would replace the editor, and with it changes that aren't saved.
    const refused = { ok: false, error: notAllowedMessage("outline") };
    for (const email of ["editor@example.com", "viewer@example.com", "other-owner@example.com", "site-owner@example.com", "stranger@example.com", undefined]) {
      state.email = email;
      expect(await save(rename), String(email)).toEqual(refused);
      // Before anything else is looked at.
      expect(await saveOutlineAction("c", "not an outline", "old"), String(email)).toEqual(refused);
    }
    state.email = "owner@example.com";
    for (const slug of ["d", "../c", "c/../d", "nowhere"]) expect(await save(rename, slug), slug).toEqual(refused);
    expect(read(YAML)).toBe(COURSE);
    expect(await save(rename)).toEqual({ ok: true, message: "The outline was saved." });
    expect(read(YAML)).toBe(COURSE.replace("title: A }", "title: Renamed }"));
  });

  it("adds a hidden page whose starter text passes the content check", async () => {
    expect(await save((o) => void o[0]!.pages.push({ slug: "new", title: "{x} <New>", hidden: false, isNew: true }))).toEqual({ ok: true, message: "The outline was saved." });
    expect(read(YAML)).toContain('- { slug: new, title: "{x} <New>", draft: true }');
    // It can be opened as it is.
    expect((await save((o) => void (o[0]!.pages[2]!.hidden = false))).ok).toBe(true);
  });

  it("doesn't open a page with mistakes, and names them; hidden it may stay", async () => {
    put("content/offerings/c/m/b.mdx", "Fine.\n\n<Oops />\n");
    const r = await save((o) => void (rename(o), (o[0]!.pages[1]!.hidden = false)));
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/Nothing was saved[^]*"B" \(m\/b\.mdx\)[^]*Oops/) });
    expect(read(YAML)).toBe(COURSE);
    expect((await save(rename)).ok).toBe(true);
  });

  it("refuses what isn't an outline, or is one of an older version", async () => {
    const { outline, hash } = loadOutline("c");
    for (const bad of [undefined, "x", [{}], [{ ...outline[0], pages: "a" }]]) expect((await saveOutlineAction("c", bad, hash)).ok).toBe(false);
    expect((await saveOutlineAction("c", outline, undefined as unknown as string)).ok).toBe(false);
    expect(await saveOutlineAction("c", outline, "old")).toMatchObject({ ok: false, changed: true });
    expect(read(YAML)).toBe(COURSE);
  });

  it("on Vercel without a repository to publish to, says so", async () => {
    vi.stubEnv("VERCEL", "1");
    expect(await save(rename)).toEqual({ ok: false, error: expect.stringMatching(/not supported in this deployment/) });
    expect(read(YAML)).toBe(COURSE);
  });
});

describe("a new site page", () => {
  it("is made hidden with a title that has markup in it, and opens after the content check", async () => {
    const title = "What {is} a <b> & $100 a_month?";
    expect(await createSitePageAction("s", { title, slug: "new", addToNavigation: true })).toEqual({ ok: true, message: expect.stringContaining("hidden") });
    expect(read("content/sites/s/site.yaml")).toContain("pages:\n  new:\n    draft: true\n");
    // A double click: the page is there already.
    expect(await createSitePageAction("s", { title, slug: "new", addToNavigation: true })).toEqual({ ok: false, error: expect.stringContaining("already exists") });

    put("content/sites/s/pages/new.mdx", "# New\n\n<Oops />\n");
    expect(await hideSitePageAction("s", "new", false)).toEqual({ ok: false, error: expect.stringMatching(/stays hidden[^]*Oops/) });
    put("content/sites/s/pages/new.mdx", "# New\n");
    expect((await hideSitePageAction("s", "new", false)).ok).toBe(true);
    expect(read("content/sites/s/site.yaml")).not.toContain("draft");
  });

  it("odd requests are refused, not crashed on", async () => {
    for (const input of [undefined, {}, { title: 5, slug: "x" }, { title: "T", slug: ["x"] }, { title: "T", slug: "../x" }]) {
      expect((await createSitePageAction("s", input as never)).ok, JSON.stringify(input)).toBe(false);
    }
    expect((await hideSitePageAction("s", "index", "yes" as never)).ok).toBe(false);
    expect(read("content/sites/s/site.yaml")).toBe(SITE);
  });
});
