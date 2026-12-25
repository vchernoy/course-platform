import { disputeHolds, type DisputeMark, type DisputeState } from "@/lib/disputes";

/**
 * Zoom meeting registration (#68): each student gets their own join link instead of one shared
 * link. The owner sets up one recurring meeting with registration required ("register once, attend
 * all"), manual approval and one device per link; offering.yaml names it:
 *
 *   live:
 *     zoom: { registration: true, meetingId: "832 1234 5678" }
 *
 * The platform registers and approves an enrolled student the first time their lesson page shows
 * the session, and cancels the registration on a full refund. Strangers who register with the
 * meeting ID stay pending, and someone the host denied stays out until the host approves them (#119).
 * Server-only. Credentials of a Server-to-Server OAuth app, per customer:
 *
 *   ZOOM_ACCOUNT_ID_<CUSTOMER>, ZOOM_CLIENT_ID_<CUSTOMER>, ZOOM_CLIENT_SECRET_<CUSTOMER>
 *
 * No email in errors or logs: the HTTP status and the API path only.
 */
export { normalizeMeetingId } from "@/lib/live-sessions";

export const ZOOM_API_BASE = "https://api.zoom.us/v2";
export const ZOOM_TOKEN_URL = "https://zoom.us/oauth/token";

type Fetch = typeof fetch;
type Env = Record<string, string | undefined>;

export type ZoomCredentials = { accountId: string; clientId: string; clientSecret: string };

function envSuffix(customer: string): string {
  return customer.toUpperCase().replace(/[^A-Z0-9]/g, "_");
}

export function zoomCredentials(customer: string, env: Env = process.env): ZoomCredentials | null {
  const s = envSuffix(customer);
  const accountId = env[`ZOOM_ACCOUNT_ID_${s}`]?.trim();
  const clientId = env[`ZOOM_CLIENT_ID_${s}`]?.trim();
  const clientSecret = env[`ZOOM_CLIENT_SECRET_${s}`]?.trim();
  return accountId && clientId && clientSecret ? { accountId, clientId, clientSecret } : null;
}

type Registrant = { id: string; email: string; join_url?: string; status?: string };

export class ZoomClient {
  private token: { value: string; expiresMs: number } | null = null;

