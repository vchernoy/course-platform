import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The asset routes with per-file access (lib/asset-access.ts) on a temp project: real content and
 * index, Clerk and the people files (students, admins, groups) replaced by the test's state.
 */
const state = vi.hoisted(() => ({
  email: "",
  students: new Set<string>(),
  editors: new Set<string>(),
  siteTeam: new Set<string>(),
  groupMembers: new Set<string>(),
  indexFails: false,
  clerkLookups: 0,
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: state.email ? "user_1" : null }),
  currentUser: async () => (state.clerkLookups++, state.email ? { primaryEmailAddress: { emailAddress: state.email, verification: { status: "verified" } }, emailAddresses: [] } : null),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/admin-auth", async (orig) => ({
  ...(await orig<typeof import("@/lib/admin-auth")>()),
  canAdminMutateOffering: (email: string | undefined) => Boolean(email && state.editors.has(email)),
  canAdminAccessSite: (email: string | undefined) => Boolean(email && state.siteTeam.has(email)),
}));
vi.mock("@/lib/students", async (orig) => ({
  ...(await orig<typeof import("@/lib/students")>()),
  emailHasOfferingAccess: (email: string) => state.students.has(email),
}));
vi.mock("@/lib/user-groups", async (orig) => ({
  ...(await orig<typeof import("@/lib/user-groups")>()),
  loadGroupsForCustomer: () => ({ members: { id: "members", title: "Members", paidFor: [], emails: [] } }),
  emailGroups: (_customer: string, email: string) => new Set(state.groupMembers.has(email) ? ["members"] : []),
}));

vi.mock("@/lib/asset-index", async (orig) => {
  const real = await orig<typeof import("@/lib/asset-index")>();
  const failing = <T,>(build: (slug: string) => T) => (slug: string) => {
    if (state.indexFails) throw new Error("index failed");
    return build(slug);
  };
  return { ...real, offeringAssetIndex: failing(real.offeringAssetIndex), siteAssetIndex: failing(real.siteAssetIndex) };
});

import { GET as offeringAsset } from "@/app/api/offering-assets/[offeringSlug]/[...path]/route";
import { GET as siteAsset } from "@/app/api/site-assets/[siteSlug]/[...path]/route";
import { clearAssetIndexCache } from "@/lib/asset-index";

const STUDENT = "student@example.com";
const EDITOR = "editor@example.com";
const MEMBER = "member@example.com";
const SHARED = "friend@example.com";
const VISITOR = "visitor@example.com";

let project: string;
let cwd: { mockRestore: () => void };

const put = (rel: string, body: string) => {
  const file = path.join(project, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, "utf8");
};

const OFFERING = `title: Course
format: course
modules:
  - slug: module-1
    title: One
    lessons:
      - slug: open
        title: Open
      - slug: draft
        title: Draft
        draft: true
      - slug: later
        title: Later
        opensAt: 2027-01-10
`;

const SITE = `title: Blog
visibility: public
navigation:
  - title: Home
    page: index
pages:
  draft-post:
    draft: true
  group-post:
    access: group:members
  shared-post:
    visibility: private
    sharedWith: [${SHARED}]
  later-post:
    opensAt: 2027-01-10
`;

async function getOffering(file: string) {
  return offeringAsset(new Request("https://platform.example.com/"), { params: Promise.resolve({ offeringSlug: "course", path: file.split("/") }) });
}
async function getSite(file: string, slug = "blog") {
  return siteAsset(new Request("https://platform.example.com/"), { params: Promise.resolve({ siteSlug: slug, path: file.split("/") }) });
}
const as = (email: string) => {
  state.email = email;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
  clearAssetIndexCache();
  state.email = "";
  state.indexFails = false;
  state.clerkLookups = 0;
  state.students = new Set([STUDENT]);
  state.editors = new Set([EDITOR]);
  state.siteTeam = new Set([EDITOR]);
  state.groupMembers = new Set([MEMBER]);
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asset-routes-")));
  cwd = vi.spyOn(process, "cwd").mockReturnValue(project);
  put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - dir: repo\n");

  const course = (rel: string, body: string) => put(`repo/content/offerings/course/${rel}`, body);
  course("offering.yaml", OFFERING);
  course("module-1/open.mdx", "![shared](../assets/shared.png)\n");
  course("module-1/draft.mdx", "![d](../assets/draft.png) ![shared](../assets/shared.png)\n");
  course("module-1/later.mdx", "[Worksheet](../assets/later.pdf)\n");
  for (const f of ["shared.png", "draft.png", "later.pdf", "unused.png"]) course(`assets/${f}`, f);

  const site = (rel: string, body: string) => put(`repo/content/sites/blog/${rel}`, body);
  site("site.yaml", SITE);
  site("pages/index.mdx", "![home](../assets/home.png)\n");
  site("pages/draft-post.mdx", "![d](../assets/draft.png)\n");
  site("pages/group-post.mdx", "Intro.\n\n![g](../assets/group.png)\n");
  site("pages/shared-post.mdx", "![s](../assets/shared.png)\n");
  site("pages/later-post.mdx", "![l](../assets/later.png)\n");
  for (const f of ["home.png", "draft.png", "group.png", "shared.png", "later.png", "logo.png"]) site(`assets/${f}`, f);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  cwd.mockRestore();
  fs.rmSync(project, { recursive: true, force: true });
});

