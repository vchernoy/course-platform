/** Server route adapter; separate from the engine's Node/CLI-compatible loader. */
import { createProcessor } from "@mdx-js/mdx";
import type { Root } from "mdast";
import remarkDirective from "remark-directive";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { visit } from "unist-util-visit";
import { SIGNED_OUT_SITE_VIEWER, sitePageView } from "@/lib/site-access";
import { publicSitePath } from "@/lib/site-mount";
import { ARTICLE_TAXONOMY_LIMITS, type ArticleTaxonomy } from "@/lib/article-taxonomy";
import { outsideCanonical } from "@/lib/site-canonical";
import { sitePageLanguage, type SiteMeta } from "@/lib/sites";
import { loadPublicSiteTopics } from "@/lib/site-taxonomy";

/** The public index renders only cards after its top-level <ArticleTopics /> marker and under h2s.
 * Read literal candidates from the same authored source, never from the entire metadata inventory.
 * An ambiguous layout keeps the existing text/heading search, with no semantic payload. */
function indexCardPages(source: string): string[] | null {
  if (Buffer.byteLength(source) > ARTICLE_TAXONOMY_LIMITS.sourceBytes) return null;
  const tree = createProcessor({ format: "mdx", remarkPlugins: [
    [remarkGfm, { singleTilde: false }], remarkDirective, remarkMath,
  ] }).parse(source) as Root;
  // A nested or second marker is not a supported index layout.
  let markers = 0;
  visit(tree, node => {
    if ((node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") && node.name === "ArticleTopics") markers++;
  });
  if (markers !== 1) return null;
  let active = false, grouped = false;
  const pages: string[] = [];
  for (const node of tree.children) {
    if (node.type === "mdxJsxFlowElement" && node.name === "ArticleTopics") {
      if (active) return null;
      active = true;
    } else if (active && (node.type === "mdxFlowExpression" ||
        (node.type === "mdxJsxFlowElement" && node.name === null))) {
      // React fragments have no DOM wrapper, so their children may become direct card
      // siblings (or headings). Never offer a partial projection for these layouts.
      // Ordinary wrapped notes/details are not transparent and still stay excluded.
      return null;
    } else if (active && node.type === "heading" && node.depth === 2) {
      grouped = true;
    } else if (active && grouped && node.type === "mdxJsxFlowElement" && node.name === "ArticleRow") {
      const fields = node.attributes.filter(attr => attr.type === "mdxJsxAttribute" && attr.name === "page");
      if (fields.length !== 1 || fields[0]?.type !== "mdxJsxAttribute" || typeof fields[0].value !== "string" ||
          node.attributes.some(attr => attr.type === "mdxJsxExpressionAttribute")) return null;
      pages.push(fields[0].value);
      if (pages.length > ARTICLE_TAXONOMY_LIMITS.rows) return null;
    }
  }
  return active && pages.length ? pages : null;
}

/** Explicit site-local pilot switch. Never called for the admin preview or a non-index route.
 * No new cache: the index and its authorized taxonomy share the existing route's lifetime.
 * Return only the small client view, not the full private graph, aliases or unused fields. */
export function loadArticleIndexTaxonomy(
  siteSlug: string, site: SiteMeta, pageSlug: string, source: string, nowMs: number,
): ArticleTaxonomy | undefined {
  if (site.articleNavigation?.taxonomy !== true || site.articleNavigation.index !== pageSlug ||
      !sitePageView(site, pageSlug, SIGNED_OUT_SITE_VIEWER, nowMs)?.indexable) return undefined;
  try {
    if (outsideCanonical(siteSlug, pageSlug, site)) return undefined;
    const pages = indexCardPages(source);
    if (!pages) return undefined;
    const payload = loadPublicSiteTopics(siteSlug, pages, sitePageLanguage(site, pageSlug), nowMs);
    if (!payload?.concepts.length || payload.concepts.length > ARTICLE_TAXONOMY_LIMITS.concepts) return undefined;
    const data: ArticleTaxonomy = {
      concepts: payload.concepts.map(({ id, label, parents, inclusiveCount }) => ({ id, label, parents, count: inclusiveCount })),
      rows: payload.rows.filter(row => row.topics.length).map(row => ({
        href: publicSitePath(siteSlug, row.id), topics: row.topics,
      })),
    };
    if (Buffer.byteLength(JSON.stringify(data)) > ARTICLE_TAXONOMY_LIMITS.payloadBytes) return undefined;
    return data;
  } catch { return undefined; }
}
