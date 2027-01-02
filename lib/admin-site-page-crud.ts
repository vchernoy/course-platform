import fs from "fs";
import path from "path";
import { isDeepStrictEqual } from "node:util";
import { isMap, isScalar, type Document } from "yaml";
import { assertNoCrossSourceLink } from "@/lib/content-roots";
import type { ContentPlan } from "@/lib/drafts/content-changes";
import { parseYaml } from "@/lib/parse-yaml";
import { siteHomePage } from "@/lib/site-mount";
import { validateSiteContent, type SiteMeta } from "@/lib/sites";
import { siteCreatePageBlocker, siteDeletePageBlocker } from "@/lib/site-page-references";
import { assertSafeSlug, isSafeSlug, SLUG_MAX_LENGTH } from "@/lib/slug";
import { appendToYamlList, editedYaml, yamlList, yamlPair } from "@/lib/yaml-edit";

const PAGE_TITLE_MAX = 240;

export type CreateSitePageInput = {
  title: string;
  slug: string;
  addToNavigation: boolean;
};

function projectSitesRoot(projectRoot: string): string {
  return path.resolve(path.join(projectRoot, "content", "sites"));
}

function assertPathUnderSitesRoot(siteRootResolved: string, targetPath: string): void {
  const resolved = path.resolve(targetPath);
  const rel = path.relative(siteRootResolved, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("Refusing to write outside content/sites/<siteSlug>.");
  }
  // Symlinks must not lead into another content source.
  assertNoCrossSourceLink(resolved);
}

export function resolveSitePageFilePath(
  projectRoot: string,
  siteSlug: string,
  pageSlug: string
): string {
  assertSafeSlug("siteSlug", siteSlug);
  const pagesDir = path.join(projectRoot, "content", "sites", siteSlug, "pages");
  if (pageSlug === "index") {
    return path.join(pagesDir, "index.mdx");
  }
  assertSafeSlug("pageSlug", pageSlug);
  return path.join(pagesDir, `${pageSlug}.mdx`);
}

export function siteYamlFilePath(projectRoot: string, siteSlug: string): string {
  assertSafeSlug("siteSlug", siteSlug);
  return path.join(projectRoot, "content", "sites", siteSlug, "site.yaml");
}

export function tryReadSiteMetaFromYaml(projectRoot: string, siteSlug: string): SiteMeta | null {
  return readSiteYaml(projectRoot, siteSlug)?.meta ?? null;
}

/**
 * The new text of a site.yaml (lib/yaml-edit.ts). `change` must hold for the file as parsed and for
 * the settings the platform reads from it.
 */
function editedSiteYaml(text: string, edit: (doc: Document.Parsed) => void, change: (meta: SiteMeta) => SiteMeta): string {
  const next = editedYaml("site.yaml", text, edit, change, validateSiteContent);
  if (!isDeepStrictEqual(validateSiteContent(parseYaml(next)), change(validateSiteContent(parseYaml(text))))) {
    throw new Error("site.yaml can't be changed safely from here. Edit it by hand.");
  }
  return next;
}

function addMenuEntry(doc: Document.Parsed, title: string, page: string): void {
  const list = yamlList(doc, ["navigation"]);
  if (list) appendToYamlList(doc, list, { title, page }); // editedYaml refuses the unchanged file
}

/** `pages.<page>.draft: true`, or without it: the page follows its site again. */
function setPageDraft(doc: Document.Parsed, page: string, draft: boolean): void {
  if (draft && !doc.has("pages")) doc.set("pages", doc.createNode({}));
  const pages = doc.get("pages");
  if (!isMap(pages)) return; // editedYaml refuses the unchanged file
  const settings = yamlPair(pages, page)?.value;
  if (isMap(settings)) {
    if (draft) settings.set("draft", true);
    else settings.delete("draft");
    if (settings.items.length === 0) pages.items = pages.items.filter((p) => p !== yamlPair(pages, page));
  } else if (settings === undefined && draft) {
    if (pages.items.length === 0) pages.flow = false; // `pages: {}`
    pages.add(doc.createPair(page, { draft: true }));
  }
}

/** Also for the file as parsed (see withoutPage). */
function withPageDraft(meta: SiteMeta, page: string, draft: boolean): SiteMeta {
  const { draft: _was, ...rest } = meta.pages?.[page] ?? {};
  const others = Object.fromEntries(Object.entries(meta.pages ?? {}).filter(([slug]) => slug !== page));
  const settings = draft ? { ...rest, draft: true } : rest;
  return { ...meta, pages: Object.keys(settings).length ? { ...others, [page]: settings } : others };
}

