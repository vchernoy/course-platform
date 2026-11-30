import { canEditOffering, getCurrentUserEmail, viewAsFor } from "@/lib/authz";
import { effectiveOfferingVisibility, isPublicOfferingLanding, loadOffering } from "@/lib/offerings";
import type { ViewAs } from "@/lib/view-as";
import { CurrentPathInput } from "@/components/CurrentPathInput";

const LABEL: Record<ViewAs, string> = {
  student: "Viewing as a student: drafts and unopened lessons are hidden.",
  visitor: "Viewing as a visitor without access: the course is closed, payments are off.",
};

/**
 * Shown to owners and editors of the offering only: switch between the editor view and viewing it
 * as a student or a visitor (POST /api/view-as). Renders nothing for everyone else.
 */
export async function ViewAsBar({ offeringSlug, returnPath }: { offeringSlug: string; returnPath: string }) {
  const email = await getCurrentUserEmail();
  if (!canEditOffering(email, offeringSlug)) return null;
  const mode = await viewAsFor(email, offeringSlug);
  // Visitor view needs the public page to land on.
  let hasPublicPage = false;
  let unlisted = false;
  try {
    const offering = loadOffering(offeringSlug);
    hasPublicPage = isPublicOfferingLanding(offering);
    unlisted = effectiveOfferingVisibility(offering) === "unlisted";
  } catch {
    hasPublicPage = false;
  }

  const button = (target: ViewAs | "off", text: string) => (
    <form method="post" action="/api/view-as" className="inline">
      <input type="hidden" name="offering" value={offeringSlug} />
      <input type="hidden" name="mode" value={target} />
      <CurrentPathInput fallback={returnPath} />
      <button type="submit" className="underline underline-offset-2 hover:no-underline">
        {text}
      </button>
    </form>
  );

  if (!mode) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-zinc-200 bg-white px-4 py-1.5 text-xs text-zinc-600" data-view-as="editor">
        <span className="font-medium text-zinc-800">Editor view</span>
        {unlisted ? (
          <span title="Not listed for students and visitors; anyone with the link can open the public page.">· Unlisted (link only)</span>
        ) : null}
        <span aria-hidden>·</span>
        {button("student", "View as student")}
        {hasPublicPage ? (
          <>
            <span aria-hidden>·</span>
            {button("visitor", "View as visitor")}
          </>
        ) : null}
      </div>
    );
  }
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-amber-300 bg-amber-100 px-4 py-2 text-sm text-amber-950" data-view-as={mode}>
      <span className="font-medium">{LABEL[mode]}</span>
      {mode === "visitor" ? button("student", "View as student") : hasPublicPage ? button("visitor", "View as visitor") : null}
      {button("off", "Back to editor view")}
    </div>
  );
}
