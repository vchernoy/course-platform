/**
 * Which lessons and pages use each file of an offering's or site's `assets/` folder, so the asset
 * routes can serve a file only to people who can see a page that shows it (lib/asset-access.ts).
 *
 * Every lesson, live-session note and announcement of an offering, and every page of a site, is
 * parsed with the MDX parser and remark plugins its route compiles it with (as lib/content-check.ts
 * does), and each way content can load or link to an asset is resolved to the URL the browser
 * requests, exactly as the page's components build it:
 *
 * - Markdown images and links, also by reference (`![x][id]` with `[id]: chart.png`); after the
 *   `](../assets/` rewrite (prepareLessonMdxSource / prepareSiteMdxSource). Images go through the
 *   `img` mapper (CourseImage / SiteImage: a bare `chart.png` is a file under `assets/`);
 * - HTML typed into MDX: `<img src>` and `<a href>`, resolved against the page's own URL;
 * - `<CourseImage src>` (lessons) and `<ResourceLink assetId>` (a `local` row of resources.yaml, or
 *   an `external` row whose URL is this offering's asset API on any host);
 * - `<ActiveDocument source="../assets/x.md">`: the calculator file itself, and the images and
 *   links inside it; ```active-md blocks: the images and links inside them;
 * - MDX expressions and ESM (`src={"x.png"}`, `{cond && <CourseImage src="x.png" />}`,
 *   `export const K = () => …`): they can't be followed statically, so every string literal and
 *   template text in them is tried in each of the ways above, and whatever names an existing file
 *   counts as used by the page (fail closed);
 * - any `/api/offering-assets/<slug>/…` or `/api/site-assets/<slug>/…` URL written anywhere in the
 *   source (an absolute URL, a self-test's text, a calculator), as a catch-all.
 *
 * Files named in offering-wide settings (offering.yaml's `coverImage`, or an asset URL in
 * offering.yaml, glossary.yaml, videos.yaml or site.yaml) are marked `shared`: they show outside any
 * single page, so they keep the offering's or site's own rule.
 *
 * Files are keyed by their real path (symlinks resolved, the disk's own letter case) relative to the
 * real `assets/` folder, so a symlink can't reach a file under another name.
 *
 * **Where the index comes from.** Content from GitHub sources and this repository is fixed for a
 * deployment (cloned and bundled before `next build`) where the admin can't publish to disk (Vercel),
 * so the build writes every index once (scripts/build-asset-index.ts → {@link ASSET_INDEX_FILE}) and
 * production there loads that file. If the file is missing or broken, or lacks an item, it builds
 * that item's index on first use and keeps it for the instance's lifetime. Folder (`dir:`) sources,
 * development and self-hosted servers (whose admin writes pages in place) build the index on
 * request, cached and rebuilt when a file of the offering or site changes (checked at most every
 * {@link RUNTIME_RECHECK_MS}, symlink targets included) or when the admin's writes call
 * {@link invalidateAssetIndex}. Only when building fails too do the lookups throw, and the routes
 * fail closed (team only).
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createProcessor } from "@mdx-js/mdx";
import type { Root } from "mdast";
import type { PluggableList } from "unified";
import { visit } from "unist-util-visit";
import { readActiveDocument, readSiteActiveDocument } from "@/lib/active-document";
import { loadOfferingAnnouncements } from "@/lib/announcements";
import { findCollectionItem, isPathInside, readContentFile, type ContentCollection } from "@/lib/content-roots";
import { announcementRemarkPlugins, lessonRemarkPlugins, prepareLessonMdxSource } from "@/lib/mdx-lesson-compile";
import { resolveLessonMdxHref } from "@/lib/mdx-internal-links";
import { prepareSiteMdxSource, siteRemarkPlugins } from "@/lib/mdx-site-compile";
import { buildOfferingAssetHref } from "@/lib/offering-assets";
import { loadOfferingResources, type OfferingResourceMap } from "@/lib/offering-resources";
import { loadOffering } from "@/lib/offerings";
import { buildSiteAssetHref, siteCoverThumbnailPath } from "@/lib/site-assets";
import { loadSite, sitePageSlugsOnDisk } from "@/lib/sites";
import { localPublishDisabledReason } from "@/lib/drafts/deployment-policy";
import { logProdDiagnostic } from "@/lib/logger";
import { isSafeAssetSegment, isSafeSlug } from "@/lib/slug";
import { fileErrorText } from "@/lib/yaml-error-text";

/** One place a file is shown: a lesson page, a module's live-session note, an announcement, a site page. */
export type AssetUse =
  | { kind: "lesson"; lesson: string }
  | { kind: "live-note"; module: string }
  | { kind: "announcement"; id: string }
  | { kind: "page"; page: string };

