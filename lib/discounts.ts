import { parseOpensAt } from "./offering-release";
import { parseDuration, type Duration } from "./dates";
import { isSafeSlug } from "./slug";

/**
 * Discounts (#24): private rules in each customer's users repository, `config/discounts.yaml`.
 * Nothing here is shown publicly: a buyer sees only the discounts that apply to them, after signing
 * in, and codes they typed themselves. See docs/discounts.md.
 *
 * This module is pure (no file access); lib/discounts-load.ts reads the files.
 */

/** Who a discount is for: everyone, or the union of listed emails and groups. */
export type DiscountWho = { everyone: true } | { everyone?: false; emails: string[]; groups: string[] };

export type DiscountRule = {
  /** Stable id, recorded in each enrollment that used it (for counting uses and reports). */
  id: string;
  /** Shown to the buyer next to the price, e.g. "Past student". Defaults to the id. */
  label: string;
  /** When set, the buyer must enter this code (case-insensitive). Without it, the discount is automatic. */
  code?: string;
  /** Percent off the list price (applied before fixed amounts), 0 < percent <= 100. */
  percent?: number;
  /** Fixed amount off, in minor units of the offering's currency (2000 = $20). */
  amountMinor?: number;
  who: DiscountWho;
  /** Offering slugs, or "all" for every offering of this customer (including future ones). */
  offerings: "all" | string[];
  /** Validity window, epoch ms (inclusive start, exclusive end). */
  startsMs?: number;
  endsMs?: number;
  /** Total uses across all buyers (paid enrollments that recorded this discount). */
  maxUses?: number;
  /** Uses per buyer (email). */
  maxUsesPerUser?: number;
  /** Never combined with other discounts: the buyer gets whichever is better, this alone or the rest together. */
  exclusive: boolean;
};

/** A named set of buyers. Membership is the union of all three. */
export type GroupSpec = {
  emails: string[];
  /** Anyone who ever had access to one of these offerings (students.yaml or a paid record, expired too). */
  offerings: string[];
  /** Email lists in other files under config/ (e.g. an import of past students). */
  files: string[];
};

export type DiscountLimits = {
  /** Total discount never more than this percent of the list price. */
  maxPercent?: number;
  /** Total discount never more than this, in minor units. */
  maxAmountMinor?: number;
  /** The price never goes below this, in minor units. Default and floor: 100 ($1); Stripe needs at least 50. */
  minPriceMinor?: number;
};

export type DiscountsConfig = { groups: Record<string, GroupSpec>; limits: DiscountLimits; discounts: DiscountRule[] };

export const EMPTY_DISCOUNTS: DiscountsConfig = { groups: {}, limits: {}, discounts: [] };
export const DEFAULT_MIN_PRICE_MINOR = 100;
const STRIPE_MIN_MINOR = 50;

const ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const CODE_RE = /^[A-Z0-9][A-Z0-9_-]{3,63}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeCode(code: string): string {
  return code.trim().toUpperCase();
}

function prefix(where: string, msg: string) {
  return `discounts.yaml: ${where}${msg}`;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

function asTimeMs(v: unknown, endOfDay: boolean): number | null {
  // YAML parses unquoted 2027-01-31 as a Date at midnight UTC.
  const s = v instanceof Date && !Number.isNaN(v.getTime()) ? v.toISOString().replace(/T00:00:00\.000Z$/, "") : typeof v === "string" ? v.trim() : "";
  const ms = parseOpensAt(s);
  if (ms === null) return null;
  // A date alone in `until` means "through that whole day" (UTC).
  return endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(s) ? ms + 24 * 3600 * 1000 : ms;
}

export function addDurationMs(startMs: number, d: Duration): number {
  if (d.unit === "day" || d.unit === "week") return startMs + d.count * (d.unit === "week" ? 7 : 1) * 24 * 3600 * 1000;
  // Calendar months, clamped to the target month's last day (Jan 31 + 1 month = Feb 28), keeping the
  // time of day, like lib/dates.ts addDuration.
  const t = new Date(startMs);
  const months = d.unit === "year" ? d.count * 12 : d.count;
  const day = t.getUTCDate();
  t.setUTCDate(1);
  t.setUTCMonth(t.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(day, lastDay));
  return t.getTime();
}

function emailList(raw: unknown, where: string): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error(prefix(where, " must be a list of emails"));
  return raw.map((e, i) => {
    if (typeof e !== "string" || !EMAIL_RE.test(e.trim())) throw new Error(prefix(`${where}[${i}]`, " is not an email"));
    return e.trim().toLowerCase();
  });
}

