/**
 * Access changes made by an owner in Admin → Enrollments → Student access: give someone access (add
 * or extend), close it, or move it to another email. One file per change in the customer's
 * enrollments source, `config/access-changes/<offering>/<id>.yaml`, never overwritten.
 *
 * The latest change for an email and an offering wins over every other way in (a payment, a
 * students.yaml row, a household place, a credit enrollment) that started before it. Anything that
 * starts after it (say, they buy the course again after access was closed) counts as usual, and the
 * most generous access wins as always. students.yaml rows have no date, so a change always wins over
 * them; edit the file instead to change those for good.
 */
import { isIsoCalendarDate } from "@/lib/dates";
import { isSafeSlug } from "@/lib/slug";

type RecordingGrant = { joined?: string; recordingsUntil?: string };

export const ACCESS_CHANGES_DIR = "config/access-changes";

const ID_RE = /^access-[a-z0-9]{12}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type AccessChange = {
  id: string;
  offering: string;
  email: string;
  /** grant: access from now (add or extend); end: no access from now. */
  action: "grant" | "end";
  /** grant: the last day (YYYY-MM-DD, inclusive); none: no end date. */
  until?: string;
  /**
   * grant: what opens their limited recordings (#37), copied from the access it replaces so an
   * extension or a move never shortens it (default: joined on the change's day).
   */
  recordings?: RecordingGrant[];
  at: string;
  /** The owner who made the change. */
  by: string;
  /** Why, in a few words (shown in the admin only). */
  reason?: "added" | "extended" | "closed" | "moved-from" | "moved-to";
  source: "platform";
};

export function newAccessChangeId(random: () => number = Math.random): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let s = "";
  for (let i = 0; i < 12; i++) s += chars[Math.floor(random() * chars.length)];
  return `access-${s}`;
}

export function accessChangePath(c: Pick<AccessChange, "id" | "offering">): string {
  if (!ID_RE.test(c.id)) throw new Error(`unexpected access change id ${JSON.stringify(c.id)}`);
  if (!isSafeSlug(c.offering)) throw new Error(`unexpected offering ${JSON.stringify(c.offering)}`);
  return `${ACCESS_CHANGES_DIR}/${c.offering}/${c.id}.yaml`;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : v instanceof Date ? v.toISOString() : "");
const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : str(v));
const MAX_GRANTS = 20;
const REASONS = new Set(["added", "extended", "closed", "moved-from", "moved-to"]);

export function validateAccessChange(raw: unknown): AccessChange {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("access change must be a mapping");
  const r = raw as Record<string, unknown>;
  const action = r.action;
  if (action !== "grant" && action !== "end") throw new Error('action must be "grant" or "end"');
  const out: AccessChange = { id: str(r.id), offering: str(r.offering), email: str(r.email).toLowerCase(), action, at: str(r.at), by: str(r.by).toLowerCase(), source: "platform" };
  if (!ID_RE.test(out.id)) throw new Error("id must be access-<12 letters or digits>");
  if (!isSafeSlug(out.offering)) throw new Error("offering must be a course slug");
  if (!EMAIL_RE.test(out.email)) throw new Error("email is not an email address");
  if (!EMAIL_RE.test(out.by)) throw new Error("by is not an email address");
  if (Number.isNaN(Date.parse(out.at)) || !/^\d{4}-\d{2}-\d{2}T/.test(out.at)) throw new Error("at must be a timestamp");
  if (r.source !== "platform") throw new Error('source must be "platform"');
  if (r.until !== undefined) {
    if (action !== "grant") throw new Error("until is only for action: grant");
    if (!isIsoCalendarDate(day(r.until))) throw new Error("until must be YYYY-MM-DD");
    out.until = day(r.until);
  }
  if (r.recordings !== undefined) {
    if (action !== "grant") throw new Error("recordings is only for action: grant");
    if (!Array.isArray(r.recordings) || r.recordings.length > MAX_GRANTS) throw new Error(`recordings must be a list of at most ${MAX_GRANTS}`);
    out.recordings = r.recordings.map((g) => {
      if (!g || typeof g !== "object" || Array.isArray(g)) throw new Error("each recordings entry must be a mapping");
      const e = g as Record<string, unknown>;
      const grant: RecordingGrant = {};
      for (const k of ["joined", "recordingsUntil"] as const) {
        if (e[k] === undefined) continue;
        if (!isIsoCalendarDate(day(e[k]))) throw new Error(`recordings ${k} must be YYYY-MM-DD`);
        grant[k] = day(e[k]);
      }
      return grant;
    });
  }
  if (r.reason !== undefined) {
    if (typeof r.reason !== "string" || !REASONS.has(r.reason)) throw new Error("reason is not one of added, extended, closed, moved-from, moved-to");
    out.reason = r.reason as AccessChange["reason"];
  }
  return out;
}

