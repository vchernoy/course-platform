import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import { contentRoots, customerOfOffering, readContentFile } from "@/lib/content-roots";
import {
  EMPTY_DISCOUNTS,
  mergeDiscountsConfigs,
  quote,
  validateDiscountsContent,
  type DiscountRule,
  type DiscountsConfig,
  type Quote,
} from "@/lib/discounts";
import { activeDiscountCodes, type LoadedDiscountCode } from "@/lib/discount-codes";
import { loadAllEnrollmentRecords, loadCreditEnrollments, loadCredits, loadDiscountCodes, usedCreditIds } from "@/lib/enrollment-records";
import { bestCredit } from "@/lib/credits";
import { creditReserver } from "@/lib/credit-reserve";
import type { OfferingMeta } from "@/lib/offerings";
import { parseYaml } from "@/lib/parse-yaml";
import { loadStudentsForCustomer, normalizeEmail } from "@/lib/students";

/** A customer's discounts plus the members listed in group files (resolved per source). */
type LoadedDiscounts = { config: DiscountsConfig; fileMembers: Map<string, Set<string>>; adminCodes: LoadedDiscountCode[] };

/** Emails from a group file: a YAML list of emails, or of mappings with `email:` (e.g. an import). */
export function emailsFromGroupFile(raw: unknown, where: string): string[] {
  if (!Array.isArray(raw)) throw new Error(`${where}: must be a list of emails (or of mappings with email:)`);
  const out: string[] = [];
  for (const item of raw) {
    const e = typeof item === "string" ? item : item && typeof item === "object" && "email" in item ? (item as { email: unknown }).email : null;
    if (typeof e === "string" && e.includes("@")) out.push(normalizeEmail(e));
  }
  return out;
}

/**
 * Every `config/discounts.yaml` of the customer's sources, merged, plus the discounts made in the
 * admin (lib/discount-codes.ts; one with an id or code already taken is skipped and logged). Group `file:` paths are relative
 * to that source's `config/` folder and must stay inside it.
 */
export function loadDiscountsForCustomer(customer: string): LoadedDiscounts {
  const configs: DiscountsConfig[] = [];
  const fileMembers = new Map<string, Set<string>>();
  for (const root of contentRoots()) {
    if (root.customer !== customer) continue;
    const configDir = path.join(/*turbopackIgnore: true*/ root.dir, "config");
    const file = path.join(/*turbopackIgnore: true*/ configDir, "discounts.yaml");
    if (!fs.existsSync(/*turbopackIgnore: true*/ file)) continue;
    const config = validateDiscountsContent(parseYaml(readContentFile(file)));
    for (const [name, group] of Object.entries(config.groups)) {
      for (const rel of group.files) {
        const target = path.resolve(/*turbopackIgnore: true*/ configDir, rel);
        if (path.relative(configDir, target).startsWith("..")) throw new Error(`discounts.yaml: groups.${name}.file must stay inside config/`);
        const members = fileMembers.get(name) ?? new Set<string>();
        for (const e of emailsFromGroupFile(parseYaml(readContentFile(target)), `groups.${name}.file ${rel}`)) members.add(e);
        fileMembers.set(name, members);
      }
    }
    configs.push(config);
  }
  const merged = configs.length ? mergeDiscountsConfigs(configs) : EMPTY_DISCOUNTS;
  const { codes, stops } = loadDiscountCodes(customer);
  if (!codes.length) return { config: merged, fileMembers, adminCodes: [] };
  const taken = { ids: new Set(merged.discounts.map((d) => d.id)), codes: new Set(merged.discounts.flatMap((d) => (d.code ? [d.code] : []))) };
  const { loaded, skipped } = activeDiscountCodes(codes, stops, taken);
  for (const s of skipped) console.error(`[discount-codes] skipped ${s.id}: ${s.why}`);
  return { config: { ...merged, discounts: [...merged.discounts, ...loaded.map((c) => c.rule)] }, fileMembers, adminCodes: loaded };
}

/** Groups this email belongs to: listed, in a group file, or ever had access to one of the group's offerings. */
export function groupsForEmail(customer: string, email: string, loaded: LoadedDiscounts): Set<string> {
  const e = normalizeEmail(email);
  const out = new Set<string>();
  const needsHistory = Object.values(loaded.config.groups).some((g) => g.offerings.length > 0);
  const history = needsHistory ? new Set(loadStudentsForCustomer(customer).students.filter((s) => normalizeEmail(s.email) === e).flatMap((s) => s.offerings)) : new Set<string>();
  for (const [name, g] of Object.entries(loaded.config.groups)) {
    if (g.emails.includes(e) || loaded.fileMembers.get(name)?.has(e) || g.offerings.some((o) => history.has(o))) out.add(name);
  }
  return out;
}

/**
 * Uses since the last deploy (lib/discount-live-uses.ts), by checkout (its session id, or the credit's
 * id): `paid` with the buyer's hash and the discounts, and the checkouts refunded in full (`back`).
 */
export type LiveUses = { paid: ReadonlyMap<string, { buyer: string; discounts: readonly string[] }>; back: ReadonlySet<string> };
export const NO_LIVE_USES: LiveUses = { paid: new Map(), back: new Set() };

