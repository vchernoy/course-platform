import { createHash } from "node:crypto";
import yaml from "yaml";
import { isSafeSlug } from "@/lib/slug";

/**
 * Household members (#96): one payment covers one household (spouse, child, parent). The payer asks,
 * an owner approves, and the member gets the payer's access to that offering (same `until`); a refund
 * of the payment revokes everyone.
 *
 * Stored as append-only events in the customer's private users source, next to the enrollments:
 * `config/household/<checkout session id>/<seq>.yaml`. The platform never edits a file;
 * the current state is the events folded in time order (foldHousehold). An owner can also delete a
 * file by hand, which simply removes that event.
 *
 * Any student can host a household, not only a payer: an owner adds members to someone given access
 * by hand, with a credit or in students.yaml. Such a household is keyed by `householdHostKey` (a hash
 * of the offering and the host's email, so no email in the path) and its events carry `host`; its
 * members get the host's own access, whatever it is now (lib/students.ts), and lose it with the host's.
 */

export const HOUSEHOLD_DIR = "config/household";
export const RELATIONS = ["spouse", "child", "parent", "other"] as const;
export type Relation = (typeof RELATIONS)[number];
export const RELATION_LABEL: Record<Relation, string> = { spouse: "Spouse or partner", child: "Child", parent: "Parent", other: "Other household member" };
export const KINDS = ["request", "approve", "decline", "remove"] as const;
export type HouseholdKind = (typeof KINDS)[number];

export type HouseholdEvent = {
  /** The payment's Checkout Session id, or `householdHostKey(offering, host)` for a host who didn't pay. */
  stripeSession: string;
  offering: string;
  kind: HouseholdKind;
  email: string;
  relation: Relation;
  /** ISO timestamp. */
  at: string;
  /** "payer" for a request; the deciding admin's email for approve / decline / remove. */
  by: string;
  /** The host's email, for a household not tied to a payment (key from householdHostKey). */
  host?: string;
};

const SESSION = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;
const HOST_KEY = /^h_[0-9a-f]{32}$/;

/** The household key of a student who didn't pay through the site: no email in it (it names a folder). */
export function householdHostKey(offering: string, host: string): string {
  return `h_${createHash("sha256").update(`${offering}\n${normalize(host)}`).digest("hex").slice(0, 32)}`;
}

/** Whether a household key is a host's (not a Checkout Session id). */
export function isHostKey(key: string): boolean {
  return HOST_KEY.test(key);
}
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

export function normalize(email: string): string {
  return email.trim().toLowerCase();
}

export function isEmail(email: string): boolean {
  return email.length <= 254 && EMAIL.test(email);
}

export function validateHouseholdEvent(raw: unknown): HouseholdEvent {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("household event must be a mapping");
  const r = raw as Record<string, unknown>;
  const str = (k: string) => {
    const v = r[k];
    if (typeof v !== "string" || !v.trim()) throw new Error(`${k} must be a non-empty string`);
    return v.trim();
  };
  const stripeSession = str("stripeSession");
  if (!SESSION.test(stripeSession) && !HOST_KEY.test(stripeSession)) throw new Error("stripeSession must be a Checkout Session id or a host key");
  const offering = str("offering");
  if (!isSafeSlug(offering)) throw new Error("offering must be a slug");
  let host: string | undefined;
  if (HOST_KEY.test(stripeSession)) {
    host = normalize(str("host"));
    if (!isEmail(host)) throw new Error("host must be an email address");
    if (householdHostKey(offering, host) !== stripeSession) throw new Error("stripeSession doesn't match the host and offering");
  } else if (r.host !== undefined) throw new Error("host is only for a household not tied to a payment");
  const kind = str("kind") as HouseholdKind;
  if (!KINDS.includes(kind)) throw new Error(`kind must be one of ${KINDS.join(", ")}`);
  const email = normalize(str("email"));
  if (!isEmail(email)) throw new Error("email must be an email address");
  const relation = str("relation") as Relation;
  if (!RELATIONS.includes(relation)) throw new Error(`relation must be one of ${RELATIONS.join(", ")}`);
  const at = str("at");
  if (Number.isNaN(Date.parse(at))) throw new Error("at must be an ISO timestamp");
  const by = normalize(str("by"));
  if (by !== "payer" && !isEmail(by)) throw new Error('by must be "payer" or an email');
  if (host !== undefined && kind === "request") throw new Error("a host's household has no requests: an owner adds members");
  return { stripeSession, offering, kind, email, relation, at, by, ...(host !== undefined ? { host } : {}) };
}

/**
 * Where an event is stored: `<session>/<seq>.yaml`, numbered per payment. Writers never overwrite, so
 * two changes made at the same moment can't both take the same number: the second is refused and
 * asked to retry, which serializes every change to one household. No email in the path.
 */
export function householdEventPath(e: Pick<HouseholdEvent, "stripeSession">, seq: number): string {
  if (!Number.isInteger(seq) || seq < 1 || seq > 9999) throw new Error("household event number out of range");
  return `${HOUSEHOLD_DIR}/${e.stripeSession}/${String(seq).padStart(4, "0")}.yaml`;
}

/** The number of a stored event file, or null for any other name. */
export function householdEventSeq(fileName: string): number | null {
  const m = /^(\d{4})\.yaml$/.exec(fileName);
  return m ? Number(m[1]) : null;
}

export function serializeHouseholdEvent(e: HouseholdEvent): string {
  return "# Written by the course platform (household members, #96). Delete this file to undo this one step.\n" + yaml.stringify(validateHouseholdEvent(e), { lineWidth: 0 });
}