const q = (s: string) => JSON.stringify(s);

export function serializeAccessChange(c: AccessChange): string {
  validateAccessChange(c);
  return [
    "# Written by the course platform (Admin → Enrollments → Student access). The latest change for an email wins.",
    `id: ${c.id}`,
    `offering: ${q(c.offering)}`,
    `email: ${q(c.email)}`,
    `action: ${c.action}`,
    ...(c.until ? [`until: "${c.until}"`] : []),
    ...(c.recordings ? [`recordings: [${c.recordings.map((g) => `{ ${Object.entries(g).map(([k, v]) => `${k}: "${v}"`).join(", ")} }`.replace("{  }", "{}")).join(", ")}]`] : []),
    ...(c.reason ? [`reason: ${c.reason}`] : []),
    `at: "${c.at}"`,
    `by: ${q(c.by)}`,
    "source: platform",
    "",
  ].join("\n");
}

const key = (email: string, offering: string) => `${email.trim().toLowerCase()}\n${offering}`;

/** The latest change per email and offering (ties: the later id, so the result never depends on file order). */
export function latestAccessChanges(changes: readonly AccessChange[]): Map<string, AccessChange> {
  const out = new Map<string, AccessChange>();
  for (const c of changes) {
    const k = key(c.email, c.offering);
    const prev = out.get(k);
    if (!prev || c.at > prev.at || (c.at === prev.at && c.id > prev.id)) out.set(k, c);
  }
  return out;
}

/** The latest change for this email and offering, if any. */
export function accessChangeFor(latest: ReadonlyMap<string, AccessChange>, email: string, offering: string): AccessChange | undefined {
  return latest.get(key(email, offering));
}

/** A move to another email (accessMoves): when, and the new email. */
export type AccessMove = { at: string; to: string };

/**
 * Every "Move to another email", by the old email and offering, oldest first. A move writes a
 * `moved-to` grant and a `moved-from` end with the same offering, time and owner
 * (lib/access-actions.ts), so they are paired on those; a pair that isn't unique is left out (the
 * payment then stays put). Built from every change, not just the latest: later changes to either
 * email don't undo a move that happened.
 */
export function accessMoves(changes: readonly AccessChange[]): Map<string, AccessMove[]> {
  const pair = (c: AccessChange) => `${c.offering}\n${c.at}\n${c.by.trim().toLowerCase()}`;
  const to = new Map<string, string[]>();
  for (const c of changes) if (c.action === "grant" && c.reason === "moved-to") to.set(pair(c), [...(to.get(pair(c)) ?? []), c.email.trim().toLowerCase()]);
  const from = new Map<string, AccessChange[]>();
  for (const c of changes) if (c.action === "end" && c.reason === "moved-from") from.set(pair(c), [...(from.get(pair(c)) ?? []), c]);
  const out = new Map<string, AccessMove[]>();
  for (const [k, ends] of from) {
    const targets = to.get(k);
    const end = ends[0]!;
    if (ends.length !== 1 || targets?.length !== 1 || targets[0] === end.email.trim().toLowerCase()) continue;
    const at = key(end.email, end.offering);
    out.set(at, [...(out.get(at) ?? []), { at: end.at, to: targets[0]! }].sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0)));
  }
  return out;
}