export type AssetIndex = {
  /** File ({@link assetKey}: path under `assets/`) → where it is shown. */
  uses: Map<string, AssetUse[]>;
  /** Files also named in offering-wide or site-wide settings (shown outside any one page). */
  shared: Set<string>;
  /**
   * Pages that build file names at run time ({@link ALL_ASSETS}), so may show any file. They count
   * as the uses of a file only when nothing names it explicitly (see {@link assetUsesOf}).
   */
  wildcard: AssetUse[];
};

/** The JSON form of one index, in {@link ASSET_INDEX_FILE}. */
export type SerializedAssetIndex = { uses: Record<string, AssetUse[]>; shared: string[]; wildcard: AssetUse[] };

/** The build's indexes: `offering:<slug>` / `site:<slug>` → index; `failed` lists those it couldn't build. */
export type AssetIndexFile = { version: 1; items: Record<string, SerializedAssetIndex>; failed: string[] };

/** Written by scripts/build-asset-index.ts (npm prebuild), bundled with the server (next.config.ts). */
export const ASSET_INDEX_FILE = path.join("generated", "asset-index.json");

/** How often a runtime-built index (folder sources, development) checks its folder for changes. */
export const RUNTIME_RECHECK_MS = 2000;

/** Path of a file under the real `assets/` folder `realRoot`, with `/`; null outside it. */
function relativeKey(realRoot: string, realFile: string): string | null {
  if (!isPathInside(realFile, realRoot) || realFile === realRoot) return null;
  return path.relative(/*turbopackIgnore: true*/ realRoot, realFile).split(path.sep).join("/");
}

/** Key of a file the route is about to serve, under the item's `assets/` folder. Throws when it can't be read. */
export function assetKey(assetsDir: string, file: string): string {
  const key = relativeKey(fs.realpathSync.native(/*turbopackIgnore: true*/ assetsDir), fs.realpathSync.native(/*turbopackIgnore: true*/ file));
  if (!key) throw new Error("file outside its assets folder");
  return key;
}