describe("offering assets", () => {
  it("denies a student a file of an unopened lesson (draft or scheduled), like a missing file", async () => {
    as(STUDENT);
    for (const file of ["draft.png", "later.pdf"]) {
      const res = await getOffering(file);
      expect(res.status).toBe(404);
      expect(await res.text()).toBe("Not found");
    }
    const missing = await getOffering("no-such-file.png");
    expect(missing.status).toBe(404);
    const denied = await getOffering("draft.png");
    expect([...denied.headers]).toEqual([...missing.headers]);
  });

  it("serves the scheduled lesson's file once it opens", async () => {
    as(STUDENT);
    vi.setSystemTime(new Date("2027-01-11T00:00:00Z"));
    const res = await getOffering("later.pdf");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("later.pdf");
    expect(res.headers.get("cache-control")).toBe("private, max-age=3600");
  });

  it("serves the team every lesson's files", async () => {
    as(EDITOR);
    for (const file of ["draft.png", "later.pdf", "shared.png"]) expect((await getOffering(file)).status).toBe(200);
  });

  it("serves a file shared by an open and a draft lesson", async () => {
    as(STUDENT);
    expect((await getOffering("shared.png")).status).toBe(200);
  });

  it("denies a draft lesson's file linked as an external resource with our own asset URL", async () => {
    put(
      "repo/content/offerings/course/resources.yaml",
      "resources:\n  answers:\n    type: external\n    label: Answers\n    url: https://any-host.example.com/api/offering-assets/course/unused.png\n",
    );
    put("repo/content/offerings/course/module-1/draft.mdx", '![d](../assets/draft.png)\n\n<ResourceLink assetId="answers" />\n');
    as(STUDENT);
    expect((await getOffering("unused.png")).status).toBe(404);
    as(EDITOR);
    expect((await getOffering("unused.png")).status).toBe(200);
  });

  it("keeps course access for unused files", async () => {
    as(STUDENT);
    expect((await getOffering("unused.png")).status).toBe(200);
    as(VISITOR);
    expect((await getOffering("unused.png")).status).toBe(403);
    as("");
    expect((await getOffering("unused.png")).status).toBe(401);
  });

  it("fails closed when the index can't be built: the team only", async () => {
    state.indexFails = true;
    as(STUDENT);
    expect((await getOffering("unused.png")).status).toBe(404);
    expect((await getOffering("shared.png")).status).toBe(404);
    as(EDITOR);
    expect((await getOffering("draft.png")).status).toBe(200);
  });

  it("fails closed on broken content (resources.yaml), without a spy", async () => {
    put("repo/content/offerings/course/resources.yaml", "resources: [broken]\n");
    as(STUDENT);
    expect((await getOffering("unused.png")).status).toBe(404);
    as(EDITOR);
    expect((await getOffering("unused.png")).status).toBe(200);
  });
});