  constructor(
    /** Whose Zoom account this is: the join-link cache below keeps customers apart. */
    readonly customer: string,
    private readonly creds: ZoomCredentials,
    private readonly fetchImpl: Fetch = fetch,
    private readonly now: () => number = Date.now
  ) {}

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresMs > this.now() + 60_000) return this.token.value;
    const basic = Buffer.from(`${this.creds.clientId}:${this.creds.clientSecret}`).toString("base64");
    const res = await this.fetchImpl(`${ZOOM_TOKEN_URL}?grant_type=account_credentials&account_id=${encodeURIComponent(this.creds.accountId)}`, {
      method: "POST",
      headers: { authorization: `Basic ${basic}` },
    });
    if (!res.ok) throw new Error(`Zoom token request failed (HTTP ${res.status})`);
    const body = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) throw new Error("Zoom token response had no token");
    this.token = { value: body.access_token, expiresMs: this.now() + (body.expires_in ?? 3600) * 1000 };
    return this.token.value;
  }

  async call(method: string, path: string, body?: unknown): Promise<unknown> {
    const res = await this.fetchImpl(`${ZOOM_API_BASE}${path}`, {
      method,
      headers: { authorization: `Bearer ${await this.accessToken()}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) throw new ZoomError(method, path.replace(/\?.*$/, ""), res.status);
    return res.status === 204 ? null : res.json().catch(() => null);
  }

  /**
   * Every registrant of a meeting with this status (approved, pending, denied). Throws rather than
   * return a list that may be incomplete: a missing name there would read as "not denied".
   */
  async registrants(meetingId: string, status: "approved" | "pending" | "denied"): Promise<Registrant[]> {
    const out: Registrant[] = [];
    let next = "";
    for (let page = 0; page < 50; page++) {
      const q = new URLSearchParams({ status, page_size: "300", ...(next ? { next_page_token: next } : {}) });
      const r = (await this.call("GET", `/meetings/${meetingId}/registrants?${q}`)) as { registrants?: Registrant[]; next_page_token?: string } | null;
      if (!r) throw new Error(`Zoom GET /meetings/${meetingId}/registrants returned no list`);
      out.push(...(r.registrants ?? []).map((x) => ({ ...x, status })));
      next = r.next_page_token ?? "";
      if (!next) return out;
    }
    throw new Error(`Zoom GET /meetings/${meetingId}/registrants has too many pages`);
  }

  async register(meetingId: string, person: { email: string; firstName: string; lastName?: string }): Promise<Registrant> {
    const r = (await this.call("POST", `/meetings/${meetingId}/registrants`, {
      email: person.email,
      first_name: person.firstName,
      ...(person.lastName ? { last_name: person.lastName } : {}),
    })) as { registrant_id?: string; id?: number | string; join_url?: string } | null;
    const id = r?.registrant_id;
    if (!id) throw new Error(`Zoom POST /meetings/${meetingId}/registrants returned no registrant`);
    return { id, email: person.email, join_url: r?.join_url, status: "pending" };
  }

  async setStatus(meetingId: string, action: "approve" | "cancel" | "deny", registrants: { id: string; email: string }[]): Promise<void> {
    if (!registrants.length) return;
    await this.call("PUT", `/meetings/${meetingId}/registrants/status`, { action, registrants: registrants.map((r) => ({ id: r.id, email: r.email })) });
  }
}

export class ZoomError extends Error {
  constructor(
    readonly method: string,
    readonly path: string,
    readonly status: number
  ) {
    super(`Zoom ${method} ${path} failed (HTTP ${status})`);
  }
}

const sameEmail = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Approved join links by customer, meeting and email, for a few minutes: one Zoom list call per page burst. */
const CACHE_MS = 10 * 60_000;
const cache = new Map<string, { atMs: number; links: Map<string, string> }>();
/** One customer's meeting. Neither part has a ":" (a customer id is a slug, a meeting id digits). */
const cacheKey = (api: ZoomClient, meetingId: string) => `${api.customer}:${meetingId}`;

export function clearZoomCache(): void {
  cache.clear();
}

async function approvedLinks(api: ZoomClient, meetingId: string, nowMs: number, fresh = false): Promise<Map<string, string>> {
  const key = cacheKey(api, meetingId);
  const hit = cache.get(key);
  if (hit && !fresh && nowMs - hit.atMs < CACHE_MS) return hit.links;
  const links = new Map<string, string>();
  for (const r of await api.registrants(meetingId, "approved")) if (r.join_url) links.set(r.email.trim().toLowerCase(), r.join_url);
  cache.set(key, { atMs: nowMs, links });
  return links;
}

type JoinOptions = {
  /** Skip this server's cache (after a refund another server may have cancelled the cached link). */
  fresh?: boolean;
  /**
   * Registrations the platform itself cancelled for this person (zoomCancelled), newest last: one
   * listed as denied, or in no list at all, is still ours to approve.
   */
  cancelledByUs?: readonly string[];
};

/** personalJoin's link alone; throws when there is none because the host denied them. */
export async function personalJoinUrl(
  api: ZoomClient,
  meetingId: string,
  person: { email: string; firstName: string; lastName?: string },
  nowMs: number = Date.now(),
  opts: JoinOptions = {}
): Promise<string> {
  const { url } = await personalJoin(api, meetingId, person, nowMs, opts);
  if (!url) throw new Error(`Zoom registration for meeting ${meetingId} was denied by the host`);
  return url;
}

/**
 * This student's own join link: registered and approved on first use; `approved` says whether this
 * call approved a registration (vs. an existing link). No link (`denied`) when the host denied them:
 * only the host lets them in again, by approving them in Zoom. Call only for someone who may join
 * (enrolled; not the host). Throws ZoomError / Error when Zoom can't be reached, so an unknown
 * status is never approved.
 */
export async function personalJoin(
  api: ZoomClient,
  meetingId: string,
  person: { email: string; firstName: string; lastName?: string },
  nowMs: number = Date.now(),
  opts: JoinOptions = {}
): Promise<{ url: string; approved: boolean; denied?: undefined } | { url: null; approved: false; denied: true }> {
  const key = person.email.trim().toLowerCase();
  const known = opts.fresh ? undefined : (await approvedLinks(api, meetingId, nowMs)).get(key);
  if (known) return { url: known, approved: false };
  // Not in the (possibly cached) approved list: look again, then register.
  const fresh = (await approvedLinks(api, meetingId, nowMs, true)).get(key);
  if (fresh) return { url: fresh, approved: false };

  // Asked every time, never cached, so an approval by the host counts at once. An entry the platform
  // itself cancelled isn't the host's denial (it isn't documented where Zoom lists those).
  const denied = (await api.registrants(meetingId, "denied")).filter((r) => sameEmail(r.email, person.email));
  if (denied.some((r) => !opts.cancelledByUs?.includes(r.id))) return { url: null, approved: false, denied: true };

  let mine: Registrant | undefined;
  try {
    mine = await api.register(meetingId, person);
  } catch (e) {
    // Already registered (pending, e.g. registered themselves; or cancelled by us): find that registration.
    // Zoom may refuse to register someone again after a cancellation and yet show them in no list; then
    // it's the newest one we remember cancelling (a denial by the host was ruled out above).
    if (!(e instanceof ZoomError) || e.status >= 500) throw e;
    const ours = opts.cancelledByUs?.at(-1);
    mine =
      (await api.registrants(meetingId, "pending")).find((r) => sameEmail(r.email, person.email)) ??
      denied[0] ??
      (ours ? { id: ours, email: person.email } : undefined);
    if (!mine) throw e;
  }
  await api.setStatus(meetingId, "approve", [{ id: mine.id, email: person.email }]);
  const url = mine.join_url ?? (await approvedLinks(api, meetingId, nowMs, true)).get(key);
  if (!url) throw new Error(`Zoom registrant for meeting ${meetingId} has no join link`);
  cache.get(cacheKey(api, meetingId))?.links.set(key, url);
  return { url, approved: true };
}

/**
 * Cancels this person's registration (their link stops working). True when one was cancelled.
 * `before` gets the ids about to be cancelled, so they can be remembered (ZoomCancelled) even when
 * the answer to the cancellation is lost.
 */
export async function cancelRegistration(api: ZoomClient, meetingId: string, email: string, before?: (ids: string[]) => Promise<void>): Promise<boolean> {
  const found: Registrant[] = [];
  for (const status of ["approved", "pending"] as const) {
    found.push(...(await api.registrants(meetingId, status)).filter((r) => sameEmail(r.email, email)));
  }
  if (found.length) await before?.(found.map((r) => r.id));
  await api.setStatus(meetingId, "cancel", found.map((r) => ({ id: r.id, email: r.email })));
  cache.get(cacheKey(api, meetingId))?.links.delete(email.trim().toLowerCase());
  return found.length > 0;
}

/** The registrations of one meeting that the platform itself cancelled, and when (the last time). */
export type ZoomCancelled = { ids: string[]; at: string };

/** One card dispute as last heard: Stripe's time of the event (`at`), and when it was saved here (`seen`). */
export type LiveDispute = { session: string; state: DisputeState; at: string; seen: string };

/**
 * Live payment state per offering in the person's `zoomPayments` (#68; Upstash Redis, or Clerk
 * privateMetadata without it: lib/user-state.ts), written by the Stripe
 * webhook the moment it happens, because the deployed enrollment records lag by a deploy:
 * `paid` (recent checkouts) and `refunded` (refunded checkouts, with when the last refund came; also
 * someone else's checkout, when its refund ended this person's household place).
 */
/**
 * `closedAt`: an owner closed this person's access in the admin (lib/access-actions.ts); it holds
 * off a new registration until the closure is deployed (ZOOM_CLOSE_GRACE_MS) or a later payment.
 * `wasClosed`: access was closed at some point, so a cached join link may have been cancelled.
 * `cancelled`: by meeting id, what the platform cancelled in Zoom (a refund, closed access) since it
 * last gave this person a link; it tells our own cancellation from a denial by the host (#119).
 * `disputes`: by Stripe dispute id, the card disputes of a payment that covers (or covered) this
 * person. A win replaces "open", so nothing of a pause stays (lib/disputes.ts).
 */
export type ZoomPayments = { paid: string[]; refunded: string[]; refundedAt?: string; paidAt?: Record<string, string>; closedAt?: string; wasClosed?: true; cancelled?: Record<string, ZoomCancelled>; disputes?: Record<string, LiveDispute> };
const MAX_SESSIONS = 10;

export function zoomPayments(meta: unknown, offeringSlug: string): ZoomPayments {
  const m = meta && typeof meta === "object" ? (meta as Record<string, unknown>).zoomPayments : undefined;
  const f = m && typeof m === "object" && Object.hasOwn(m, offeringSlug) ? ((m as Record<string, unknown>)[offeringSlug] as Record<string, unknown> | null) : null;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const paid = list(f?.paid);
  const rawAt = f?.paidAt && typeof f.paidAt === "object" ? (f.paidAt as Record<string, unknown>) : null;
  const paidAt: Record<string, string> = Object.create(null);
  for (const s of paid) if (rawAt && Object.hasOwn(rawAt, s) && typeof rawAt[s] === "string") paidAt[s] = rawAt[s] as string;
  const rawCancelled = f?.cancelled && typeof f.cancelled === "object" ? (f.cancelled as Record<string, unknown>) : {};
  const cancelled: Record<string, ZoomCancelled> = Object.create(null);
  for (const [meeting, v] of Object.entries(rawCancelled)) {
    const c = v && typeof v === "object" ? (v as Record<string, unknown>) : null;
    if (c && typeof c.at === "string" && list(c.ids).length) cancelled[meeting] = { ids: list(c.ids), at: c.at };
  }
  const rawDisputes = f?.disputes && typeof f.disputes === "object" ? (f.disputes as Record<string, unknown>) : {};
  const disputes: Record<string, LiveDispute> = Object.create(null);
  for (const [id, v] of Object.entries(rawDisputes)) {
    const d = v && typeof v === "object" ? (v as Record<string, unknown>) : null;
    if (d && typeof d.session === "string" && (d.state === "open" || d.state === "won" || d.state === "lost") && typeof d.at === "string") {
      disputes[id] = { session: d.session, state: d.state, at: d.at, seen: typeof d.seen === "string" ? d.seen : d.at };
    }
  }
  return {
    paid,
    refunded: list(f?.refunded),
    ...(typeof f?.refundedAt === "string" ? { refundedAt: f.refundedAt } : {}),
    ...(Object.keys(paidAt).length ? { paidAt } : {}),
    ...(typeof f?.closedAt === "string" ? { closedAt: f.closedAt } : {}),
    ...(f?.wasClosed === true ? { wasClosed: true as const } : {}),
    ...(Object.keys(cancelled).length ? { cancelled } : {}),
    ...(Object.keys(disputes).length ? { disputes } : {}),
  };
}

/** What the platform cancelled in this meeting, under any offering (two courses may share a meeting). */
export function zoomCancelled(meta: unknown, meetingId: string): (ZoomCancelled & { offering: string })[] {
  const m = meta && typeof meta === "object" ? (meta as Record<string, unknown>).zoomPayments : undefined;
  if (!m || typeof m !== "object") return [];
  return Object.keys(m).flatMap((offering) => {
    const c = zoomPayments(meta, offering).cancelled;
    return c && Object.hasOwn(c, meetingId) ? [{ offering, ...c[meetingId]! }] : [];
  });
}

/**
 * How long an owner's closure in the live state holds off a new registration: past the deploy and
 * past the post-payment access cookie (6 hours); after that the closed person can't open lessons.
 */
export const ZOOM_CLOSE_GRACE_MS = 7 * 3600_000;

/** Whether an owner's recent closure keeps this person from a new Zoom registration (a later payment lifts it). */
export function zoomClosed(live: ZoomPayments, nowMs: number = Date.now()): boolean {
  if (!live.closedAt) return false;
  const closed = Date.parse(live.closedAt);
  if (!Number.isFinite(closed) || nowMs - closed > ZOOM_CLOSE_GRACE_MS) return false;
  return !live.paid.some((s) => live.paidAt && Object.hasOwn(live.paidAt, s) && Date.parse(live.paidAt[s]!) > closed);
}

/** The state after one webhook event (idempotent: a retry changes nothing). */
export function withPayment(state: ZoomPayments, event: { kind: "paid" | "refunded"; session: string; at: string }): ZoomPayments {
  const add = (xs: string[]) => (xs.includes(event.session) ? xs : [...xs, event.session].slice(-MAX_SESSIONS));
  if (event.kind === "paid") {
    if (state.paid.includes(event.session)) return state;
    const paid = add(state.paid);
    const paidAt: Record<string, string> = Object.create(null);
    for (const s of paid) if (state.paidAt && Object.hasOwn(state.paidAt, s)) paidAt[s] = state.paidAt[s]!;
    paidAt[event.session] = event.at;
    return { ...state, paid, paidAt };
  }
  if (state.refunded.includes(event.session)) return state;
  return { ...state, refunded: add(state.refunded), refundedAt: event.at };
}

/** How long the live refund state outranks the deployed records (deploys land within ~15 minutes). */
export const REFUND_FLAG_GRACE_MS = 2 * 3600_000;

/** The refunds in the live state that outrank the deployed records for now (within the deploy grace). */
export function recentRefunds(live: ZoomPayments, nowMs: number = Date.now()): string[] {
  const past = live.refundedAt ? nowMs - Date.parse(live.refundedAt) > REFUND_FLAG_GRACE_MS : true;
  return past ? [] : live.refunded;
}

/**
 * The disputes in the live state, to be read together with the deployed files: a pause or a loss
 * outranks files that don't have it yet for the deploy grace, like a refund; a win always counts.
 */
export function liveDisputes(live: ZoomPayments, nowMs: number = Date.now()): DisputeMark[] {
  return Object.entries(live.disputes ?? {})
    .filter(([, d]) => d.state === "won" || !(nowMs - Date.parse(d.seen) > REFUND_FLAG_GRACE_MS))
    .map(([dispute, d]) => ({ dispute, stripeSession: d.session, state: d.state, at: d.at }));
}

/**
 * Whether a refund or an open or lost dispute keeps this person from a new Zoom registration. Grants that still stand lift it:
 * a live students.yaml row; a purchase (deployed record, or one the webhook just saw) that isn't
 * refunded (or `dispute`d: `mine` has the live disputes worked in), by either source, and isn't past its `until` (one only the webhook saw stands for the
 * deploy grace: still undeployed after that, its record was deleted). A refunded purchase whose deployed record
 * shows it as not refunded long after the refund (the owner deleted the refund file) counts again.
 * Without any refund or dispute anywhere, nothing is blocked.
 */
export function zoomBlocked(
  live: ZoomPayments,
  mine: readonly { stripeSession: string; refund?: unknown; dispute?: unknown; until?: string }[],
  hasManualAccess: boolean,
  nowMs: number = Date.now()
): boolean {
  const deployedRefunds = mine.filter((r) => r.refund || r.dispute).map((r) => r.stripeSession);
  const held = disputeHolds(liveDisputes(live, nowMs));
  if (!live.refunded.length && !deployedRefunds.length && !held.size) return false;
  if (hasManualAccess) return false;
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const recent = recentRefunds(live, nowMs);
  for (const r of mine) {
    if (!r.refund && !r.dispute && !recent.includes(r.stripeSession) && (!r.until || r.until >= today)) return false;
  }
  // A fresh purchase the webhook saw, not deployed yet (its access length isn't known here; it's new).
  // Only within the deploy grace: a record still absent after that was removed by the owner.
  for (const s of live.paid) {
    if (mine.some((r) => r.stripeSession === s) || live.refunded.includes(s) || held.has(s)) continue;
    const at = live.paidAt && Object.hasOwn(live.paidAt, s) ? Date.parse(live.paidAt[s]!) : NaN;
    if (Number.isFinite(at) && nowMs - at <= REFUND_FLAG_GRACE_MS) return false;
  }
  return true;
}
