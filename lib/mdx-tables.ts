/**
 * Markdown tables (GFM, via remark-gfm) get a scroll container, so a wide table scrolls on its own
 * instead of widening the page on a phone. The container is a focusable, labelled region so keyboard
 * users can scroll it too.
 */
type HastNode = { type: string; tagName?: string; properties?: Record<string, unknown>; children?: HastNode[] };

export function rehypeScrollableTables() {
  return (tree: HastNode) => wrap(tree);
}

function wrap(node: HastNode): void {
  const children = node.children;
  if (!children) return;
  for (let i = 0; i < children.length; i++) {
    const child = children[i]!;
    if (child.type === "element" && child.tagName === "table") {
      children[i] = {
        type: "element",
        tagName: "div",
        properties: { className: ["table-scroll"], role: "region", ariaLabel: "Table", tabIndex: 0 },
        children: [child],
      };
    } else {
      wrap(child);
    }
  }
}
