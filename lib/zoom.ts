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
 * meeting ID stay pending. Server-only. Credentials of a Server-to-Server OAuth app, per customer:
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

  /** Every registrant of a meeting with this status (approved, pending, denied). */
  async registrants(meetingId: string, status: "approved" | "pending" | "denied"): Promise<Registrant[]> {
    const out: Registrant[] = [];
    let next = "";
    for (let page = 0; page < 50; page++) {
      const q = new URLSearchParams({ status, page_size: "300", ...(next ? { next_page_token: next } : {}) });
      const r = (await this.call("GET", `/meetings/${meetingId}/registrants?${q}`)) as { registrants?: Registrant[]; next_page_token?: string } | null;
      out.push(...(r?.registrants ?? []).map((x) => ({ ...x, status })));
      next = r?.next_page_token ?? "";
      if (!next) break;
    }
    return out;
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

/** Approved join links by meeting and email, for a few minutes: one Zoom list call per page burst. */
const CACHE_MS = 10 * 60_000;
const cache = new Map<string, { atMs: number; links: Map<string, string> }>();

export function clearZoomCache(): void {
  cache.clear();
}

async function approvedLinks(api: ZoomClient, meetingId: string, nowMs: number, fresh = false): Promise<Map<string, string>> {
  const hit = cache.get(meetingId);
  if (hit && !fresh && nowMs - hit.atMs < CACHE_MS) return hit.links;
  const links = new Map<string, string>();
  for (const r of await api.registrants(meetingId, "approved")) if (r.join_url) links.set(r.email.trim().toLowerCase(), r.join_url);
  cache.set(meetingId, { atMs: nowMs, links });
  return links;
}

/**
 * This student's own join link: registered and approved on first use. Call only for someone who may
 * join (enrolled; not the host). Throws ZoomError / Error when Zoom can't be reached.
 */
export async function personalJoinUrl(
  api: ZoomClient,
  meetingId: string,
  person: { email: string; firstName: string; lastName?: string },
  nowMs: number = Date.now()
): Promise<string> {
  const key = person.email.trim().toLowerCase();
  const known = (await approvedLinks(api, meetingId, nowMs)).get(key);
  if (known) return known;
  // Not in the (possibly cached) approved list: look again, then register.
  const fresh = (await approvedLinks(api, meetingId, nowMs, true)).get(key);
  if (fresh) return fresh;

  let mine: Registrant | undefined;
  try {
    mine = await api.register(meetingId, person);
  } catch (e) {
    // Already registered (pending or denied, e.g. registered themselves): find that registration.
    if (!(e instanceof ZoomError) || e.status >= 500) throw e;
    for (const status of ["pending", "denied"] as const) {
      mine = (await api.registrants(meetingId, status)).find((r) => sameEmail(r.email, person.email));
      if (mine) break;
    }
    if (!mine) throw e;
  }
  await api.setStatus(meetingId, "approve", [{ id: mine.id, email: person.email }]);
  const url = mine.join_url ?? (await approvedLinks(api, meetingId, nowMs, true)).get(key);
  if (!url) throw new Error(`Zoom registrant for meeting ${meetingId} has no join link`);
  cache.get(meetingId)?.links.set(key, url);
  return url;
}

/** Cancels this person's registration (their link stops working). True when one was cancelled. */
export async function cancelRegistration(api: ZoomClient, meetingId: string, email: string): Promise<boolean> {
  const found: Registrant[] = [];
  for (const status of ["approved", "pending"] as const) {
    found.push(...(await api.registrants(meetingId, status)).filter((r) => sameEmail(r.email, email)));
  }
  await api.setStatus(meetingId, "cancel", found.map((r) => ({ id: r.id, email: r.email })));
  cache.get(meetingId)?.links.delete(email.trim().toLowerCase());
  return found.length > 0;
}

/** Clerk privateMetadata.zoomRefunded[offering]: the refunded checkout and when (#68). */
export type ZoomRefundFlag = { session: string; at: string };

export function zoomRefundFlag(meta: unknown, offeringSlug: string): ZoomRefundFlag | null {
  const m = meta && typeof meta === "object" ? (meta as Record<string, unknown>).zoomRefunded : undefined;
  if (!m || typeof m !== "object" || !Object.hasOwn(m, offeringSlug)) return null;
  const f = (m as Record<string, unknown>)[offeringSlug] as Record<string, unknown> | null;
  return f && typeof f.session === "string" && typeof f.at === "string" ? { session: f.session, at: f.at } : null;
}

/** How long a refund flag outranks the deployed records (deploys land within ~15 minutes). */
export const REFUND_FLAG_GRACE_MS = 2 * 3600_000;

/**
 * Whether a refund still blocks a new Zoom registration. It doesn't once access is restored: a
 * hand-added students.yaml row, another purchase still standing, or (after the deploy lag) the
 * refunded purchase itself showing as not refunded (the owner deleted its refund file).
 */
export function zoomBlocked(
  flag: ZoomRefundFlag | null,
  mine: readonly { stripeSession: string; refund?: unknown; until?: string }[],
  hasManualAccess: boolean,
  nowMs: number = Date.now()
): boolean {
  if (!flag || hasManualAccess) return false;
  // Only grants that still give access count (an expired `until` restores nothing).
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const live = (r: { refund?: unknown; until?: string }) => !r.refund && (!r.until || r.until >= today);
  if (mine.some((r) => live(r) && r.stripeSession !== flag.session)) return false;
  const flagged = mine.find((r) => r.stripeSession === flag.session);
  if (flagged && live(flagged) && nowMs - Date.parse(flag.at) > REFUND_FLAG_GRACE_MS) return false;
  return true;
}
