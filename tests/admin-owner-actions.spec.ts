/**
 * Server actions that change something beyond a draft need owner rights (#118): creating, hiding or
 * deleting a site page (owners of the site, not editors) and re-pointing the platform-wide Telegram
 * bot (owners of all offerings, not every offering owner). Runs the real admin-auth policy on a test
 * admins.yaml.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  email: undefined as string | undefined,
  calls: [] as string[],
  looked: [] as string[],
  messages: [] as string[],
  drafts: [] as string[][],
  mistakes: [] as string[],
  blocked: null as string | null,
  applied: { ok: true, live: "now" } as { ok: true; live: "now" | "next-deploy" } | { ok: false; error: string },
}));

vi.mock("next/navigation", () => ({
  // A 403 page would replace the admin page, and with it changes that aren't saved.
  forbidden: () => {
    throw new Error("FORBIDDEN");
  },
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("@/lib/authz", () => ({ getCurrentUserEmail: async () => state.email }));
vi.mock("@/lib/content-roots", () => ({
  listCustomerIds: () => ["acme"],
  customerOfOffering: (slug: string) => (slug === "course-a" ? "acme" : null),
  customerOfSite: (slug: string) => (slug === "site-s" ? "acme" : null),
  findCollectionItem: () => ({ root: { dir: "/nonexistent" }, dir: "/nonexistent/content/sites/site-s" }),
}));
vi.mock("@/lib/offerings", () => ({ listOfferingSlugs: () => ["course-a"] }));
vi.mock("@/lib/admins", async (orig) => {
  const real = await orig<typeof import("@/lib/admins")>();
  const config = real.validateAdminsContent({
    admins: [
      { email: "site-owner@example.com", assignments: [{ role: "owner", scope: { type: "site", slug: "site-s" } }] },
      { email: "site-editor@example.com", assignments: [{ role: "editor", scope: { type: "site", slug: "site-s" } }] },
      { email: "course-owner@example.com", assignments: [{ role: "owner", scope: { type: "offering", slug: "course-a" } }] },
      { email: "platform-owner@example.com", assignments: [{ role: "owner", scope: { type: "platform" } }] },
      // Legacy row: owner of every offering (normalizes to wildcard_offerings, not platform).
      { email: "legacy-owner@example.com", role: "owner", offerings: ["*"] },
    ],
  });
  return { ...real, loadAdminsForCustomer: () => config };
});
vi.mock("@/lib/sites", () => ({ loadSite: (slug: string) => ({ slug }), loadSitePageSource: () => "# Old\n" }));
vi.mock("@/lib/asset-index", () => ({ invalidateAssetIndex: () => undefined }));
vi.mock("@/lib/drafts/git-publish", () => ({ usableGitPublishTarget: () => ({ target: null, reason: null }) }));
vi.mock("@/lib/admin-site-page-crud", () => {
  const plan = (what: string) => ({ ok: true, changes: [{ path: what, before: null, after: "# P\n" }] });
  return { planCreateSitePage: () => plan("create"), planDeleteSitePage: () => plan("delete"), planHideSitePage: (_r: string, _s: string, _p: string, hidden: boolean) => plan(hidden ? "hide" : "open") };
});
vi.mock("@/lib/drafts/content-changes", () => ({
  NEXT_DEPLOY_NOTE: "Later.",
  contentChangesBlockedReason: (_collection: string, slug: string) => {
    state.looked.push(slug);
    return state.blocked;
  },
  applyContentChanges: async (collection: string, slug: string, changes: { path: string }[], message: string) => {
    state.calls.push(changes[0]!.path);
    state.messages.push(`${collection}/${slug}: ${message}`);
    return state.applied;
  },
}));
vi.mock("@/lib/drafts/publish-check", () => ({
  checkSitePageDraft: async () => ({ error: null, warnings: null, found: { errors: state.mistakes, warnings: [] } }),
}));
vi.mock("@/lib/drafts/orphan-drafts", () => ({
  deleteOrphanDrafts: async (target: { pageOrLessonSlug: string }, authors: string[]) => void state.drafts.push([target.pageOrLessonSlug, ...authors]),
}));
vi.mock("@/lib/telegram", () => ({
  telegramConfig: () => ({ token: "t", username: "bot", webhookSecret: "s".repeat(16) }),
  TelegramApi: class {
    async call(method: string) {
      state.calls.push(method);
      return {};
    }
  },
}));

import { createSitePageAction, deleteSitePageAction, hideSitePageAction } from "@/lib/admin-site-page-actions";
import { notAllowedMessage } from "@/lib/drafts/publish-messages";
import { connectTelegramWebhookAction } from "@/lib/telegram-actions";

beforeEach(() => {
  state.email = undefined;
  Object.assign(state, { calls: [], looked: [], messages: [], drafts: [], mistakes: [], blocked: null, applied: { ok: true, live: "now" } });
});

/** The refusal is an answer, not a 403 page. */
const refused = { ok: false, error: notAllowedMessage("sitePages") };
const create = () => createSitePageAction("site-s", { title: "New", slug: "new", addToNavigation: false });
const remove = () => deleteSitePageAction("site-s", "old");
const hide = (hidden: boolean) => hideSitePageAction("site-s", "old", hidden);

