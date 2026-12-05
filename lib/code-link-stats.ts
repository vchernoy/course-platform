/**
 * Counters for discount-code links, `/p/<course>?code=WINTER10`, in the same Upstash Redis as the
 * referral counters (lib/referral-stats.ts). Only codes configured in discounts.yaml for the course
 * are counted, so made-up codes in links can't fill the store. No personal data: per course and
 * code, link opens, a HyperLogLog of anonymous browser ids, the referring sites' host names, and
 * hashed account ids of people who saw the code while signed in. Paid uses come from the payments
 * themselves (lib/enrollments-report.ts), not from here.
 *
 *   ap:code:<course>              set of codes with activity
 *   ap:code:<course>:<CODE>       hash: opens, signedIn
 *   ap:code:<course>:<CODE>:v     HyperLogLog of browser ids
 *   ap:code:<course>:<CODE>:s     hash: referring host -> opens
 *   ap:code:<course>:<CODE>:u     set of hashed account ids counted as signedIn
 */
import { createHash } from "node:crypto";
import type { StatsStore } from "@/lib/referral-stats";
import type { DiscountRule } from "@/lib/discounts";
import { normalizeCode } from "@/lib/discounts";

const MAX_SOURCES = 50;
const CODE_RE = /^[A-Z0-9_-]{4,64}$/;
const key = (offering: string, code: string) => `ap:code:${offering}:${code}`;

/** Codes of discounts.yaml that can apply to this course (any buyer, any date). */
export function configuredCodes(discounts: readonly DiscountRule[], offering: string): Set<string> {
  const out = new Set<string>();
  for (const d of discounts) {
    if (!d.code) continue;
    if (d.offerings !== "all" && !d.offerings.includes(offering)) continue;
    out.add(normalizeCode(d.code));
  }
  return out;
}

/** The codes of a link worth counting: well-formed and configured for the course. */
export function countableCodes(raw: readonly string[], configured: ReadonlySet<string>): string[] {
  return [...new Set(raw.map(normalizeCode))].filter((c) => CODE_RE.test(c) && configured.has(c));
}

export type CodeVisit = {
  /** A browser opened the link (not a visit that came back from sign-in or the Apply button). */
  open: boolean;
  visitorId: string | null;
  source: string;
  /** Clerk user id when signed in. */
  userId: string | null;
};

export async function recordCodeVisit(store: StatsStore, offering: string, code: string, visit: CodeVisit): Promise<void> {
  const k = key(offering, code);
  // Reads first, then all writes at once: every started request is awaited together, so a Redis
  // outage rejects this call (caught by the caller) instead of leaving a rejection unhandled.
  const sources = visit.open ? await store.hgetall<Record<string, number>>(`${k}:s`) : null;
  const account = visit.userId ? createHash("sha256").update(`ap-code:${visit.userId}`).digest("base64url").slice(0, 22) : null;
  const newAccount = account ? (await store.sadd(`${k}:u`, account)) === 1 : false;
  const host = !sources || Object.hasOwn(sources, visit.source) || Object.keys(sources).length < MAX_SOURCES ? visit.source : "other";
  await Promise.all([
    store.sadd(`ap:code:${offering}`, code),
    ...(visit.open ? [store.hincrby(k, "opens", 1), store.hincrby(`${k}:s`, host, 1)] : []),
    ...(visit.open && visit.visitorId ? [store.pfadd(`${k}:v`, visit.visitorId)] : []),
    ...(newAccount ? [store.hincrby(k, "signedIn", 1)] : []),
  ]);
}

export type CodeLinkStats = { code: string; opens: number; people: number; signedIn: number; sources: Record<string, number> };

/** Every code with activity on this course, most opens first. */
export async function readCodeStats(store: StatsStore, offering: string): Promise<CodeLinkStats[]> {
  const codes = ((await store.smembers(`ap:code:${offering}`)) ?? []).filter((c) => CODE_RE.test(c));
  const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const rows = await Promise.all(
    codes.map(async (code) => {
      const k = key(offering, code);
      const [h, people, sources] = await Promise.all([
        store.hgetall<Record<string, number | string>>(k),
        store.pfcount(`${k}:v`),
        store.hgetall<Record<string, number | string>>(`${k}:s`),
      ]);
      const src: Record<string, number> = {};
      for (const [host, n] of Object.entries(sources ?? {})) src[host] = num(n);
      return { code, opens: num(h?.opens), people: num(people), signedIn: num(h?.signedIn), sources: src };
    })
  );
  return rows.sort((a, b) => b.opens - a.opens || a.code.localeCompare(b.code));
}

export type CodeLinkRow = CodeLinkStats & { paid: number };

/**
 * The admin table: link counters joined with paid uses of each code on this course (payments that
 * aren't refunded, typed or from a link). Codes paid for but never opened from a link show too.
 */
export function codeLinkRows(
  stats: readonly CodeLinkStats[],
  records: readonly { offering: string; codes?: string[]; refund?: unknown }[],
  offering: string
): CodeLinkRow[] {
  const paid = new Map<string, number>();
  for (const r of records) {
    if (r.offering !== offering || r.refund) continue;
    for (const c of new Set((r.codes ?? []).map(normalizeCode))) paid.set(c, (paid.get(c) ?? 0) + 1);
  }
  const rows: CodeLinkRow[] = stats.map((s) => ({ ...s, paid: paid.get(s.code) ?? 0 }));
  for (const [code, n] of paid) {
    if (!rows.some((r) => r.code === code)) rows.push({ code, opens: 0, people: 0, signedIn: 0, sources: {}, paid: n });
  }
  return rows;
}
