import type { Root } from "mdast";
import { visit } from "unist-util-visit";

/**
 * `:ru[термин]` → <span class="ru-term" lang="ru">, `:::ru` → <div class="ru-note" lang="ru">.
 * Hidden unless the reader turned Russian notes on (see lib/ru-notes.ts and app/globals.css).
 * Run after remark-directive.
 */
export function remarkRuNotes() {
  return (tree: Root) => {
    visit(tree, (node) => {
      if (
        (node.type !== "textDirective" && node.type !== "containerDirective" && node.type !== "leafDirective") ||
        (node as { name?: string }).name !== "ru"
      ) {
        return;
      }
      const block = node.type !== "textDirective";
      const data = (node.data ??= {}) as { hName?: string; hProperties?: Record<string, unknown> };
      data.hName = block ? "div" : "span";
      data.hProperties = { className: [block ? "ru-note" : "ru-term"], lang: "ru" };
    });
  };
}