/**
 * Who holds this payment now, for its household (#96) and `paidFor` groups: the payer, or the email
 * their access was moved to after the payment (followed through later moves; a later grant to an
 * earlier email doesn't take it back), or undefined when an owner closed the holder's access after
 * the payment or the move. A later grant reopens it; changes before the payment don't count.
 * `moves`: accessMoves(); without it a move keeps the payment on the old email.
 */
export function paymentHolder(
  record: { email: string; offering: string; paidAt: string },
  latest: ReadonlyMap<string, AccessChange>,
  moves: ReadonlyMap<string, readonly AccessMove[]> = new Map()
): string | undefined {
  let email = record.email.trim().toLowerCase();
  let since = record.paidAt;
  // Each step takes a move strictly later than the one before, so the walk ends within the number of
  // moves on record (no cycles); the bound is only a guard, and past it nobody holds the payment.
  let steps = 0;
  for (const list of moves.values()) steps += list.length;
  for (let i = 0; i <= steps; i++) {
    const move = moves.get(key(email, record.offering))?.find((m) => m.at > since);
    if (move) {
      email = move.to;
      since = move.at;
      continue;
    }
    const c = latest.get(key(email, record.offering));
    if (!c || since > c.at || c.action === "grant") return email;
    // A move this function couldn't pair (older data): the payment stays with the old email.
    return c.reason === "moved-from" ? email : undefined;
  }
  return undefined;
}

/** Whether an owner closed access for whoever holds this payment now (see paymentHolder). */
export function payerAccessEnded(
  record: { email: string; offering: string; paidAt: string },
  latest: ReadonlyMap<string, AccessChange>,
  moves: ReadonlyMap<string, readonly AccessMove[]> = new Map()
): boolean {
  return paymentHolder(record, latest, moves) === undefined;
}

/** A student row from one source; `since` is when that way in started (none: always before any change). */
type Row = {
  email: string;
  offerings: string[];
  until?: Record<string, string>;
  recordings?: Record<string, { joined?: string; recordingsUntil?: string }[]>;
  alumni?: boolean;
};

/**
 * Drops from each row the offerings that a later access change overrides. `since(i)` gives when the
 * row's way in started (a payment's time; undefined for students.yaml rows, which any change overrides).
 */
export function withoutOverridden<T extends Row>(rows: readonly T[], latest: ReadonlyMap<string, AccessChange>, since: (row: T, i: number) => string | undefined = () => undefined): T[] {
  if (!latest.size) return [...rows];
  const out: T[] = [];
  rows.forEach((row, i) => {
    const started = since(row, i);
    const keep = row.offerings.filter((o) => {
      const c = latest.get(key(row.email, o));
      return !c || (started !== undefined && started > c.at);
    });
    if (keep.length === row.offerings.length) return void out.push(row);
    if (!keep.length) return;
    const pick = <V,>(m: Record<string, V> | undefined) => (m ? Object.fromEntries(Object.entries(m).filter(([o]) => keep.includes(o))) : undefined);
    const next: T = { ...row, offerings: keep };
    const until = pick(row.until);
    const recordings = pick(row.recordings);
    if (until && Object.keys(until).length) next.until = until;
    else delete next.until;
    if (recordings && Object.keys(recordings).length) next.recordings = recordings;
    else delete next.recordings;
    out.push(next);
  });
  return out;
}

/** Rows for the access the latest changes give (grants only; an `end` gives nothing). */
export function grantRows(latest: ReadonlyMap<string, AccessChange>): Row[] {
  return [...latest.values()]
    .filter((c) => c.action === "grant")
    .map((c) => ({
      email: c.email,
      offerings: [c.offering],
      ...(c.until ? { until: { [c.offering]: c.until } } : {}),
      recordings: { [c.offering]: c.recordings?.length ? c.recordings : [{ joined: c.at.slice(0, 10) }] },
    }));
}
