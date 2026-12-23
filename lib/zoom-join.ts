import { clerkClient, currentUser } from "@clerk/nextjs/server";
import { customerOfOffering } from "@/lib/content-roots";
import { accessMoves, latestAccessChanges, payerAccessEnded } from "@/lib/access-changes";
import { hasHouseholdAccess, loadAccessChanges, loadAllEnrollmentRecords, loadHouseholds } from "@/lib/enrollment-records";
import { hasHostedHouseholdAccess, loadManualStudentsForCustomer, loadStudentsForCustomer, normalizeEmail, studentAllowsOffering, todayUtc } from "@/lib/students";
import { formatMeetingId, type LiveSession } from "@/lib/live-sessions";
import { metaField, patchState, personKey, personOf, readState, stateBackend, userStateStore } from "@/lib/user-state";
import { cancelRegistration, personalJoin, ZoomClient, withPayment, zoomBlocked, zoomCancelled, zoomClosed, zoomCredentials, zoomPayments, type ZoomPayments } from "@/lib/zoom";

const clients = new Map<string, ZoomClient>();

function clientFor(customer: string): ZoomClient | null {
  const creds = zoomCredentials(customer);
  if (!creds) return null;
  let c = clients.get(customer);
  if (!c) clients.set(customer, (c = new ZoomClient(customer, creds)));
  return c;
}

export type JoinNote = "team" | "unavailable" | "denied";

/**
 * The session as this viewer should see it (#68). With Zoom registration, an enrolled student gets
 * their own join link (registered on first view); the course team gets a note instead (they start
 * the meeting from Zoom); someone the host denied in Zoom a note to contact the team (#119); when
 * Zoom can't be reached, a note to try again. Server-only, after the
 * caller checked the viewer may open the offering.
 */
export async function liveForViewer(
  offeringSlug: string,
  live: LiveSession,
  viewer: { email: string; isTeam: boolean }
): Promise<{ live: LiveSession; joinNote?: JoinNote }> {
  const reg = live.zoomRegistration;
  if (!reg) return { live };
  const { zoomRegistration: _reg, ...rest } = live;
  if (viewer.isTeam) return { live: rest, joinNote: "team" };
  const customer = customerOfOffering(offeringSlug);
  const api = customer ? clientFor(customer) : null;
  if (!api) {
    console.error(`[zoom] ${offeringSlug}: registration is on but Zoom credentials are not set`);
    return { live: rest, joinNote: "unavailable" };
  }
  try {
    const user = await currentUser().catch(() => null);
    // A refunded buyer may still open the lesson for a while (deploy lag, the post-payment grant):
    // registering them would undo the cancellation the refund made.
    // Strict: when the live state can't be read, no link (a stale copy could miss a refund).
    const state = user ? await readState(user, ["zoomPayments"], { strict: true }) : undefined;
    const payments = zoomPayments(state, offeringSlug);
    // So may someone whose access an owner just closed (lib/access-actions.ts).
    if (zoomClosed(payments) || refundBlocks(customer!, offeringSlug, viewer.email, payments)) {
      return { live: rest, joinNote: "unavailable" };
    }
    const firstName = user?.firstName?.trim() || viewer.email.split("@")[0]!.slice(0, 60);
    const lastName = user?.lastName?.trim() || undefined;
    // Anyone with a refund or an owner's closure on record (access since restored) gets a fresh look
    // at Zoom: a cached link may have been cancelled on another server.
    const cancelled = zoomCancelled(state, reg.meetingId).sort((a, b) => a.at.localeCompare(b.at));
    const { url, approved } = await personalJoin(api, reg.meetingId, { email: viewer.email, firstName, lastName }, Date.now(), {
      fresh: payments.refunded.length > 0 || Boolean(payments.wasClosed || payments.closedAt) || cancelled.length > 0,
      cancelledByUs: cancelled.flatMap((c) => c.ids),
    });
    if (!url) return { live: rest, joinNote: "denied" };
    // A refund may have landed (and cancelled) while this request was registering: look again and
    // undo the approval if access ended. The webhook records the refund before it cancels.
    if (approved && user) {
      // A fresh read: Redis, or (without it) the Clerk user loaded again.
      const fresh = stateBackend(user) === "redis" ? user : await (await clerkClient()).users.getUser(user.id);
      const now = zoomPayments(await readState(fresh, ["zoomPayments"], { strict: true }), offeringSlug);
      if (zoomClosed(now) || refundBlocks(customer!, offeringSlug, viewer.email, now)) {
        await cancelAndRemember(api, offeringSlug, reg.meetingId, viewer.email);
        return { live: rest, joinNote: "unavailable" };
      }
    }
    // They have a link again, so our earlier cancellation is over: a denial from here on is the
    // host's. Best effort: the next view tries again.
    for (const c of user ? cancelled : []) {
      await patchState(user!, "zoomPayments", (stored) => cancelledOverPatch(stored, c.offering, reg.meetingId, c.at), { alert: "zoom mark" }).catch((e) =>
        console.error(`[zoom] ${offeringSlug}: cancellation mark not cleared: ${e instanceof Error ? e.message : String(e)}`)
      );
    }
    return { live: { ...rest, zoom: { url, meetingId: formatMeetingId(reg.meetingId) } } };
  } catch (e) {
    // Status and path only (lib/zoom.ts errors carry no email).
    console.error(`[zoom] ${offeringSlug}: personal link failed: ${e instanceof Error ? e.message : String(e)}`);
    return { live: rest, joinNote: "unavailable" };
  }
}

