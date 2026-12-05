/**
 * Discounts and promo codes made by an owner in Admin → Enrollments → Promo codes and discounts.
 * One file per discount in the customer's enrollments source, `config/discount-codes/<id>.yaml`,
 * never overwritten; stopping one adds `config/discount-code-stops/<id>.yaml`. They work exactly
 * like the rules of config/discounts.yaml (lib/discounts.ts) and are loaded together with them
 * (lib/discounts-load.ts). Pure: no file access.
 */
import { isIsoCalendarDate } from "@/lib/dates";
import { validateDiscountsContent, type DiscountRule } from "@/lib/discounts";

export const DISCOUNT_CODES_DIR = "config/discount-codes";
export const DISCOUNT_CODE_STOPS_DIR = "config/discount-code-stops";

const ID_RE = /^code-[a-z0-9]{12}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAILS = 50;

/** A discount as written by the admin: the fields of a discounts.yaml rule, plus who made it and when. */
export type AdminDiscountCode = {
  id: string;
  label?: string;
  /** None: automatic (no code to type). */
  code?: string;
  percent?: number;
  /** In the course's currency, e.g. 30 or 19.99. */
  amount?: number;
  /** None: everyone (with the code, if there is one). */
  emails?: string[];
  offerings: "all" | string[];
  /** YYYY-MM-DD; `until` is the last day (inclusive, UTC). */
  from?: string;
  until?: string;
  maxUses?: number;
  maxUsesPerUser?: number;
  /** The course page it was made on. */
  fromOffering: string;
  createdAt: string;
  by: string;
  source: "platform";
};

export type DiscountCodeStop = { id: string; at: string; by: string; source: "platform" };

export function newDiscountCodeId(random: () => number = Math.random): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let s = "";
  for (let i = 0; i < 12; i++) s += chars[Math.floor(random() * chars.length)];
  return `code-${s}`;
}

export function discountCodePath(id: string): string {
  if (!ID_RE.test(id)) throw new Error(`unexpected discount code id ${JSON.stringify(id)}`);
  return `${DISCOUNT_CODES_DIR}/${id}.yaml`;
}

export function discountCodeStopPath(id: string): string {
  if (!ID_RE.test(id)) throw new Error(`unexpected discount code id ${JSON.stringify(id)}`);
  return `${DISCOUNT_CODE_STOPS_DIR}/${id}.yaml`;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : v instanceof Date ? v.toISOString() : "");
const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : str(v));
const isTimestamp = (s: string) => /^\d{4}-\d{2}-\d{2}T/.test(s) && !Number.isNaN(Date.parse(s));

/** The discounts.yaml rule this discount stands for (validated the same way). */
export function discountCodeRule(c: AdminDiscountCode): DiscountRule {
  const rule = {
    id: c.id,
    ...(c.label ? { label: c.label } : {}),
    ...(c.code ? { code: c.code } : {}),
    ...(c.percent !== undefined ? { percent: c.percent } : {}),
    ...(c.amount !== undefined ? { amount: c.amount } : {}),
    who: c.emails?.length ? { emails: c.emails } : "everyone",
    offerings: c.offerings,
    ...(c.from ? { from: c.from } : {}),
    ...(c.until ? { until: c.until } : {}),
    ...(c.maxUses !== undefined ? { maxUses: c.maxUses } : {}),
    ...(c.maxUsesPerUser !== undefined ? { maxUsesPerUser: c.maxUsesPerUser } : {}),
  };
  const parsed = validateDiscountsContent({ discounts: [rule] }).discounts[0];
  if (!parsed) throw new Error("no rule");
  return parsed;
}

export function validateDiscountCode(raw: unknown): AdminDiscountCode {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("discount code must be a mapping");
  const r = raw as Record<string, unknown>;
  const out: AdminDiscountCode = {
    id: str(r.id),
    offerings: r.offerings === "all" ? "all" : Array.isArray(r.offerings) ? r.offerings.map(str) : [],
    fromOffering: str(r.fromOffering),
    createdAt: str(r.createdAt),
    by: str(r.by).toLowerCase(),
    source: "platform",
  };
  if (!ID_RE.test(out.id)) throw new Error("id must be code-<12 letters or digits>");
  if (r.source !== "platform") throw new Error('source must be "platform"');
  if (!isTimestamp(out.createdAt)) throw new Error("createdAt must be a timestamp");
  if (!EMAIL_RE.test(out.by)) throw new Error("by is not an email address");
  if (out.offerings !== "all" && !out.offerings.length) throw new Error('offerings must be "all" or a list of course slugs');
  if (typeof r.label === "string" && r.label.trim()) out.label = r.label.trim().slice(0, 80);
  if (r.code !== undefined) out.code = str(r.code);
  if (r.percent !== undefined) out.percent = r.percent as number;
  if (r.amount !== undefined) out.amount = r.amount as number;
  if (r.emails !== undefined) {
    if (!Array.isArray(r.emails) || r.emails.length > MAX_EMAILS) throw new Error(`emails must be a list of at most ${MAX_EMAILS}`);
    out.emails = r.emails.map((e) => str(e).toLowerCase());
  }
  for (const k of ["from", "until"] as const) {
    if (r[k] === undefined) continue;
    if (!isIsoCalendarDate(day(r[k]))) throw new Error(`${k} must be YYYY-MM-DD`);
    out[k] = day(r[k]);
  }
  for (const k of ["maxUses", "maxUsesPerUser"] as const) if (r[k] !== undefined) out[k] = r[k] as number;
  // Everything else as for discounts.yaml (code format, percent or amount, emails, course slugs, dates).
  const rule = discountCodeRule(out);
  if (rule.code) out.code = rule.code;
  if (out.offerings !== "all" && !out.offerings.includes(out.fromOffering)) throw new Error("fromOffering must be one of offerings");
  return out;
}

