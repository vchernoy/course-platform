import type { ViewerLesson } from "@/lib/offering-release";

/** Text for a page students can't open yet; shown only to owners and editors (#48). */
export function releaseLabel(release: NonNullable<ViewerLesson["release"]>): string {
  if (release.state === "draft") return "Draft";
  // The value as written in offering.yaml, so server and client render the same text.
  return `Opens ${release.opensAt.replace("T", " ")}`;
}

/** Small badge next to a draft or scheduled page's title. Renders nothing for released pages. */
export function ReleaseBadge({ release }: { release?: ViewerLesson["release"] }) {
  if (!release) return null;
  return (
    <span
      className="ml-2 inline-flex rounded-full border border-current px-1.5 py-px align-middle text-[0.7rem] font-medium uppercase tracking-wide opacity-70"
      data-release={release.state}
    >
      {releaseLabel(release)}
    </span>
  );
}