/** How one page builds its asset URLs (the page's route and component map decide this). */
export type AssetRefContext = {
  /** `/api/offering-assets/<slug>/` or `/api/site-assets/<slug>/`. */
  apiPrefix: string;
  /** The page's own path, for relative URLs (`/offerings/<slug>/<lesson>`, `/s/<site>/<page>`). */
  pagePath: string;
  /** Parses the prepared source: the page's MDX (or, announcements, Markdown) parser and remark plugins. */
  parse: (source: string) => Root;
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

/** A parser for {@link AssetRefContext.parse}; create one per build and reuse it. */
export function mdxParser(format: "mdx" | "md", remarkPlugins: PluggableList): (source: string) => Root {
  const processor = createProcessor({ format, remarkPlugins });
  return (source) => processor.parse(source) as Root;
}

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

/**
 * The files a `<ResourceLink assetId>` row shows: a `local` row's file, or, for an `external` row
 * whose URL is this item's asset API on any host (`https://…/api/offering-assets/<slug>/…`), that
 * file. Matched on the path alone, so an unknown host still counts (fail closed).
 */
function resourceRefs(ctx: AssetRefContext, id: string, out: string[][]): void {
  const row = ctx.resources && Object.hasOwn(ctx.resources, id) ? ctx.resources[id] : undefined;
  if (row?.type === "local") out.push(row.pathSegments);
  else if (row?.type === "external") {
    out.push(...apiUrlsInText(row.url, ctx.apiPrefix));
    try {
      out.push(...apiUrlsInText(new URL(row.url).pathname, ctx.apiPrefix)); // `..` and the like resolved
    } catch {
      // not a URL: the raw text above is all there is
    }
  }
}

function jsxStringAttribute(node: { attributes?: unknown[] }, name: string): string | undefined {
  for (const a of node.attributes ?? []) {
    const attr = a as { type?: string; name?: string; value?: unknown };
    if (attr.type === "mdxJsxAttribute" && attr.name === name && typeof attr.value === "string") return attr.value;
  }
  return undefined;
}

const plainMarkdown = mdxParser("md", []);

/** Images and links of Markdown rendered as is (an ActiveMD calculator): resolved against the page. */
function markdownRefs(text: string, ctx: AssetRefContext, out: string[][]): void {
  out.push(...apiUrlsInText(text, ctx.apiPrefix));
  let tree: Root;
  try {
    tree = plainMarkdown(text);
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
 * Marker in a list of references: the page builds strings at run time (see {@link estreeStrings}),
 * so it may name any file. The page goes in the index's `wildcard` list: it counts as a use of every
 * file that no page names explicitly, and of no other file.
 */
export const ALL_ASSETS: string[] = [];

/** String methods that build a new string from pieces. */
const STRING_BUILDERS = new Set(["concat", "join", "replace", "replaceAll", "padStart", "padEnd", "repeat", "slice", "substring", "toString"]);

function isStringish(node: unknown): boolean {
  const n = node as { type?: string; value?: unknown } | null;
  return Boolean(n && ((n.type === "Literal" && typeof n.value === "string") || n.type === "TemplateLiteral"));
}

/**
 * String literals and template texts anywhere in an estree (MDX expressions and ESM), and whether
 * it builds strings at run time: `"a" + x`, a template with `${…}`, or `.concat()` / `.join()` and
 * the like. Such a string can't be followed statically.
 */
function estreeStrings(tree: unknown): { strings: string[]; dynamic: boolean } {
  const out: string[] = [];
  let dynamic = false;
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const n of node) walk(n);
      return;
    }
    const n = node as { type?: string; value?: unknown; operator?: string; left?: unknown; right?: unknown; expressions?: unknown[]; callee?: unknown };
    if (n.type === "BinaryExpression" && n.operator === "+" && (isStringish(n.left) || isStringish(n.right))) dynamic = true;
    else if (n.type === "AssignmentExpression" && n.operator === "+=" && isStringish(n.right)) dynamic = true;
    else if (n.type === "TemplateLiteral" && (n.expressions?.length ?? 0) > 0) dynamic = true;
    else if (n.type === "CallExpression") {
      const callee = n.callee as { type?: string; property?: { type?: string; name?: string; value?: unknown } } | undefined;
      const name = callee?.type === "MemberExpression" ? (callee.property?.name ?? (typeof callee.property?.value === "string" ? callee.property.value : undefined)) : undefined;
      if (name && STRING_BUILDERS.has(name)) dynamic = true;
    }
    if (n.type === "Literal" && typeof n.value === "string") out.push(n.value);
    else if (n.type === "TemplateElement") {
      const v = n.value as { cooked?: string | null; raw?: string } | undefined;
      out.push(v?.cooked ?? v?.raw ?? "");
    } else if (n.type === "JSXText" && typeof n.value === "string") out.push(n.value.trim());
    for (const [key, value] of Object.entries(node)) {
      if (key === "loc" || key === "range" || key === "position") continue;
      if (value && typeof value === "object") walk(value);
    }
  };
  walk(tree);
  return { strings: out.filter(Boolean), dynamic };
}

/** The estree MDX attaches to an expression, ESM block or expression attribute, if any. */
function estreeOf(node: unknown): unknown {
  return (node as { data?: { estree?: unknown } } | null)?.data?.estree;
}

/**
 * Asset paths (segments under `assets/`) that one page's prepared source shows or links to, as its
 * route renders it. Throws when the source does not parse (the page itself fails then too).
 */
