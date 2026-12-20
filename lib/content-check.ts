import { buildSiteMounts } from "@/lib/build-site-mounts";
import { siteRedirectsFor } from "@/lib/site-redirects";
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
 *   (lib/active-render.ts), and each ```selftest block with the self-test parser (lib/self-test.ts).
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
import { createProcessor } from "@mdx-js/mdx";
import type { Root } from "mdast";
import type { ReactElement } from "react";
import type { PluggableList } from "unified";
import { visit } from "unist-util-visit";
import { readActiveDocument, readSiteActiveDocument } from "@/lib/active-document";
import { renderActiveSource, type ActiveRenderResult } from "@/lib/active-render";
import { type ActiveSelection, activeFence, activeJsxSelection } from "@/lib/mdx-active-blocks";
import { renderPublicBundle, renderSiteDataset, type DocumentOwner } from "@/lib/site-dataset";
import { loadOfferingAnnouncements } from "@/lib/announcements";
import { maskEmails } from "@/lib/alerts"; // "[email]": content output carries no addresses
import { contentRoots, listCollectionSlugs, siteDir, type ContentCollection } from "@/lib/content-roots";
import { loadOfferingGlossary } from "@/lib/glossary";
import { compileAnnouncementMarkdown, compileLessonMdxContent, lessonRemarkPlugins, prepareLessonMdxSource } from "@/lib/mdx-lesson-compile";
import { stripDuplicateTitleHeading } from "@/lib/mdx-lesson-title";
import { compileSitePageMdx, prepareSiteMdxSource, siteRemarkPlugins } from "@/lib/mdx-site-compile";
import { parseOpensAt, releaseState, type ReleaseFields } from "@/lib/offering-release";
import { loadOfferingResources, type OfferingResourceMap } from "@/lib/offering-resources";
import { loadOfferingVideos, type OfferingVideoMap } from "@/lib/offering-videos";
import { getLessonFilePath, loadLessonSource, loadOffering, type OfferingMeta } from "@/lib/offerings";
import { parseSelfTest } from "@/lib/self-test";
import { listSitePageSlugs, loadSite, loadSitePageSource, sitePageFilePath, sitePageLanguage, type SiteMeta } from "@/lib/sites";
import { isSafeSlug } from "@/lib/slug";
import { loadSourcesConfig, sourceRootDir } from "@/lib/sources";

export type ProblemLevel = "error" | "warning";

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

/** One line, no absolute paths, email addresses replaced by [email]. */
function cleanMessage(raw: unknown): string {
  let msg = raw instanceof Error ? raw.message : String(raw);
  msg = msg.split(`${process.cwd()}${path.sep}`).join("");
  // Compiler errors carry code frames and stack-like detail on later lines; the first lines say it.
  const lines = msg.split("\n").map((l) => l.trim()).filter(Boolean);
  msg = lines.slice(0, 2).join(" ").replace(/\s+/g, " ");
  if (msg.length > 400) msg = `${msg.slice(0, 397)}...`;
  return maskEmails(msg);
}

type PageFinding = { level: ProblemLevel; message: string };

type PageStats = { calculators: number; selfTests: number };

function activeFindings(r: ActiveRenderResult, at: string, findings: PageFinding[], startLine?: number): void {
  if (!r.ok && r.messages.every((m) => m.severity !== "error")) {
    findings.push({ level: "error", message: `${at}: ${r.error}` });
  }
  for (const m of r.messages) {
    // Lines inside a fenced block count from the fence; inside an asset file, from its top.
    const line = m.line === undefined ? "" : startLine !== undefined ? ` (page line ${startLine + m.line})` : ` (file line ${m.line})`;
    findings.push({ level: m.severity === "error" ? "error" : "warning", message: `${at}: ${m.message}${line}` });
  }
}

function jsxAttribute(node: { attributes?: unknown[] }, name: string): string | undefined {
  for (const a of node.attributes ?? []) {
    const attr = a as { type?: string; name?: string; value?: unknown };
    if (attr.type === "mdxJsxAttribute" && attr.name === name && typeof attr.value === "string") return attr.value;
  }
  return undefined;
}

/**
 * Calculators and self-tests of one page, found with the page's own MDX parser and remark plugins
 * (as lib/mdx-self-test-blocks.ts finds self-tests), and checked with the renderers the page uses.
 * The page shows these mistakes as a message box instead of failing, so rendering alone wouldn't
 * tell; here they get line numbers in the page file.
 */
function inspectPage(
  prepared: string,
  remarkPlugins: PluggableList,
  readDocument: (source: string) => string,
  owner: DocumentOwner,
  findings: PageFinding[],
  stats: PageStats
): void {
  let tree: Root;
  try {
    tree = createProcessor({ format: "mdx", remarkPlugins }).parse(prepared) as Root;
  } catch {
    return; // the compile step reports the syntax error
  }
  function checkDocument(source: string, data: ActiveSelection | null | undefined, at: string, startLine?: number) {
    if (data === undefined) {
      activeFindings(renderActiveSource(source), at, findings, startLine);
    } else if (!data) {
      findings.push({ level: "error", message: `${at}: expected a single data="name" or shared="name" on a calculator` });
    } else if (data.kind === "shared") {
      activeFindings(renderPublicBundle(owner, source, data.name), `${at} (shared ${data.name})`, findings, startLine);
    } else if (owner.collection === "sites") {
      activeFindings(renderSiteDataset(owner.slug, source, data.name), `${at} (dataset ${data.name})`, findings, startLine);
    } else {
      findings.push({ level: "error", message: `${at}: local datasets are only available on site pages` });
    }
  }
  const scenarios = new Set<string>();
  visit(tree, (node) => {
    const line = node.position?.start.line;
    if (node.type === "code") {
      if (node.lang === "active-md") {
        stats.calculators++;
        const fence = activeFence(node.meta);
        if (fence?.scenario) {
          if (owner.collection !== "sites" || scenarios.has(fence.scenario)) {
            findings.push({ level: "error", message: `active-md block at line ${line ?? "?"}: scenario must be unique on a site page` });
          }
          scenarios.add(fence.scenario);
        }
        checkDocument(node.value, fence && fence.selection, `active-md block at line ${line ?? "?"}`, line);
      } else if (node.lang === "selftest" && owner.collection === "offerings") {
        stats.selfTests++;
        try {
          parseSelfTest(node.value);
        } catch (e) {
          findings.push({ level: "error", message: `selftest block at line ${line ?? "?"}: ${cleanMessage(e)}` });
        }
      }
    } else if (node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") {
      if (node.name === "ActiveDocumentInline" && activeJsxSelection(node) !== undefined) {
        findings.push({ level: "error", message: `ActiveDocumentInline at line ${line ?? "?"}: use a fenced active-md block for datasets` });
      }
      if (node.name !== "ActiveDocument") return;
      stats.calculators++;
      const src = jsxAttribute(node, "source");
      const at = `<ActiveDocument source="${src ?? ""}"> at line ${line ?? "?"}`;
      let text: string;
      try {
        text = readDocument(src ?? "");
      } catch (e) {
        findings.push({ level: "error", message: `${at}: could not load the file (${cleanMessage(e)})` });
        return;
      }
      checkDocument(text, activeJsxSelection(node), at);
    }
  });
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

/**
 * MDX components mark the box they show instead of themselves on an authoring mistake (unknown video
 * or resource, bad quiz, unloadable calculator...) with `data-content-error="<Component>"`; students
 * see the same box. The content is plain text and inline markup, so the first closing tag of the
 * same name ends it.
 */
const CONTENT_ERROR_RE = /<(\w+)\b[^>]*\bdata-content-error="([^"]*)"[^>]*>([\s\S]*?)<\/\1>/g;
/** <Term> for a term glossary.yaml doesn't have: shown as plain text. */
const TERM_MISSING_RE = /<span data-term-missing="">([\s\S]*?)<\/span>/g;
/** Boxes the page inspection already reports with line numbers (see inspectPage). */
const INSPECTED = new Set(["ActiveDocument", "SelfTest"]);

function htmlText(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Compile and render one page with the pipeline its route uses, then inspect it. */
async function checkPage(
  compile: () => Promise<ReactElement>,
  inspect: (findings: PageFinding[], stats: PageStats) => void,
  stats: PageStats
): Promise<PageFinding[]> {
  const findings: PageFinding[] = [];
  inspect(findings, stats);
  let element: ReactElement;
  try {
    element = await compile();
  } catch (e) {
    findings.push({ level: "error", message: `MDX does not compile: ${cleanMessage(e)}` });
    return findings;
  }
  let html: string;
  const renderErrors: unknown[] = [];
  try {
    html = await renderToHtml(element, renderErrors);
  } catch (e) {
    renderErrors.push(e);
    html = "";
  }
  if (renderErrors.length) {
    for (const e of renderErrors.filter((e, i) => renderErrors.findIndex((x) => cleanMessage(x) === cleanMessage(e)) === i)) {
      findings.push(
        needsRequest(e)
          ? { level: "warning", message: `part of the page needs a live request (sign-in, cookies) and was not checked: ${cleanMessage(e)}` }
          : { level: "error", message: `page fails to render: ${cleanMessage(e)}` }
      );
    }
    return findings;
  }
  // Every error box a component shows instead of itself. Calculator and self-test boxes are already
  // reported above with their lines, unless the inspection found none (e.g. <SelfTest> written by hand).
  const inspectedErrors = findings.some((f) => f.level === "error");
  for (const m of html.matchAll(CONTENT_ERROR_RE)) {
    const component = m[2]!;
    if (INSPECTED.has(component) && inspectedErrors) continue;
    findings.push({ level: "error", message: `${component || "component"} shows an error box: ${cleanMessage(htmlText(m[3]!))}` });
  }
  for (const m of html.matchAll(TERM_MISSING_RE)) {
    findings.push({ level: "warning", message: `<Term>${cleanMessage(htmlText(m[1]!))}</Term> is not in glossary.yaml (shown as plain text)` });
  }
  return findings;
}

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

/**
 * What the lesson page compiles: the file without a leading "# <title>" (stripDuplicateTitleHeading),
 * with the removed lines left blank so line numbers in messages still match the file.
 */
export function withoutTitleHeading(source: string, title: string): string {
  const stripped = stripDuplicateTitleHeading(source, title);
  if (stripped === source) return source;
  const before = source.split("\n");
  const after = stripped.split("\n");
  let i = 0;
  while (i < after.length && before[i] === after[i]) i++;
  return [...after.slice(0, i), ...Array<string>(before.length - after.length).fill(""), ...after.slice(i)].join("\n");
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
        checkPage(() => compileAnnouncementMarkdown({ offeringSlug: slug, source: a.body!, videos, resources }), () => {}, { calculators: 0, selfTests: 0 })
      );
      for (const f of findings) out.add(f.level, customer, slug, "announcements.yaml", `announcement ${a.id}: ${f.message}`, offeringRelease);
    }
  } catch (e) {
    out.add("error", customer, slug, "announcements.yaml", `${cleanMessage(e)} (no announcements are shown)`);
  }

  const lessonPlugins = [...lessonRemarkPlugins()] as PluggableList;
  const checkLessonSource = async (file: string, source: string, release: ReleaseLabel | undefined) => {
    out.counts.lessons++;
    if (release) out.counts.unreleased++;
    const stats: PageStats = { calculators: 0, selfTests: 0 };
    const { value: findings, logged } = await quietly(() =>
      checkPage(
        () => compileLessonMdxContent({ offeringSlug: slug, source, videos, resources }),
        (f, s) => inspectPage(prepareLessonMdxSource(source, slug), lessonPlugins, (src) => readActiveDocument(slug, src), { collection: "offerings", slug }, f, s),
        stats
      )
    );
    out.counts.calculators += stats.calculators;
    out.counts.selfTests += stats.selfTests;
    for (const f of findings) out.add(f.level, customer, slug, file, f.message, release);
    // React and the components log mistakes they work around; glossary problems are reported above.
    for (const line of new Set(logged)) {
      if (!line.startsWith("[glossary]")) out.add("warning", customer, slug, file, line, release);
    }
  };

  for (const [mi, mod] of offering.modules.entries()) {
    const listed = new Set<string>();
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
      await checkLessonSource(file, source, release);
    }
    // The module's optional live-session note (<module>/live.mdx), shown with the live session.
    const moduleDir = path.dirname(getLessonFilePath(slug, mod.slug, "live"));
    if (lessonsUsable && fs.existsSync(path.join(moduleDir, "live.mdx"))) {
      try {
        const modRelease = releaseOf(offeringRelease, itemRelease(mod, nowMs));
        await checkLessonSource(`${mod.slug}/live.mdx`, loadLessonSource(slug, mod.slug, "live"), modRelease);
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
    siteRedirectsFor(slug, site);
    if (site.mount) buildSiteMounts(nowMs);
  } catch (e) {
    out.add("error", customer, slug, "site.yaml", e);
    return;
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
        stats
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
