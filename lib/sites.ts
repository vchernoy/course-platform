/**
 * Sites on disk: loads site.yaml and the page files, checks that the two agree, and lists the sites
 * and their pages. What site.yaml may say is in lib/site-yaml.ts; its names are also exported from
 * here.
 */
import fs from "fs";
import path from "path";
import yaml from "yaml";
import { listCollectionSlugs, readContentFile, siteDir } from "@/lib/content-roots";
import { parseYaml } from "@/lib/parse-yaml";
import type { SiteVisibility } from "@/lib/site-audience";
import { validateSiteContent, type SiteMeta } from "@/lib/site-yaml";
import { assertSafeSlug, isSafeSlug } from "@/lib/slug";

export { parseSiteAccess, VISIBILITY_RANK, type SiteAccess, type SiteVisibility } from "@/lib/site-audience";
export { PAGE_IMAGE_EXTENSIONS, type SitePageSettings } from "@/lib/site-page-settings";
export { validateSiteContent, type SiteMeta, type SiteNavItem } from "@/lib/site-yaml";

function prefix(msg: string) {
  return `site.yaml: ${msg}`;
}

/** Folder of a configured site; throws "Site not found" when no source has it. */
function requireSiteDir(siteSlug: string): string {
  const dir = siteDir(siteSlug);
  if (!dir) throw new Error(`Site not found: ${siteSlug} (no configured source has it)`);
  return dir;
}

export function siteYamlPath(siteSlug: string): string {
  return path.join(/*turbopackIgnore: true*/ requireSiteDir(siteSlug), "site.yaml");
}

export function sitePagesDir(siteSlug: string): string {
  return path.join(/*turbopackIgnore: true*/ requireSiteDir(siteSlug), "pages");
}

/** Path to the MDX file for a logical page slug (`index` → `index.mdx`). */
export function sitePageFilePath(siteSlug: string, pageSlug: string): string {
  assertSafeSlug("siteSlug", siteSlug);
  if (pageSlug === "index") {
    return path.join(/*turbopackIgnore: true*/ sitePagesDir(siteSlug), "index.mdx");
  }
  assertSafeSlug("pageSlug", pageSlug);
  return path.join(/*turbopackIgnore: true*/ sitePagesDir(siteSlug), `${pageSlug}.mdx`);
}

function verifySiteOnDisk(siteSlug: string, meta: SiteMeta): void {
  const indexPath = sitePageFilePath(siteSlug, "index");
  if (!fs.existsSync(indexPath)) {
    throw new Error(`Site "${siteSlug}" is missing required ${path.relative(process.cwd(), indexPath)}`);
  }

  for (const page of new Set([...Object.keys(meta.pages ?? {}), ...(meta.articleNavigation?.pages ?? [])])) {
    if (!fs.existsSync(sitePageFilePath(siteSlug, page))) {
      throw new Error(prefix(`pages.${page} has no page file (pages/${page}.mdx)`));
    }
    const image = meta.pages?.[page]?.image;
    if (image && !fs.existsSync(path.join(/*turbopackIgnore: true*/ requireSiteDir(siteSlug), "assets", image))) {
      throw new Error(prefix(`pages.${page}.image: assets/${image} does not exist`));
    }
  }

  for (let i = 0; i < meta.navigation.length; i++) {
    const { page } = meta.navigation[i]!;
    const p = sitePageFilePath(siteSlug, page);
    if (!fs.existsSync(p)) {
      throw new Error(
        prefix(
          `navigation[${i}] points to missing page file for "${page}" (${path.relative(process.cwd(), p)})`
        )
      );
    }
  }
}

export function loadSite(siteSlug: string): SiteMeta {
  assertSafeSlug("siteSlug", siteSlug);
  const yamlPath = siteYamlPath(siteSlug);
  if (!fs.existsSync(yamlPath)) {
    throw new Error(`Site not found: ${siteSlug} (missing ${yamlPath})`);
  }
  const raw = parseYaml(readContentFile(yamlPath));
  const meta = validateSiteContent(raw);
  verifySiteOnDisk(siteSlug, meta);
  return meta;
}

/**
 * Site folders (public and private content roots) that have `site.yaml` and `pages/index.mdx`.
 * Invalid YAML is skipped (same spirit as listing offerings with broken yaml still appearing — callers use {@link loadSite} which throws).
 */
export function listSiteSlugs(): string[] {
  const slugs: string[] = [];
  for (const slug of listCollectionSlugs("sites")) {
    if (!fs.existsSync(siteYamlPath(slug))) continue;
    if (!fs.existsSync(sitePageFilePath(slug, "index"))) continue;
    try {
      const raw = parseYaml(readContentFile(siteYamlPath(slug)));
      const meta = validateSiteContent(raw);
      verifySiteOnDisk(slug, meta);
      slugs.push(slug);
    } catch {
      /* skip invalid sites */
    }
  }
  slugs.sort();
  return slugs;
}

/** Basenames under `pages/` as logical slugs (`index.mdx` → `index`). */
export function listSitePageSlugs(siteSlug: string): string[] {
  assertSafeSlug("siteSlug", siteSlug);
  const dir = sitePagesDir(siteSlug);
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!name.isFile() || !name.name.endsWith(".mdx")) continue;
    const base = name.name.slice(0, -".mdx".length);
    if (base === "index") {
      out.push("index");
      continue;
    }
    if (isSafeSlug(base)) out.push(base);
  }
  out.sort((a, b) => {
    if (a === "index") return -1;
    if (b === "index") return 1;
    return a.localeCompare(b);
  });
  return out;
}

/**
 * Every page slug the site routes can render: each `pages/<slug>.mdx` entry whatever its type
 * (a symlink too, as loadSitePageSource follows it), with `index` or a safe slug. The asset index
 * (lib/asset-index.ts) uses it so it covers exactly the pages people can open.
 */
export function sitePageSlugsOnDisk(siteSlug: string): string[] {
  assertSafeSlug("siteSlug", siteSlug);
  const dir = sitePagesDir(siteSlug);
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith(".mdx")) continue;
    const base = name.slice(0, -".mdx".length);
    if (base === "index" || isSafeSlug(base)) out.push(base);
  }
  return out.sort();
}

export function loadSitePageSource(siteSlug: string, pageSlug: string): string {
  assertSafeSlug("siteSlug", siteSlug);
  if (pageSlug !== "index") {
    assertSafeSlug("pageSlug", pageSlug);
  }
  const filePath = sitePageFilePath(siteSlug, pageSlug);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Site page missing: ${filePath}`);
  }
  return readContentFile(filePath);
}

/** Treat missing visibility as private (safest default). */
export function effectiveSiteVisibility(meta: SiteMeta): SiteVisibility {
  return meta.visibility ?? "private";
}

/** Whether the site's visibility lets visitors in (public or unlisted). Drafts and per-page settings: lib/site-access.ts. */
export function isPublicSite(meta: SiteMeta): boolean {
  const v = effectiveSiteVisibility(meta);
  return v === "public" || v === "unlisted";
}

/** The language of a site page's text: the page's own setting, else the site's, else English. */
export function sitePageLanguage(meta: SiteMeta, pageSlug: string): "en" | "ru" {
  return meta.pages?.[pageSlug]?.language ?? meta.language ?? "en";
}