export function assetReferences(prepared: string, ctx: AssetRefContext): string[][] {
  const out: string[][] = apiUrlsInText(prepared, ctx.apiPrefix);
  const tree = ctx.parse(prepared);
  const add = (href: string | undefined) => {
    const segments = assetSegments(href, ctx);
    if (segments) out.push(segments);
  };
  const image = (src: string | undefined) => add(typeof src === "string" ? ctx.imgHref(src) : undefined);
  const link = (href: string | undefined) => add(href !== undefined && ctx.linkHref ? ctx.linkHref(href) : href);
  const resource = (id: string | undefined) => {
    const key = id?.trim() ?? "";
    resourceRefs(ctx, key, out);
  };
  const activeDocument = (source: string | undefined) => {
    if (!ctx.readActiveDocument || typeof source !== "string") return;
    if (source.startsWith("../assets/")) {
      const segments = decodedSegments(source.slice("../assets/".length));
      if (segments) out.push(segments);
    }
    let text: string | null = null;
    try {
      text = ctx.readActiveDocument(source);
    } catch {
      text = null; // no such file: the page shows an error box instead of the calculator
    }
    if (text !== null) markdownRefs(text, ctx, out);
  };
  /** A string from an expression or ESM: what it would name in any of the ways above. */
  const anyWay = (s: string) => {
    add(s);
    image(s);
    link(s);
    resource(s);
    if (s.startsWith("../assets/")) activeDocument(s);
  };
  const expression = (node: unknown) => {
    const estree = estreeOf(node);
    if (!estree) return;
    const { strings, dynamic } = estreeStrings(estree);
    for (const s of strings) anyWay(s);
    if (dynamic && !out.includes(ALL_ASSETS)) out.push(ALL_ASSETS);
  };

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
      case "mdxjsEsm":
      case "mdxFlowExpression":
      case "mdxTextExpression":
        expression(node);
        break;
      case "mdxJsxFlowElement":
      case "mdxJsxTextElement": {
        const el = node as { name?: string | null; attributes?: unknown[] };
        for (const a of el.attributes ?? []) {
          const attr = a as { type?: string; value?: unknown };
          // `{...spread}` and `name={…}`: not static, so every string in them counts.
          if (attr.type === "mdxJsxExpressionAttribute") expression(attr);
          else if (attr.value && typeof attr.value === "object") expression(attr.value);
        }
        const name = el.name ?? "";
        // HTML typed into MDX is not mapped to components: the URL loads as written.
        if (name === "img") add(jsxStringAttribute(el, "src"));
        else if (name === "a") add(jsxStringAttribute(el, "href"));
        else if (ctx.imageComponents?.includes(name)) image(jsxStringAttribute(el, "src"));
        else if (name === "ResourceLink") resource(jsxStringAttribute(el, "assetId"));
        else if (name === "ActiveDocument") activeDocument(jsxStringAttribute(el, "source") ?? "");
        break;
      }
    }
  });
  return out;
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
  // Any quoted string (attributes, expressions): tried as a path, an image and a resource id.
  for (const m of prepared.matchAll(/["'`]([^"'`\n]+)["'`]/g)) {
    push(m[1]!);
    push(ctx.imgHref(m[1]!));
    const id = m[1]!.trim();
    resourceRefs(ctx, id, out);
    if (ctx.readActiveDocument && id.startsWith("../assets/")) {
      const segments = decodedSegments(id.slice("../assets/".length));
      if (segments) out.push(segments);
    }
  }
  // Strings built at run time, as in an expression (see estreeStrings): any file may be meant.
  if (/\$\{|["'`]\s*\+|\+\s*["'`]|\.(?:concat|join|replace|replaceAll)\s*\(/.test(prepared)) out.push(ALL_ASSETS);
  return out;
}

/**
 * {@link assetReferences}, or, for a source that doesn't parse (its page shows an error, but it may
 * be fixed in the next deployment), a plain-text scan for the same forms.
 */
function referencesOrScan(prepared: string, ctx: AssetRefContext): string[][] {
  // The old source rewrite also fed literal asset-like text to the conservative API URL
  // catch-all. Keep that access-index evidence without mutating displayed or copied code.
  const legacyText = prepared.replace(/\]\(\.\.\/assets\//g, "](" + ctx.apiPrefix);
  try {
    return [...assetReferences(prepared, ctx), ...apiUrlsInText(legacyText, ctx.apiPrefix)];
  } catch {
    return scanText(legacyText, ctx);
  }
}

class IndexBuilder {
  readonly index: AssetIndex = { uses: new Map(), shared: new Set(), wildcard: [] };
  private readonly realRoot: string | null;
  private readonly keys = new Map<string, string | null>();

  /** `assetsDir`: the item's `assets/` folder, resolved once for the whole build. */
  constructor(assetsDir: string) {
    try {
      this.realRoot = fs.realpathSync.native(/*turbopackIgnore: true*/ assetsDir);
    } catch {
      this.realRoot = null; // no assets/ folder: nothing can be served, nothing to index
    }
  }

  /** Real path of an existing file under assets/ for these segments, or null. */
  realFile(segments: string[]): string | null {
    const key = this.key(segments);
    return key && this.realRoot ? path.join(/*turbopackIgnore: true*/ this.realRoot, ...key.split("/")) : null;
  }

  private key(segments: string[]): string | null {
    if (!this.realRoot || !segments.length || !segments.every(isSafeAssetSegment)) return null;
    const joined = segments.join("/");
    if (this.keys.has(joined)) return this.keys.get(joined)!;
    let key: string | null = null;
    try {
      const real = fs.realpathSync.native(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ this.realRoot, ...segments));
      if (fs.statSync(/*turbopackIgnore: true*/ real).isFile()) key = relativeKey(this.realRoot, real);
    } catch {
      key = null; // a missing file can't be served anyway
    }
    this.keys.set(joined, key);
    return key;
  }


  use(refs: string[][], use: AssetUse): void {
    const add = (list: AssetUse[]) => {
      if (!list.some((u) => JSON.stringify(u) === JSON.stringify(use))) list.push(use);
    };
    for (const segments of refs) {
      if (segments === ALL_ASSETS) {
        add(this.index.wildcard);
        continue;
      }
      const key = this.key(segments);
      if (!key) continue;
      const list = this.index.uses.get(key) ?? [];
      add(list);
      this.index.uses.set(key, list);
    }
  }

  share(refs: string[][]): void {
    for (const segments of refs) {
      const key = this.key(segments);
      if (key) this.index.shared.add(key);
    }
  }

  /**
   * A reader for `<ActiveDocument source>`: the page's own reader, or, for a file it refuses (too
   * large, say: the page shows an error box), the raw file, so whatever it names still counts.
   */
  activeDocumentReader(read: (source: string) => string): (source: string) => string {
    return (source) => {
      try {
        return read(source);
      } catch (e) {
        const segments = source.startsWith("../assets/") ? decodedSegments(source.slice("../assets/".length)) : null;
        const file = segments ? this.realFile(segments) : null;
        if (!file) throw e;
        return fs.readFileSync(/*turbopackIgnore: true*/ file, "utf8");
      }
    };
  }
}

function itemDir(collection: ContentCollection, slug: string): string {
  const item = findCollectionItem(collection, slug);
  if (!item) throw new Error(`${collection === "offerings" ? "offering" : "site"} not found`);
  return item.dir;
}

function readIfExists(file: string): string | null {
  return fs.existsSync(/*turbopackIgnore: true*/ file) ? readContentFile(file) : null;
}

/**
 * A lesson, live note or site page file as its route loads it (loadLessonSource,
 * loadSitePageSource: exists, symlinks followed, then readContentFile), or null when the route
 * would show "not found" (no file, or one it refuses to read): such a page shows nothing to anyone.
 */
function renderableSource(file: string): string | null {
  try {
    return readIfExists(file);
  } catch {
    return null;
  }
}

/** The index of one offering. Throws when it can't be built completely (the route then fails closed). */
export function buildOfferingAssetIndex(offeringSlug: string): AssetIndex {
  const dir = itemDir("offerings", offeringSlug);
  const offering = loadOffering(offeringSlug);
  const resources = loadOfferingResources(offeringSlug);
  const builder = new IndexBuilder(path.join(/*turbopackIgnore: true*/ dir, "assets"));
  const apiPrefix = `/api/offering-assets/${offeringSlug}/`;
  const parseLesson = mdxParser("mdx", [...lessonRemarkPlugins()] as PluggableList);
  const readDocument = builder.activeDocumentReader((source) => readActiveDocument(offeringSlug, source));
  const lessonCtx = (pagePath: string): AssetRefContext => ({
    apiPrefix,
    pagePath,
    parse: parseLesson,
    imgHref: (src) => buildOfferingAssetHref(offeringSlug, src),
    linkHref: (href) => resolveLessonMdxHref(href, offeringSlug),
    imageComponents: ["CourseImage"],
    resources,
    readActiveDocument: readDocument,
  });
  // Lesson files, as loadLessonSource reads them (the folder is resolved once, above).
  const lessonFile = (moduleSlug: string, page: string) =>
    isSafeSlug(moduleSlug) && isSafeSlug(page) ? path.join(/*turbopackIgnore: true*/ dir, moduleSlug, `${page}.mdx`) : null;

  for (const mod of offering.modules) {
    for (const lesson of mod.lessons) {
      // A listed lesson without its file shows "not found" to everyone: nothing to index.
      const file = lessonFile(mod.slug, lesson.slug);
      const source = file ? renderableSource(file) : null;
      if (source === null) continue;
      builder.use(referencesOrScan(prepareLessonMdxSource(source, offeringSlug), lessonCtx(`/offerings/${offeringSlug}/${lesson.slug}`)), { kind: "lesson", lesson: lesson.slug });
    }
    // The module's live-session note, shown on the module's first page while the session is on.
    const live = lessonFile(mod.slug, "live");
    const liveSource = live ? renderableSource(live) : null;
    if (liveSource !== null) {
      const first = mod.lessons[0]?.slug ?? "live";
      builder.use(referencesOrScan(prepareLessonMdxSource(liveSource, offeringSlug), lessonCtx(`/offerings/${offeringSlug}/${first}`)), { kind: "live-note", module: mod.slug });
    }
  }

  // Announcements. A broken announcements.yaml throws: its drafts' files must not count as unused.
  const parseAnnouncement = mdxParser("md", [...announcementRemarkPlugins()] as PluggableList);
  for (const a of loadOfferingAnnouncements(offeringSlug)) {
    if (!a.body) continue;
    const ctx: AssetRefContext = {
      ...lessonCtx(`/offerings/${offeringSlug}`),
      parse: parseAnnouncement,
      imageComponents: [],
      resources: undefined,
      readActiveDocument: undefined,
    };
    builder.use(referencesOrScan(prepareLessonMdxSource(a.body, offeringSlug, "announcement"), ctx), { kind: "announcement", id: a.id });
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
  const dir = itemDir("sites", siteSlug);
  const site = loadSite(siteSlug);
  const builder = new IndexBuilder(path.join(/*turbopackIgnore: true*/ dir, "assets"));
  const apiPrefix = `/api/site-assets/${siteSlug}/`;
  const parse = mdxParser("mdx", [...siteRemarkPlugins()] as PluggableList);
  const readDocument = builder.activeDocumentReader((src) => readSiteActiveDocument(siteSlug, src));
  // Every page the /s routes can render: any pages/<slug>.mdx, symlinks included (not only the
  // regular files listSitePageSlugs lists for the admin).
  for (const page of sitePageSlugsOnDisk(siteSlug)) {
    const source = renderableSource(path.join(/*turbopackIgnore: true*/ dir, "pages", `${page}.mdx`));
    if (source === null) continue;
    const ctx: AssetRefContext = {
      apiPrefix,
      pagePath: page === "index" ? `/s/${siteSlug}` : `/s/${siteSlug}/${page}`,
      parse,
      imgHref: (src) => buildSiteAssetHref(siteSlug, src),
      readActiveDocument: readDocument,
    };
    const use = { kind: "page" as const, page };
    builder.use(referencesOrScan(prepareSiteMdxSource(source, siteSlug), ctx), use);
    // Cover components refer to these through metadata rather than spelling out the paths in MDX.
    const cover = site.pages?.[page]?.image;
    if (cover) builder.use([cover.split("/"), siteCoverThumbnailPath(cover).split("/")], use);
  }
  const yamlText = readIfExists(path.join(/*turbopackIgnore: true*/ dir, "site.yaml"));
  if (yamlText) builder.share(apiUrlsInText(yamlText, apiPrefix));
  return builder.index;
}

export function serializeAssetIndex(index: AssetIndex): SerializedAssetIndex {
  return {
    uses: Object.fromEntries([...index.uses].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    shared: [...index.shared].sort(),
    wildcard: index.wildcard,
  };
}

function deserializeAssetIndex(raw: SerializedAssetIndex): AssetIndex {
  if (!raw || typeof raw !== "object" || !raw.uses || typeof raw.uses !== "object" || !Array.isArray(raw.shared) || !Array.isArray(raw.wildcard)) {
    throw new Error("malformed asset index entry");
  }
  return { uses: new Map(Object.entries(raw.uses)), shared: new Set(raw.shared), wildcard: raw.wildcard };
}

/**
 * Path, size, modification time and inode of every entry under `dir`: changes when any file does.
 * A symlink counts with its target (real path, size, time), and a symlinked folder is walked too,
 * since the routes follow links: editing a linked page's real file changes the signature. Each real
 * folder is walked once, so a link to a parent can't loop.
 */
function folderSignature(dir: string): string {
  const hash = createHash("sha256");
  const walked = new Set<string>();
  const stamp = (label: string, st: fs.BigIntStats) => hash.update(`${label}\0${st.size}\0${st.mtimeNs}\0${st.ino}\n`);
  const walk = (d: string, real: string) => {
    if (walked.has(real)) {
      hash.update(`@${d}\0${real}\n`);
      return;
    }
    walked.add(real);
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
        stamp(p, fs.lstatSync(/*turbopackIgnore: true*/ p, { bigint: true }));
      } catch {
        hash.update(`?${p}\n`);
      }
      if (e.isDirectory()) walk(p, path.join(/*turbopackIgnore: true*/ real, e.name));
      else if (e.isSymbolicLink()) {
        let target: string;
        let st: fs.BigIntStats;
        try {
          target = fs.realpathSync.native(/*turbopackIgnore: true*/ p);
          st = fs.statSync(/*turbopackIgnore: true*/ target, { bigint: true });
        } catch {
          hash.update(`->?${p}\n`); // dangling or unreadable: nothing to render through it
          continue;
        }
        stamp(`->${target}`, st);
        if (st.isDirectory()) walk(p, target);
      }
    }
  };
  hash.update(`${dir}\n`);
  let root = dir;
  try {
    root = fs.realpathSync.native(/*turbopackIgnore: true*/ dir);
  } catch {
    // walk() records that the folder can't be read
  }
  walk(dir, root);
  return hash.digest("hex");
}

const runtimeCache = new Map<string, { dir: string; signature: string; checkedAt: number; index: AssetIndex }>();
let prebuilt: { file: string; data: AssetIndexFile | null } | null = null;
const deploymentCache = new Map<string, { index: AssetIndex } | { error: unknown }>();
let warnedPrebuiltMissing = false;

/** This item's index from the build's file, or null when the file is missing or broken or lacks it. */
function prebuiltEntry(key: string): AssetIndex | null {
  const data = prebuiltIndexes();
  if (!data || data.failed?.includes(key) || !Object.hasOwn(data.items, key)) return null;
  try {
    return deserializeAssetIndex(data.items[key]!);
  } catch {
    return null;
  }
}

/** The build's index file, read once per process; null when it is missing or unreadable. */
function prebuiltIndexes(): AssetIndexFile | null {
  const file = path.join(/*turbopackIgnore: true*/ process.cwd(), ASSET_INDEX_FILE);
  if (prebuilt?.file === file) return prebuilt.data;
  let data: AssetIndexFile | null = null;
  try {
    const raw = JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ file, "utf8")) as AssetIndexFile;
    data = raw?.version === 1 && raw.items && typeof raw.items === "object" && !Array.isArray(raw.items) ? raw : null;
  } catch {
    data = null;
  }
  prebuilt = { file, data };
  return data;
}

