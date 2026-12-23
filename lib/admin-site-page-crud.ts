import fs from "fs";
import path from "path";
import { isDeepStrictEqual } from "node:util";
import yaml, { isMap, isScalar, isSeq, type Document, type YAMLSeq } from "yaml";
import { assertNoCrossSourceLink } from "@/lib/content-roots";
import { validateSiteContent, type SiteMeta } from "@/lib/sites";
import { siteCreatePageBlocker, siteDeletePageBlocker } from "@/lib/site-page-references";
import { assertSafeSlug, isSafeSlug, SLUG_MAX_LENGTH } from "@/lib/slug";

const PAGE_TITLE_MAX = 240;

export type SiteCrudResult = { ok: true } | { ok: false; error: string };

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
 * The new text of a site.yaml after `edit` changes its nodes in place, so comments, line endings, the
 * order of fields and every field this code doesn't know stay as they are (#330). `change` is the same
 * change on the parsed file, whose result the new text must mean, unknown fields included: anything
 * else (an unusual file, say one where a list is shared through a YAML alias) throws and nothing is
 * written, so a setting can never be lost silently.
 */
function editedSiteYaml(text: string, edit: (doc: Document.Parsed) => void, change: (meta: SiteMeta) => SiteMeta): string {
  const crlf = text.includes("\r\n");
  const source = crlf ? text.replace(/\r\n/g, "\n") : text;
  const doc = yaml.parseDocument(source);
  if (doc.errors.length) throw doc.errors[0]!;
  edit(doc);
  const next = doc.toString({
    lineWidth: 0, // never re-wrap long lines
    indentSeq: !/^[\w-]+:[ \t]*(#.*)?\n-[ \t]/m.test(source), // `- item` under its key, as the file has it
  });
  const [before, after] = [yaml.parse(source), yaml.parse(next)];
  if (!isDeepStrictEqual(after, change(before)) || !isDeepStrictEqual(validateSiteContent(after), change(validateSiteContent(before)))) {
    throw new Error("site.yaml can't be changed safely from here. Edit it by hand.");
  }
  return crlf ? next.replace(/\n/g, "\r\n") : next;
}

/** A list in site.yaml, such as `navigation`; null when the file doesn't have it as a plain list. */
function yamlList(doc: Document.Parsed, keys: string[]): YAMLSeq | null {
  const node = doc.getIn(keys);
  return isSeq(node) ? node : null;
}

function addMenuEntry(doc: Document.Parsed, title: string, page: string): void {
  const list = yamlList(doc, ["navigation"]);
  if (!list) return; // editedSiteYaml refuses the unchanged file
  const entry = doc.createNode({ title, page });
  // One line, `{ title: …, page: … }`, where the entry above is written so.
  const last = list.items.at(-1);
  if (isMap(last) && last.flow) entry.flow = true;
  list.items.push(entry);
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
    return { file, text, meta: validateSiteContent(yaml.parse(text)) };
  } catch {
    return null;
  }
}

export function validateNewSitePageSlug(slug: string): string | null {
  const t = slug.trim();
  if (!t) return "Page slug is required.";
  if (t === "index") return 'The "index" page cannot be created here.';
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

export function buildStarterSitePageMdx(title: string): string {
  return `# ${title.trim()}\n\n`;
}

export function createSitePageOnDisk(
  projectRoot: string,
  siteSlug: string,
  input: CreateSitePageInput
): SiteCrudResult {
  const titleErr = validatePageTitle(input.title);
  if (titleErr) return { ok: false, error: titleErr };
  const slugErr = validateNewSitePageSlug(input.slug);
  if (slugErr) return { ok: false, error: slugErr };

  const pageSlug = input.slug.trim();

  const siteRootResolved = path.resolve(path.join(projectSitesRoot(projectRoot), siteSlug));
  const pagePath = resolveSitePageFilePath(projectRoot, siteSlug, pageSlug);
  assertPathUnderSitesRoot(siteRootResolved, pagePath);
  const site = readSiteYaml(projectRoot, siteSlug);
  if (!site) return { ok: false, error: "Site not found." };

  if (fs.existsSync(pagePath)) {
    return { ok: false, error: `A page with slug "${pageSlug}" already exists.` };
  }

  const title = input.title.trim();
  try {
    const blocked = siteCreatePageBlocker(siteSlug, site.meta, pageSlug);
    if (blocked) return { ok: false, error: blocked };
    // The new site.yaml is ready and checked before anything is written.
    let nextYaml: string | null = null;
    if (input.addToNavigation) {
      if (site.meta.navigation.some((n) => n.page === pageSlug)) {
        return { ok: false, error: `Navigation already includes page "${pageSlug}".` };
      }
      nextYaml = editedSiteYaml(
        site.text,
        (doc) => addMenuEntry(doc, title, pageSlug),
        (meta) => ({ ...meta, navigation: [...meta.navigation, { title, page: pageSlug }] })
      );
    }
    fs.mkdirSync(path.dirname(pagePath), { recursive: true });
    fs.writeFileSync(pagePath, buildStarterSitePageMdx(title), "utf8");
    if (nextYaml !== null) {
      try {
        fs.writeFileSync(site.file, nextYaml, "utf8");
      } catch (e) {
        restore(() => fs.unlinkSync(pagePath));
        restore(() => fs.writeFileSync(site.file, site.text, "utf8"));
        throw e;
      }
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }

  return { ok: true };
}

/** Undo one step after a failed write; the write's own error is the one to report. */
function restore(undo: () => void): void {
  try {
    undo();
  } catch {
    /* best effort */
  }
}

export function deleteSitePageOnDisk(
  projectRoot: string,
  siteSlug: string,
  pageSlug: string
): SiteCrudResult {
  if (!isSafeSlug(siteSlug)) return { ok: false, error: "Invalid site slug." };
  if (pageSlug === "index") return { ok: false, error: "The home page (index) cannot be deleted." };
  if (!isSafeSlug(pageSlug)) return { ok: false, error: "Invalid page slug." };

  const siteRootResolved = path.resolve(path.join(projectSitesRoot(projectRoot), siteSlug));
  const pagePath = resolveSitePageFilePath(projectRoot, siteSlug, pageSlug);
  assertPathUnderSitesRoot(siteRootResolved, pagePath);

  const site = readSiteYaml(projectRoot, siteSlug);
  if (!site) return { ok: false, error: "Site not found." };

  try {
    const blocked = siteDeletePageBlocker(siteSlug, site.meta, pageSlug);
    if (blocked) return { ok: false, error: blocked };
    const nextYaml = isDeepStrictEqual(withoutPage(site.meta, pageSlug), site.meta)
      ? null
      : editedSiteYaml(site.text, (doc) => removePageFromYaml(doc, pageSlug), (meta) => withoutPage(meta, pageSlug));
    try {
      if (nextYaml !== null) fs.writeFileSync(site.file, nextYaml, "utf8");
      if (fs.existsSync(pagePath)) fs.unlinkSync(pagePath);
    } catch (e) {
      // The page is still there: give it back its settings, or a draft or private page would open.
      if (nextYaml !== null) restore(() => fs.writeFileSync(site.file, site.text, "utf8"));
      throw e;
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }

  return { ok: true };
}
