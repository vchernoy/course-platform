/**
 * New discount codes made in the admin: at least 8 characters when anyone may use them, 4 when they
 * are limited to listed emails. Only the form's action checks this, so existing short codes still load.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminDiscountCode } from "@/lib/discount-codes";

const state = vi.hoisted(() => ({ written: [] as AdminDiscountCode[] }));

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("@/lib/authz", () => ({ getCurrentUserEmail: async () => "owner@example.com" }));
vi.mock("@/lib/admin-auth", () => ({ canAdminSeeEnrollments: () => true, canAdminGiveCredit: () => true }));
vi.mock("@/lib/content-roots", () => ({ customerOfOffering: () => "acme" }));
vi.mock("@/lib/discounts-load", () => ({ loadDiscountsForCustomer: () => ({ config: { discounts: [] }, adminCodes: [] }) }));
vi.mock("@/lib/enrollment-writer", () => ({
  enrollmentsWritable: () => true,
  writeDiscountCode: async (_customer: string, entry: AdminDiscountCode) => {
    state.written.push(entry);
  },
  writeDiscountCodeStop: async () => undefined,
}));

import { PromoCodeInput, randomPromoCode } from "@/components/admin/PromoCodeInput";
import { DISCOUNT_MESSAGES } from "@/lib/admin-messages";
import { createDiscountCodeAction } from "@/lib/discount-code-actions";
import { activeDiscountCodes, serializeDiscountCode, validateDiscountCode } from "@/lib/discount-codes";

/** Submits the form; returns the `discount` result it goes back with. */
async function create(fields: Record<string, string>): Promise<string | null> {
  const form = new FormData();
  for (const [k, v] of Object.entries({ offering: "course-a", kind: "percent", value: "10", who: "everyone", for: "this", ...fields })) form.set(k, v);
  const error = await createDiscountCodeAction(form).then(
    () => null,
    (e: Error) => e
  );
  return new URL(error!.message.replace("REDIRECT ", ""), "https://x.example").searchParams.get("discount");
}

beforeEach(() => {
  state.written = [];
});

describe("the length of a new discount code", () => {
  it("a code for anyone needs 8 characters", async () => {
    expect(await create({ code: "SAVE10" })).toBe("code-short");
    expect(await create({ code: "SAVE100" })).toBe("code-short");
    expect(state.written).toEqual([]);
    expect(await create({ code: "winter10" })).toBe("created");
    expect(state.written.map((c) => c.code)).toEqual(["WINTER10"]);
    expect(DISCOUNT_MESSAGES["code-short"]).toContain("8");
  });

  it("a code limited to listed emails may have 4, and a discount without a code is as before", async () => {
    expect(await create({ code: "SAVE", who: "emails", emails: "pat@mail.net" })).toBe("created");
    expect(await create({ code: "SAV", who: "emails", emails: "pat@mail.net" })).toBe("code");
    expect(await create({ who: "emails", emails: "pat@mail.net" })).toBe("created");
    expect(await create({})).toBe("needs-code");
    expect(state.written.map((c) => c.code)).toEqual(["SAVE", undefined]);
  });

  it("short codes made before still load and work", () => {
    const old = { id: "code-abc123def456", code: "SAVE", percent: 10, offerings: ["course-a"], fromOffering: "course-a", createdAt: "2026-12-01T00:00:00.000Z", by: "owner@example.com", source: "platform" as const };
    expect(validateDiscountCode(old).code).toBe("SAVE");
    expect(serializeDiscountCode(old)).toContain('code: "SAVE"');
    const { loaded, skipped } = activeDiscountCodes([old], [], { ids: new Set(), codes: new Set() });
    expect(loaded.map((c) => c.rule.code)).toEqual(["SAVE"]);
    expect(skipped).toEqual([]);
  });

  it("Generate makes a code the form accepts, different each time", async () => {
    const made = Array.from({ length: 50 }, () => randomPromoCode());
    expect(new Set(made).size).toBe(50);
    for (const c of made) expect(c).toMatch(/^[2-9A-HJ-NP-Z]{10}$/);
    expect(await create({ code: made[0]! })).toBe("created");
    const html = renderToStaticMarkup(<PromoCodeInput id="promo-code" />);
    expect(html).toContain('name="code"');
    expect(html).toContain("Generate");
  });
});
