import path from "path";
import yaml from "yaml";
import { isSafeSlug } from "@/lib/slug";

/**
 * Card disputes of payments made through the platform's checkout, as the Stripe webhook records them:
 * write-once files in `config/disputes/<checkout session id>/` of the customer's users source, next to the
 * refunds: `<dispute id>-open.yaml`, and one `<dispute id>-<won|lost>-<time of Stripe's event>.yaml` for
 * each decision, since a decision may be overturned, and more than once. While a dispute is open, its payment gives no
 * access (to the buyer or their household), as after a full refund; `won` gives it back; `lost`
 * counts as a full refund. Nothing is edited or deleted, so a win undoes the pause completely.
 */
export type DisputeState = "open" | "won" | "lost";

/** What is known of one dispute: from its files, or from the person's live state (lib/zoom.ts). */
export type DisputeMark = {
  dispute: string;
  stripeSession: string;
  state: DisputeState;
  /** ISO time of Stripe's event: of two decisions of one dispute, the later one counts. */
  at: string;
};

export type DisputeRecord = DisputeMark & {
  offering: string;
  /** Disputed amount in minor units, and currency. */
  amount?: number;
  currency?: string;
  source: "stripe";
  /** Stripe's id of the event that wrote the file: a retry of it is told from another event saying the same. */
  event?: string;
};

/** A payment held by a dispute: `open` (paused) or `lost` (over, like a refund). */
export type DisputeHold = { dispute: string; state: "open" | "lost"; at: string; amount?: number; currency?: string };

export const DISPUTES_DIR = path.join("config", "disputes");

const SESSION_RE = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;
const DISPUTE_RE = /^[a-z]{2,8}_[A-Za-z0-9]{1,200}$/;
const STATES: readonly unknown[] = ["open", "won", "lost"];

/** The Stripe events handled: `charge.dispute.<kind>`. */
export type DisputeEventKind = "created" | "funds_withdrawn" | "closed";

/**
 * What a Stripe dispute event does to access, or null for nothing.
 * - An inquiry (`warning_…`) is only a question: no money is taken, nothing pauses.
 * - Once the money is taken it is a dispute, whatever it was before: an inquiry that escalates goes on
 *   under the same id, and `funds_withdrawn` may be the only event that says so. A decision is left to
 *   the event that brings it (`closed`, or `created` for one that opens as lost).
 * - `lift`: closed without a decision (prevented, or an inquiry). It ends a pause if there is one.
 *   Otherwise an inquiry records nothing, and a prevented one only that it is over (recordDispute).
 * - Any other open status pauses, whatever the disputed amount: a formal dispute of a part of the
 *   payment is still the buyer telling their bank that the purchase isn't right.
 */
export function disputeStateOf(status: string, kind: DisputeEventKind): DisputeState | "lift" | null {
  const decided = status === "won" || status === "lost";
  const undisputed = status === "prevented" || status.startsWith("warning_");
  if (kind === "funds_withdrawn") return decided || status === "prevented" ? null : "open";
  if (decided) return status;
  if (kind === "closed") return undisputed ? "lift" : null;
  return undisputed ? null : "open";
}

/** Whether `next` replaces `known` of the same dispute: a decision ends an open one; a later decision ends an earlier one. */
export function disputeSupersedes(next: Pick<DisputeMark, "state" | "at">, known: Pick<DisputeMark, "state" | "at">): boolean {
  if (next.state === "open") return false;
  if (known.state === "open") return true;
  const later = Date.parse(next.at) - Date.parse(known.at);
  return later > 0 || (later === 0 && next.state === "lost" && known.state === "won");
}

/** What stands of several events of one dispute, in any order; undefined for none. */
export function disputeStanding<M extends Pick<DisputeMark, "state" | "at">>(marks: readonly M[]): M | undefined {
  return marks.reduce<M | undefined>((known, m) => (!known || disputeSupersedes(m, known) ? m : known), undefined);
}

/**
 * The payments held by a dispute, by checkout session id, whatever the order the marks came in. A
 * payment with several disputes is free again only when none of them is open or lost.
 */
