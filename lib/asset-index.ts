/**
 * Which lessons and pages use each file of an offering's or site's `assets/` folder, so the asset
 * routes can serve a file only to people who can see a page that shows it (lib/asset-access.ts).
 *
 * Every lesson, live-session note and announcement of an offering, and every page of a site, is
 * parsed with the MDX parser and remark plugins its route compiles it with (as lib/content-check.ts
 * does), and each way content can load or link to an asset is resolved to the URL the browser
 * requests, exactly as the page's components build it:
 *
 * - Markdown images and links, also by reference (`![x][id]` with `[id]: ../assets/x.png`); after
 *   the `](../assets/` rewrite (prepareLessonMdxSource / prepareSiteMdxSource). Images go through
 *   the `img` mapper (CourseImage / SiteImage: a bare `chart.png` is a file under `assets/`);
 * - HTML typed into MDX: `<img src>` and `<a href>`, resolved against the page's own URL;
 * - `<CourseImage src>` (lessons) and `<ResourceLink assetId>` (a `local` row of resources.yaml);
 * - `<ActiveDocument source="../assets/x.md">`: the calculator file itself, and the images and
 *   links inside it; ```active-md blocks: the images and links inside them;
 * - any `/api/offering-assets/<slug>/…` or `/api/site-assets/<slug>/…` URL written anywhere in the
 *   source (an absolute URL, a self-test's text, a calculator), as a catch-all.
 *
 * Files named in offering-wide settings (offering.yaml's `coverImage`, or an asset URL in
 * offering.yaml, glossary.yaml, videos.yaml or site.yaml) are marked `shared`: they show outside any
 * single page, so they keep the offering's or site's own rule.
 *
 * Files are keyed by their identity on disk (device and inode), so a symlink, a hard link or a
 * different letter case on a case-insensitive disk can't reach a file under another name.
 *
 * The index is cached per offering or site and rebuilt when any file in its folder changes: pages
 * read their content from disk on every request, so a changed lesson must change the index at once.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createProcessor } from "@mdx-js/mdx";
import type { Root } from "mdast";
import type { PluggableList } from "unified";
import { visit } from "unist-util-visit";
import { readActiveDocument, readSiteActiveDocument } from "@/lib/active-document";
import { loadOfferingAnnouncements, type Announcement } from "@/lib/announcements";
import { offeringDir, readContentFile, siteDir } from "@/lib/content-roots";
import { announcementRemarkPlugins, lessonRemarkPlugins, prepareLessonMdxSource } from "@/lib/mdx-lesson-compile";
import { resolveLessonMdxHref } from "@/lib/mdx-internal-links";
import { prepareSiteMdxSource, siteRemarkPlugins } from "@/lib/mdx-site-compile";
import { buildOfferingAssetHref, safeAssetFilePath } from "@/lib/offering-assets";
import { loadOfferingResources, type OfferingResourceMap } from "@/lib/offering-resources";
import { getLessonFilePath, loadLessonSource, loadOffering } from "@/lib/offerings";
import { buildSiteAssetHref, safeSiteAssetFilePath } from "@/lib/site-assets";
import { listSitePageSlugs, loadSite, loadSitePageSource } from "@/lib/sites";
import { isSafeAssetSegment } from "@/lib/slug";

/** One place a file is shown: a lesson page, a module's live-session note, an announcement, a site page. */
export type AssetUse =
  | { kind: "lesson"; lesson: string }
  | { kind: "live-note"; module: string }
  | { kind: "announcement"; id: string }
  | { kind: "page"; page: string };

export type AssetIndex = {
  /** File identity ({@link assetFileKey}) → where it is shown. */
  uses: Map<string, AssetUse[]>;
  /** Files also named in offering-wide or site-wide settings (shown outside any one page). */
  shared: Set<string>;
};

/** Identity of an existing file: device and inode, after symlinks. Throws when it can't be read. */
export function assetFileKey(file: string): string {
  const st = fs.statSync(/*turbopackIgnore: true*/ file, { bigint: true });
  return `${st.dev}:${st.ino}`;
}