function slugList(raw: unknown, where: string, check: (s: string) => boolean = isSafeSlug): string[] {
  if (raw === undefined) return [];
  const list = typeof raw === "string" ? [raw] : raw;
  if (!Array.isArray(list)) throw new Error(prefix(where, " must be a name or a list of names"));
  return list.map((s, i) => {
    if (typeof s !== "string" || !check(s.trim())) throw new Error(prefix(`${where}[${i}]`, ` is not a valid name: ${JSON.stringify(s)}`));
    return s.trim();
  });
}

function positiveInt(raw: unknown, where: string): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) throw new Error(prefix(where, " must be a whole number, 1 or more"));
  return raw;
}

function money(raw: unknown, where: string): number | undefined {
  if (raw === undefined) return undefined;
  // Compare with a tolerance: 19.99 * 100 is 1998.9999999999998 in floating point.
  if (typeof raw !== "number" || !(raw > 0) || Math.abs(Math.round(raw * 100) - raw * 100) > 1e-6) {
    throw new Error(prefix(where, " must be a positive amount with at most 2 decimals, e.g. 20 or 19.99"));
  }
  return Math.round(raw * 100);
}

function percentValue(raw: unknown, where: string): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "number" || !(raw > 0) || raw > 100) throw new Error(prefix(where, " must be a percent between 0 and 100"));
  return raw;
}