describe("one Clerk lookup per request", () => {
  it("offering assets: the route's own lookup is reused for a restricted file", async () => {
    as(STUDENT);
    expect((await getOffering("shared.png")).status).toBe(200);
    expect(state.clerkLookups).toBe(1);
    state.clerkLookups = 0;
    expect((await getOffering("draft.png")).status).toBe(404);
    expect(state.clerkLookups).toBe(1);
  });

  it("site assets: at most one, and none for a file anyone may fetch", async () => {
    as(MEMBER);
    expect((await getSite("home.png")).status).toBe(200);
    expect(state.clerkLookups).toBe(0);
    expect((await getSite("group.png")).status).toBe(200);
    expect(state.clerkLookups).toBe(1);
    state.clerkLookups = 0;
    put("repo/content/sites/blog/site.yaml", SITE.replace("visibility: public", "visibility: private").replace("  group-post:\n    access: group:members\n", ""));
    as(SHARED);
    expect((await getSite("shared.png")).status).toBe(200);
    expect(state.clerkLookups).toBe(1);
  });
});

describe("site assets", () => {
  it("denies an anonymous visitor of an open public site the files of a draft, scheduled, private or group page", async () => {
    for (const file of ["draft.png", "later.png", "shared.png", "group.png"]) {
      const res = await getSite(file);
      expect(res.status, file).toBe(404);
      expect(await res.text()).toBe("Not found");
      expect(res.headers.get("cache-control")).toBe("private, no-store");
    }
  });

  it("serves a group page's file to a member of the group, privately (never CDN-cached)", async () => {
    as(MEMBER);
    const res = await getSite("group.png");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, max-age=3600");
    as(VISITOR);
    expect((await getSite("group.png")).status).toBe(404);
  });

  it("serves a private page's file to the people it is shared with", async () => {
    as(SHARED);
    expect((await getSite("shared.png")).status).toBe(200);
    as(MEMBER);
    expect((await getSite("shared.png")).status).toBe(404);
  });

  it("serves a scheduled page's file once it opens, publicly", async () => {
    vi.setSystemTime(new Date("2027-01-11T00:00:00Z"));
    const res = await getSite("later.png");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=3600, s-maxage=86400");
  });

  it("serves the site's team every page's files", async () => {
    as(EDITOR);
    for (const file of ["draft.png", "group.png", "shared.png", "later.png"]) {
      const res = await getSite(file);
      expect(res.status, file).toBe(200);
      expect(res.headers.get("cache-control")).toBe("private, max-age=3600");
    }
  });

  it("keeps the site's rule for files of public pages and unused files (public, cacheable)", async () => {
    for (const file of ["home.png", "logo.png"]) {
      const res = await getSite(file);
      expect(res.status, file).toBe(200);
      expect(res.headers.get("cache-control")).toBe("public, max-age=3600, s-maxage=86400");
    }
  });

  it("keeps the site's rule on a private site: sign-in first, then the site's people", async () => {
    put("repo/content/sites/blog/site.yaml", SITE.replace("visibility: public", "visibility: private").replace("  group-post:\n    access: group:members\n", ""));
    expect((await getSite("logo.png")).status).toBe(401);
    as(VISITOR);
    expect((await getSite("logo.png")).status).toBe(403);
    as(SHARED);
    expect((await getSite("logo.png")).status).toBe(200);
    // Shared on one page only: not the other pages' files.
    expect((await getSite("home.png")).status).toBe(404);
    expect((await getSite("shared.png")).status).toBe(200);
  });

  it("fails closed when the index can't be built: the team only", async () => {
    state.indexFails = true;
    expect((await getSite("logo.png")).status).toBe(404);
    expect((await getSite("home.png")).status).toBe(404);
    as(EDITOR);
    expect((await getSite("draft.png")).status).toBe(200);
  });
});