/** How one page builds its asset URLs (the page's route and component map decide this). */
export type AssetRefContext = {
  /** `/api/offering-assets/<slug>/` or `/api/site-assets/<slug>/`. */
  apiPrefix: string;
  /** The page's own path, for relative URLs (`/offerings/<slug>/<lesson>`, `/s/<site>/<page>`). */
  pagePath: string;
  /** `.mdx` pages, or `.md` (announcements: no JSX, no raw HTML). */
  format: "mdx" | "md";
  remarkPlugins: PluggableList;
  /** What the `img` mapper loads for a Markdown image (CourseImage / SiteImage). */
  imgHref: (src: string) => string;
  /** What the `a` mapper links to for a Markdown link (lessons: `lesson:` / `offering:` links). */
  linkHref?: (href: string) => string | undefined;
  /** JSX components that take `src` the way the `img` mapper does (lessons: CourseImage). */
  imageComponents?: readonly string[];
  /** resources.yaml, for `<ResourceLink assetId>` (lessons only). */
  resources?: OfferingResourceMap;
  /** Reads `<ActiveDocument source>`; absent where the component doesn't exist. */
  readActiveDocument?: (source: string) => string;
};

const BASE = "https://asset-index.invalid";

/** Segments under `assets/` of the URL a browser on `pagePath` requests for `href`, or null. */
function assetSegments(href: string | undefined, ctx: AssetRefContext): string[] | null {
  if (typeof href !== "string" || !href.trim()) return null;
  let url: URL;
  try {
    url = new URL(href.trim(), `${BASE}${ctx.pagePath}`);
  } catch {
    return null;
  }
  if (url.origin !== BASE || !url.pathname.startsWith(ctx.apiPrefix)) return null;
  return decodedSegments(url.pathname.slice(ctx.apiPrefix.length));
}

