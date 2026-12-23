/**
 * The content check of one draft, before it is published from the admin: the same page checks as
 * `npm run check:content` (lib/page-check.ts), so a mistake that would show an error to students is
 * found while the author still has the draft open. Errors stop the publish; warnings don't.
 *
 * Two things differ from the offline check, because this runs in a server action:
 *
 * - Rendering uses the admin preview's components. The server can't run client components (quizzes,
 *   live forms) here, so the preview puts placeholders in their place. When a page still can't be
 *   rendered, that is a warning, except for a tag the page doesn't have.
 * - The content on disk is this build's. When publishing makes a commit, the repository may already
 *   hold a newer calculator file, dataset or videos.yaml that goes live together with the page. So a
 *   mistake that may lie in another file is a warning then (`contentMayBeOlder`).
 */
import type { ReactElement } from "react";
import type { PluggableList } from "unified";
import { readActiveDocument, readSiteActiveDocument } from "@/lib/active-document";
import { siteAddressProblems } from "@/lib/build-site-mounts";
import {
  compileLessonMdxContentForHtmlPreview,
  lessonRemarkPlugins,
  prepareLessonMdxSource,
} from "@/lib/mdx-lesson-compile";
import { compileSitePageMdx, prepareSiteMdxSource, siteRemarkPlugins } from "@/lib/mdx-site-compile";
import { loadOfferingResources } from "@/lib/offering-resources";
import { loadOfferingVideos } from "@/lib/offering-videos";
import { checkPage, cleanMessage, inspectPage, withoutTitleHeading, type PageFinding, type PageStats } from "@/lib/page-check";
import { sitePageTitle } from "@/lib/site-page-meta";
import { loadSite, sitePageLanguage, type SiteMeta } from "@/lib/sites";

/**
 * Text for the author: `error` when the draft must not be published, `warnings` to show after
 * publishing. `found`: the same mistakes one by one, for the summary shown before publishing.
 */
export type PublishCheckResult = { error: string | null; warnings: string | null; found: { errors: string[]; warnings: string[] } };

/** A long list doesn't help; the rest shows on the next try. */
const MAX_LISTED = 10;