export type HouseholdMember = { email: string; relation: Relation; requestedAt?: string; approvedAt: string; approvedBy: string };
export type HouseholdRequest = { email: string; relation: Relation; requestedAt: string; decidedAt?: string; decidedBy?: string };
export type Household = { stripeSession: string; offering: string; host?: string; members: HouseholdMember[]; pending: HouseholdRequest[]; declined: HouseholdRequest[] };

/** The current household of every payment, from its events in time order. */
export function foldHousehold(events: readonly HouseholdEvent[]): Map<string, Household> {
  const out = new Map<string, Household>();
  const sorted = [...events].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind)));
  for (const e of sorted) {
    let h = out.get(e.stripeSession);
    if (!h) {
      h = { stripeSession: e.stripeSession, offering: e.offering, ...(e.host ? { host: e.host } : {}), members: [], pending: [], declined: [] };
      out.set(e.stripeSession, h);
    }
    if (h.offering !== e.offering) continue; // an event can't move a payment to another offering
    const requested = h.pending.find((p) => p.email === e.email);
    const drop = (list: HouseholdRequest[]) => list.filter((p) => p.email !== e.email);
    if (e.kind === "request") {
      if (requested || h.members.some((m) => m.email === e.email)) continue;
      h.declined = drop(h.declined);
      h.pending.push({ email: e.email, relation: e.relation, requestedAt: e.at });
    } else if (e.kind === "approve") {
      h.pending = drop(h.pending);
      h.declined = drop(h.declined);
      if (!h.members.some((m) => m.email === e.email)) {
        h.members.push({ email: e.email, relation: e.relation, ...(requested ? { requestedAt: requested.requestedAt } : {}), approvedAt: e.at, approvedBy: e.by });
      }
    } else if (e.kind === "decline") {
      if (!requested) continue;
      h.pending = drop(h.pending);
      h.declined.push({ ...requested, decidedAt: e.at, decidedBy: e.by });
    } else {
      h.members = h.members.filter((m) => m.email !== e.email);
      h.pending = drop(h.pending);
    }
  }
  return out;
}

/** Seats per payment from offering.yaml `householdSeats` (default 1; 0 turns household members off). */
export function householdSeats(offering: { householdSeats?: number }): number {
  return offering.householdSeats ?? 1;
}

/**
 * Why a household request (or an owner's direct add) can't go ahead, or null when it can.
 * `hasAccess` says whether the email already has access to the offering by any other route.
 */
/**
 * Every message a household form can show after a redirect, by code. Pages show only these texts for
 * `?household=problem:<code>`, never text from the URL, so a crafted link can't put words on the page.
 */
export const HOUSEHOLD_PROBLEMS = {
  "no-seats": "This course doesn't include household members.",
  relation: "Choose who this person is.",
  email: "Enter a valid email address.",
  own: "That's your own email.",
  "not-real": "Enter a real email address.",
  member: "This person is already in your household.",
  asked: "You've already asked to add this person.",
  "has-access": "This email already has access to the course.",
  "full-one": "Your payment already covers one household member.",
  full: "Your payment already covers all the household members it includes.",
  busy: "This household changed just now. Please reload the page and try again.",
  "host-email": "Enter the student's email.",
  "host-is-member": "That student is someone's household member; add people to the main student instead.",
  "host-no-access": "That student has no access to this course (changes from the last 15 minutes may not show yet).",
  "host-not-found": "That household wasn't found.",
  "host-lost-access": "That student has no access to this course now.",
  "payment-inactive": "That payment isn't active (refunded, disputed or not found).",
  "not-pending": "That request isn't pending any more.",
  "not-member": "That person isn't a household member.",
} as const;

export type HouseholdProblem = keyof typeof HOUSEHOLD_PROBLEMS;

/** The text for a `problem:<code>` result, or null for anything else (unknown codes included). */
export function householdProblemText(result: string | undefined): string | null {
  if (!result?.startsWith("problem:")) return null;
  const code = result.slice("problem:".length);
  return Object.hasOwn(HOUSEHOLD_PROBLEMS, code) ? HOUSEHOLD_PROBLEMS[code as HouseholdProblem] : null;
}

export function householdProblemCode(input: {
  payerEmail: string;
  email: string;
  relation: string;
  household: Household | undefined;
  seats: number;
  hasAccess: boolean;
  /** For a payer's request: pending requests use seats too. For an owner's approval: only members. */
  countPending: boolean;
}): HouseholdProblem | null {
  const email = normalize(input.email);
  if (input.seats <= 0) return "no-seats";
  if (!RELATIONS.includes(input.relation as Relation)) return "relation";
  if (!isEmail(email)) return "email";
  if (email === normalize(input.payerEmail)) return "own";
  if (/(^|\.)(example\.(com|org|net)|test|invalid|localhost)$/.test(email.split("@")[1] ?? "")) return "not-real";
  const h = input.household;
  if (h?.members.some((m) => m.email === email)) return "member";
  if (input.countPending && h?.pending.some((p) => p.email === email)) return "asked";
  if (input.hasAccess) return "has-access";
  const used = (h?.members.length ?? 0) + (input.countPending ? h?.pending.filter((p) => p.email !== email).length ?? 0 : 0);
  if (used >= input.seats) return input.seats === 1 ? "full-one" : "full";
  return null;
}

/** The same check as {@link householdProblemCode}, as text. */
export function householdProblem(input: Parameters<typeof householdProblemCode>[0]): string | null {
  const code = householdProblemCode(input);
  return code ? HOUSEHOLD_PROBLEMS[code] : null;
}