describe("create, hide, open and delete site pages: site owners only", () => {
  it("a site editor, a course owner and a visitor are refused, and nothing is written", async () => {
    for (const email of ["site-editor@example.com", "course-owner@example.com", "legacy-owner@example.com", "stranger@example.com", undefined]) {
      state.email = email;
      for (const act of [create, remove, () => hide(true), () => hide(false)]) expect(await act(), String(email)).toEqual(refused);
    }
    expect(state.calls).toEqual([]);
    expect(state.drafts).toEqual([]);
  });

  it("a site owner may only touch their own site", async () => {
    state.email = "site-owner@example.com";
    expect(await createSitePageAction("site-t", { title: "New", slug: "new", addToNavigation: false })).toEqual(refused);
    for (const slug of ["site-t", "../site-s", ["site-s"] as unknown as string]) {
      expect(await deleteSitePageAction(slug, "old")).toEqual(refused);
      expect(await hideSitePageAction(slug, "old", false)).toEqual(refused);
    }
    expect(state.calls).toEqual([]);
  });

  it("site owner and platform owner may; the commit names the page and nobody's email", async () => {
    for (const email of ["site-owner@example.com", "platform-owner@example.com"]) {
      state.email = email;
      for (const act of [create, () => hide(false), () => hide(true), remove]) expect((await act()).ok).toBe(true);
    }
    expect(state.calls).toEqual(["create", "open", "hide", "delete", "create", "open", "hide", "delete"]);
    expect(state.messages.slice(0, 4)).toEqual([
      "sites/site-s: Create page site-s/new (hidden) from the admin",
      "sites/site-s: Open page site-s/old from the admin",
      "sites/site-s: Hide page site-s/old from the admin",
      "sites/site-s: Delete page site-s/old from the admin",
    ]);
  });

  it("arguments that aren't text are refused", async () => {
    state.email = "platform-owner@example.com";
    for (const bad of [["old"], ["index"], null, undefined, 7, { toString: "old" }]) {
      const page = bad as unknown as string;
      expect((await deleteSitePageAction("site-s", page)).ok).toBe(false);
      expect((await hideSitePageAction("site-s", page, true)).ok).toBe(false);
      expect((await createSitePageAction("site-s", { title: "New", slug: page, addToNavigation: false })).ok).toBe(false);
    }
    expect((await createSitePageAction("site-s", null as unknown as { title: string; slug: string; addToNavigation: boolean })).ok).toBe(false);
    expect((await hideSitePageAction("site-s", "old", "yes" as unknown as boolean)).ok).toBe(false);
    expect(state.calls).toEqual([]);
    expect(state.drafts).toEqual([]);
  });

  it("a refusal comes before anything is read, and says nothing about the site", async () => {
    state.email = "site-editor@example.com";
    state.blocked = "Not here.";
    for (const act of [create, remove, () => hide(true), () => hideSitePageAction("site-s", null as unknown as string, false)]) expect(await act()).toEqual(refused);
    expect(state.looked).toEqual([]);
    state.email = "site-owner@example.com";
    expect(await remove()).toEqual({ ok: false, error: "Not here." });
    expect(state.looked).toEqual(["site-s"]);
  });

  it("says when the change shows, and removes drafts only of a page that was deleted", async () => {
    state.email = "site-owner@example.com";
    expect(await create()).toEqual({ ok: true, message: expect.stringMatching(/hidden: only the site's team can see it until you open it\.$/) });
    state.applied = { ok: true, live: "next-deploy" };
    expect(await create()).toEqual({ ok: true, message: expect.stringMatching(/Later\.$/) });
    state.applied = { ok: false, error: "Changed." };
    expect(await remove()).toEqual({ ok: false, error: "Changed." });
    expect(state.drafts).toEqual([]);
    state.applied = { ok: true, live: "now" };
    await remove();
    expect(state.drafts).toEqual([["old", "site-owner@example.com", "site-editor@example.com", "platform-owner@example.com"]]);
  });

  it("a page with mistakes stays hidden; where nothing can be written, it says why", async () => {
    state.email = "site-owner@example.com";
    state.mistakes = ["Line 3: <Oops> is not a component"];
    expect(await hide(false)).toEqual({ ok: false, error: expect.stringMatching(/stays hidden[^]*Line 3/) });
    expect((await hide(true)).ok).toBe(true);
    state.blocked = "Not here.";
    expect(await remove()).toEqual({ ok: false, error: "Not here." });
    expect(state.calls).toEqual(["hide"]);
  });
});

describe("Connect the Telegram bot: owners of all offerings only", () => {
  const form = () => {
    const f = new FormData();
    f.set("offering", "course-a");
    return f;
  };

  it("an owner of just this offering can't re-point the webhook", async () => {
    state.email = "course-owner@example.com";
    await expect(connectTelegramWebhookAction(form())).rejects.toThrow("REDIRECT /admin/offerings/course-a/telegram");
    expect(state.calls).toEqual([]);
  });

  it("an owner of all offerings can: platform scope or legacy offerings [\"*\"]", async () => {
    for (const email of ["platform-owner@example.com", "legacy-owner@example.com"]) {
      state.email = email;
      await expect(connectTelegramWebhookAction(form())).rejects.toThrow("REDIRECT /admin/offerings/course-a/telegram?webhook=ok");
    }
    expect(state.calls).toEqual(["setWebhook", "setWebhook"]);
  });
});