export function disputeHolds(marks: readonly (DisputeMark & { amount?: number; currency?: string })[]): Map<string, DisputeHold> {
  const latest = new Map<string, (typeof marks)[number]>();
  for (const m of marks) {
    const key = `${m.stripeSession}\n${m.dispute}`;
    const known = latest.get(key);
    latest.set(key, disputeStanding(known ? [known, m] : [m])!);
  }
  const out = new Map<string, DisputeHold>();
  for (const m of latest.values()) {
    if (m.state === "won") continue;
    if (m.state === "open" && out.has(m.stripeSession)) continue;
    if (m.state === "lost" && out.get(m.stripeSession)?.state === "lost") continue;
    out.set(m.stripeSession, {
      dispute: m.dispute,
      state: m.state,
      at: m.at,
      ...(m.amount !== undefined ? { amount: m.amount } : {}),
      ...(m.currency ? { currency: m.currency } : {}),
    });
  }
  return out;
}

/**
 * Repository-relative path: config/disputes/cs_live_…/dp_…-open.yaml, dp_…-won-20270510T100000Z.yaml.
 * A decision carries its time, so won, lost and won again are three files; a retry of one event is the
 * same file. "Open" needs none: it never replaces anything, so one file says it all.
 */
export function disputeRecordPath(d: Pick<DisputeRecord, "stripeSession" | "dispute" | "state" | "at">): string {
  if (!SESSION_RE.test(d.stripeSession)) throw new Error(`unexpected checkout session id ${JSON.stringify(d.stripeSession)}`);
  if (!DISPUTE_RE.test(d.dispute)) throw new Error(`unexpected dispute id ${JSON.stringify(d.dispute)}`);
  if (!STATES.includes(d.state)) throw new Error(`unexpected dispute state ${JSON.stringify(d.state)}`);
  const at = new Date(d.at).toISOString().slice(0, 19).replace(/[-:]/g, "");
  return `config/disputes/${d.stripeSession}/${d.dispute}-${d.state}${d.state === "open" ? "" : `-${at}Z`}.yaml`;
}

const HEADERS: Record<DisputeState, string> = {
  open: "# Written by the course platform: the buyer disputed this payment, so its access is paused until the dispute is decided.\n",
  won: "# Written by the course platform: this dispute was won, or closed without a decision, so it pauses nothing any more.\n",
  lost: "# Written by the course platform: this dispute was lost, so the payment counts as refunded. Delete this file and the -open one to restore access.\n",
};

export function serializeDisputeRecord(d: DisputeRecord): string {
  return HEADERS[d.state] + yaml.stringify(d, { lineWidth: 0 });
}

/** Validates a parsed record; throws with a message naming the problem. */
export function validateDisputeRecord(raw: unknown): DisputeRecord {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("dispute must be a mapping");
  const r = raw as Record<string, unknown>;
  const dispute = typeof r.dispute === "string" ? r.dispute.trim() : "";
  if (!DISPUTE_RE.test(dispute)) throw new Error("dispute must be a Stripe dispute id");
  const stripeSession = typeof r.stripeSession === "string" ? r.stripeSession.trim() : "";
  if (!SESSION_RE.test(stripeSession)) throw new Error("stripeSession must be a Stripe checkout session id");
  const offering = typeof r.offering === "string" ? r.offering.trim() : "";
  if (!isSafeSlug(offering)) throw new Error("offering must be an offering slug");
  if (!STATES.includes(r.state)) throw new Error("state must be open, won or lost");
  const at = r.at instanceof Date ? r.at.toISOString() : typeof r.at === "string" ? r.at.trim() : "";
  if (Number.isNaN(Date.parse(at))) throw new Error("at must be a timestamp");
  if (r.source !== "stripe") throw new Error('source must be "stripe"');
  const out: DisputeRecord = { dispute, stripeSession, offering, state: r.state as DisputeState, at, source: "stripe" };
  if (r.amount !== undefined) {
    if (typeof r.amount !== "number" || !Number.isInteger(r.amount) || r.amount < 0) throw new Error("amount must be a whole number of minor units");
    out.amount = r.amount;
  }
  if (r.currency !== undefined) {
    if (typeof r.currency !== "string" || !/^[a-z]{3}$/.test(r.currency)) throw new Error("currency must be a 3-letter code");
    out.currency = r.currency;
  }
  if (r.event !== undefined) {
    if (typeof r.event !== "string" || !/^evt_[A-Za-z0-9_]{1,200}$/.test(r.event)) throw new Error("event must be a Stripe event id");
    out.event = r.event;
  }
  return out;
}
