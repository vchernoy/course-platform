import { createProcessor } from "@mdx-js/mdx";
import type { Root } from "mdast";
import type { Extension } from "mdast-util-from-markdown";
import type {} from "remark-parse"; // registers unified parser-extension data types
import type { Plugin, PluggableList } from "unified";
import remarkGfm from "remark-gfm";
import remarkDirective from "remark-directive";
import remarkMath from "remark-math";
import { visit } from "unist-util-visit";
import { isSafeSlug } from "@/lib/slug";

const relativePrefix = "../assets/";
const marker = "](" + relativePrefix;
type Format = "mdx" | "announcement" | "active-md";

/** Record finalized raw link/image destination tokens, without changing the Markdown parser. */
function destinations(source: string, format: Format): number[] {
  const offsets: number[] = [];
  // micromark strips an initial BOM before computing UTF-16 source offsets.
  const bom = source.startsWith("\uFEFF") ? 1 : 0;
  const collect: Plugin = function () {
    const extension: Extension = {
      enter: {
        resourceDestinationRaw(token) {
          const offset = token.start.offset + bom;
          // Exactly the old inline-link spelling, no whitespace, angle brackets or definitions.
          if (source.slice(offset - 2, offset + relativePrefix.length) === marker) offsets.push(offset);
        },
      },
    };
    const extensions = this.data("fromMarkdownExtensions") ?? [];
    this.data("fromMarkdownExtensions", [...extensions, extension]);
  };
  const plugins: PluggableList = [
    // ActiveMD uses standard GFM; site/lesson/announcement renderers disable single tilde.
    format === "active-md" ? remarkGfm : [remarkGfm, { singleTilde: false }],
    remarkDirective,
  ];
  if (format !== "announcement") plugins.push(remarkMath);
  plugins.push(collect);
  const tree = createProcessor({
    format: format === "mdx" ? "mdx" : "md",
    remarkPlugins: plugins,
  }).parse(source) as Root;

  if (format === "mdx") {
    // An active-md fence is not a displayed code sample: its nested Markdown is rendered.
    // Map its own parsed destination offsets to the original (possibly quoted/indented) lines,
    // without reserializing the fence or touching nested literal code.
    const outer = sourceLines(source);
    visit(tree, "code", node => {
      if (node.lang !== "active-md" || !node.position || !node.value.includes(marker)) return;
      const inner = sourceLines(node.value);
      let line = 0;
      for (const offset of destinations(node.value, "active-md").sort((a, b) => a - b)) {
        while (line + 1 < inner.length && inner[line + 1]!.start <= offset) line++;
        const row = inner[line]!;
        const original = outer[node.position.start.line + line];
        const suffix = row.text.slice(offset - row.start);
        // CommonMark removes container prefixes/indentation, never the line suffix after a URL.
        // Check this before offset mapping, so we never edit uncertain source bytes.
        if (!original?.text.endsWith(suffix)) continue;
        const start = original.start + original.text.length - suffix.length;
        if (source.slice(start - 2, start + relativePrefix.length) === marker) offsets.push(start);
      }
    });
  }
  return offsets;
}

function sourceLines(source: string): { text: string; start: number }[] {
  const lines: { text: string; start: number }[] = [];
  let start = 0;
  for (const line of source.split(/\r\n|\r|\n/)) {
    lines.push({ text: line, start });
    start += line.length + (source.startsWith("\r\n", start + line.length) ? 2 : 1);
  }
  return lines;
}

/** Replace only the URL prefix of actual inline Markdown links/images, byte-for-byte otherwise. */
function rewriteMarkdownAssetUrls(source: string, base: string, format: "mdx" | "announcement" = "mdx"): string {
  if (!source.includes(marker)) return source;
  let offsets: number[];
  try {
    offsets = destinations(source, format);
  } catch {
    // Invalid MDX is reported by the real compiler; do not try to repair it with text substitution.
    return source;
  }
  let after = 0;
  const chunks: string[] = [];
  for (const offset of [...new Set(offsets)].sort((a, b) => a - b)) {
    chunks.push(source.slice(after, offset), base);
    after = offset + relativePrefix.length;
  }
  chunks.push(source.slice(after));
  return chunks.join("");
}

/** Site MDX: resolve inline ../assets/ URLs to this site's asset API. */
export function rewriteSiteAssetUrls(source: string, siteSlug: string): string {
  return isSafeSlug(siteSlug) ? rewriteMarkdownAssetUrls(source, "/api/site-assets/" + siteSlug + "/") : source;
}

/** Lesson MDX or announcement Markdown: use this offering's asset API. */
export function rewriteLessonAssetUrls(source: string, offeringSlug: string, format: "mdx" | "announcement" = "mdx"): string {
  return isSafeSlug(offeringSlug) ? rewriteMarkdownAssetUrls(source, "/api/offering-assets/" + offeringSlug + "/", format) : source;
}