/** Validates one parsed discounts.yaml (any part may be missing). */
export function validateDiscountsContent(raw: unknown): DiscountsConfig {
  if (raw === null || raw === undefined) return { ...EMPTY_DISCOUNTS };
  if (!isObj(raw)) throw new Error(prefix("", "root must be a mapping"));

  const groups: Record<string, GroupSpec> = {};
  if (raw.groups != null) {  // null: the key is present but empty
    if (!isObj(raw.groups)) throw new Error(prefix("groups", " must be a mapping of group name to members"));
    for (const [name, spec] of Object.entries(raw.groups)) {
      if (!ID_RE.test(name)) throw new Error(prefix(`groups.${name}`, " name must be lowercase letters, digits and hyphens"));
      if (!isObj(spec)) throw new Error(prefix(`groups.${name}`, " must be a mapping (emails / offerings / file)"));
      const files = slugList(spec.file ?? spec.files, `groups.${name}.file`, (f) => /^[A-Za-z0-9][A-Za-z0-9_./-]*\.ya?ml$/.test(f) && !f.split("/").includes(".."));
      groups[name] = {
        emails: emailList(spec.emails, `groups.${name}.emails`),
        offerings: slugList(spec.offerings, `groups.${name}.offerings`),
        files,
      };
    }
  }

  const limits: DiscountLimits = {};
  if (raw.limits != null) {  // null: the key is present but empty
    if (!isObj(raw.limits)) throw new Error(prefix("limits", " must be a mapping"));
    limits.maxPercent = percentValue(raw.limits.maxPercent, "limits.maxPercent");
    limits.maxAmountMinor = money(raw.limits.maxAmount, "limits.maxAmount");
    limits.minPriceMinor = money(raw.limits.minPrice, "limits.minPrice");
    if (limits.minPriceMinor !== undefined && limits.minPriceMinor < STRIPE_MIN_MINOR) {
      throw new Error(prefix("limits.minPrice", " must be at least 0.50 (Stripe's minimum charge)"));
    }
    for (const k of Object.keys(limits) as (keyof DiscountLimits)[]) if (limits[k] === undefined) delete limits[k];
  }

  const discounts: DiscountRule[] = [];
  const seenIds = new Set<string>();
  const seenCodes = new Set<string>();
  if (raw.discounts != null) {  // null: the key is present but empty
    if (!Array.isArray(raw.discounts)) throw new Error(prefix("discounts", " must be a list"));
    raw.discounts.forEach((d, i) => {
      const w = `discounts[${i}]`;
      if (!isObj(d)) throw new Error(prefix(w, " must be a mapping"));
      if (typeof d.id !== "string" || !ID_RE.test(d.id)) throw new Error(prefix(`${w}.id`, " is required: lowercase letters, digits and hyphens"));
      // Reserved for the referral discount (lib/referral-rewards.ts), so uses and reports stay apart.
      if (d.id.startsWith("credit-")) throw new Error(prefix(`${w}.id`, ' ids starting with "credit-" are reserved for credits (Admin → Enrollments)'));
      if (d.id === "referral") throw new Error(prefix(`${w}.id`, ' "referral" is reserved for referral links (config/referrals.yaml)'));
      if (seenIds.has(d.id)) throw new Error(prefix(`${w}.id`, ` "${d.id}" is used twice`));
      seenIds.add(d.id);
      const rule: DiscountRule = {
        id: d.id,
        label: typeof d.label === "string" && d.label.trim() ? d.label.trim().slice(0, 80) : d.id,
        who: { everyone: true },
        offerings: "all",
        exclusive: false,
      };
      if (d.code !== undefined) {
        const code = typeof d.code === "string" ? normalizeCode(d.code) : "";
        if (!CODE_RE.test(code)) throw new Error(prefix(`${w}.code`, " must be 4-64 letters, digits, - or _"));
        if (seenCodes.has(code)) throw new Error(prefix(`${w}.code`, ` "${code}" is used twice`));
        seenCodes.add(code);
        rule.code = code;
      }
      rule.percent = percentValue(d.percent, `${w}.percent`);
      rule.amountMinor = money(d.amount, `${w}.amount`);
      if (rule.percent === undefined && rule.amountMinor === undefined) throw new Error(prefix(w, " needs percent or amount (or both)"));
      if (rule.percent === undefined) delete rule.percent;
      if (rule.amountMinor === undefined) delete rule.amountMinor;

      if (d.who === undefined || d.who === "everyone") {
        rule.who = { everyone: true };
      } else if (isObj(d.who)) {
        const emails = emailList(d.who.email !== undefined ? [d.who.email] : d.who.emails, `${w}.who.emails`);
        const groupNames = slugList(d.who.group ?? d.who.groups, `${w}.who.groups`, (s) => ID_RE.test(s));
        for (const g of groupNames) if (!(g in groups)) throw new Error(prefix(`${w}.who`, ` group "${g}" is not defined under groups:`));
        if (!emails.length && !groupNames.length) throw new Error(prefix(`${w}.who`, " needs email(s) or group(s), or use who: everyone"));
        rule.who = { emails, groups: groupNames };
      } else {
        throw new Error(prefix(`${w}.who`, ' must be "everyone" or a mapping with email(s) / group(s)'));
      }
      if (d.offerings !== undefined && d.offerings !== "all") rule.offerings = slugList(d.offerings, `${w}.offerings`);

      if (d.from !== undefined) {
        const ms = asTimeMs(d.from, false);
        if (ms === null) throw new Error(prefix(`${w}.from`, " must be a date or a date-time with an offset"));
        rule.startsMs = ms;
      }
      if (d.until !== undefined && d.validFor !== undefined) throw new Error(prefix(w, " use until or validFor, not both"));
      if (d.until !== undefined) {
        const ms = asTimeMs(d.until, true);
        if (ms === null) throw new Error(prefix(`${w}.until`, " must be a date or a date-time with an offset"));
        rule.endsMs = ms;
      }
      if (d.validFor !== undefined) {
        const dur = parseDuration(d.validFor);
        if (!dur) throw new Error(prefix(`${w}.validFor`, ' must be a length like "2 days" or "1 month"'));
        if (rule.startsMs === undefined) throw new Error(prefix(`${w}.validFor`, " needs from: (the moment it starts counting)"));
        rule.endsMs = addDurationMs(rule.startsMs, dur);
      }
      if (rule.startsMs !== undefined && rule.endsMs !== undefined && rule.endsMs <= rule.startsMs) {
        throw new Error(prefix(w, " ends before it starts"));
      }
      rule.maxUses = positiveInt(d.maxUses, `${w}.maxUses`);
      rule.maxUsesPerUser = positiveInt(d.maxUsesPerUser, `${w}.maxUsesPerUser`);
      if (rule.maxUses === undefined) delete rule.maxUses;
      if (rule.maxUsesPerUser === undefined) delete rule.maxUsesPerUser;
      if (d.exclusive !== undefined) {
        if (typeof d.exclusive !== "boolean") throw new Error(prefix(`${w}.exclusive`, " must be true or false"));
        rule.exclusive = d.exclusive;
      }
      discounts.push(rule);
    });
  }
  return { groups, limits, discounts };
}