/** Removes what names the page and would otherwise point to a missing file. */
function removePageFromYaml(doc: Document.Parsed, page: string): void {
  const nav = yamlList(doc, ["navigation"]);
  if (nav) nav.items = nav.items.filter((n) => !(isMap(n) && String(n.get("page")).trim() === page));
  const settings = doc.get("pages");
  if (isMap(settings)) settings.items = settings.items.filter((p) => String(isScalar(p.key) ? p.key.value : p.key) !== page);
  for (const key of ["pages", "shareInputs"]) {
    const list = yamlList(doc, ["articleNavigation", key]);
    if (list) list.items = list.items.filter((n) => !(isScalar(n) && n.value === page));
  }
}

/** Also for the file as parsed, before validation: a menu entry's page may have spaces around it there. */
function withoutPage(meta: SiteMeta, page: string): SiteMeta {
  const next: SiteMeta = { ...meta, navigation: meta.navigation.filter((n) => n.page.trim() !== page) };
  if (meta.pages) next.pages = Object.fromEntries(Object.entries(meta.pages).filter(([slug]) => slug !== page));
  const articles = meta.articleNavigation;
  if (articles) {
    next.articleNavigation = {
      ...articles,
      pages: articles.pages.filter((p) => p !== page),
      ...(articles.shareInputs ? { shareInputs: articles.shareInputs.filter((p) => p !== page) } : {}),
    };
  }
  return next;
}

/** The site.yaml's path (inside the site's folder), text and parsed settings; null when it is missing or invalid. */
function readSiteYaml(projectRoot: string, siteSlug: string): { file: string; text: string; meta: SiteMeta } | null {
  try {
    const file = siteYamlFilePath(projectRoot, siteSlug);
    if (!fs.existsSync(file)) return null;
    assertPathUnderSitesRoot(path.resolve(path.join(projectSitesRoot(projectRoot), siteSlug)), file);
    const text = fs.readFileSync(file, "utf8");
    return { file, text, meta: validateSiteContent(parseYaml(text)) };
  } catch {
    return null;
  }
}

export function validateNewSitePageSlug(slug: string): string | null {
  const t = slug.trim();
  if (!t) return "Page slug is required.";
  if (t === "index") return 'The "index" page cannot be created here.';
  if (t === "opengraph-image") return 'The address "opengraph-image" is reserved for link previews. Choose another slug.';
  if (t.length > SLUG_MAX_LENGTH) return "Page slug is too long.";
  if (!isSafeSlug(t)) {
    return "Page slug must be lowercase letters, digits, and hyphen-separated segments.";
  }
  return null;
}

export function validatePageTitle(title: string): string | null {
  const t = title.trim();
  if (!t) return "Title is required.";
  if (t.length > PAGE_TITLE_MAX) return "Title is too long.";
  return null;
}

const oneLine = (title: string) => title.trim().replace(/\s+/g, " ");