/**
 * Whether this item's index comes from the build: in production, for content that is fixed for the
 * deployment (this repository and GitHub sources) and only where the admin can't publish to disk
 * (Vercel: {@link localPublishDisabledReason}). Folder sources, development and self-hosted servers,
 * whose admin writes pages in place, build it here and rebuild it when the files change. The
 * self-test index (lib/self-test-index.ts) follows the same rule.
 */
export function usesPrebuiltIndex(collection: ContentCollection, slug: string): boolean {
  if (process.env.NODE_ENV !== "production" || localPublishDisabledReason() === null) return false;
  return findCollectionItem(collection, slug)?.root.sourceType !== "dir";
}

function indexFor(collection: ContentCollection, slug: string, build: (slug: string) => AssetIndex): AssetIndex {
  const key = `${collection === "offerings" ? "offering" : "site"}:${slug}`;
  if (usesPrebuiltIndex(collection, slug)) {
    // Content is fixed for the deployment: whatever this instance gets (or fails to get) stays.
    const done = deploymentCache.get(key);
    if (done) {
      if ("index" in done) return done.index;
      throw done.error;
    }
    let index = prebuiltEntry(key);
    if (!index) {
      // The build didn't index it (no file, a broken file, or this item failed there): build it
      // here, once per instance, rather than serve every file of the item to the team only.
      if (!warnedPrebuiltMissing) {
        warnedPrebuiltMissing = true;
        logProdDiagnostic("asset-index", "prebuilt_missing_building_on_demand");
      }
      try {
        index = build(slug);
      } catch (error) {
        deploymentCache.set(key, { error });
        throw error;
      }
    }
    deploymentCache.set(key, { index });
    return index;
  }
  const dir = itemDir(collection, slug);
  const now = Date.now();
  const hit = runtimeCache.get(key);
  if (hit && hit.dir === dir && now - hit.checkedAt < RUNTIME_RECHECK_MS) return hit.index;
  const signature = folderSignature(dir);
  if (hit && hit.dir === dir && hit.signature === signature) {
    hit.checkedAt = now;
    return hit.index;
  }
  const index = build(slug);
  runtimeCache.set(key, { dir, signature, checkedAt: now, index });
  return index;
}