/** Several discounts.yaml files of one customer (one per source): groups and rules combine, the strictest limits win. */
export function mergeDiscountsConfigs(configs: readonly DiscountsConfig[]): DiscountsConfig {
  const out: DiscountsConfig = { groups: {}, limits: {}, discounts: [] };
  const ids = new Set<string>();
  const codes = new Set<string>();
  for (const c of configs) {
    for (const [name, g] of Object.entries(c.groups)) {
      const cur = out.groups[name] ?? { emails: [], offerings: [], files: [] };
      out.groups[name] = {
        emails: [...new Set([...cur.emails, ...g.emails])],
        offerings: [...new Set([...cur.offerings, ...g.offerings])],
        files: [...cur.files, ...g.files],
      };
    }
    for (const d of c.discounts) {
      if (ids.has(d.id)) throw new Error(`discounts.yaml: discount id "${d.id}" is defined in two files`);
      if (d.code && codes.has(d.code)) throw new Error(`discounts.yaml: code "${d.code}" is defined in two files`);
      ids.add(d.id);
      if (d.code) codes.add(d.code);
      out.discounts.push(d);
    }
    const l = c.limits;
    if (l.maxPercent !== undefined) out.limits.maxPercent = Math.min(out.limits.maxPercent ?? 100, l.maxPercent);
    if (l.maxAmountMinor !== undefined) out.limits.maxAmountMinor = Math.min(out.limits.maxAmountMinor ?? Infinity, l.maxAmountMinor);
    if (l.minPriceMinor !== undefined) out.limits.minPriceMinor = Math.max(out.limits.minPriceMinor ?? 0, l.minPriceMinor);
  }
  return out;
}

/** What the engine needs to know about the buyer and past uses. */
export type QuoteContext = {
  offeringSlug: string;
  listMinor: number;
  email: string | null;
  /** Groups the buyer belongs to (resolved by the loader). */
  groups: ReadonlySet<string>;
  /** Codes the buyer entered (any case). */
  codes: readonly string[];
  nowMs: number;
  /** Paid uses so far: by discount id, and by `${id}|${email}`. */
  usesById: ReadonlyMap<string, number>;
  usesByIdAndEmail: ReadonlyMap<string, number>;
};

export type AppliedDiscount = { id: string; label: string; code?: string; percent?: number; amountMinor?: number; savedMinor: number };

export type Quote = {
  listMinor: number;
  totalMinor: number;
  discountMinor: number;
  applied: AppliedDiscount[];
  /** Entered codes that matched no discount available to this buyer, for this offering, now. */
  invalidCodes: string[];
};

/** Whether a rule is available to this buyer now (ignoring whether its code was entered). */
export function ruleAvailable(rule: DiscountRule, ctx: QuoteContext): boolean {
  if (rule.offerings !== "all" && !rule.offerings.includes(ctx.offeringSlug)) return false;
  if (rule.startsMs !== undefined && ctx.nowMs < rule.startsMs) return false;
  if (rule.endsMs !== undefined && ctx.nowMs >= rule.endsMs) return false;
  if (!("everyone" in rule.who && rule.who.everyone)) {
    const who = rule.who as { emails: string[]; groups: string[] };
    const email = ctx.email?.toLowerCase();
    const listed = email !== undefined && who.emails.includes(email);
    if (!listed && !who.groups.some((g) => ctx.groups.has(g))) return false;
  }
  if (rule.maxUses !== undefined && (ctx.usesById.get(rule.id) ?? 0) >= rule.maxUses) return false;
  if (rule.maxUsesPerUser !== undefined) {
    if (!ctx.email) return false;
    if ((ctx.usesByIdAndEmail.get(`${rule.id}|${ctx.email.toLowerCase()}`) ?? 0) >= rule.maxUsesPerUser) return false;
  }
  return true;
}

