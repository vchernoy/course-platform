import { siteAddressProblems } from "@/lib/build-site-mounts";
/**
 * Content check: every offering and site of every customer, loaded and compiled the way their pages
 * load and compile them (scripts/check-content.ts, `npm run check:content`).
 *
 * Lesson and site pages are rendered on request (there is no generateStaticParams), so `next build`
 * never compiles them: a broken lesson, offering.yaml field or ```active-md calculator would deploy
 * and fail only for the student who opens it. This check finds those mistakes first:
 *
 * - offering.yaml, videos.yaml, resources.yaml, glossary.yaml, announcements.yaml and site.yaml,
 *   through the platform's own loaders (lib/offerings.ts, lib/sites.ts, ...);
 * - every lesson (and live note) and every site page, compiled with the pages' own pipeline
 *   (lib/mdx-lesson-compile.tsx, lib/mdx-site-compile.tsx) and rendered to HTML;
 * - each ```active-md block and <ActiveDocument> file with the renderer the page uses
 *   (lib/active-render.ts), and each ```selftest block with the self-test parser (lib/self-test.ts);
 *   ActiveMD's own quiz directives, which pages don't support, are errors.
 *
 * The checks of one page are in lib/page-check.ts, shared with publishing from the admin.
 *
 * Drafts and scheduled pages are checked too (an editor publishes them later), and labelled; their
 * problems are warnings, so work in progress doesn't block a content pull request.
 * It never needs the users (students) source: only content/ is read.
 *
 * The production build runs it in report-only mode after syncing sources (scripts/sync-sources.ts):
 * a content typo must never stop a deploy, because the same deploy makes paid enrollments go live.
 * CI and content-repository pull requests run it strictly (.github/workflows/content-check.yml).
 */
import fs from "node:fs";
import path from "node:path";
import type { ReactElement } from "react";
import type { PluggableList } from "unified";
import { readActiveDocument, readSiteActiveDocument } from "@/lib/active-document";
import { loadOfferingAnnouncements } from "@/lib/announcements";
import { salesPageProblem } from "@/lib/config-check";
import { contentRoots, listCollectionSlugs, siteDir, type ContentCollection } from "@/lib/content-roots";
import { loadOfferingGlossary } from "@/lib/glossary";
import { compileAnnouncementMarkdown, compileLessonMdxContent, lessonRemarkPlugins, prepareLessonMdxSource } from "@/lib/mdx-lesson-compile";
import { compileSitePageMdx, prepareSiteMdxSource, siteRemarkPlugins } from "@/lib/mdx-site-compile";
import { parseOpensAt, releaseState, type ReleaseFields } from "@/lib/offering-release";
import { loadOfferingResources, type OfferingResourceMap } from "@/lib/offering-resources";
import { loadOfferingVideos, type OfferingVideoMap } from "@/lib/offering-videos";
import { getLessonFilePath, loadLessonSource, loadOffering, type OfferingMeta } from "@/lib/offerings";
import { checkPage, cleanMessage, inspectPage, withoutTitleHeading, type PageRenderer, type PageStats, type ProblemLevel } from "@/lib/page-check";
import { listSitePageSlugs, loadSite, loadSitePageSource, sitePageFilePath, sitePageLanguage, type SiteMeta } from "@/lib/sites";
import { isSafeSlug } from "@/lib/slug";
import { loadSourcesConfig, sourceRootDir } from "@/lib/sources";

export { withoutTitleHeading };
export type { ProblemLevel };

/** Not open to students yet: still checked, since an editor will publish it. */
export type ReleaseLabel = "draft" | "scheduled";

export type ContentProblem = {
  level: ProblemLevel;
  customer: string;
  /** Offering or site slug (or `content` for problems of a whole collection). */
  item: string;
  /** Path inside the offering or site folder, e.g. `module-1/lesson-2.mdx`. */
  file: string;
  release?: ReleaseLabel;
  message: string;
};