/** The offering's index (see the top of this file). Throws when there is none: fail closed. */
export function offeringAssetIndex(offeringSlug: string): AssetIndex {
  return indexFor("offerings", offeringSlug, buildOfferingAssetIndex);
}

/** The site's index (see the top of this file). Throws when there is none: fail closed. */
export function siteAssetIndex(siteSlug: string): AssetIndex {
  return indexFor("sites", siteSlug, buildSiteAssetIndex);
}

/**
 * Forget the cached index of one offering or site, after the admin wrote its files (a published
 * draft, a new or deleted page): the next request rebuilds it instead of waiting for the recheck.
 */
export function invalidateAssetIndex(collection: ContentCollection, slug: string): void {
  const key = `${collection === "offerings" ? "offering" : "site"}:${slug}`;
  runtimeCache.delete(key);
  deploymentCache.delete(key);
}

/** Forget every cached index, runtime-built or loaded from the build (tests). */
export function clearAssetIndexCache(): void {
  runtimeCache.clear();
  deploymentCache.clear();
  prebuilt = null;
  warnedPrebuiltMissing = false;
}

/**
 * Every offering's and site's index, for the build (scripts/build-asset-index.ts). An item whose
 * index can't be built is left out and listed in `failed` (with why, in `errors`). From the time
 * `until` on no further item is started (one that runs isn't stopped); the rest is left out and
 * listed in `late`. At runtime the server builds whatever the file lacks on first use, and serves
 * its assets to the team only if that fails.
 */