/** zoomBlocked with this person's deployed records and students.yaml rows. */
export function refundBlocks(customer: string, offeringSlug: string, email: string, live: ZoomPayments): boolean {
  const e = normalizeEmail(email);
  const all = loadAllEnrollmentRecords(customer);
  const mine = all.filter((r) => r.offering === offeringSlug && normalizeEmail(r.email) === e);
  // A hand-added row counts only while it still grants access (its `until`, if any, not passed).
  const manual = studentAllowsOffering(loadManualStudentsForCustomer(customer), e, offeringSlug);
  // So does a place in another buyer's household (#96), while that purchase isn't refunded or over
  // and an owner hasn't closed access for whoever holds it now (the payer or the email it moved to).
  const households = loadHouseholds(customer);
  const changes = loadAccessChanges(customer);
  const latest = latestAccessChanges(changes);
  const moves = accessMoves(changes);
  const household = hasHouseholdAccess(all.filter((r) => !payerAccessEnded(r, latest, moves)), households, e, offeringSlug, todayUtc());
  // Or in the household of a student who didn't pay (lib/household.ts `host`), while that student has access.
  const hosted = !household && hasHostedHouseholdAccess(loadStudentsForCustomer(customer, { household: false }), households, e, offeringSlug, todayUtc());
  return zoomBlocked(live, mine, manual || household || hosted);
}

type WithLive = { modules: readonly { live?: LiveSession }[] };

/** The offering's Zoom meetings where each student registers for their own link (none: no Zoom registration). */
export function registrationMeetings(offering: WithLive): string[] {
  return [...new Set(offering.modules.flatMap((m) => (m.live?.zoomRegistration ? [m.live.zoomRegistration.meetingId] : [])))];
}

/**
 * Cancels this person's registration and remembers its ids in their live state first, so that when
 * access comes back it isn't taken for a denial by the host. The cancellation matters more: when the
 * mark can't be saved it goes ahead (at worst the host then approves the returning student in Zoom).
 * Only accounts this email gives access to get the mark: the ids may be approved again for its holder.
 */
async function cancelAndRemember(api: ZoomClient, offeringSlug: string, meetingId: string, email: string): Promise<void> {
  await cancelRegistration(api, meetingId, email, (ids) =>
    patchStateByEmail(email, (stored) => cancelledPatch(stored, offeringSlug, meetingId, ids, new Date().toISOString()), { alert: "zoom mark", verifiedOnly: true }).catch((e) =>
      console.error(`[zoom] ${offeringSlug}: cancellation mark not saved: ${e instanceof Error ? e.message : String(e)}`)
    )
  );
}

/**
 * A full refund (#68): cancel the buyer's registration in every registration meeting of the
 * offering, so their link stops working. No-op without registration or credentials. A registration
 * the host denied is left as it is.
 */
export async function cancelZoomForRefund(customer: string, offeringSlug: string, offering: WithLive, email: string): Promise<void> {
  const meetings = registrationMeetings(offering);
  if (!meetings.length) return;
  const api = clientFor(customer);
  if (!api) throw new Error("Zoom registration is on but Zoom credentials are not set");
  for (const id of meetings) await cancelAndRemember(api, offeringSlug, id, email);
}

