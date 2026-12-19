import { siteHomePage } from "@/lib/site-mount";
import type { SiteMeta } from "@/lib/sites";

/** Plain text of a Markdown line: links, emphasis, code and directive braces removed. */
function plain(line: string): string {
  return line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/:[a-z]+\[([^\]]*)\]\{[^}]*\}/gi, "$1")
    .replace(/\{[^}]*\}/g, "")
    // Escaped characters (\$, \*) stay as text; emphasis markers go (`_` only at word edges, so
    // snake_case stays).
    .replace(/\\([\\`*_{}[\]()#+\-.!$~|<>])/g, (_m, c: string) => `\u0000${c.charCodeAt(0)}\u0000`)
    .replace(/\*+|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])|[`~]/gu, "")
    .replace(/\u0000(\d+)\u0000/g, (_m, n: string) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A site page's title for metadata and link previews: the site title for the home page; otherwise
 * its menu title, else the page's first `#` heading, else the slug.
 */
export function sitePageTitle(site: SiteMeta, pageSlug: string, source?: string | null): string {
  if (pageSlug === siteHomePage(site)) return site.title;
  const nav = site.navigation.find((n) => n.page === pageSlug)?.title?.trim();
  return nav || (source ? firstHeading(source) : null) || pageSlug;
}

function firstHeading(source: string): string | null {
  const m = /^#\s+(.+)$/m.exec(source);
  return m ? plain(m[1]!) || null : null;
}

/** An opening or closing code fence: its marker (``` or ~~~, 3+ long) and info string. */
function fence(line: string): { marker: string; info: string } | null {
  const m = /^(`{3,}|~{3,})\s*(.*)$/.exec(line);
  return m ? { marker: m[1]!, info: m[2]!.trim() } : null;
}

/**
 * A short description for link previews: the first prose paragraph (no headings, images, lists,
 * code or calc fences, or directive blocks), cut at a word near 160 characters. A fenced
 * ```active-md block holds Markdown, so its text counts as prose; the code fences inside it (a calc
 * program, for example) are skipped. A fence closes only on the same marker character, at least as
 * long and with no info string, as in CommonMark, so a ```calc inside a ````active-md wrapper can't
 * end the wrapper.
 */
export function sitePageDescription(source: string | null | undefined): string | undefined {
  if (!source) return undefined;
  const wrappers: string[] = [];
  let code: string | null = null;
  let depth = 0;
  const para: string[] = [];
  const closes = (marker: string, f: { marker: string; info: string }) => !f.info && f.marker[0] === marker[0] && f.marker.length >= marker.length;
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    const f = fence(line);
    if (code !== null) {
      if (f && closes(code, f)) code = null;
      continue;
    }
    if (f) {
      if (para.length) break;
      const top = wrappers[wrappers.length - 1];
      if (top && closes(top, f)) wrappers.pop();
      else if (/^active-?md\b/i.test(f.info)) wrappers.push(f.marker);
      else code = f.marker;
      continue;
    }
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