export function buildAllAssetIndexes(
  listSlugs: (collection: ContentCollection) => string[],
  until = Infinity
): { file: AssetIndexFile; errors: string[]; late: string[] } {
  const file: AssetIndexFile = { version: 1, items: {}, failed: [] };
  const errors: string[] = [];
  const late: string[] = [];
  for (const [collection, kind, build] of [
    ["offerings", "offering", buildOfferingAssetIndex],
    ["sites", "site", buildSiteAssetIndex],
  ] as const) {
    for (const slug of listSlugs(collection)) {
      const key = `${kind}:${slug}`;
      if (Date.now() >= until) {
        late.push(key);
        continue;
      }
      try {
        file.items[key] = serializeAssetIndex(build(slug));
      } catch (e) {
        file.failed.push(key);
        errors.push(`${key}: ${fileErrorText(e).split("\n")[0]}`);
      }
    }
  }
  return { file, errors, late };
}

/**
 * Where a served file is shown. `uses`: the lessons and pages that name it, or, when none does, the
 * pages that build names at run time (`wildcard`): those never widen access to a file some page
 * names, they only narrow an otherwise unreferenced one to their viewers. `restricted`: there are
 * such uses and offering-wide or site-wide settings don't name the file, so only people who can see
 * one of `uses` may fetch it (an open page among them lets everyone the old rule lets in).
 * `assetsDir` is the item's `assets/` folder; `file` the real path the route resolved.
 */
export function assetUsesOf(index: AssetIndex, assetsDir: string, file: string): { restricted: boolean; uses: AssetUse[] } {
  const key = assetKey(assetsDir, file);
  const explicit = index.uses.get(key) ?? [];
  const uses = explicit.length ? explicit : index.wildcard;
  return { restricted: uses.length > 0 && !index.shared.has(key), uses };
}
