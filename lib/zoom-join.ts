import { clerkClient, currentUser } from "@clerk/nextjs/server";
import { customerOfOffering } from "@/lib/content-roots";
import { accessMoves, latestAccessChanges, payerAccessEnded } from "@/lib/access-changes";
import { hasHouseholdAccess, loadAccessChanges, loadAllEnrollmentRecords, loadHouseholds } from "@/lib/enrollment-records";
import { disputeSupersedes, type DisputeMark } from "@/lib/disputes";
import { readHouseholdEvents } from "@/lib/enrollment-writer";
import { foldHousehold, householdHostKey } from "@/lib/household";
import { logErrorText } from "@/lib/log-error";
import { hasHostedHouseholdAccess, loadManualStudentsForCustomer, loadStudentsForCustomer, normalizeEmail, studentAllowsOffering, studentsWithoutPayments, todayUtc } from "@/lib/students";
import { formatMeetingId, type LiveSession } from "@/lib/live-sessions";
import { mergePatch, metaField, patchState, personKey, personOf, readState, stateBackend, userStateStore } from "@/lib/user-state";
import { accountEmails } from "@/lib/verified-email";
import { cancelRegistration, liveDisputes, personalJoin, recentRefunds, ZoomClient, withPayment, zoomBlocked, zoomCancelled, zoomClosed, zoomCredentials, zoomPayments, type ZoomPayments } from "@/lib/zoom";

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
    // Anyone with a refund, a dispute or an owner's closure on record (access since restored) gets a fresh look
    // at Zoom: a cached link may have been cancelled on another server.
    const cancelled = zoomCancelled(state, reg.meetingId).sort((a, b) => a.at.localeCompare(b.at));
    const { url, approved } = await personalJoin(api, reg.meetingId, { email: viewer.email, firstName, lastName }, Date.now(), {
      fresh: payments.refunded.length > 0 || Boolean(payments.wasClosed || payments.closedAt || payments.disputes) || cancelled.length > 0,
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
        console.error(`[zoom] ${offeringSlug}: cancellation mark not cleared: ${logErrorText(e)}`)
      );
    }
    return { live: { ...rest, zoom: { url, meetingId: formatMeetingId(reg.meetingId) } } };
  } catch (e) {
    // Status and path only (lib/zoom.ts errors carry no email).
    console.error(`[zoom] ${offeringSlug}: personal link failed: ${logErrorText(e)}`);
    return { live: rest, joinNote: "unavailable" };
  }
}

/**
 * zoomBlocked with this person's deployed records, students.yaml rows and household places. A payment
 * the live state saw refunded or disputed covers nobody, also before that is deployed; `refunded` names
 * more of them (the refund being handled, whenever Stripe delivers it).
 */
