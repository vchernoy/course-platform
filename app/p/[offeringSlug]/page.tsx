import { logErrorText } from "@/lib/log-error";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EnrollmentSection } from "@/components/offering/EnrollmentSection";
import { ViewAsBar } from "@/components/ViewAsBar";
import { NotifyMe } from "@/components/NotifyMe";
import {
  type OfferingFormat,
  effectiveOfferingVisibility,
  hasOfferingLanding,
  isPublicOfferingLanding,
  loadOffering,
} from "@/lib/offerings";
import { isSafeSlug } from "@/lib/slug";
import { groupModules } from "@/lib/module-groups";
import { auth, currentUser } from "@clerk/nextjs/server";
import { cookies } from "next/headers";
import { REF_COOKIE } from "@/lib/referral-attribution";
import { loadReferralSettings, referralDiscountRule, referralsWithCookie, referrerForPurchase } from "@/lib/referral-profile";
import { canAccessOfferingNow, canEditOffering, getCurrentUserEmail, viewAsFor } from "@/lib/authz";
import { customerOfOffering } from "@/lib/content-roots";
import { kitApiKey } from "@/lib/kit";
import type { OfferingEnrollment } from "@/lib/offerings";
import { accessPausedByDispute, pausedAccessContact } from "@/lib/paused-access";
import { platformPaymentsReady } from "@/lib/payments-ready";
import { modulesForLanding } from "@/lib/offering-release";
import { parseCodesInput } from "@/lib/discounts";
import { liveUses } from "@/lib/discount-live-uses";
import { NO_LIVE_USES, quoteForBuyer } from "@/lib/discounts-load";
import { creditPeek, quoteWithFreeCredit } from "@/lib/credit-reserve";
import { isCreditId } from "@/lib/credits";
import { formatMoney, type OfferingMeta } from "@/lib/offerings";
import { trackReferralVisit } from "@/lib/referral-visit";
import { accountEmails } from "@/lib/verified-email";
import { trackCodeLinkVisit } from "@/lib/code-link-visit";
import { codesWorked, mayTryCodes, noteWrongCodes } from "@/lib/code-throttle";
import { isCheckoutReturn, NEWS_COOKIE } from "@/lib/checkout-return";

/**
 * The referral discount this signed-in buyer would get now (#24): the same check as checkout, with
 * the browser's clicks counted even before they reach the profile. Null when not referred.
 *
 * `profileOnly`: back from checkout, which has just tried to move those clicks into the profile. Only
 * what got there counts for it, so a click that couldn't be saved must not lower the price here again.
 */
async function referralDiscountFor(customer: string, offeringSlug: string, email: string, profileOnly: boolean) {
  try {
    const user = await currentUser();
    if (!user) return null;
    const referrals = await referralsWithCookie(user, profileOnly ? undefined : (await cookies()).get(REF_COOKIE)?.value);
    if (!Object.hasOwn(referrals, offeringSlug)) return null;
    const settings = loadReferralSettings(customer);
    const rule = referralDiscountRule(settings, offeringSlug);
    if (!rule) return null;
    const referrer = await referrerForPurchase(customer, offeringSlug, { userId: user.id, email, otherEmails: accountEmails(user), createdAtMs: user.createdAt, referrals });
    return referrer ? rule : null;
  } catch {
    return null;
  }
}