export type ContentCheckCounts = {
  customers: number;
  offerings: number;
  sites: number;
  /** Lesson pages (and live-session notes) compiled. */
  lessons: number;
  /** Site pages compiled. */
  pages: number;
  /** ActiveMD documents: ```active-md blocks and <ActiveDocument> files. */
  calculators: number;
  selfTests: number;
  /** Lessons and pages labelled draft or scheduled. */
  unreleased: number;
  errors: number;
  warnings: number;
};

export type ContentCheckReport = {
  problems: ContentProblem[];
  counts: ContentCheckCounts;
  /** `<customer>/<source>` of configured sources that are not on disk (skipped). */
  missingSources: string[];
  /**
   * The `dir:` sources among them. A GitHub source is missing locally without its token, but a folder
   * that isn't there is a wrong path (e.g. the `path` input of the pull request check).
   */
  missingDirSources: string[];
};

/** `<customer>/<offering-or-site>/<file> [draft]: <message>` */
export function formatProblem(p: ContentProblem): string {
  return `${p.customer}/${p.item}/${p.file}${p.release ? ` [${p.release}]` : ""}: ${p.message}`;
}

/**
 * Render the way the server renders a page: async server components (e.g. <NotifyMe>) and Suspense
 * resolve before the HTML is complete. Errors thrown while rendering are collected in `errors`.
 */
async function renderToHtml(element: ReactElement, errors: unknown[]): Promise<string> {
  const { prerender } = await import("react-dom/static");
  const { prelude } = await prerender(element, {
    onError(e) {
      errors.push(e);
    },
  });
  return await new Response(prelude).text();
}

/**
 * Errors of components that read the request (Clerk's auth(), next/headers' cookies() or headers())
 * or need Next.js's server runtime (`server-only` modules): they can't run offline, but they work on
 * the live site, so they are not content mistakes.
 */
export function needsRequest(e: unknown): boolean {
  const msg = e instanceof Error ? `${e.message}` : String(e);
  return /outside a request scope|request scope|clerkMiddleware|auth\(\) was called|headers\(\) was called|cookies\(\) was called|was called outside|dynamic server usage|useRouter|app router to be mounted|should only be used from a Server Component|server-only/i.test(msg);
}

const offlineRenderer: PageRenderer = {
  render: renderToHtml,
  renderProblem: (e) =>
    needsRequest(e)
      ? { level: "warning", message: `part of the page needs a live request (sign-in, cookies) and was not checked: ${cleanMessage(e)}` }
      : { level: "error", message: `page fails to render: ${cleanMessage(e)}` },
};

/** Run `fn` with console.error/warn captured (the glossary and React log there); returns the lines. */
async function quietly<T>(fn: () => Promise<T>): Promise<{ value: T; logged: string[] }> {
  const logged: string[] = [];
  const { error, warn } = console;
  const capture = (...args: unknown[]) => {
    logged.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(" "));
  };
  console.error = capture;
  console.warn = capture;
  try {
    return { value: await fn(), logged };
  } finally {
    console.error = error;
    console.warn = warn;
  }
}

function releaseOf(...states: (ReleaseLabel | undefined)[]): ReleaseLabel | undefined {
  if (states.includes("draft")) return "draft";
  if (states.includes("scheduled")) return "scheduled";
  return undefined;
}

function itemRelease(meta: ReleaseFields, nowMs: number): ReleaseLabel | undefined {
  if (meta.draft) return "draft";
  if (meta.opensAt && (parseOpensAt(meta.opensAt) ?? 0) > nowMs) return "scheduled";
  return undefined;
}

class Collector {
  problems: ContentProblem[] = [];
  counts: ContentCheckCounts = { customers: 0, offerings: 0, sites: 0, lessons: 0, pages: 0, calculators: 0, selfTests: 0, unreleased: 0, errors: 0, warnings: 0 };
  add(level: ProblemLevel, customer: string, item: string, file: string, message: unknown, release?: ReleaseLabel) {
    // Draft and scheduled pages are still work in progress: their mistakes are listed, labelled,
    // but don't fail the check (an editor fixes them before publishing).
    if (release && level === "error") level = "warning";
    let msg = cleanMessage(message);
    // Loaders prefix their messages with the file name ("offering.yaml: ..."), which the line already has.
    const name = `${path.posix.basename(file)}: `;
    if (msg.startsWith(name)) msg = msg.slice(name.length);
    this.problems.push({ level, customer, item, file, ...(release ? { release } : {}), message: msg });
  }
}

