import { clerkClient, currentUser } from "@clerk/nextjs/server";
import { customerOfOffering } from "@/lib/content-roots";
import { loadAllEnrollmentRecords } from "@/lib/enrollment-records";
import { loadManualStudentsForCustomer, normalizeEmail, studentAllowsOffering, todayUtc } from "@/lib/students";
import { formatMeetingId, type LiveSession } from "@/lib/live-sessions";
import { cancelRegistration, personalJoinUrl, ZoomClient, zoomBlocked, zoomCredentials, zoomRefundFlag, type ZoomRefundFlag } from "@/lib/zoom";

const clients = new Map<string, ZoomClient>();

function clientFor(customer: string): ZoomClient | null {
  const creds = zoomCredentials(customer);
  if (!creds) return null;
  let c = clients.get(customer);
  if (!c) clients.set(customer, (c = new ZoomClient(creds)));
  return c;
}

export type JoinNote = "team" | "unavailable";

/**
 * The session as this viewer should see it (#68). With Zoom registration, an enrolled student gets
 * their own join link (registered on first view); the course team gets a note instead (they start
 * the meeting from Zoom); when Zoom can't be reached, a note to try again. Server-only, after the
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
    if (refundBlocks(customer!, offeringSlug, viewer.email, zoomRefundFlag(user?.privateMetadata, offeringSlug))) {
      return { live: rest, joinNote: "unavailable" };
    }
    const firstName = user?.firstName?.trim() || viewer.email.split("@")[0]!.slice(0, 60);
    const lastName = user?.lastName?.trim() || undefined;
    const url = await personalJoinUrl(api, reg.meetingId, { email: viewer.email, firstName, lastName });
    return { live: { ...rest, zoom: { url, meetingId: formatMeetingId(reg.meetingId) } } };
  } catch (e) {
    // Status and path only (lib/zoom.ts errors carry no email).
    console.error(`[zoom] ${offeringSlug}: personal link failed: ${e instanceof Error ? e.message : String(e)}`);
    return { live: rest, joinNote: "unavailable" };
  }
}

/**
 * Whether a refund keeps this person from a new registration: the Clerk flag (live, set by the
 * refund webhook), or deployed records showing only a refunded purchase. Restored access (a
 * students.yaml row, another purchase, a deleted refund file) lifts it.
 */
export function refundBlocks(customer: string, offeringSlug: string, email: string, flag: ZoomRefundFlag | null): boolean {
  const e = normalizeEmail(email);
  const mine = loadAllEnrollmentRecords(customer).filter((r) => r.offering === offeringSlug && normalizeEmail(r.email) === e);
  // A hand-added row counts only while it still grants access (its `until`, if any, not passed).
  const manual = studentAllowsOffering(loadManualStudentsForCustomer(customer), e, offeringSlug);
  if (zoomBlocked(flag, mine, manual)) return true;
  const today = todayUtc();
  return !manual && mine.some((r) => r.refund) && !mine.some((r) => !r.refund && (!r.until || r.until >= today));
}

/**
 * A full refund (#68): cancel the buyer's registration in every registration meeting of the
 * offering, so their link stops working. No-op without registration or credentials.
 */
export async function cancelZoomForRefund(customer: string, offering: { modules: readonly { live?: LiveSession }[] }, email: string): Promise<void> {
  const meetings = [...new Set(offering.modules.flatMap((m) => (m.live?.zoomRegistration ? [m.live.zoomRegistration.meetingId] : [])))];
  if (!meetings.length) return;
  const api = clientFor(customer);
  if (!api) throw new Error("Zoom registration is on but Zoom credentials are not set");
  for (const id of meetings) await cancelRegistration(api, id, email);
}

/** Sets (with the refunded checkout) or clears the refund block for one offering; idempotent. */
export async function markZoomRefunded(userId: string, offeringSlug: string, session: string | null): Promise<void> {
  const clerk = await clerkClient();
  const current = zoomRefundFlag((await clerk.users.getUser(userId)).privateMetadata, offeringSlug);
  if (session ? current?.session === session : !current) return; // keep the first `at`
  const value = session ? { session, at: new Date().toISOString() } : null;
  await clerk.users.updateUserMetadata(userId, { privateMetadata: { zoomRefunded: { [offeringSlug]: value } } });
}
