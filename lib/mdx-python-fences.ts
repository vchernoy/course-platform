import type { Root } from "mdast";
import { visit } from "unist-util-visit";
import { CODE_HIGHLIGHT_LIMITS, highlightBytes } from "@vchernoy/remark-active/highlight";

/** Used only in an approved site's rendering pass, not its general MDX parser. */
export function remarkPythonFences(onMarked?: () => void) {
  return (tree: Root) => {
    let count = 0, bytes = 0;
    visit(tree, "code", node => {
      if (count >= CODE_HIGHLIGHT_LIMITS.blocks || (node.lang !== "python" && node.lang !== "py") || node.meta) return;
      const size = highlightBytes(node.value + "\n");
      if (size === undefined || bytes + size > CODE_HIGHLIGHT_LIMITS.aggregate) return;
      const data = node.data ?? (node.data = {});
      data.hProperties = { ...data.hProperties, "data-active-highlight": "python" };
      count++; bytes += size;
      onMarked?.();
    });
  };
}