/** Who is looking at the page, for the enrollment button (only computed for platform checkout). */
async function enrollmentViewer(offeringSlug: string, offering: OfferingMeta, enrollment: OfferingEnrollment | undefined, codeInput: unknown, returned: boolean) {
  if (enrollment?.status !== "open" || enrollment.amount === undefined) return undefined;
  const customer = customerOfOffering(offeringSlug);
  const paymentsReady = platformPaymentsReady(offeringSlug);
  const { userId } = await auth();
  if (!userId) {
    // A link with ?code=… opened before signing in: carry the codes through sign-in (shown back to them).
    const codes = parseCodesInput(codeInput).filter((c) => /^[A-Z0-9_-]{4,64}$/.test(c));
    return { signedIn: false, enrolled: false, paymentsReady, ...(codes.length ? { codes } : {}) };
  }
  const email = await getCurrentUserEmail();
  // Previewing editors: as a student they're enrolled, as a visitor they aren't.
  const viewAs = await viewAsFor(email, offeringSlug);
  const enrolled = viewAs ? viewAs === "student" : await canAccessOfferingNow(email, offeringSlug);
  // Paid already, and the payment is disputed: no second "Pay" button, a note with who to write to.
  if (!enrolled && !viewAs && accessPausedByDispute(email, offeringSlug)) return { signedIn: true, enrolled, paymentsReady, pausedContact: pausedAccessContact(offeringSlug) };
  if (enrolled || !paymentsReady) return { signedIn: true, enrolled, paymentsReady };
  // This buyer's own price: automatic discounts they qualify for, plus codes they entered. Rules,
  // groups and other codes stay on the server.
  let price;
  try {
    const referral = customer && email ? await referralDiscountFor(customer, offeringSlug, email, returned) : null;
    const now = Date.now();
    // Too many codes that didn't work in the last hour: codes aren't checked (lib/code-throttle.ts).
    // An editor previewing as a visitor is limited like any visitor.
    const entered = parseCodesInput(codeInput);
    const may = await mayTryCodes(userId, entered);
    const codes = may ? entered : [];
    const live = customer ? await liveUses(customer, offeringSlug, codes) : NO_LIVE_USES;
    const peek = creditPeek();
    // A credit held by another of this buyer's checkouts is shown as the next best one (as checkout does).
    const { quote: q } = await quoteWithFreeCredit(
      (excluded) => quoteForBuyer(offeringSlug, offering, email ?? null, codes, now, referral ? [referral] : [], excluded, live),
      isCreditId,
      async (id) => !peek || !(await peek(id, `${userId}|${offeringSlug}`).catch(() => false))
    );
    if (q && may) {
      await codesWorked(userId, codes.filter((c) => !q.invalidCodes.includes(c)));
      await noteWrongCodes(offeringSlug, userId, q.invalidCodes);
    }
    if (q) {
      const currency = enrollment.currency ?? "usd";
      const money = (minor: number) => formatMoney(minor / 100, currency);
      price = {
        list: money(q.listMinor),
        total: money(q.totalMinor),
        totalMinor: q.totalMinor,
        lines: q.applied.map((a) => ({ label: a.label, saved: money(a.savedMinor) })),
        codes: q.applied.flatMap((a) => (a.code ? [a.code] : [])),
        invalidCodes: q.invalidCodes,
        ...(may === false ? { codeLimit: true } : {}),
        ...(may === null ? { codesUnchecked: true } : {}),
        ...(q.totalMinor === 0 ? { free: true } : {}),
      };
    }
  } catch (e) {
    console.error(`[discounts] ${offeringSlug}: ${logErrorText(e)}`);
  }
  // The "email me about future classes" box, only when this customer has a mailing list (Kit).
  const newsletter = Boolean(customer && kitApiKey(customer));
  // Ticked only for the buyer who ticked it a moment ago and was sent back by checkout.
  const newsTicked = newsletter && returned && (await cookies()).get(NEWS_COOKIE)?.value === userId;
  return { signedIn: true, enrolled, paymentsReady, price, ...(newsletter ? { newsletter } : {}), ...(newsTicked ? { newsTicked } : {}) };
}

type Props = {
  params: Promise<{ offeringSlug: string }>;
  searchParams: Promise<{ checkout?: string | string[]; code?: string | string[]; ref?: string | string[]; via?: string | string[] }>;
};

function formatBadgeLabel(format: OfferingFormat): string {
  if (format === "course" || format === "mini-course") return "Course";
  if (format === "webinar") return "Webinar";
  return "Workshop";
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { offeringSlug } = await params;
  if (!isSafeSlug(offeringSlug)) {
    return { title: "Not found" };
  }

  let offering;
  try {
    offering = loadOffering(offeringSlug);
  } catch {
    return { title: "Offering not found" };
  }

  if (!isPublicOfferingLanding(offering) && !(hasOfferingLanding(offering) && canEditOffering(await getCurrentUserEmail(), offeringSlug))) {
    return { title: "Not found" };
  }

  const visibility = effectiveOfferingVisibility(offering);
  const robots =
    visibility === "unlisted"
      ? ({ index: false, follow: false } satisfies Metadata["robots"])
      : undefined;

  return {
    title: `${offering.title}`,
    description: offering.description,
    robots,
  };
}