/** The title as a heading; characters that Markdown or MDX would read as markup are escaped. */
export function buildStarterSitePageMdx(title: string): string {
  return `# ${oneLine(title).replace(/[\\`*_{}[\]<$~]/g, "\\$&")}\n\n`;
}

/** The files a new page needs. It starts hidden (`draft: true`), so nothing half-written is ever public. */
export function planCreateSitePage(projectRoot: string, siteSlug: string, input: CreateSitePageInput): ContentPlan {
  if (typeof input.title !== "string" || typeof input.slug !== "string") return { ok: false, error: "Title and slug are required." };
  const titleErr = validatePageTitle(input.title);
  if (titleErr) return { ok: false, error: titleErr };
  const slugErr = validateNewSitePageSlug(input.slug);
  if (slugErr) return { ok: false, error: slugErr };

  const pageSlug = input.slug.trim();
  const title = oneLine(input.title);

  const siteRootResolved = path.resolve(path.join(projectSitesRoot(projectRoot), siteSlug));
  const pagePath = resolveSitePageFilePath(projectRoot, siteSlug, pageSlug);
  assertPathUnderSitesRoot(siteRootResolved, pagePath);
  const site = readSiteYaml(projectRoot, siteSlug);
  if (!site) return { ok: false, error: "Site not found." };

  if (fs.existsSync(pagePath)) {
    return { ok: false, error: `A page with slug "${pageSlug}" already exists.` };
  }
  try {
    const blocked = siteCreatePageBlocker(siteSlug, site.meta, pageSlug);
    if (blocked) return { ok: false, error: blocked };
    if (input.addToNavigation && site.meta.navigation.some((n) => n.page === pageSlug)) {
      return { ok: false, error: `Navigation already includes page "${pageSlug}".` };
    }
    const nextYaml = editedSiteYaml(
      site.text,
      (doc) => {
        if (input.addToNavigation) addMenuEntry(doc, title, pageSlug);
        setPageDraft(doc, pageSlug, true);
      },
      (meta) =>
        withPageDraft(input.addToNavigation ? { ...meta, navigation: [...meta.navigation, { title, page: pageSlug }] } : meta, pageSlug, true)
    );
    return {
      ok: true,
      changes: [
        { path: `pages/${pageSlug}.mdx`, before: null, after: buildStarterSitePageMdx(title) },
        { path: "site.yaml", before: site.text, after: nextYaml },
      ],
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * An existing page of the site: its site.yaml and its own file's text, or why there is none. Every
 * plan for it lists both files, also one that stays the same (`before` equal to `after`): both must
 * still be what this server has. Otherwise hiding a page and deleting it, before a deploy shows the
 * first of the two here, could each succeed and leave a site.yaml that names a missing file.
 * One exception, for hiding alone: the page's file must still be there, but its text may be newer.
 */
function existingPage(projectRoot: string, siteSlug: string, pageSlug: string) {
  if (!isSafeSlug(siteSlug)) return { error: "Invalid site slug." };
  if (pageSlug !== "index" && !isSafeSlug(pageSlug)) return { error: "Invalid page slug." };
  const siteRootResolved = path.resolve(path.join(projectSitesRoot(projectRoot), siteSlug));
  const pagePath = resolveSitePageFilePath(projectRoot, siteSlug, pageSlug);
  assertPathUnderSitesRoot(siteRootResolved, pagePath);
  const site = readSiteYaml(projectRoot, siteSlug);
  if (!site) return { error: "Site not found." };
  if (!fs.existsSync(pagePath)) return { error: "Page not found." };
  return { site, page: { path: `pages/${pageSlug}.mdx`, before: fs.readFileSync(/*turbopackIgnore: true*/ pagePath, "utf8") } };
}

/** The page's file and everything in site.yaml that names it go together. */
export function planDeleteSitePage(projectRoot: string, siteSlug: string, pageSlug: string): ContentPlan {
  if (pageSlug === "index") return { ok: false, error: "The home page (index) cannot be deleted." };
  try {
    const found = existingPage(projectRoot, siteSlug, pageSlug);
    if (found.error !== undefined) return { ok: false, error: found.error };
    const { site, page } = found;
    const blocked = siteDeletePageBlocker(siteSlug, site.meta, pageSlug);
    if (blocked) return { ok: false, error: blocked };
    const named = !isDeepStrictEqual(withoutPage(site.meta, pageSlug), site.meta);
    const nextYaml = named ? editedSiteYaml(site.text, (doc) => removePageFromYaml(doc, pageSlug), (meta) => withoutPage(meta, pageSlug)) : site.text;
    return {
      ok: true,
      changes: [
        { ...page, after: null },
        { path: "site.yaml", before: site.text, after: nextYaml },
      ],
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Hides a page from everyone but the site's team, or opens it. A page that a redirect, a mount or a
 * course needs can't be hidden, for the same reasons it can't be deleted.
 *
 * A page can be hidden minutes after its text was published, before a deploy brings that text here:
 * hiding doesn't depend on the text and never writes it. Opening one does: it was this server's text
 * that was checked for mistakes (lib/admin-site-page-actions.ts).
 */
export function planHideSitePage(projectRoot: string, siteSlug: string, pageSlug: string, hidden: boolean): ContentPlan {
  try {
    const found = existingPage(projectRoot, siteSlug, pageSlug);
    if (found.error !== undefined) return { ok: false, error: found.error };
    const { site, page } = found;
    if (Boolean(site.meta.pages?.[pageSlug]?.draft) === hidden) {
      return { ok: false, error: hidden ? "This page is already hidden." : "This page is not hidden." };
    }
    if (hidden) {
      if (pageSlug === siteHomePage(site.meta) || pageSlug === "index") return { ok: false, error: "The home page can't be hidden." };
      const blocked = siteDeletePageBlocker(siteSlug, site.meta, pageSlug, "hidden");
      if (blocked) return { ok: false, error: blocked };
    }
    const nextYaml = editedSiteYaml(site.text, (doc) => setPageDraft(doc, pageSlug, hidden), (meta) => withPageDraft(meta, pageSlug, hidden));
    return {
      ok: true,
      changes: [
        { ...page, after: page.before, ...(hidden ? { anyText: true as const } : {}) },
        { path: "site.yaml", before: site.text, after: nextYaml },
      ],
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