/** Folders under content/offerings or content/sites that the platform ignores without a word. */
function ignoredFolders(customer: string, collection: ContentCollection, out: Collector): void {
  const marker = collection === "offerings" ? "offering.yaml" : "site.yaml";
  for (const root of contentRoots().filter((r) => r.customer === customer)) {
    const base = path.join(root.dir, "content", collection);
    if (!fs.existsSync(base)) continue;
    for (const d of fs.readdirSync(base, { withFileTypes: true })) {
      if (!d.isDirectory() || d.name.startsWith(".")) continue;
      if (!isSafeSlug(d.name)) {
        out.add("warning", customer, d.name, "", `folder name is not a valid slug (lowercase letters, digits, dashes), so this ${collection === "offerings" ? "offering" : "site"} is ignored`);
      } else if (!fs.existsSync(path.join(base, d.name, marker))) {
        out.add("warning", customer, d.name, marker, `missing, so content/${collection}/${d.name} is ignored`);
      }
    }
  }
}

async function checkOffering(customer: string, slug: string, nowMs: number, out: Collector): Promise<void> {
  out.counts.offerings++;
  let offering: OfferingMeta;
  try {
    offering = loadOffering(slug);
  } catch (e) {
    out.add("error", customer, slug, "offering.yaml", e);
    return; // without a valid offering.yaml there is no list of lessons
  }
  const offeringRelease = itemRelease(offering, nowMs);
  const salesPage = salesPageProblem(customer, slug);
  if (salesPage) out.add("error", customer, slug, "offering.yaml", salesPage.message, offeringRelease);

  let videos: OfferingVideoMap = {};
  let resources: OfferingResourceMap = {};
  let lessonsUsable = true;
  try {
    videos = loadOfferingVideos(slug);
  } catch (e) {
    // The lesson route answers 404 for every lesson when this file is broken.
    out.add("error", customer, slug, "videos.yaml", `${cleanMessage(e)} (every lesson of this offering shows "not found")`);
    lessonsUsable = false;
  }
  try {
    resources = loadOfferingResources(slug);
  } catch (e) {
    out.add("error", customer, slug, "resources.yaml", `${cleanMessage(e)} (every lesson of this offering shows "not found")`);
    lessonsUsable = false;
  }
  try {
    loadOfferingGlossary(slug);
  } catch (e) {
    out.add("error", customer, slug, "glossary.yaml", `${cleanMessage(e)} (terms show as plain text)`);
  }
  try {
    for (const a of loadOfferingAnnouncements(slug)) {
      if (!a.body) continue;
      const { value: findings } = await quietly(() =>
        checkPage(() => compileAnnouncementMarkdown({ offeringSlug: slug, source: a.body!, videos, resources }), () => {}, { calculators: 0, selfTests: 0 }, offlineRenderer)
      );
      for (const f of findings) out.add(f.level, customer, slug, "announcements.yaml", `announcement ${a.id}: ${f.message}`, offeringRelease);
    }
  } catch (e) {
    out.add("error", customer, slug, "announcements.yaml", `${cleanMessage(e)} (no announcements are shown)`);
  }

  const lessonPlugins = [...lessonRemarkPlugins()] as PluggableList;
  /** Returns the page's calculator IDs with their lines. */
  const checkLessonSource = async (file: string, source: string, release: ReleaseLabel | undefined) => {
    out.counts.lessons++;
    if (release) out.counts.unreleased++;
    const scenarios = new Map<string, number>();
    const stats: PageStats = { calculators: 0, selfTests: 0, scenarios };
    const { value: findings, logged } = await quietly(() =>
      checkPage(
        () => compileLessonMdxContent({ offeringSlug: slug, source, videos, resources }),
        (f, s) => inspectPage(prepareLessonMdxSource(source, slug), lessonPlugins, (src) => readActiveDocument(slug, src), { collection: "offerings", slug }, f, s),
        stats,
        offlineRenderer
      )
    );
    out.counts.calculators += stats.calculators;
    out.counts.selfTests += stats.selfTests;
    for (const f of findings) out.add(f.level, customer, slug, file, f.message, release);
    // React and the components log mistakes they work around; glossary problems are reported above.
    for (const line of new Set(logged)) {
      if (!line.startsWith("[glossary]")) out.add("warning", customer, slug, file, line, release);
    }
    return scenarios;
  };

  for (const [mi, mod] of offering.modules.entries()) {
    const listed = new Set<string>();
    let firstPage: { file: string; scenarios: Map<string, number> } | undefined;
    for (const [li, lesson] of mod.lessons.entries()) {
      listed.add(lesson.slug);
      const file = `${mod.slug}/${lesson.slug}.mdx`;
      const state = releaseState(mod, lesson, nowMs).state;
      const release = releaseOf(offeringRelease, state === "open" ? undefined : state);
      if (!lessonsUsable) continue;
      let source: string;
      try {
        // Exactly what the lesson page compiles: the file without a leading "# <title>".
        source = withoutTitleHeading(loadLessonSource(slug, mod.slug, lesson.slug), lesson.title);
      } catch {
        out.add("error", customer, slug, file, `file is missing (offering.yaml modules[${mi}].lessons[${li}] lists it)`, release);
        continue;
      }
      const scenarios = await checkLessonSource(file, source, release);
      if (li === 0) firstPage = { file, scenarios };
    }
    // The module's optional live-session note (<module>/live.mdx), shown with the live session.
    const moduleDir = path.dirname(getLessonFilePath(slug, mod.slug, "live"));
    if (lessonsUsable && fs.existsSync(path.join(moduleDir, "live.mdx"))) {
      try {
        const modRelease = releaseOf(offeringRelease, itemRelease(mod, nowMs));
        const file = `${mod.slug}/live.mdx`;
        const scenarios = await checkLessonSource(file, loadLessonSource(slug, mod.slug, "live"), modRelease);
        // The note is part of the module's first page, so they share one set of IDs.
        for (const [id, line] of scenarios) {
          const other = firstPage?.scenarios.get(id);
          if (other === undefined) continue;
          out.add("error", customer, slug, file, `calculator at line ${line || "?"}: scenario must be unique on a page; "${id}" is already used at line ${other || "?"} of ${firstPage!.file}, the page that shows this note; give the newer calculator another name`, modRelease);
        }
      } catch (e) {
        out.add("error", customer, slug, `${mod.slug}/live.mdx`, e);
      }
    }
    // A lesson file offering.yaml doesn't list can't be opened: usually a forgotten entry.
    if (fs.existsSync(moduleDir)) {
      for (const name of fs.readdirSync(moduleDir)) {
        if (!name.endsWith(".mdx") || name === "live.mdx" || listed.has(name.slice(0, -4))) continue;
        out.add("warning", customer, slug, `${mod.slug}/${name}`, `not listed under module ${mod.slug} in offering.yaml, so nobody can open it`);
      }
    }
  }
}