function list(findings: PageFinding[]): string[] {
  const lines = findings.slice(0, MAX_LISTED).map((f) => {
    // The compiler gives its place as "(5:1-5:20)": say the line first, as the other messages do.
    const at = /^MDX does not compile: .*?\((\d+):\d+/.exec(f.message)?.[1];
    const message = f.message.replace("[next-mdx-remote] error compiling MDX: ", "");
    return `${at ? `Line ${at}: ` : ""}${message}${f.fix ? `. To fix it: ${f.fix}.` : ""}`;
  });
  if (findings.length > MAX_LISTED) lines.push(`and ${findings.length - MAX_LISTED} more`);
  return lines;
}

const bullets = (lines: string[]) => lines.map((l) => `• ${l}`).join("\n");
const OLDER_NOTE = "If a file named here was changed in the repository after this version of the site was built, the next deploy brings it.";

/** What the author reads, from the findings of one draft. */
export function publishCheckResult(page: { title: string; file: string }, findings: PageFinding[], contentMayBeOlder: boolean): PublishCheckResult {
  const name = `"${page.title}" (${page.file})`;
  const blocks = (f: PageFinding) => f.level === "error" && !(contentMayBeOlder && f.otherFile);
  const errors = findings.filter(blocks);
  const rest = list(findings.filter((f) => !blocks(f)));
  const older = findings.some((f) => f.level === "error" && !blocks(f)) ? [OLDER_NOTE] : [];
  const found = { errors: list(errors), warnings: [...rest, ...older] };
  if (errors.length) {
    return {
      error: `Nothing was published: the content check found ${errors.length === 1 ? "a mistake" : `${errors.length} mistakes`} in ${name}. Your draft is kept. Correct it, save the draft and publish again.\n${bullets(found.errors)}`,
      warnings: null,
      found,
    };
  }
  if (!findings.length) return { error: null, warnings: null, found };
  return { error: null, warnings: [`The content check noticed in ${name}:`, bullets(rest), ...older].join("\n"), found };
}

/** Loaded on use, like the admin preview (lib/mdx-lesson-preview-serialize.tsx). */
async function renderPreview(element: ReactElement): Promise<string> {
  const { renderToString } = await import("react-dom/server");
  return renderToString(element);
}

function renderProblem(e: unknown, components: Map<string, number>): PageFinding {
  // The MDX runtime's error for a tag that no component stands for.
  const tag = /^Expected (?:component|object) `([^`]+)` to be defined/.exec(e instanceof Error ? e.message : String(e))?.[1];
  if (tag) {
    const line = components.get(tag);
    return {
      level: "error",
      message: `<${tag}>${line === undefined ? "" : ` at line ${line}`} is not a component this page can use`,
      fix: "check its spelling and capital letters, or remove it",
    };
  }
  console.error(`[publish] content check could not render: ${cleanMessage(e)}`);
  return { level: "warning", message: "the page could not be rendered here, so its videos, links to files and other components were not checked" };
}

async function checkDraftPage(
  compile: () => Promise<ReactElement>,
  inspect: (findings: PageFinding[], stats: PageStats) => void
): Promise<PageFinding[]> {
  const components = new Map<string, number>();
  return checkPage(compile, inspect, { calculators: 0, selfTests: 0, components }, { render: renderPreview, renderProblem: (e) => renderProblem(e, components) });
}

export async function checkLessonDraft(draft: {
  offeringSlug: string;
  title: string;
  /** Path inside the offering, `module-1/lesson-2.mdx`. */
  file: string;
  source: string;
  contentMayBeOlder: boolean;
}): Promise<PublishCheckResult> {
  const { offeringSlug, title, file } = draft;
  let otherFilesUsable = true;
  const load = <T extends object>(read: () => T): T => {
    try {
      return read();
    } catch {
      // videos.yaml or resources.yaml is broken, which this draft can't change: its rows are unknown.
      otherFilesUsable = false;
      return {} as T;
    }
  };
  const videos = load(() => loadOfferingVideos(offeringSlug));
  const resources = load(() => loadOfferingResources(offeringSlug));
  // As the lesson page does: without a leading "# <title>", keeping the line numbers.
  const source = withoutTitleHeading(draft.source, title);
  const findings = await checkDraftPage(
    () => compileLessonMdxContentForHtmlPreview({ offeringSlug, source, videos, resources }),
    (f, s) =>
      inspectPage(
        prepareLessonMdxSource(source, offeringSlug),
        [...lessonRemarkPlugins()] as PluggableList,
        (src) => readActiveDocument(offeringSlug, src),
        { collection: "offerings", slug: offeringSlug },
        f,
        s
      )
  );
  return publishCheckResult({ title, file }, findings, draft.contentMayBeOlder || !otherFilesUsable);
}

/**
 * What a build leaves out because of the site's redirects and mount: an error in the offline check.
 * Here only a warning, wherever the page is published to: a draft can't correct site.yaml, and a
 * mistake there must not keep the page's own text from being published.
 */
function addressWarnings(siteSlug: string, site: SiteMeta): PageFinding[] {
  try {
    return siteAddressProblems(siteSlug, site).map((p) => ({ level: "warning", message: `not on this page, but in the site.yaml of site "${siteSlug}": ${cleanMessage(p)}` }));
  } catch (e) {
    // It reads other sites too: whatever is wrong there isn't this page's mistake.
    console.error(`[publish] could not check the site's redirects and mount: ${cleanMessage(e)}`);
    return [];
  }
}

export async function checkSitePageDraft(draft: {
  siteSlug: string;
  pageSlug: string;
  source: string;
  contentMayBeOlder: boolean;
}): Promise<PublishCheckResult> {
  const { siteSlug, pageSlug, source } = draft;
  const site = loadSite(siteSlug);
  const findings = await checkDraftPage(
    () => compileSitePageMdx({ siteSlug, source, pageSlug, language: sitePageLanguage(site, pageSlug), preview: true }),
    (f, s) =>
      inspectPage(
        prepareSiteMdxSource(source, siteSlug),
        [...siteRemarkPlugins()] as PluggableList,
        (src) => readSiteActiveDocument(siteSlug, src),
        { collection: "sites", slug: siteSlug },
        f,
        s
      )
  );
  findings.push(...addressWarnings(siteSlug, site));
  return publishCheckResult({ title: sitePageTitle(site, pageSlug, source), file: `pages/${pageSlug}.mdx` }, findings, draft.contentMayBeOlder);
}
