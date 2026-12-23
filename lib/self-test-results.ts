/**
 * Saved self-test results (#18): each student's last score per self-test, under `selftests` in the
 * person's state (Upstash Redis, or Clerk privateMetadata without it: lib/user-state.ts), so they
 * see "Last time: 4 of 5" and owners see a report. Answers themselves
 * aren't stored, only the score.
 *
 *   selftests: { <offering>: { <self-test id>: [score, total, day] } }
 *
 * The id is a hash of the self-test's validated content: editing the questions starts a new one
 * (old scores no longer match). `day` counts days since 1970-01-01 UTC. The oldest results go first
 * once a person's results reach the budget of the store they are in (selfTestBudget): what is
 * dropped shows as not taken yet on the course page (#331).
 */
import { createHash } from "node:crypto";

export type SelfTestResult = { score: number; total: number; day: number };
export type SelfTestResults = Record<string, Record<string, SelfTestResult>>;
type Stored = Record<string, Record<string, [number, number, number]>>;

/** In Clerk metadata, which holds 8 KB in all, most of it progress: about 45 results. */
export const SELFTEST_BUDGET_BYTES = 1200;
/**
 * In Redis: about 450 results, over all of a person's courses. Still a limit, so the daily backup
 * file and the owners' report, which read everyone's results, stay small.
 */
export const SELFTEST_REDIS_BUDGET_BYTES = 12_000;

export function selfTestBudget(backend: "redis" | "clerk"): number {
  return backend === "redis" ? SELFTEST_REDIS_BUDGET_BYTES : SELFTEST_BUDGET_BYTES;
}

const ID_RE = /^[0-9a-f]{10}$/;

/** Stable id of a self-test from its validated JSON (what the remark plugin passes as `data`). */
export function selfTestId(dataJson: string): string {
  return createHash("sha256").update(dataJson).digest("hex").slice(0, 10);
}

export function isSelfTestId(v: unknown): v is string {
  return typeof v === "string" && ID_RE.test(v);
}

export function dayNumber(nowMs: number): number {
  return Math.floor(nowMs / 86_400_000);
}

function validResult(v: unknown): v is [number, number, number] {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    v.every((n) => Number.isInteger(n) && n >= 0) &&
    (v[1] as number) >= 1 &&
    (v[1] as number) <= 50 &&
    (v[0] as number) <= (v[1] as number)
  );
}

/** What's stored, tolerating anything malformed (dropped). */
export function parseSelfTestResults(raw: unknown): SelfTestResults {
  const out: SelfTestResults = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [offering, tests] of Object.entries(raw as Record<string, unknown>)) {
    if (!tests || typeof tests !== "object" || Array.isArray(tests)) continue;
    for (const [id, v] of Object.entries(tests as Record<string, unknown>)) {
      if (!ID_RE.test(id) || !validResult(v)) continue;
      if (!Object.hasOwn(out, offering)) out[offering] = {};
      out[offering]![id] = { score: v[0], total: v[1], day: v[2] };
    }
  }
  return out;
}

function toStored(r: SelfTestResults): Stored {
  return Object.fromEntries(Object.entries(r).map(([o, tests]) => [o, Object.fromEntries(Object.entries(tests).map(([id, x]) => [id, [x.score, x.total, x.day]]))]));
}

/**
 * The metadata patch to write after a new result. Oldest results are dropped until everything fits
 * the budget; the new one always stays. The patch deep-merges (lib/user-state.ts mergePatch, as Clerk
 * metadata does), so dropped entries are named with null (a whole offering, or one id inside a kept offering).
 */
export function withResult(
  stored: unknown,
  offering: string,
  id: string,
  result: SelfTestResult,
  budget = SELFTEST_BUDGET_BYTES
): Record<string, Record<string, [number, number, number] | null> | null> {
  const next: SelfTestResults = parseSelfTestResults(stored);
  // Own keys only: an offering slug like "constructor" is just a key.
  if (!Object.hasOwn(next, offering)) next[offering] = {};
  next[offering]![id] = result;
  // Within budget: patch only this score, so a save from another tab (which read the same snapshot)
  // can't be undone by this one. Only an eviction rewrites more.
  if (JSON.stringify(toStored(next)).length <= budget) return { [offering]: { [id]: [result.score, result.total, result.day] } };
  const others = Object.entries(next)
    .flatMap(([o, tests]) => Object.entries(tests).map(([i, x]) => ({ o, i, x })))
    .filter((e) => !(e.o === offering && e.i === id))
    .sort((a, b) => a.x.day - b.x.day);
  while (JSON.stringify(toStored(next)).length > budget && others.length) {
    const drop = others.shift()!;
    delete next[drop.o]![drop.i];
    if (Object.keys(next[drop.o]!).length === 0) delete next[drop.o];
  }
  const patch: Record<string, Record<string, [number, number, number] | null> | null> = toStored(next);
  const raw = stored && typeof stored === "object" && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {};
  for (const [o, tests] of Object.entries(raw)) {
    if (!Object.hasOwn(patch, o)) {
      patch[o] = null;
      continue;
    }
    if (tests && typeof tests === "object" && !Array.isArray(tests)) {
      for (const i of Object.keys(tests)) if (!Object.hasOwn(patch[o]!, i)) patch[o]![i] = null;
    }
  }
  return patch;
}

export type SelfTestReportRow = { id: string; students: number; averagePercent: number; perfect: number; lastDay: number };

/** Per self-test across students: how many saved a result, their average score, how many got all right. */
export function selfTestReport(perStudent: readonly SelfTestResults[], offering: string): Map<string, SelfTestReportRow> {
  const acc = new Map<string, { n: number; pct: number; perfect: number; last: number }>();
  for (const r of perStudent) {
    for (const [id, x] of Object.entries(Object.hasOwn(r, offering) ? r[offering]! : {})) {
      const a = acc.get(id) ?? { n: 0, pct: 0, perfect: 0, last: 0 };
      a.n++;
      a.pct += x.score / x.total;
      if (x.score === x.total) a.perfect++;
      a.last = Math.max(a.last, x.day);
      acc.set(id, a);
    }
  }
  return new Map([...acc].map(([id, a]) => [id, { id, students: a.n, averagePercent: Math.round((a.pct / a.n) * 100), perfect: a.perfect, lastDay: a.last }]));
}

/** One offering's results, own keys only (a slug like "constructor" is just a key). */
export function resultsFor(results: SelfTestResults, offering: string): Record<string, SelfTestResult> {
  return Object.hasOwn(results, offering) ? results[offering]! : {};
}