async function checkSite(customer: string, slug: string, nowMs: number, out: Collector): Promise<void> {
  out.counts.sites++;
  let site: SiteMeta;
  try {
    site = loadSite(slug);
    // A build goes on without them, so nothing else would say that the addresses don't work.
    // Nobody but the team opens a draft or scheduled site yet, so there it is a warning.
    for (const problem of siteAddressProblems(slug, site, nowMs)) out.add("error", customer, slug, "site.yaml", problem, itemRelease(site, nowMs));
  } catch (e) {
    out.add("error", customer, slug, "site.yaml", e);
    return;
  }
  for (const [page, settings] of Object.entries(site.pages ?? {})) {
    if (settings.date && !site.articleNavigation?.pages.includes(page)) {
      out.add("warning", customer, slug, "site.yaml", `pages.${page}.date: ${page} is not listed in articleNavigation.pages, so the page doesn't show its date and the RSS feed leaves it out`);
    }
  }
  const siteRelease = itemRelease(site, nowMs);
  const plugins = [...siteRemarkPlugins()] as PluggableList;
  for (const page of listSitePageSlugs(slug)) {
    const file = path.relative(siteDir(slug)!, sitePageFilePath(slug, page)).split(path.sep).join("/");
    const release = releaseOf(siteRelease, itemRelease(site.pages?.[page] ?? {}, nowMs));
    out.counts.pages++;
    if (release) out.counts.unreleased++;
    let source: string;
    try {
      source = loadSitePageSource(slug, page);
    } catch (e) {
      out.add("error", customer, slug, file, e, release);
      continue;
    }
    const stats: PageStats = { calculators: 0, selfTests: 0 };
    const { value: findings, logged } = await quietly(() =>
      checkPage(
        () => compileSitePageMdx({ siteSlug: slug, source, pageSlug: page, language: sitePageLanguage(site, page) }),
        (f, s) => inspectPage(prepareSiteMdxSource(source, slug), plugins, (src) => readSiteActiveDocument(slug, src), { collection: "sites", slug }, f, s),
        stats,
        offlineRenderer
      )
    );
    out.counts.calculators += stats.calculators;
    for (const f of findings) out.add(f.level, customer, slug, file, f.message, release);
    for (const line of new Set(logged)) out.add("warning", customer, slug, file, line, release);
  }
}