const q = (s: string) => JSON.stringify(s);

export function serializeDiscountCode(c: AdminDiscountCode): string {
  validateDiscountCode(c);
  return [
    "# Written by the course platform (Admin → Enrollments → Promo codes and discounts). Works like a rule of discounts.yaml.",
    `id: ${c.id}`,
    ...(c.label ? [`label: ${q(c.label)}`] : []),
    ...(c.code ? [`code: ${q(c.code)}`] : []),
    ...(c.percent !== undefined ? [`percent: ${c.percent}`] : []),
    ...(c.amount !== undefined ? [`amount: ${c.amount}`] : []),
    ...(c.emails?.length ? [`emails: [${c.emails.map(q).join(", ")}]`] : []),
    `offerings: ${c.offerings === "all" ? "all" : `[${c.offerings.map(q).join(", ")}]`}`,
    ...(c.from ? [`from: "${c.from}"`] : []),
    ...(c.until ? [`until: "${c.until}"`] : []),
    ...(c.maxUses !== undefined ? [`maxUses: ${c.maxUses}`] : []),
    ...(c.maxUsesPerUser !== undefined ? [`maxUsesPerUser: ${c.maxUsesPerUser}`] : []),
    `fromOffering: ${q(c.fromOffering)}`,
    `createdAt: "${c.createdAt}"`,
    `by: ${q(c.by)}`,
    "source: platform",
    "",
  ].join("\n");
}

export function validateDiscountCodeStop(raw: unknown): DiscountCodeStop {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("stop must be a mapping");
  const r = raw as Record<string, unknown>;
  const out: DiscountCodeStop = { id: str(r.id), at: str(r.at), by: str(r.by).toLowerCase(), source: "platform" };
  if (!ID_RE.test(out.id)) throw new Error("id must be code-<12 letters or digits>");
  if (!isTimestamp(out.at)) throw new Error("at must be a timestamp");
  if (!EMAIL_RE.test(out.by)) throw new Error("by is not an email address");
  if (r.source !== "platform") throw new Error('source must be "platform"');
  return out;
}

export function serializeDiscountCodeStop(s: DiscountCodeStop): string {
  validateDiscountCodeStop(s);
  return [
    "# Written by the course platform: the discount with this id stops working from `at`.",
    `id: ${s.id}`,
    `at: "${s.at}"`,
    `by: ${q(s.by)}`,
    "source: platform",
    "",
  ].join("\n");
}

/** An admin-made discount as it works now: its rule (ending at the stop, if stopped). */
export type LoadedDiscountCode = AdminDiscountCode & { rule: DiscountRule; stoppedAt?: string };

/**
 * The rules to add to the customer's discounts: in creation order, skipping any whose id or code is
 * already taken (by discounts.yaml, or by an earlier one made at nearly the same time).
 */
export function activeDiscountCodes(
  codes: readonly AdminDiscountCode[],
  stops: readonly DiscountCodeStop[],
  taken: { ids: ReadonlySet<string>; codes: ReadonlySet<string> }
): { loaded: LoadedDiscountCode[]; skipped: { id: string; why: string }[] } {
  const stopAt = new Map<string, string>();
  for (const s of stops) {
    const prev = stopAt.get(s.id);
    if (!prev || s.at < prev) stopAt.set(s.id, s.at);
  }
  const ids = new Set(taken.ids);
  const used = new Set(taken.codes);
  const loaded: LoadedDiscountCode[] = [];
  const skipped: { id: string; why: string }[] = [];
  for (const c of [...codes].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))) {
    let rule: DiscountRule;
    try {
      rule = discountCodeRule(c);
    } catch (e) {
      skipped.push({ id: c.id, why: e instanceof Error ? e.message : String(e) });
      continue;
    }
    if (ids.has(rule.id)) {
      skipped.push({ id: c.id, why: "the id is used twice" });
      continue;
    }
    if (rule.code && used.has(rule.code)) {
      skipped.push({ id: c.id, why: `the code ${rule.code} is already used by another discount` });
      continue;
    }
    ids.add(rule.id);
    if (rule.code) used.add(rule.code);
    const stoppedAt = stopAt.get(c.id);
    if (stoppedAt) {
      const ms = Date.parse(stoppedAt);
      rule.endsMs = rule.endsMs === undefined ? ms : Math.min(rule.endsMs, ms);
      // A stop before the start: never works.
      if (rule.startsMs !== undefined && rule.endsMs <= rule.startsMs) rule.endsMs = rule.startsMs;
    }
    loaded.push({ ...c, rule, ...(stoppedAt ? { stoppedAt } : {}) });
  }
  return { loaded, skipped };
}