/**
 * Records a paid or refunded checkout in the buyer's live payment state (idempotent: a session
 * already recorded changes nothing). In Redis (lib/user-state.ts) the check and the write are one
 * compare-and-set, so a concurrent webhook for the same buyer can't drop it. In Clerk metadata
 * (no Redis) there is no compare-and-set, so after writing it reads back and retries while its own
 * event is missing. Either way, when it can't be saved it throws, so Stripe retries the webhook.
 * Returns the saved state.
 */
export async function recordZoomPayment(userId: string, offeringSlug: string, kind: "paid" | "refunded", session: string): Promise<ZoomPayments> {
  const clerk = await clerkClient();
  const has = (p: ZoomPayments) => (kind === "paid" ? p.paid : p.refunded).includes(session);
  const user = await clerk.users.getUser(userId);
  if (stateBackend(user) === "redis") {
    const { after } = await patchState(user, "zoomPayments", (stored) => paymentPatch(stored, offeringSlug, kind, session, new Date().toISOString()), { alert: "payment" });
    const saved = zoomPayments({ zoomPayments: after }, offeringSlug);
    if (!has(saved)) throw new Error(`zoom payment state for ${offeringSlug} was not saved`);
    return saved;
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    const before = zoomPayments((attempt === 0 ? user : await clerk.users.getUser(userId)).privateMetadata, offeringSlug);
    if (has(before)) {
      if (attempt === 0) return before;
      // Written; check once more after a moment that no concurrent write dropped it.
      await new Promise((r) => setTimeout(r, 300 + Math.random() * 400));
      const check = zoomPayments((await clerk.users.getUser(userId)).privateMetadata, offeringSlug);
      if (has(check)) return check;
      continue;
    }
    const after = withPayment(before, { kind, session, at: new Date().toISOString() });
    await clerk.users.updateUserMetadata(userId, { privateMetadata: { zoomPayments: { [offeringSlug]: after } } });
  }
  throw new Error(`zoom payment state for ${offeringSlug} could not be saved (concurrent updates)`);
}

/**
 * The patch that records one paid or refunded checkout in the stored live state, or null when it is
 * already there (a webhook retry). Run inside the compare-and-set, so the check and the write are one.
 */
export function paymentPatch(stored: unknown, offeringSlug: string, kind: "paid" | "refunded", session: string, atIso: string): Record<string, ZoomPayments> | null {
  const before = zoomPayments({ zoomPayments: stored }, offeringSlug);
  if ((kind === "paid" ? before.paid : before.refunded).includes(session)) return null;
  return { [offeringSlug]: withPayment(before, { kind, session, at: atIso }) };
}

/** The closure patch for one offering's live state, or null when nothing changes. */
export function closurePatch(stored: unknown, offeringSlug: string, closed: boolean, nowIso: string): Record<string, unknown> | null {
  const before = zoomPayments({ zoomPayments: stored }, offeringSlug);
  if (!closed && !before.closedAt) return null;
  const { closedAt: _old, ...rest } = before;
  // `wasClosed` stays: once closed, a cached link may be a cancelled one, so look Zoom up afresh.
  // `closedAt: null` removes the mark (the patch deep-merges, in Redis as in Clerk).
  return { [offeringSlug]: closed ? { ...rest, closedAt: nowIso, wasClosed: true as const } : { ...rest, closedAt: null, wasClosed: true as const } };
}

const MAX_CANCELLED = 10;

/** The patch that remembers registrations about to be cancelled, after any remembered before (newest last). */
export function cancelledPatch(stored: unknown, offeringSlug: string, meetingId: string, ids: readonly string[], atIso: string): Record<string, unknown> {
  const before = zoomPayments({ zoomPayments: stored }, offeringSlug).cancelled?.[meetingId]?.ids ?? [];
  return { [offeringSlug]: { cancelled: { [meetingId]: { ids: [...before.filter((id) => !ids.includes(id)), ...ids].slice(-MAX_CANCELLED), at: atIso } } } };
}