/** How a buyer is named in a live use. */
export function buyerHash(email: string): string {
  return createHash("sha256").update(`ap-use:${normalizeEmail(email)}`).digest("base64url").slice(0, 22);
}

/**
 * Paid uses of each discount, in total and per buyer: from the deployed enrollment records, all but the
 * refunded (a payment with an open dispute keeps its uses: nobody else may take them while it may still
 * be won), plus the `live` ones whose record isn't deployed yet. A live mark has no email, so the
 * per-buyer count includes the live uses of `buyerEmail` only.
 */
export function discountUses(
  customer: string,
  live: LiveUses = NO_LIVE_USES,
  buyerEmail?: string | null
): { usesById: Map<string, number>; usesByIdAndEmail: Map<string, number> } {
  const usesById = new Map<string, number>();
  const usesByIdAndEmail = new Map<string, number>();
  const count = (discounts: readonly string[] | undefined, email: string | null) => {
    for (const id of discounts ?? []) {
      usesById.set(id, (usesById.get(id) ?? 0) + 1);
      if (email === null) continue;
      const k = `${id}|${normalizeEmail(email)}`;
      usesByIdAndEmail.set(k, (usesByIdAndEmail.get(k) ?? 0) + 1);
    }
  };
  // Every checkout with a deployed record, a refunded one too: its live mark is old news.
  const deployed = new Set<string>();
  for (const r of loadAllEnrollmentRecords(customer)) {
    deployed.add(r.stripeSession);
    if (!r.refund && !live.back.has(r.stripeSession)) count(r.discounts, r.email);
  }
  for (const e of loadCreditEnrollments(customer)) {
    deployed.add(e.creditId);
    count(e.discounts, e.email);
  }
  const buyer = buyerEmail && live.paid.size ? buyerHash(buyerEmail) : null;
  for (const [checkout, use] of live.paid) {
    if (deployed.has(checkout) || live.back.has(checkout)) continue;
    count(use.discounts, buyer === use.buyer ? buyerEmail! : null);
  }
  return { usesById, usesByIdAndEmail };
}

/**
 * The price this buyer pays for an offering with platform checkout (`enrollment.amount`), after the
 * customer's discounts and the codes they entered. Null when the offering has no platform price.
 * Server-only: rules, groups and codes never reach the browser; only this buyer's result does.
 */
export function quoteForBuyer(
  offeringSlug: string,
  offering: OfferingMeta,
  email: string | null,
  codes: readonly string[],
  nowMs = Date.now(),
  /** Discounts decided elsewhere for this buyer (the referral discount), combined with the rules under the same limits. */
  extra: readonly DiscountRule[] = [],
  /** Credits not to use: held by another of this buyer's checkouts (lib/credit-reserve.ts). */
  excludeCredits: ReadonlySet<string> = new Set(),
  /** Discount uses paid since the last deploy (lib/discount-live-uses.ts). */
  live: LiveUses = NO_LIVE_USES
): Quote | null {
  const amount = offering.enrollment?.amount;
  if (amount === undefined) return null;
  const listMinor = Math.round(amount * 100);
  const customer = customerOfOffering(offeringSlug);
  if (!customer) return { listMinor, totalMinor: listMinor, discountMinor: 0, applied: [], invalidCodes: [...codes] };
  const files = loadDiscountsForCustomer(customer);
  const loaded = extra.length ? { ...files, config: { ...files.config, discounts: [...files.config.discounts, ...extra] } } : files;
  const base: Quote = loaded.config.discounts.length
    ? quote(loaded.config, {
        offeringSlug,
        listMinor,
        email: email ? normalizeEmail(email) : null,
        groups: email ? groupsForEmail(customer, email, loaded) : new Set(),
        codes,
        nowMs,
        ...discountUses(customer, live, email),
      })
    : { listMinor, totalMinor: listMinor, discountMinor: 0, applied: [], invalidCodes: [...codes] };
  return email ? withCredit(base, customer, offeringSlug, offering.enrollment?.currency ?? "usd", email, nowMs, excludeCredits) : base;
}

/**
 * The buyer's own credit (lib/credits.ts) comes off last, after the other discounts and their
 * limits: it is money they already paid. One per purchase, the one worth the most.
 */
function withCredit(q: Quote, customer: string, offeringSlug: string, currency: string, email: string, nowMs: number, exclude: ReadonlySet<string>): Quote {
  const credits = loadCredits(customer);
  if (!credits.length || q.totalMinor <= 0) return q;
  const best = bestCredit(credits, new Set([...usedCreditIds(customer), ...exclude]), { email: normalizeEmail(email), offering: offeringSlug, currency, priceMinor: q.totalMinor, nowMs });
  // Partly covered: the rest is paid with Stripe, and only a hold in Redis keeps the credit from a
  // second checkout before the payment is deployed. Without Redis, credits only cover whole prices.
  if (!best || (best.totalMinor > 0 && !creditReserver())) return q;
  return {
    ...q,
    totalMinor: best.totalMinor,
    discountMinor: q.listMinor - best.totalMinor,
    applied: [...q.applied, { id: best.credit.id, label: "Your credit", savedMinor: best.savedMinor }],
  };
}