export function refundBlocks(customer: string, offeringSlug: string, email: string, live: ZoomPayments, refunded: readonly string[] = []): boolean {
  const e = normalizeEmail(email);
  const gone = new Set([...recentRefunds(live), ...refunded]);
  const disputes = liveDisputes(live);
  const all = loadAllEnrollmentRecords(customer, disputes).map((r) => (gone.has(r.stripeSession) ? { ...r, refund: r.refund ?? true } : r));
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
  const own = () => (gone.size || disputes.length ? studentsWithoutPayments(customer, gone, disputes) : loadStudentsForCustomer(customer, { household: false }));
  const hosted = !household && hasHostedHouseholdAccess(own(), households, e, offeringSlug, todayUtc());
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
 * `mustRemember` (a dispute's pause, which a win must be able to undo): without the mark nothing is
 * cancelled, and it throws.
 */
async function cancelAndRemember(api: ZoomClient, offeringSlug: string, meetingId: string, email: string, mustRemember = false): Promise<void> {
  await cancelRegistration(api, meetingId, email, (ids) =>
    patchStateByEmail(email, (stored) => cancelledPatch(stored, offeringSlug, meetingId, ids, new Date().toISOString()), { alert: "zoom mark", verifiedOnly: true }).catch((e) => {
      if (mustRemember) throw e;
      console.error(`[zoom] ${offeringSlug}: cancellation mark not saved: ${logErrorText(e)}`);
    })
  );
}

/**
 * After a full refund or closed access (#68): cancel this email's registration in every registration
 * meeting of the offering, so their link stops working. One meeting failing (say, deleted in Zoom)
 * doesn't keep them in the others; then it throws. No-op without registration; throws when Zoom's
 * credentials are missing. A registration the host denied is left as it is.
 */
export async function cancelZoomForRefund(customer: string, offeringSlug: string, offering: WithLive, email: string, opts: { mustRemember?: boolean } = {}): Promise<void> {
  const meetings = registrationMeetings(offering);
  if (!meetings.length) return;
  const api = clientFor(customer);
  if (!api) throw new Error("Zoom registration is on but Zoom credentials are not set");
  const errors = new Map<string, unknown>();
  for (const id of meetings) {
    await cancelAndRemember(api, offeringSlug, id, email, opts.mustRemember).catch((e) => errors.set(e instanceof Error ? e.message : String(e), e));
  }
  if (errors.size > 1) throw new Error([...errors.values()].map(logErrorText).join("; "));
  if (errors.size) throw [...errors.values()][0];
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
 * Clerk application). `verifiedOnly` skips accounts that haven't verified this email. One that has it
 * as a second address gets the patch too: in Redis under this email, where the account finds it if it
 * becomes the main one.
 */
async function patchStateByEmail(
  email: string,
  makePatch: (stored: unknown) => Record<string, unknown> | null,
  opts: { alert?: "payment" | "zoom mark" | "zoom closure"; verifiedOnly?: boolean } = {}
): Promise<void> {
  const clerk = await clerkClient();
  const found = (await clerk.users.getUserList({ emailAddress: [email], limit: 10 })).data;
  const data = opts.verifiedOnly ? found.filter((u) => accountEmails(u).includes(normalizeEmail(email))) : found;
  const store = userStateStore();
  if (store) {
    const people = data.filter((u) => personOf(u)?.email === normalizeEmail(email));
    // Each account's Clerk metadata is migrated first (a read does that); then one write for the email.
    for (const u of people) await readState(u, ["zoomPayments"], { strict: true });
    const known = async () => (opts.verifiedOnly && data.length > 0) || Boolean((await store.hmget(personKey(email), ["email"]))[0]);
    const owner = people[0] ?? ((await known()) ? { email: normalizeEmail(email), clerkId: "" } : null);
    if (owner) await patchState(owner, "zoomPayments", makePatch, { alert: opts.alert });
    // Accounts whose verified email differs (an unverified address matched): their Clerk metadata, as before.
    for (const u of opts.verifiedOnly ? [] : data.filter((x) => !people.includes(x))) {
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
 * own time, lib/paid-access-grant.ts grantRevoked), so a failure is only logged. The course is asked for
 * only then; if it can't be read (a mistake in its file), it counts as one with Zoom registration.
 */
export async function zoomAfterPaid(userId: string, offeringSlug: string, loadOffering: (slug: string) => WithLive, session: string): Promise<void> {
  try {
    await recordZoomPayment(userId, offeringSlug, "paid", session);
  } catch (e) {
    if (hasRegistration(offeringSlug, loadOffering)) throw e;
    console.error(`[stripe] ${offeringSlug} ${session}: paid mark not saved (no Zoom registration, not retried): ${logErrorText(e)}`);
  }
}

function hasRegistration(offeringSlug: string, loadOffering: (slug: string) => WithLive): boolean {
  try {
    return registrationMeetings(loadOffering(offeringSlug)).length > 0;
  } catch {
    return true;
  }
}

/** The members of one household (a payment's or a host's) for this offering, as stored right now, not as of the last deploy. */
async function membersNow(customer: string, offeringSlug: string, key: string): Promise<string[]> {
  const household = foldHousehold((await readHouseholdEvents(customer, key)).events).get(key);
  return household?.offering === offeringSlug ? household.members.map((m) => normalizeEmail(m.email)) : [];
}

/**
 * The refund of these checkouts of one buyer may have ended this email's access too (a household
 * place, or another address of the buyer's account): when nothing else gives them access, their live
 * state remembers the refund first, so a lesson opened before the deploy doesn't register them again,
 * and then their registration is cancelled. Any later way in (they buy, the household pays again)
 * lifts it, as it does for the buyer. An owner's closure (recordZoomClosure) isn't used here: it would
 * hold them off for hours after the household pays again, and end a purchase of their own just made.
 */
async function endAfterRefund(customer: string, offeringSlug: string, offering: WithLive, email: string, sessions: readonly string[]): Promise<void> {
  let ended = false;
  // Decided inside the compare-and-set: a purchase of their own that lands meanwhile counts.
  const patch = (stored: unknown) => {
    const before = zoomPayments({ zoomPayments: stored }, offeringSlug);
    const at = new Date().toISOString();
    const after = sessions.reduce((s, session) => withPayment(s, { kind: "refunded", session, at }), before);
    ended = refundBlocks(customer, offeringSlug, email, after, sessions);
    return ended && after !== before ? { [offeringSlug]: { refunded: after.refunded, refundedAt: after.refundedAt } } : null;
  };
  patch(undefined); // for someone without an account (the patch below is then never asked for)
  await patchStateByEmail(email, patch, { alert: "payment", verifiedOnly: true });
  if (ended) await cancelZoomForRefund(customer, offeringSlug, offering, email);
}

/**
 * A full refund (#68): record it, then cancel the Zoom registrations it ends, only where no other
 * grant still stands (another purchase, a students.yaml row, a household place, a repurchase after an
 * older refund): the checkout's email, every other verified address of the buyer's account, and the
 * household members who had their access through this payment. One failure doesn't stop the others;
 * then it throws, so Stripe retries, and every step can repeat. When the refund can't be saved,
 * cancel the checkout's email anyway (fail closed; not when the deployed records show another way in)
 * and throw.
 */
export async function zoomAfterRefund(
  customer: string,
  offeringSlug: string,
  offering: WithLive,
  buyer: { email: string; userId: string; stripeSession: string }
): Promise<void> {
  const session = buyer.stripeSession;
  let state: ZoomPayments;
  try {
    state = await recordZoomPayment(buyer.userId, offeringSlug, "refunded", session);
  } catch (e) {
    let ended = true;
    try {
      ended = refundBlocks(customer, offeringSlug, buyer.email, { paid: [], refunded: [session] }, [session]);
    } catch {
      // The records can't be read either: cancel.
    }
    if (ended) await cancelZoomForRefund(customer, offeringSlug, offering, buyer.email).catch(() => undefined);
    throw e;
  }
  if (!registrationMeetings(offering).length) return;

  const failed = new Map<string, unknown>();
  const step = async <T>(run: () => Promise<T>, otherwise: T): Promise<T> => {
    try {
      return await run();
    } catch (e) {
      failed.set(e instanceof Error ? e.message : String(e), e);
      return otherwise;
    }
  };

  // With an earlier refund of theirs that isn't deployed yet: it covers nobody either.
  const refunds = [...new Set([...recentRefunds(state), session])];
  const paidWith = normalizeEmail(buyer.email);
  // The buyer's own access stands (say, a second purchase): their registrations stay, whatever the address.
  const addresses: string[] = [];
  if (refundBlocks(customer, offeringSlug, paidWith, state, refunds)) {
    const account = await step(async () => (await clerkClient()).users.getUser(buyer.userId), null);
    // The account's main address last: the newest cancellation remembered is the one a return goes by.
    const main = account ? personOf(account)?.email : undefined;
    addresses.push(...new Set([paidWith, ...(account ? accountEmails(account) : [])]));
    addresses.sort((a, b) => Number(a === main) - Number(b === main));
  }
  for (const email of addresses) {
    await step(
      () => (email === paidWith ? cancelZoomForRefund(customer, offeringSlug, offering, email) : endAfterRefund(customer, offeringSlug, offering, email, refunds)),
      undefined
    );
  }

  // Household members (#96) of this payment, and of a household the buyer hosts without a payment of
  // its own (lib/household.ts `host`), which goes by the buyer's access.
  const members = new Set<string>();
  for (const key of [session, ...addresses.map((a) => householdHostKey(offeringSlug, a))]) {
    for (const m of await step(() => membersNow(customer, offeringSlug, key), [])) members.add(m);
  }
  for (const email of members) {
    if (!addresses.includes(email)) await step(() => endAfterRefund(customer, offeringSlug, offering, email, refunds), undefined);
  }

  const errors = [...failed.values()];
  if (errors.length > 1) throw new Error(errors.map(logErrorText).join("; "));
  if (errors.length) throw errors[0];
}

/** The patch that records one dispute event in the stored live state, or null when what is there already says as much. */
export function disputePatch(stored: unknown, offeringSlug: string, mark: DisputeMark, seenIso: string): Record<string, unknown> | null {
  const known = zoomPayments({ zoomPayments: stored }, offeringSlug).disputes;
  if (known && Object.hasOwn(known, mark.dispute) && !disputeSupersedes(mark, known[mark.dispute]!)) return null;
  return { [offeringSlug]: { disputes: { [mark.dispute]: { session: mark.stripeSession, state: mark.state, at: mark.at, seen: seenIso } } } };
}

/**
 * A card dispute of a payment, after its file is written (lib/disputes.ts). The buyer's live state
 * remembers the dispute's state, so the post-payment pass and a new Zoom link go by it at once. Then,
 * with Zoom registration, the same people a refund of this payment would reach (zoomAfterRefund):
 * - open or lost: whoever has no other way in gets the mark too, and their registrations are cancelled.
 *   Each cancellation is remembered first (or not made), so after a win the platform registers and
 *   approves them again by itself when they next open the lesson, without the host;
 * - won: their marks say so.
 * Events may come twice or out of order: the state that stands decides, not the event at hand, and for
 * the household it is the buyer's that counts (a member whose access was never paused has none of
 * their own, and the deployed files may still say "open"). Any failure is thrown at the end, so Stripe retries, and every step can repeat.
 */
export async function zoomAfterDispute(
  customer: string,
  offeringSlug: string,
  offering: WithLive,
  buyer: { email: string; userId: string },
  mark: DisputeMark
): Promise<void> {
  const seen = new Date().toISOString();
  const session = mark.stripeSession;
  /** The state with `patch` in; the dispute (`m` if it isn't there) counts as just seen, however late Stripe's retry is. */
  const stateWith = (stored: unknown, patch: Record<string, unknown> | null, m: DisputeMark): ZoomPayments => {
    const state = zoomPayments({ zoomPayments: patch ? mergePatch(stored, patch) : stored }, offeringSlug);
    const known = state.disputes?.[m.dispute] ?? { session, state: m.state, at: m.at, seen };
    return { ...state, disputes: { ...state.disputes, [m.dispute]: { ...known, seen } } };
  };
  const over = (state: ZoomPayments) => state.disputes![mark.dispute]!.state === "won";

  // A deleted account has no pass and no state of its own; its email is still followed below.
  const account = await (await clerkClient()).users.getUser(buyer.userId).catch((e: unknown) => {
    if ((e as { status?: unknown } | null)?.status === 404) return null;
    throw e;
  });
  const saved = account ? (await patchState(account, "zoomPayments", (stored) => disputePatch(stored, offeringSlug, mark, seen), { alert: "payment" })).after : undefined;
  if (!registrationMeetings(offering).length) return;
  const state = stateWith(saved, null, mark);
  const { state: stands, at } = state.disputes![mark.dispute]!;
  const standing: DisputeMark = { ...mark, state: stands, at };

  const failed = new Map<string, unknown>();
  const step = async <T>(run: () => Promise<T>, otherwise: T): Promise<T> => {
    try {
      return await run();
    } catch (e) {
      failed.set(e instanceof Error ? e.message : String(e), e);
      return otherwise;
    }
  };
  const follow = async (email: string) => {
    let ended = false;
    // Decided inside the compare-and-set, as in endAfterRefund.
    const patch = (stored: unknown) => {
      const known = zoomPayments({ zoomPayments: stored }, offeringSlug).disputes;
      const wanted = disputePatch(stored, offeringSlug, standing, seen);
      const after = stateWith(stored, wanted, standing);
      ended = !over(after) && refundBlocks(customer, offeringSlug, email, after);
      // Nothing to say to someone whose access never depended on this payment, or who never had the mark.
      return ended || (known && Object.hasOwn(known, mark.dispute)) ? wanted : null;
    };
    patch(undefined); // for someone without an account (the patch below is then never asked for)
    await patchStateByEmail(email, patch, { alert: "payment", verifiedOnly: true });
    if (ended) await cancelZoomForRefund(customer, offeringSlug, offering, email, { mustRemember: true });
  };

  const paidWith = normalizeEmail(buyer.email);
  // The buyer's own access stands (say, a second purchase): their registrations stay, whatever the address.
  const addresses: string[] = [];
  if (over(state) || refundBlocks(customer, offeringSlug, paidWith, state)) {
    // The account's main address last: the newest cancellation remembered is the one a return goes by.
    const main = account ? personOf(account)?.email : undefined;
    addresses.push(...new Set([paidWith, ...(account ? accountEmails(account) : [])]));
    addresses.sort((a, b) => Number(a === main) - Number(b === main));
  }
  // The household of this payment, and one the buyer hosts without a payment of its own.
  const members = new Set<string>();
  for (const key of [session, ...addresses.map((a) => householdHostKey(offeringSlug, a))]) {
    for (const m of await step(() => membersNow(customer, offeringSlug, key), [])) members.add(m);
  }
  for (const email of new Set([...addresses, ...members])) await step(() => follow(email), undefined);

  const errors = [...failed.values()];
  if (errors.length > 1) throw new Error(errors.map(logErrorText).join("; "));
  if (errors.length) throw errors[0];
}
