/**
 * Watchdog for paid enrollments that were recorded but never went live. The Stripe webhook commits
 * `config/enrollments/<yyyy-mm>/<checkout>.yaml` to the customer's users repository on GitHub; the
 * site only sees it after the next deploy (the scheduled redeploy, docs/content-sources.md). Until
 * then the buyer has a 6-hour, one-browser pass (lib/paid-access-grant.ts). If the redeploy workflow
 * or the deploy fails, nobody would notice until a buyer is locked out, so
 * app/api/cron/enrollments-live (see LiveCheckMode for who calls it) compares the records on GitHub with the ones in this deployment
 * and alerts the owner when one is older than LIVE_AFTER_MS and still missing here.
 *
 * Small on GitHub: one listing per month folder (this month and the previous one), and a read only
 * of the files missing here (to learn their payment time; at most MAX_READS per run). Read-only.
 * A no-op for customers whose enrollments go to a folder, or whose token is not set.
 * Alerts carry checkout session ids and counts, never an email.
 */
import type { Alert } from "@/lib/alerts";
import { parseYaml } from "@/lib/parse-yaml";
import { enrollmentsSource, loadSourcesConfig } from "@/lib/sources";

type Fetch = typeof fetch;
type Env = Record<string, string | undefined>;

/** A recorded payment should be live by then (redeploy every 15 min + a build). */
export const LIVE_AFTER_MS = 45 * 60_000;
/**
 * Two callers, stateless dedupe by payment age (there is no store to remember sent alerts):
 * - "frequent": the redeploy workflow (every 15 min) calls the route with ?mode=frequent. It alerts
 *   only while some overdue payment is 45–75 minutes old, so about twice per stuck payment.
 * - "daily": the Vercel schedule (once a day; Hobby allows no more). The backstop when GitHub has
 *   disabled the workflow: it alerts for every payment overdue and paid within the last 48 hours,
 *   so about once a day for up to 2 days per stuck payment.
 * The alert lists every payment overdue and paid within the last 48 hours.
 */
export type LiveCheckMode = "frequent" | "daily";
export const FREQUENT_WINDOW_END_MS = 75 * 60_000;
export const DAILY_WINDOW_END_MS = 48 * 3_600_000;

/** The mode from the request's ?mode= (anything but "frequent" is daily). */
export function liveCheckMode(value: string | null | undefined): LiveCheckMode {
  return value === "frequent" ? "frequent" : "daily";
}
const MAX_READS = 20;
const CONTENTS_LIMIT = 1000;
const FILE_RE = /^(cs_(?:test|live)_[A-Za-z0-9]{10,200})\.yaml$/;

export type LiveCheckDeps = {
  /** Checkout session ids of the enrollment records in this deployment (refunded ones included). */
  localSessions: (customer: string) => Iterable<string>;
  fetch?: Fetch;
  env?: Env;
  projectRoot?: string;
  now?: number;
};

/**
 * `minutes` since the record reached GitHub (its commit, or paidAt if later). `uncertain`: the commit
 * time could not be read, so `minutes` counts from paidAt and may overstate the delay.
 */
export type Overdue = { session: string; paidAt: string; minutes: number; uncertain?: true };

export type CustomerLiveCheck =
  | { customer: string; skipped: string }
  | {
      customer: string;
      listed: number;
      pending: number;
      overdue: Overdue[];
      /** Records missing here beyond the read cap (not checked this run); always alerted. */
      unchecked?: number;
      /** GitHub may omit further entries at the Contents limit. Their count is unknown. */
      incompleteMonths?: string[];
      error?: string;
    };

/** The current UTC month and the one before, as yyyy-mm. */
export function recentMonths(now: number): string[] {
  const d = new Date(now);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const prev = new Date(Date.UTC(y, m - 1, 1));
  return [d.toISOString().slice(0, 7), prev.toISOString().slice(0, 7)];
}

