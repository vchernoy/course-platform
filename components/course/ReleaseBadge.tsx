import type { ViewerLesson } from "@/lib/offering-release";

/** Text for a page students can't open yet; shown only to owners and editors (#48). */
export function releaseLabel(release: NonNullable<ViewerLesson["release"]>): string {
  if (release.state === "draft") return "Draft";
  // The value as written in offering.yaml, so server and client render the same text.
  return `Opens ${release.opensAt.replace("T", " ")}`;
}

/** Small inline label (no pill, so it fits beside long titles in the sidebar) next to a draft or scheduled page's title. Renders nothing for released pages. */
export function ReleaseBadge({ release }: { release?: ViewerLesson["release"] }) {
  if (!release) return null;
  return (
    <span
      className="ml-1.5 whitespace-nowrap align-[0.1em] text-[0.625rem] font-semibold uppercase leading-none tracking-wider text-amber-700"
      data-release={release.state}
    >
      {releaseLabel(release)}
    </span>
  );
}