/**
 * Price after a set of discounts: percents add up and apply first, then fixed amounts, then the
 * limits (max percent, max amount) and the minimum price. Each step favors the buyer; the limits
 * only ever cap the total discount.
 */
export function priceWith(rules: readonly DiscountRule[], listMinor: number, limits: DiscountLimits): { totalMinor: number; applied: AppliedDiscount[] } {
  const percent = Math.min(100, rules.reduce((s, r) => s + (r.percent ?? 0), 0));
  const fixed = rules.reduce((s, r) => s + (r.amountMinor ?? 0), 0);
  let discount = Math.round((listMinor * percent) / 100) + fixed;
  if (limits.maxPercent !== undefined) discount = Math.min(discount, Math.round((listMinor * limits.maxPercent) / 100));
  if (limits.maxAmountMinor !== undefined) discount = Math.min(discount, limits.maxAmountMinor);
  const floor = Math.max(limits.minPriceMinor ?? DEFAULT_MIN_PRICE_MINOR, STRIPE_MIN_MINOR);
  const total = Math.max(Math.min(listMinor, floor), listMinor - discount);

  // Attribute the actual saving to each rule (percents first, then amounts), for receipts and reports.
  let left = listMinor - total;
  const applied: AppliedDiscount[] = [];
  for (const r of [...rules].sort((a, b) => Number(b.percent !== undefined) - Number(a.percent !== undefined))) {
    const want = Math.round((listMinor * (r.percent ?? 0)) / 100) + (r.amountMinor ?? 0);
    const saved = Math.min(want, left);
    left -= saved;
    applied.push({
      id: r.id,
      label: r.label,
      ...(r.code ? { code: r.code } : {}),
      ...(r.percent !== undefined ? { percent: r.percent } : {}),
      ...(r.amountMinor !== undefined ? { amountMinor: r.amountMinor } : {}),
      savedMinor: saved,
    });
  }
  return { totalMinor: total, applied };
}

/**
 * The best price for this buyer: every available automatic discount plus every discount whose code
 * they entered. Non-exclusive discounts stack; an exclusive one is used alone if that is cheaper.
 */
export function quote(config: DiscountsConfig, ctx: QuoteContext): Quote {
  const entered = [...new Set(ctx.codes.map(normalizeCode).filter(Boolean))];
  const eligible = config.discounts.filter((r) => ruleAvailable(r, ctx) && (!r.code || entered.includes(r.code)));
  const usableCodes = new Set(eligible.map((r) => r.code).filter(Boolean));
  const invalidCodes = entered.filter((c) => !usableCodes.has(c));

  const candidates: DiscountRule[][] = [eligible.filter((r) => !r.exclusive), ...eligible.filter((r) => r.exclusive).map((r) => [r])];
  let best = { totalMinor: ctx.listMinor, applied: [] as AppliedDiscount[] };
  for (const set of candidates) {
    if (!set.length) continue;
    const p = priceWith(set, ctx.listMinor, config.limits);
    if (p.totalMinor < best.totalMinor) best = p;
  }
  const applied = best.applied.filter((a) => a.savedMinor > 0);
  return { listMinor: ctx.listMinor, totalMinor: best.totalMinor, discountMinor: ctx.listMinor - best.totalMinor, applied, invalidCodes };
}

/** Codes from a query string or form: "A,B", ["A", "B c"]. At most 5, each at most 64 characters. */
export function parseCodesInput(raw: unknown): string[] {
  const parts = (Array.isArray(raw) ? raw : [raw]).flatMap((v) => (typeof v === "string" ? v.split(/[\s,]+/) : []));
  return [...new Set(parts.map(normalizeCode).filter((c) => c.length > 0 && c.length <= 64))].slice(0, 5);
}
