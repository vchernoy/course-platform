import type { SiteMeta } from "@/lib/sites";

/** Plain text of a Markdown line: links, emphasis, code and directive braces removed. */
function plain(line: string): string {
  return line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/:[a-z]+\[([^\]]*)\]\{[^}]*\}/gi, "$1")
    .replace(/\{[^}]*\}/g, "")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A site page's title for metadata and link previews: the site title for the home page; otherwise
 * its menu title, else the page's first `#` heading, else the slug.
 */
export function sitePageTitle(site: SiteMeta, pageSlug: string, source?: string | null): string {
  if (pageSlug === "index") return site.title;
  const nav = site.navigation.find((n) => n.page === pageSlug)?.title?.trim();
  return nav || (source ? firstHeading(source) : null) || pageSlug;
}

function firstHeading(source: string): string | null {
  const m = /^#\s+(.+)$/m.exec(source);
  return m ? plain(m[1]!) || null : null;
}

/**
 * A short description for link previews: the first prose paragraph (no headings, images, lists,
 * fences or directive blocks), cut at a word near 160 characters.
 */
export function sitePageDescription(source: string | null | undefined): string | undefined {
  if (!source) return undefined;
  let inFence = false;
  let depth = 0;
  const para: string[] = [];
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    if (/^(`{3,}|~{3,})/.test(line)) { inFence = !inFence; if (para.length) break; continue; }
    if (inFence) continue;
    if (/^:::+\s*[a-z]/i.test(line)) { depth++; if (para.length) break; continue; }
    if (/^:::+\s*$/.test(line)) { depth = Math.max(0, depth - 1); continue; }
    if (depth > 0) continue;
    if (!line) { if (para.length) break; continue; }
    if (/^(#|!\[|[-*+] |\d+\. |>|\||<)/.test(line)) { if (para.length) break; continue; }
    para.push(line);
  }
  const text = plain(para.join(" "));
  if (!text) return undefined;
  if (text.length <= 160) return text;
  const cut = text.slice(0, 160);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 100 ? cut.lastIndexOf(" ") : 160)}…`;
}