function decodedSegments(rest: string): string[] | null {
  try {
    const segments = rest.split("/").map((s) => decodeURIComponent(s));
    return segments.length > 0 && segments.every(isSafeAssetSegment) ? segments : null;
  } catch {
    return null;
  }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Every `/api/…-assets/<slug>/…` URL written anywhere in the text (code, YAML, prose, full URLs). */
function apiUrlsInText(text: string, apiPrefix: string): string[][] {
  const out: string[][] = [];
  const re = new RegExp(`${escapeRegExp(apiPrefix)}([A-Za-z0-9._%/-]+)`, "g");
  for (const m of text.matchAll(re)) {
    // A sentence may end right after the URL ("…/chart.png."): try it with and without that dot.
    for (const rest of new Set([m[1]!, m[1]!.replace(/[./]+$/, "")])) {
      const segments = decodedSegments(rest);
      if (segments) out.push(segments);
    }
  }
  return out;
}

function jsxStringAttribute(node: { attributes?: unknown[] }, name: string): string | undefined {
  for (const a of node.attributes ?? []) {
    const attr = a as { type?: string; name?: string; value?: unknown };
    if (attr.type === "mdxJsxAttribute" && attr.name === name && typeof attr.value === "string") return attr.value;
  }
  return undefined;
}

/** Images and links of Markdown rendered as is (an ActiveMD calculator): resolved against the page. */
function markdownRefs(text: string, ctx: AssetRefContext, out: string[][]): void {
  out.push(...apiUrlsInText(text, ctx.apiPrefix));
  let tree: Root;
  try {
    tree = createProcessor({ format: "md" }).parse(text) as Root;
  } catch {
    return;
  }
  const defs = new Map<string, string>();
  visit(tree, "definition", (node) => {
    defs.set(node.identifier.toLowerCase(), node.url);
  });
  const add = (href: string | undefined) => {
    const segments = assetSegments(href, ctx);
    if (segments) out.push(segments);
  };
  visit(tree, (node) => {
    if (node.type === "image" || node.type === "link") add((node as { url: string }).url);
    else if (node.type === "imageReference" || node.type === "linkReference") add(defs.get((node as { identifier: string }).identifier.toLowerCase()));
  });
}

/**
 * Asset paths (segments under `assets/`) that one page's prepared source shows or links to, as its
 * route renders it. Throws when the source does not parse (the page itself fails then too).
 */
export function assetReferences(prepared: string, ctx: AssetRefContext): string[][] {
  const out: string[][] = apiUrlsInText(prepared, ctx.apiPrefix);
  const tree = createProcessor({ format: ctx.format, remarkPlugins: ctx.remarkPlugins }).parse(prepared) as Root;
  const add = (href: string | undefined) => {
    const segments = assetSegments(href, ctx);
    if (segments) out.push(segments);
  };
  const image = (src: string | undefined) => add(typeof src === "string" ? ctx.imgHref(src) : undefined);
  const link = (href: string | undefined) => add(href !== undefined && ctx.linkHref ? ctx.linkHref(href) : href);

  const defs = new Map<string, string>();
  visit(tree, "definition", (node) => {
    defs.set(node.identifier.toLowerCase(), node.url);
  });

  visit(tree, (node) => {
    switch (node.type) {
      case "image":
        image((node as { url: string }).url);
        break;
      case "link":
        link((node as { url: string }).url);
        break;
      case "imageReference":
        image(defs.get((node as { identifier: string }).identifier.toLowerCase()));
        break;
      case "linkReference":
        link(defs.get((node as { identifier: string }).identifier.toLowerCase()));
        break;
      case "code": {
        const code = node as { lang?: string | null; value: string };
        // Calculators render their own Markdown: its images and links load as written.
        if (code.lang === "active-md") markdownRefs(code.value, ctx, out);
        break;
      }
      case "mdxJsxFlowElement":
      case "mdxJsxTextElement": {
        const el = node as { name?: string | null; attributes?: unknown[] };
        const name = el.name ?? "";
        // HTML typed into MDX is not mapped to components: the URL loads as written.
        if (name === "img") add(jsxStringAttribute(el, "src"));
        else if (name === "a") add(jsxStringAttribute(el, "href"));
        else if (ctx.imageComponents?.includes(name)) image(jsxStringAttribute(el, "src"));
        else if (name === "ResourceLink" && ctx.resources) {
          const id = jsxStringAttribute(el, "assetId")?.trim() ?? "";
          const row = Object.hasOwn(ctx.resources, id) ? ctx.resources[id] : undefined;
          if (row?.type === "local") out.push(row.pathSegments);
        } else if (name === "ActiveDocument" && ctx.readActiveDocument) {
          const source = jsxStringAttribute(el, "source") ?? "";
          if (source.startsWith("../assets/")) {
            const segments = decodedSegments(source.slice("../assets/".length));
            if (segments) out.push(segments);
          }
          let text: string | null = null;
          try {
            text = ctx.readActiveDocument(source);
          } catch {
            text = null; // the page shows an error box instead of the calculator
          }
          if (text !== null) markdownRefs(text, ctx, out);
        }
        break;
      }
    }
  });
  return out;
}

class IndexBuilder {
  readonly index: AssetIndex = { uses: new Map(), shared: new Set() };
  constructor(private readonly resolve: (segments: string[]) => string | null) {}

  private key(segments: string[]): string | null {
    const file = this.resolve(segments);
    return file ? assetFileKey(file) : null; // a missing file can't be served anyway
  }

  use(refs: string[][], use: AssetUse): void {
    for (const segments of refs) {
      const key = this.key(segments);
      if (!key) continue;
      const list = this.index.uses.get(key) ?? [];
      if (!list.some((u) => JSON.stringify(u) === JSON.stringify(use))) list.push(use);
      this.index.uses.set(key, list);
    }
  }

  share(refs: string[][]): void {
    for (const segments of refs) {
      const key = this.key(segments);
      if (key) this.index.shared.add(key);
    }
  }
}

function readIfExists(file: string): string | null {
  return fs.existsSync(/*turbopackIgnore: true*/ file) ? readContentFile(file) : null;
}

/** The index of one offering. Throws when it can't be built completely (the route then fails closed). */
export function buildOfferingAssetIndex(offeringSlug: string): AssetIndex {
  const dir = offeringDir(offeringSlug);
  if (!dir) throw new Error("offering not found");
  const offering = loadOffering(offeringSlug);
  const resources = loadOfferingResources(offeringSlug);
  const builder = new IndexBuilder((segments) => safeAssetFilePath(offeringSlug, segments));
  const apiPrefix = `/api/offering-assets/${offeringSlug}/`;
  const lessonCtx = (pagePath: string): AssetRefContext => ({
    apiPrefix,
    pagePath,
    format: "mdx",
    remarkPlugins: [...lessonRemarkPlugins()] as PluggableList,
    imgHref: (src) => buildOfferingAssetHref(offeringSlug, src),
    linkHref: (href) => resolveLessonMdxHref(href, offeringSlug),
    imageComponents: ["CourseImage"],
    resources,
    readActiveDocument: (source) => readActiveDocument(offeringSlug, source),
  });

  for (const mod of offering.modules) {
    for (const lesson of mod.lessons) {
      // A listed lesson without its file shows "not found" to everyone: nothing to index.
      if (!fs.existsSync(/*turbopackIgnore: true*/ getLessonFilePath(offeringSlug, mod.slug, lesson.slug))) continue;
      const source = loadLessonSource(offeringSlug, mod.slug, lesson.slug);
      builder.use(referencesOrScan(prepareLessonMdxSource(source, offeringSlug), lessonCtx(`/offerings/${offeringSlug}/${lesson.slug}`)), { kind: "lesson", lesson: lesson.slug });
    }
    // The module's live-session note, shown on the module's first page while the session is on.
    if (fs.existsSync(/*turbopackIgnore: true*/ getLessonFilePath(offeringSlug, mod.slug, "live"))) {
      const source = loadLessonSource(offeringSlug, mod.slug, "live");
      const first = mod.lessons[0]?.slug ?? "live";
      builder.use(referencesOrScan(prepareLessonMdxSource(source, offeringSlug), lessonCtx(`/offerings/${offeringSlug}/${first}`)), { kind: "live-note", module: mod.slug });
    }
  }

  // Announcements: the course page shows none when announcements.yaml is broken, so neither do we.
  let announcements: Announcement[] = [];
  try {
    announcements = loadOfferingAnnouncements(offeringSlug);
  } catch {
    announcements = [];
  }
  for (const a of announcements) {
    if (!a.body) continue;
    const ctx: AssetRefContext = {
      ...lessonCtx(`/offerings/${offeringSlug}`),
      format: "md",
      remarkPlugins: [...announcementRemarkPlugins()] as PluggableList,
      imageComponents: [],
      resources: undefined,
      readActiveDocument: undefined,
    };
    builder.use(referencesOrScan(prepareLessonMdxSource(a.body, offeringSlug), ctx), { kind: "announcement", id: a.id });
  }

  // Offering-wide files: the cover, and asset URLs in offering-wide settings.
  if (offering.coverImage) {
    const rel = offering.coverImage.replace(/^\.\//, "");
    if (rel.startsWith("assets/")) {
      const segments = decodedSegments(rel.slice("assets/".length));
      if (segments) builder.share([segments]);
    }
  }
  for (const name of ["offering.yaml", "glossary.yaml", "videos.yaml"]) {
    const text = readIfExists(path.join(/*turbopackIgnore: true*/ dir, name));
    if (text) builder.share(apiUrlsInText(text, apiPrefix));
  }
  return builder.index;
}

/** The index of one site. Throws when it can't be built completely (the route then fails closed). */
export function buildSiteAssetIndex(siteSlug: string): AssetIndex {
  const dir = siteDir(siteSlug);
  if (!dir) throw new Error("site not found");
  loadSite(siteSlug);
  const builder = new IndexBuilder((segments) => safeSiteAssetFilePath(siteSlug, segments));
  const apiPrefix = `/api/site-assets/${siteSlug}/`;
  for (const page of listSitePageSlugs(siteSlug)) {
    const source = loadSitePageSource(siteSlug, page);
    const ctx: AssetRefContext = {
      apiPrefix,
      pagePath: page === "index" ? `/s/${siteSlug}` : `/s/${siteSlug}/${page}`,
      format: "mdx",
      remarkPlugins: [...siteRemarkPlugins()] as PluggableList,
      imgHref: (src) => buildSiteAssetHref(siteSlug, src),
      readActiveDocument: (src) => readSiteActiveDocument(siteSlug, src),
    };
    builder.use(referencesOrScan(prepareSiteMdxSource(source, siteSlug), ctx), { kind: "page", page });
  }
  const yamlText = readIfExists(path.join(/*turbopackIgnore: true*/ dir, "site.yaml"));
  if (yamlText) builder.share(apiUrlsInText(yamlText, apiPrefix));
  return builder.index;
}

/**
 * {@link assetReferences}, or, for a source that doesn't parse (its page shows an error, but an
 * editor may fix it at any time), a plain-text scan for the same forms, so its files still count
 * as used by it.
 */
function referencesOrScan(prepared: string, ctx: AssetRefContext): string[][] {
  try {
    return assetReferences(prepared, ctx);
  } catch {
    return scanText(prepared, ctx);
  }
}

/** Over-inclusive text scan for sources the parser rejects. */
export function scanText(prepared: string, ctx: AssetRefContext): string[][] {
  const out = apiUrlsInText(prepared, ctx.apiPrefix);
  const push = (href: string | undefined) => {
    const segments = assetSegments(href, ctx);
    if (segments) out.push(segments);
  };
  for (const m of prepared.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)/g)) push(ctx.imgHref(m[1]!));
  for (const m of prepared.matchAll(/\]\(\s*<?([^)\s>]+)/g)) push(ctx.linkHref ? ctx.linkHref(m[1]!) : m[1]!);
  for (const m of prepared.matchAll(/^\s*\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/gm)) {
    push(m[1]!);
    push(ctx.imgHref(m[1]!));
  }
  for (const m of prepared.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/g)) {
    push(m[1]!);
    push(ctx.imgHref(m[1]!));
  }
  if (ctx.resources) {
    for (const m of prepared.matchAll(/\bassetId\s*=\s*["']([^"']+)["']/g)) {
      const row = Object.hasOwn(ctx.resources, m[1]!.trim()) ? ctx.resources[m[1]!.trim()] : undefined;
      if (row?.type === "local") out.push(row.pathSegments);
    }
  }
  if (ctx.readActiveDocument) {
    for (const m of prepared.matchAll(/\bsource\s*=\s*["'](\.\.\/assets\/[^"']+)["']/g)) {
      const segments = decodedSegments(m[1]!.slice("../assets/".length));
      if (segments) out.push(segments);
    }
  }
  return out;
}

