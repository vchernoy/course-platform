/**
 * HTML written directly in lesson and site MDX (#88). MDX turns `<script>`, `<iframe srcDoc>` or
 * `<form action>` in a source file into real elements of the server-rendered page, and
 * next-mdx-remote only removes `{…}` expressions, not elements. Every customer's content shares
 * this origin and its Clerk session, so content must not be able to run script or fake the page.
 *
 * Only lowercase JSX elements (HTML tags typed into MDX) are checked here. MDX components
 * (`<Quiz>`, `<VideoPlayer>`…) are limited by the component map instead, and elements made by our
 * own remark/rehype plugins (KaTeX, permalinks, tables, callouts) are plain hast elements, so they
 * pass unchanged. A tag outside the allowlist is removed with everything inside it; an allowed tag
 * keeps only plain string attributes from the allowlist, with links and images limited to
 * http(s), mailto (links only) and same-site URLs.
 */
type JsxAttribute = { type: string; name?: string; value?: unknown };
type MdxNode = { type: string; name?: string | null; attributes?: JsxAttribute[]; children?: MdxNode[] };

const JSX_ELEMENT = new Set(["mdxJsxFlowElement", "mdxJsxTextElement"]);

export const ALLOWED_HTML_TAGS = new Set([
  "a", "abbr", "b", "bdi", "bdo", "blockquote", "br", "caption", "cite", "code", "col", "colgroup",
  "dd", "del", "details", "dfn", "div", "dl", "dt", "em", "figcaption", "figure",
  "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "ins", "kbd", "li", "mark", "ol", "p", "pre",
  "q", "rp", "rt", "ruby", "s", "samp", "small", "span", "strong", "sub", "summary", "sup",
  "table", "tbody", "td", "tfoot", "th", "thead", "time", "tr", "u", "ul", "var", "wbr",
]);

/** Attributes kept on any allowed tag, plus the per-tag ones below. No ids, classes or styles. */
const GLOBAL_ATTRIBUTES = new Set(["title", "lang", "dir"]);
const TAG_ATTRIBUTES: Record<string, ReadonlySet<string>> = {
  a: new Set(["href"]),
  img: new Set(["src", "alt", "width", "height"]),
  ol: new Set(["start", "reversed"]),
  td: new Set(["colSpan", "rowSpan", "align"]),
  th: new Set(["colSpan", "rowSpan", "align", "scope"]),
  col: new Set(["span"]),
  colgroup: new Set(["span"]),
  details: new Set(["open"]),
  time: new Set(["dateTime"]),
  q: new Set(["cite"]),
  blockquote: new Set(["cite"]),
  del: new Set(["cite", "dateTime"]),
  ins: new Set(["cite", "dateTime"]),
};
const URL_ATTRIBUTES = new Set(["href", "src", "cite"]);

/**
 * A URL safe to put in content: same-site (`/…`, `#…`, `?…`, relative), http(s), or mailto for
 * links. Browsers ignore tabs, newlines and leading spaces in a scheme, so they are removed first.
 */
export function isSafeContentUrl(raw: string, allowMailto: boolean): boolean {
  const value = raw.replace(/[\u0000- \u007f]/g, "");
  if (value.startsWith("//") || value.startsWith("\\")) return false;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value);
  if (!scheme) return true;
  const name = scheme[1]!.toLowerCase();
  return name === "http" || name === "https" || (allowMailto && name === "mailto");
}

function keepAttribute(tag: string, attribute: JsxAttribute): boolean {
  // `{…}` attribute values and `{...spread}` are expressions; only plain strings (or bare flags) stay.
  if (attribute.type !== "mdxJsxAttribute" || !attribute.name) return false;
  if (attribute.value !== null && attribute.value !== undefined && typeof attribute.value !== "string") return false;
  const name = attribute.name;
  if (!GLOBAL_ATTRIBUTES.has(name) && !TAG_ATTRIBUTES[tag]?.has(name)) return false;
  if (URL_ATTRIBUTES.has(name)) return typeof attribute.value === "string" && isSafeContentUrl(attribute.value, tag === "a");
  return true;
}

function clean(node: MdxNode): void {
  const children = node.children;
  if (!children) return;
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i]!;
    if (JSX_ELEMENT.has(child.type) && typeof child.name === "string" && /^[a-z]/.test(child.name)) {
      const tag = child.name;
      if (!ALLOWED_HTML_TAGS.has(tag)) {
        children.splice(i, 1);
        continue;
      }
      child.attributes = (child.attributes ?? []).filter((a) => keepAttribute(tag, a));
    } else if (JSX_ELEMENT.has(child.type) && typeof child.name === "string" && child.name.includes(".")) {
      // `<motion.div>`-style member names are neither our components nor HTML.
      children.splice(i, 1);
      continue;
    }
    clean(child);
  }
}

/** Rehype plugin; runs first, so elements made by later plugins are never touched. */
export function rehypeMdxHtmlAllowlist() {
  return (tree: MdxNode) => clean(tree);
}
