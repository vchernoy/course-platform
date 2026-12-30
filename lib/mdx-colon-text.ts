import type { Image, ImageReference, Root } from "mdast";
import type { Processor } from "unified";
import type { VFile } from "vfile";
import { visit, SKIP } from "unist-util-visit";
import { CALLOUT_TYPES } from "@/lib/mdx-callouts";

type Positioned = { type: string; position?: { start: { offset?: number }; end: { offset?: number } } };
type DirectiveLike = Positioned & { name?: string; attributes?: Record<string, string | null | undefined> | null; children?: Positioned[] };

/** Text directives that pages render (lib/mdx-ru-notes.ts). */
const TEXT_DIRECTIVES = new Set(["ru", "en"]);
/** Block directives that pages render (lib/mdx-ru-notes.ts, lib/mdx-callouts.ts), by node type. */
const BLOCK_DIRECTIVES: Record<string, ReadonlySet<string>> = {
  leafDirective: TEXT_DIRECTIVES,
  containerDirective: new Set<string>([...TEXT_DIRECTIVES, "details", ...CALLOUT_TYPES]),
};

/** `:ru` with no `[text]`, as in "from:ru", has nothing to show, so it is text too. */
const rendersAsText = (d: DirectiveLike) => !TEXT_DIRECTIVES.has(d.name ?? "") || !d.children?.length;

/** The directive's own characters around its children, for a file whose text is at hand; otherwise written anew. */
function literalParts(d: DirectiveLike, source: string): { before: string; after: string } {
  const start = d.position?.start.offset;
  const end = d.position?.end.offset;
  const first = d.children?.[0]?.position?.start.offset;
  const last = d.children?.at(-1)?.position?.end.offset;
  if (start !== undefined && end !== undefined && source.startsWith(`:${d.name}`, start)) {
    if (!d.children?.length) return { before: source.slice(start, end), after: "" };
    if (first !== undefined && last !== undefined) return { before: source.slice(start, first), after: source.slice(last, end) };
  }
  const attrs = Object.entries(d.attributes ?? {}).map(([k, v]) => (v ? `${k}="${v}"` : k)).join(" ");
  const tail = attrs ? `{${attrs}}` : "";
  return d.children?.length ? { before: `:${d.name}[`, after: `]${tail}` } : { before: `:${d.name}${tail}`, after: "" };
}

/** Puts every text directive the platform doesn't render back as it was written in `source`. */
function restoreText(tree: Root, source: string): void {
  visit(tree, "textDirective", (node, index, parent) => {
    const d = node as unknown as DirectiveLike;
    if (!parent || index === undefined || !rendersAsText(d)) return;
    const { before, after } = literalParts(d, source);
    const text = (value: string) => (value ? [{ type: "text", value }] : []);
    (parent.children as unknown[]).splice(index, 1, ...text(before), ...(d.children ?? []), ...text(after));
    // A label can hold more of them: go on with the first node after `before`.
    return [SKIP, index + 1];
  });
}

/** A node's text as the parser makes an image's alt text from its label. */
function plainText(node: unknown): string {
  const { value, alt, children } = node as { value?: string; alt?: string | null; children?: unknown[] };
  return value ?? (alt || (children ?? []).map(plainText).join(""));
}

/**
 * The parser has already made alt text a plain string, without the part after such a colon (#451). The
 * same characters without the "!" are a link, whose label is still a tree: its text is restored there.
 * Null when that doesn't read exactly like the image (for example a label with a link in it).
 */
function restoredAlt(image: Image | ImageReference, source: string, parse: (text: string) => Root): string | null {
  const start = image.position?.start.offset;
  const end = image.position?.end.offset;
  if (start === undefined || end === undefined) return null;
  // Without the indent and quote marks of the block it stands in.
  const written = source.slice(start, end).replace(/\n[ \t>]+/g, "\n");
  if (!/^!\[[^]*:[\p{L}\p{N}]/u.test(written)) return null;
  const link = written.slice(1) + (image.type === "imageReference" ? `\n\n[${image.label ?? image.identifier}]: #` : "");
  const tree = parse(link);
  if (!tree.children.length || plainText(tree.children[0]) !== image.alt) return null;
  restoreText(tree, link);
  return plainText(tree.children[0]);
}

/**
 * remark-directive reads a colon followed by a letter or digit as a text directive: "60:40", "9:00",
 * "words[beg:end:step]", "key:value". A directive nobody renders becomes an empty element, so the text
 * after the colon disappears. Every text directive the platform doesn't render is put back as it was
 * written, also in an image's alt text; a label's own Markdown stays. Run right after remark-directive.
 */
export function remarkColonText(this: Processor) {
  const parse = (text: string) => this.parse(text) as Root;
  return (tree: Root, file?: VFile) => {
    const source = String(file?.value ?? "");
    restoreText(tree, source);
    visit(tree, ["image", "imageReference"], (node) => {
      const image = node as Image | ImageReference;
      image.alt = restoredAlt(image, source, parse) ?? image.alt;
    });
  };
}

/**
 * Directives that are probably mistyped, for the content check: an unknown `:::name` or `::name` block,
 * and an unknown `:name` with a label or attributes at the start of a word. Plain "key:value" and
 * code-like text such as "x[a:b[0]]" or "x[:n[0]]" are not directives.
 */
export function unknownDirectives(tree: Root, source: string): { name: string; line?: number }[] {
  const found: { name: string; line?: number }[] = [];
  visit(tree, (node) => {
    const d = node as unknown as DirectiveLike;
    const line = node.position?.start.line;
    const known = BLOCK_DIRECTIVES[node.type];
    if (known) {
      if (!known.has(d.name ?? "")) found.push({ name: `${node.type === "leafDirective" ? "::" : ":::"}${d.name}`, line });
    } else if (d.type === "textDirective" && !TEXT_DIRECTIVES.has(d.name ?? "") && !/^\d/.test(d.name ?? "")) {
      const before = source[(node.position?.start.offset ?? 0) - 1] ?? "";
      if ((d.children?.length || Object.keys(d.attributes ?? {}).length) && /^[\s(«“„—–]?$/u.test(before)) found.push({ name: `:${d.name}`, line });
    }
  });
  return found;
}