/** Path, size, modification time and inode of every entry under `dir`: changes when any file does. */
function folderSignature(dir: string): string {
  const hash = createHash("sha256");
  const walk = (d: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(/*turbopackIgnore: true*/ d, { withFileTypes: true });
    } catch {
      hash.update(`!${d}\n`);
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const p = path.join(/*turbopackIgnore: true*/ d, e.name);
      try {
        const st = fs.lstatSync(/*turbopackIgnore: true*/ p, { bigint: true });
        hash.update(`${p}\0${st.size}\0${st.mtimeNs}\0${st.ino}\n`);
      } catch {
        hash.update(`?${p}\n`);
      }
      if (e.isDirectory()) walk(p);
    }
  };
  hash.update(`${dir}\n`);
  walk(dir);
  return hash.digest("hex");
}

const cache = new Map<string, { signature: string; index: AssetIndex }>();

function cached(key: string, dir: string, build: () => AssetIndex): AssetIndex {
  const signature = folderSignature(dir);
  const hit = cache.get(key);
  if (hit && hit.signature === signature) return hit.index;
  const index = build();
  cache.set(key, { signature, index });
  return index;
}

/** The offering's index, rebuilt when a file of the offering changes. Throws like {@link buildOfferingAssetIndex}. */
export function offeringAssetIndex(offeringSlug: string): AssetIndex {
  const dir = offeringDir(offeringSlug);
  if (!dir) throw new Error("offering not found");
  return cached(`offering:${offeringSlug}`, dir, () => buildOfferingAssetIndex(offeringSlug));
}

/** The site's index, rebuilt when a file of the site changes. Throws like {@link buildSiteAssetIndex}. */
export function siteAssetIndex(siteSlug: string): AssetIndex {
  const dir = siteDir(siteSlug);
  if (!dir) throw new Error("site not found");
  return cached(`site:${siteSlug}`, dir, () => buildSiteAssetIndex(siteSlug));
}

/** Forget every cached index (tests). */
export function clearAssetIndexCache(): void {
  cache.clear();
}

/**
 * Where a served file is shown. `restricted`: used by at least one lesson or page and not by
 * offering-wide or site-wide settings, so only people who can see one of `uses` may fetch it.
 */
export function assetUsesOf(index: AssetIndex, file: string): { restricted: boolean; uses: AssetUse[] } {
  const key = assetFileKey(file);
  const uses = index.uses.get(key) ?? [];
  return { restricted: uses.length > 0 && !index.shared.has(key), uses };
}