/** Relative paths of symlinks under `dir` (skipping .git); the build refuses sources that have any. */
export function findSymlinks(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (d.name === ".git") continue;
    const p = path.join(dir, d.name);
    if (d.isSymbolicLink()) out.push(path.relative(base, p));
    else if (d.isDirectory()) out.push(...findSymlinks(p, base));
  }
  return out;
}

/**
 * Check every offering and site of every customer in config/sources.yaml (or only `customers`).
 * Sources that are not on disk are skipped and listed in `missingSources`.
 */
export async function checkContent(opts: { customers?: string[]; nowMs?: number } = {}): Promise<ContentCheckReport> {
  const nowMs = opts.nowMs ?? Date.now();
  const out = new Collector();
  const config = loadSourcesConfig(process.cwd());
  const missingSources: string[] = [];
  const missingDirSources: string[] = [];
  for (const customer of config.customers) {
    if (opts.customers && !opts.customers.includes(customer.id)) continue;
    out.counts.customers++;
    for (const source of customer.sources) {
      const root = sourceRootDir(process.cwd(), customer.id, source);
      if (!fs.existsSync(root)) {
        missingSources.push(`${customer.id}/${source.id}`);
        if (source.type === "dir") missingDirSources.push(`${customer.id}/${source.id}`);
        continue;
      }
      // scripts/sync-sources.ts refuses a repository with symlinks; a folder source would deploy them.
      if (source.type !== "self") {
        const links = findSymlinks(root);
        if (links.length) out.add("error", customer.id, source.id, links[0]!, `symlinks are not allowed in content sources (${links.length} found; the build refuses this repository)`);
      }
    }
    for (const [collection, check] of [
      ["offerings", checkOffering],
      ["sites", checkSite],
    ] as const) {
      let slugs: string[];
      try {
        slugs = listCollectionSlugs(collection, customer.id);
      } catch (e) {
        out.add("error", customer.id, "content", collection, e);
        continue;
      }
      ignoredFolders(customer.id, collection, out);
      for (const slug of slugs) await check(customer.id, slug, nowMs, out);
    }
  }
  out.counts.errors = out.problems.filter((p) => p.level === "error").length;
  out.counts.warnings = out.problems.length - out.counts.errors;
  return { problems: out.problems, counts: out.counts, missingSources, missingDirSources };
}

/** The summary line: what was checked and what was found. */
export function summarize(c: ContentCheckCounts): string {
  return (
    `${c.offerings} offering(s), ${c.lessons} lesson(s), ${c.sites} site(s), ${c.pages} page(s), ` +
    `${c.calculators} calculator block(s), ${c.selfTests} self-test(s)` +
    (c.unreleased ? ` (${c.unreleased} draft or scheduled page(s) included)` : "") +
    `: ${c.errors} error(s), ${c.warnings} warning(s)`
  );
}