export async function checkCustomerEnrollmentsLive(customer: string, deps: LiveCheckDeps): Promise<CustomerLiveCheck> {
  const projectRoot = deps.projectRoot ?? process.cwd();
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now();
  const source = enrollmentsSource(customer, projectRoot);
  if (!source || source.type !== "github") return { customer, skipped: "enrollments are not written to GitHub" };
  const tokenEnv = source.enrollments?.tokenEnv;
  const token = tokenEnv ? env[tokenEnv]?.trim() : undefined;
  if (!token) return { customer, skipped: `enrollments token ${tokenEnv ?? "(none)"} is not set` };

  const headers = { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "course-platform" };
  const ref = source.ref ? `?ref=${encodeURIComponent(source.ref)}` : "";
  const url = (relative: string) => {
    const repoPath = source.path ? `${source.path}/${relative}` : relative;
    return `https://api.github.com/repos/${source.repo}/contents/${repoPath.split("/").map(encodeURIComponent).join("/")}${ref}`;
  };
  /** When the file's latest commit was made (ms), or null when GitHub can't tell. Never throws. */
  const commitTime = async (relative: string): Promise<number | null> => {
    const repoPath = source.path ? `${source.path}/${relative}` : relative;
    const q = `path=${encodeURIComponent(repoPath)}${source.ref ? `&sha=${encodeURIComponent(source.ref)}` : ""}&per_page=1`;
    try {
      const res = await fetchImpl(`https://api.github.com/repos/${source.repo}/commits?${q}`, { headers, cache: "no-store" });
      if (!res.ok) return null;
      const list = (await res.json()) as { commit?: { committer?: { date?: string } } }[];
      const ms = Date.parse(Array.isArray(list) ? (list[0]?.commit?.committer?.date ?? "") : "");
      return Number.isFinite(ms) ? ms : null;
    } catch {
      return null;
    }
  };

  const local = new Set(deps.localSessions(customer));
  const missing: { session: string; file: string }[] = [];
  const incompleteMonths: string[] = [];
  let listed = 0;
  try {
    for (const month of recentMonths(now)) {
      const dir = `config/enrollments/${month}`;
      const res = await fetchImpl(url(dir), { headers, cache: "no-store" });
      if (res.status === 404) continue;
      if (!res.ok) throw new Error(`GitHub listing of ${month} failed (HTTP ${res.status})`);
      const entries = (await res.json()) as { name?: string; type?: string }[];
      // The cap applies to all entries, including unrelated files and folders.
      if (Array.isArray(entries) && entries.length >= CONTENTS_LIMIT) incompleteMonths.push(month);
      for (const e of Array.isArray(entries) ? entries : []) {
        const m = e.type === "file" && e.name ? FILE_RE.exec(e.name) : null;
        if (!m) continue;
        listed++;
        if (!local.has(m[1]!)) missing.push({ session: m[1]!, file: `${dir}/${e.name}` });
      }
    }
  } catch (e) {
    return { customer, listed, ...(incompleteMonths.length ? { incompleteMonths } : {}), pending: 0, overdue: [], error: e instanceof Error ? e.message : String(e) };
  }

  const overdue: Overdue[] = [];
  let pending = 0;
  let error: string | undefined;
  // The current month's folder is listed first, so the newest (likeliest still alertable) are read first.
  for (const { session, file } of missing.slice(0, MAX_READS)) {
    try {
      const res = await fetchImpl(url(file), { headers: { ...headers, accept: "application/vnd.github.raw" }, cache: "no-store" });
      if (res.status === 404) continue; // removed since the listing
      if (!res.ok) throw new Error(`GitHub read of ${session} failed (HTTP ${res.status})`);
      let paidAt: unknown;
      try {
        paidAt = (parseYaml(await res.text()) as { paidAt?: unknown } | null)?.paidAt;
      } catch {
        // Not the parser's message: it may quote the file (an email).
        throw new Error(`${session} is not valid YAML`);
      }
      const paidMs = typeof paidAt === "string" ? Date.parse(paidAt) : NaN;
      if (!Number.isFinite(paidMs)) throw new Error(`${session} has no valid paidAt`);
      // Age counts from when the record reached GitHub: paidAt is Stripe's event time, and a webhook
      // retry can write the record hours later. Looked up only when paidAt alone says overdue. Unknown
      // commit time → paidAt, marked uncertain (not alerted in frequent mode).
      const committedMs = now - paidMs >= LIVE_AFTER_MS ? await commitTime(file) : paidMs;
      const age = now - Math.max(paidMs, committedMs ?? 0);
      if (age >= LIVE_AFTER_MS) {
        overdue.push({ session, paidAt: paidAt as string, minutes: Math.floor(age / 60_000), ...(committedMs === null ? { uncertain: true as const } : {}) });
      } else pending++;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  const unchecked = Math.max(0, missing.length - MAX_READS);
  return { customer, listed, ...(incompleteMonths.length ? { incompleteMonths } : {}), pending, overdue, ...(unchecked ? { unchecked } : {}), ...(error ? { error } : {}) };
}

/** Checks every customer in sources.yaml (sequentially; usually one). */
export async function checkEnrollmentsLive(deps: LiveCheckDeps): Promise<CustomerLiveCheck[]> {
  const out: CustomerLiveCheck[] = [];
  for (const c of loadSourcesConfig(deps.projectRoot ?? process.cwd()).customers) out.push(await checkCustomerEnrollmentsLive(c.id, deps));
  return out;
}

/** One alert for the run, or null (see LiveCheckMode). Session ids only. */
export function liveCheckAlert(results: readonly CustomerLiveCheck[], mode: LiveCheckMode): Alert | null {
  const overdue = results
    .flatMap((r) => ("overdue" in r ? r.overdue.map((o) => ({ ...o, customer: r.customer })) : []))
    .filter((o) => o.minutes * 60_000 < DAILY_WINDOW_END_MS);
  // More missing records than one run reads: the pipeline is broken whatever their ages, and the ones
  // not read could be new stuck payments, so this alerts in both modes.
  const overflow = results.flatMap((r) => ("unchecked" in r && r.unchecked ? [{ customer: r.customer, missing: r.unchecked + MAX_READS }] : []));
  const due =
    overflow.length > 0 || (mode === "daily" ? overdue.length > 0 : overdue.some((o) => !o.uncertain && o.minutes * 60_000 < FREQUENT_WINDOW_END_MS));
  const capped = results.flatMap((r) =>
    "incompleteMonths" in r ? (r.incompleteMonths ?? []).map((month) => `${r.customer}/${month}`) : []
  );
  const coverage = capped.length
    ? { "Incomplete check": `GitHub reached its ${CONTENTS_LIMIT}-entry listing limit for ${capped.join(", ")}. Compare the full month folders with the deployment.` }
    : {};
  if (!due) return capped.length ? { title: "Enrollment check incomplete", details: coverage } : null;
  overdue.sort((a, b) => b.minutes - a.minutes);
  const shown = overdue.slice(0, 10).map((o) => `${o.customer}/${o.session} (${o.uncertain ? "paid" : "recorded"} ${o.minutes} min ago)`);
  if (overdue.length > shown.length) shown.push(`+${overdue.length - shown.length} more`);
  return {
    title: "Paid enrollment not live yet",
    details: {
      ...coverage,
      "Missing on the site": String(overdue.length),
      Checkouts: shown.join(", "),
      "Not checked": overflow.length
        ? overflow.map((o) => `${o.customer}: ${o.missing} enrollment records are missing from the deployment; only ${MAX_READS} checked`).join("; ")
        : undefined,
      "What happens":
        "The record is in the users repository but not in the live deployment. The buyer's 6-hour pass works only in the browser they paid in. Check Vercel → Deployments and GitHub → Actions → \"Redeploy when content sources change\" (re-enable it if GitHub disabled it); run it with force to deploy now.",
    },
  };
}