describe("production without the build's index file (prebuild lost it)", () => {
  beforeEach(() => {
    // This repository as the source (self), as on a deployment, and no generated/asset-index.json.
    fs.cpSync(path.join(project, "repo/content"), path.join(project, "content"), { recursive: true });
    put("config/sources.yaml", "customers:\n  - id: acme\n    sources:\n      - self: true\n");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("still serves a public site's files and keeps a draft lesson's file closed", async () => {
    expect(fs.existsSync(path.join(project, "generated/asset-index.json"))).toBe(false);
    const logo = await getSite("logo.png");
    expect(logo.status).toBe(200);
    expect(logo.headers.get("cache-control")).toBe("public, max-age=3600, s-maxage=86400");
    expect((await getSite("home.png")).status).toBe(200);
    expect((await getSite("draft.png")).status).toBe(404);
    as(STUDENT);
    expect((await getOffering("draft.png")).status).toBe(404);
    expect((await getOffering("shared.png")).status).toBe(200);
    expect((await getOffering("unused.png")).status).toBe(200);
  });

  it("fails closed only when building the index on demand fails too", async () => {
    put("content/offerings/course/resources.yaml", "resources: [broken]\n");
    as(STUDENT);
    expect((await getOffering("unused.png")).status).toBe(404);
    as(EDITOR);
    expect((await getOffering("unused.png")).status).toBe(200);
  });
});

describe("symlinked pages: the index covers exactly what the routes render", () => {
  it("serves an image shared by a draft page and an open page whose file is a symlink", async () => {
    put("repo/content/sites/blog/sources/linked.mdx", "![s](../assets/draft.png)\n");
    fs.symlinkSync(path.join(project, "repo/content/sites/blog/sources/linked.mdx"), path.join(project, "repo/content/sites/blog/pages/linked-post.mdx"));
    const res = await getSite("draft.png");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=3600, s-maxage=86400");
  });

  it("serves a draft lesson's file to a student when an open lesson's symlinked file uses it too", async () => {
    fs.rmSync(path.join(project, "repo/content/offerings/course/module-1/open.mdx"));
    put("repo/content/offerings/course/shared-src/open.mdx", "![d](../assets/draft.png)\n");
    fs.symlinkSync(path.join(project, "repo/content/offerings/course/shared-src/open.mdx"), path.join(project, "repo/content/offerings/course/module-1/open.mdx"));
    as(STUDENT);
    expect((await getOffering("draft.png")).status).toBe(200);
  });
});

describe("pages that build file names at run time (dynamic strings)", () => {
  const DYNAMIC = '<CourseImage src={"a" + "b"} alt="" />\n';
  const lesson = (name: string, body: string) => put(`repo/content/offerings/course/module-1/${name}.mdx`, body);
  const page = (name: string, body: string) => put(`repo/content/sites/blog/pages/${name}.mdx`, body);

  it("an open lesson's dynamic string doesn't expose a draft lesson's file", async () => {
    lesson("open", `![shared](../assets/shared.png)\n\n${DYNAMIC}`);
    as(STUDENT);
    expect((await getOffering("draft.png")).status).toBe(404);
    expect((await getOffering("later.pdf")).status).toBe(404);
    expect((await getOffering("shared.png")).status).toBe(200);
  });

  it("a draft lesson's dynamic string restricts unreferenced files to its viewers", async () => {
    lesson("draft", `![d](../assets/draft.png)\n\n${DYNAMIC}`);
    as(STUDENT);
    expect((await getOffering("unused.png")).status).toBe(404);
    expect((await getOffering("shared.png")).status).toBe(200);
    as(EDITOR);
    expect((await getOffering("unused.png")).status).toBe(200);
  });

  it("an open lesson's dynamic string alone leaves unreferenced files as before", async () => {
    lesson("open", `![shared](../assets/shared.png)\n\n${DYNAMIC}`);
    as(STUDENT);
    expect((await getOffering("unused.png")).status).toBe(200);
    as(VISITOR);
    expect((await getOffering("unused.png")).status).toBe(403);
    as("");
    expect((await getOffering("unused.png")).status).toBe(401);
  });

  it("open and draft lessons both building names: the open one wins for unreferenced files", async () => {
    lesson("open", DYNAMIC);
    lesson("draft", DYNAMIC);
    as(STUDENT);
    expect((await getOffering("unused.png")).status).toBe(200);
  });

  it("site: a draft page's dynamic string restricts unreferenced files; an open page's keeps them public", async () => {
    page("draft-post", `![d](../assets/draft.png)\n\n${DYNAMIC}`);
    expect((await getSite("logo.png")).status).toBe(404);
    expect((await getSite("home.png")).status).toBe(200);
    as(EDITOR);
    const team = await getSite("logo.png");
    expect(team.status).toBe(200);
    expect(team.headers.get("cache-control")).toBe("private, max-age=3600");
    as("");
    page("index", `![home](../assets/home.png)\n\n${DYNAMIC}`);
    clearAssetIndexCache();
    const open = await getSite("logo.png");
    expect(open.status).toBe(200);
    expect(open.headers.get("cache-control")).toBe("public, max-age=3600, s-maxage=86400");
    expect((await getSite("draft.png")).status).toBe(404);
  });
});
