import { DifferentEmailHint } from "@/components/DifferentEmailHint";
import type { ListedOffering, ListedSite } from "@/lib/listings";

/** The anchor of the dashboard's "More classes and pages" list. */
export const AVAILABLE_SECTION_ID = "group-available";

/**
 * Courses and sites listed for everyone (public and open). Unlisted, draft or scheduled ones that
 * an editor sees marked don't count: "Browse courses" is for what any student can browse.
 */
export function publiclyListedCount(offerings: readonly ListedOffering[], sites: readonly ListedSite[]): number {
  return offerings.filter((o) => !o.unlisted && !o.label).length + sites.filter((s) => !s.unlisted && !s.label).length;
}

/**
 * The dashboard of someone with no class yet: the "different email?" hint and, when there are
 * courses or sites listed for everyone, a link to them (the list below on the same page).
 */
export function EmptyDashboard({ email, hasAvailable, browse }: { email?: string | null; hasAvailable: boolean; browse: boolean }) {
  return (
    <div className="mt-10 rounded-xl border border-dashed border-zinc-300 bg-zinc-50/80 px-6 py-10 text-center" data-empty-dashboard>
      <p className="text-base font-medium text-zinc-900">You&apos;re not enrolled in a class yet.</p>
      <p className="mx-auto mt-2 max-w-md text-sm text-zinc-600">
        {hasAvailable ? "Pick a class below to see the program and enroll. Classes you join appear here." : "Classes you join appear here."}
      </p>
      <DifferentEmailHint email={email} what="a course" className="mx-auto mt-4 max-w-md" />
      {browse ? (
        <a
          href={`#${AVAILABLE_SECTION_ID}`}
          className="mt-6 inline-flex rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800"
          data-browse-courses
        >
          Browse courses
        </a>
      ) : null}
    </div>
  );
}