export default async function PublicOfferingLandingPage({ params, searchParams }: Props) {
  const { offeringSlug } = await params;
  const checkoutParam = (await searchParams).checkout;

  if (!isSafeSlug(offeringSlug)) {
    notFound();
  }

  let offering;
  try {
    offering = loadOffering(offeringSlug);
  } catch {
    notFound();
  }

  const viewerEmail = await getCurrentUserEmail();
  // Owners and editors also see the landing of a draft or not-yet-open offering (#73), marked.
  const teamPreview = !isPublicOfferingLanding(offering) && hasOfferingLanding(offering) && canEditOffering(viewerEmail, offeringSlug);
  if (!isPublicOfferingLanding(offering) && !teamPreview) {
    notFound();
  }

  // Referral links (#24): count the click, keep it in a signed-in visitor's profile.
  if (!teamPreview) {
    const sp = await searchParams;
    await trackReferralVisit(offeringSlug, sp.ref);
    await trackCodeLinkVisit(offeringSlug, sp.code, sp.via);
  }

  const viewAs = await viewAsFor(viewerEmail, offeringSlug);
  const dateLine = [offering.startDate, offering.endDate].filter(Boolean).join(" → ");

  return (
    <>
    <ViewAsBar offeringSlug={offeringSlug} returnPath={`/p/${offeringSlug}`} />
    <main className="mx-auto max-w-3xl px-6 py-8 lg:py-12">
      {teamPreview ? (
        <p className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950" data-offering-unreleased>
          {offering.draft
            ? "Draft: only owners and editors see this page and the course. Checkout is off. Remove draft: true from offering.yaml to open it."
            : `Opens ${offering.opensAt}: until then only owners and editors see this page and the course, and checkout is off.`}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex rounded-full bg-zinc-100 px-2.5 py-0.5 text-xs font-semibold text-zinc-700">
          {formatBadgeLabel(offering.format)}
        </span>
      </div>

      <h1 className="mt-4 text-3xl font-bold tracking-tight text-zinc-900">{offering.title}</h1>

      {dateLine ? (
        <p className="mt-3 text-sm text-zinc-600">
          <span className="font-medium text-zinc-800">Dates </span>
          {dateLine}
        </p>
      ) : null}

      {offering.description ? (
        <p className="mt-4 text-base leading-relaxed text-zinc-700">{offering.description}</p>
      ) : null}

      <section className="mt-12 border-t border-zinc-200 pt-10">
        <h2 className="text-xl font-semibold text-zinc-900">Syllabus</h2>
        <p className="mt-2 text-sm text-zinc-600">
          Outline only — full lessons are available to enrolled students after sign-in.
        </p>
        <ol className="mt-6 space-y-8">
          {groupModules(modulesForLanding(offering)).map((g) => (
            <li key={g.modules[0]!.slug}>
              {g.group ? <h3 className="mb-4 border-b border-zinc-200 pb-2 text-lg font-semibold text-zinc-900">{g.group}</h3> : null}
              <ol className="space-y-8">
                {g.modules.map((mod) => (
                  <li key={mod.slug}>
                    <p className="font-semibold text-zinc-900">{mod.title}</p>
                    {mod.date ? <p className="mt-1 text-sm text-zinc-500">Live session {mod.date}</p> : null}
                    {mod.description ? <p className="mt-1 text-sm text-zinc-600">{mod.description}</p> : null}
                    <ul className="mt-3 space-y-2 border-l border-zinc-200 pl-4">
                      {mod.lessons.map((les) => (
                        <li key={les.slug} className="text-sm text-zinc-700">
                          {les.title}
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ol>
            </li>
          ))}
        </ol>
      </section>

      <EnrollmentSection
        offeringSlug={offeringSlug}
        enrollment={offering.enrollment}
        viewer={await enrollmentViewer(offeringSlug, offering, offering.enrollment, (await searchParams).code, isCheckoutReturn(checkoutParam))}
        checkoutProblem={typeof checkoutParam === "string" ? checkoutParam : viewAs === "visitor" ? "preview" : undefined}
        previewing={viewAs !== null || teamPreview}
        signedIn={Boolean((await auth()).userId)}
      />
      {offering.enrollment?.status === "waitlist" && !offering.enrollment.waitlistUrl ? (
        <NotifyMe
          offering={offeringSlug}
          title="Get notified when enrollment opens"
          text="Leave your email and we'll write when we announce the dates and price. No spam; unsubscribe in one click."
        />
      ) : (
        <NotifyMe offering={offeringSlug} />
      )}
    </main>
    </>
  );
}
