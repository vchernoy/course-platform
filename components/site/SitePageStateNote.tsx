import type { SitePageView } from "@/lib/site-access";
import { siteStateLabel } from "@/lib/site-access";

/**
 * Shown to the site's team on pages visitors can't open (draft, scheduled, private), and on pages
 * narrowed to link-only inside a public site (#73). Pages of a whole unlisted site get no note: the
 * dashboard and admin show the site's state.
 */
export function SitePageStateNote({ view, isTeam, ownLabel }: { view: SitePageView; isTeam: boolean; ownLabel: string | null }) {
  if (!isTeam) return null;
  const hidden = view.release.state !== "open" || view.visibility === "private";
  const label = hidden ? siteStateLabel(view) : ownLabel;
  if (!label) return null;
  let detail: string;
  if (view.release.state === "draft") detail = "only the site's team can see this page. Remove draft: true in site.yaml to publish it.";
  else if (view.release.state === "scheduled") detail = "only the site's team can see this page until then.";
  else if (view.visibility === "private") detail = "only the site's team and the people it is shared with (sharedWith in site.yaml) can open this page.";
  else detail = "anyone with the link can open this page; it isn't indexed by search engines.";
  return (
    <p role="note" className="mb-4 rounded-md border border-dashed border-current px-3 py-2 text-sm opacity-80" data-site-state={label.split(" ")[0]!.toLowerCase()}>
      {label}: {detail}
    </p>
  );
}
