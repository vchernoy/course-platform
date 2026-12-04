import type { Root } from "mdast";
import { visit } from "unist-util-visit";

/**
 * `:ru[термин]` → <span class="ru-term" lang="ru">, `:::ru` → <div class="ru-note" lang="ru">;
 * `:en[term]` and `:::en` the same with `en-term` / `en-note`, for Russian pages.
 * Hidden unless the reader turned those notes on (see lib/ru-notes.ts and app/globals.css).
 * Run after remark-directive.
 */
export function remarkRuNotes() {
  return (tree: Root) => {
    visit(tree, (node) => {
      if (
        (node.type !== "textDirective" && node.type !== "containerDirective" && node.type !== "leafDirective") ||
        ((node as { name?: string }).name !== "ru" && (node as { name?: string }).name !== "en")
      ) {
        return;
      }
      const lang = (node as { name: string }).name;
      const block = node.type !== "textDirective";
      const data = (node.data ??= {}) as { hName?: string; hProperties?: Record<string, unknown> };
      data.hName = block ? "div" : "span";
      data.hProperties = { className: [block ? `${lang}-note` : `${lang}-term`], lang };
    });
  };
}