/** The patch that forgets a cancellation once it's over, or null when a newer one (or none) is there. */
export function cancelledOverPatch(stored: unknown, offeringSlug: string, meetingId: string, atIso: string): Record<string, unknown> | null {
  if (zoomPayments({ zoomPayments: stored }, offeringSlug).cancelled?.[meetingId]?.at !== atIso) return null;
  return { [offeringSlug]: { cancelled: { [meetingId]: null } } };
}

/**
 * An owner closed (or gave back) this email's access in the admin: mark it on every account with
 * that email, so a lesson opened before the closure deploys doesn't register them again. Giving
 * access back clears the mark.
 */
export async function recordZoomClosure(email: string, offeringSlug: string, closed: boolean): Promise<void> {
  const now = new Date().toISOString();
  await patchStateByEmail(email, (stored) => closurePatch(stored, offeringSlug, closed, now), { alert: "zoom closure" });
}

/**
 * Patches the live state of every account with this email. No account yet: nothing to patch (they
 * can't have a registration), unless Redis already holds state for the email (an account in another
 * Clerk application). `verifiedOnly` skips accounts whose access goes by another address.
 */
async function patchStateByEmail(
  email: string,
  makePatch: (stored: unknown) => Record<string, unknown> | null,
  opts: { alert?: "zoom mark" | "zoom closure"; verifiedOnly?: boolean } = {}
): Promise<void> {
  const clerk = await clerkClient();
  const found = (await clerk.users.getUserList({ emailAddress: [email], limit: 10 })).data;
  const data = opts.verifiedOnly ? found.filter((u) => personOf(u)?.email === normalizeEmail(email)) : found;
  const store = userStateStore();
  if (store) {
    const people = data.filter((u) => personOf(u)?.email === normalizeEmail(email));
    // Each account's Clerk metadata is migrated first (a read does that); then one write for the email.
    for (const u of people) await readState(u, ["zoomPayments"], { strict: true });
    const owner = people[0] ?? ((await store.hmget(personKey(email), ["email"]))[0] ? { email: normalizeEmail(email), clerkId: "" } : null);
    if (owner) await patchState(owner, "zoomPayments", makePatch, { alert: opts.alert });
    // Accounts whose verified email differs (an unverified address matched): their Clerk metadata, as before.
    for (const u of data.filter((x) => !people.includes(x))) {
      const patch = makePatch(metaField(u.privateMetadata, "zoomPayments"));
      if (patch) await clerk.users.updateUserMetadata(u.id, { privateMetadata: { zoomPayments: patch } });
    }
    return;
  }
  for (const u of data) {
    const patch = makePatch(metaField(u.privateMetadata, "zoomPayments"));
    if (patch) await clerk.users.updateUserMetadata(u.id, { privateMetadata: { zoomPayments: patch } });
  }
}

/**
 * A paid checkout, after its enrollment record is written: marks it in the buyer's live payment state.
 * With Zoom registration that mark lifts an earlier refund's block, so a failure is thrown and Stripe
 * retries. Without it, access doesn't need the mark (the post-payment pass falls back to the checkout's
 * own time, lib/paid-access-grant.ts grantRevoked), so a failure is only logged.
 */
export async function zoomAfterPaid(userId: string, offeringSlug: string, offering: WithLive, session: string): Promise<void> {
  try {
    await recordZoomPayment(userId, offeringSlug, "paid", session);
  } catch (e) {
    if (registrationMeetings(offering).length) throw e;
    console.error(`[stripe] ${offeringSlug} ${session}: paid mark not saved (no Zoom registration, not retried): ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * A full refund (#68): record it, then cancel the buyer's Zoom registration only if no other grant
 * still stands (another purchase, a students.yaml row, a repurchase after an older refund). When the
 * state can't be saved, cancel anyway (fail closed) and throw so Stripe retries.
 */
export async function zoomAfterRefund(
  customer: string,
  offeringSlug: string,
  offering: { modules: readonly { live?: LiveSession }[] },
  buyer: { email: string; userId: string; stripeSession: string }
): Promise<void> {
  let state: ZoomPayments;
  try {
    state = await recordZoomPayment(buyer.userId, offeringSlug, "refunded", buyer.stripeSession);
  } catch (e) {
    await cancelZoomForRefund(customer, offeringSlug, offering, buyer.email).catch(() => undefined);
    throw e;
  }
  if (refundBlocks(customer, offeringSlug, buyer.email, state)) await cancelZoomForRefund(customer, offeringSlug, offering, buyer.email);
}
