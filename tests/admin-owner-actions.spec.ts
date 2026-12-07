/**
 * Server actions that change something beyond a draft need owner rights (#118): creating/deleting a
 * published site page (owners of the site, not editors) and re-pointing the platform-wide Telegram
 * bot (owners of all offerings, not every offering owner). Runs the real admin-auth policy on a test
 * admins.yaml.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  email: undefined as string | undefined,
  calls: [] as string[],
}));

vi.mock("next/navigation", () => ({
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
  findCollectionItem: () => ({ root: { dir: "/nonexistent" } }),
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
vi.mock("@/lib/drafts/deployment-policy", () => ({ sitePageFilesystemMutationBlockedReason: () => null }));
vi.mock("@/lib/sites", () => ({ loadSite: (slug: string) => ({ slug }) }));
vi.mock("@/lib/admin-site-page-crud", () => ({
  createSitePageOnDisk: () => {
    state.calls.push("create");
    return { ok: true };
  },
  deleteSitePageOnDisk: () => {
    state.calls.push("delete");
    return { ok: true };
  },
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

import { createSitePageAction, deleteSitePageAction } from "@/lib/admin-site-page-actions";
import { connectTelegramWebhookAction } from "@/lib/telegram-actions";

beforeEach(() => {
  state.email = undefined;
  state.calls = [];
});

const create = () => createSitePageAction("site-s", { title: "New", slug: "new", addToNavigation: false });
const remove = () => deleteSitePageAction("site-s", "old");

describe("create/delete published site pages: site owners only", () => {
  it("site editor is refused and nothing is written", async () => {
    state.email = "site-editor@example.com";
    await expect(create()).rejects.toThrow("FORBIDDEN");
    await expect(remove()).rejects.toThrow("FORBIDDEN");
    expect(state.calls).toEqual([]);
  });

  it("site owner and platform owner may", async () => {
    for (const email of ["site-owner@example.com", "platform-owner@example.com"]) {
      state.email = email;
      await expect(create()).resolves.toEqual({ ok: true });
      await expect(remove()).resolves.toEqual({ ok: true });
    }
    expect(state.calls).toEqual(["create", "delete", "create", "delete"]);
  });

  it("signed out is refused", async () => {
    await expect(create()).rejects.toThrow("FORBIDDEN");
    expect(state.calls).toEqual([]);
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
