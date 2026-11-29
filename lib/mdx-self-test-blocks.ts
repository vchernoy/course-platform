import type { Root } from "mdast";
import type { MdxJsxFlowElement } from "mdast-util-mdx-jsx";
import { visit } from "unist-util-visit";
import { parseSelfTest } from "@/lib/self-test";

/**
 * ```selftest fenced YAML → <SelfTest data="…validated JSON…" />. Parsed here, on the server, so the
 * component only receives checked data, and an authoring mistake shows as a message on the page.
 */
export function remarkSelfTestBlocks() {
  return (tree: Root) => {
    visit(tree, "code", (node, index, parent) => {
      if (node.lang !== "selftest" || index === undefined || !parent) return;
      let attribute: MdxJsxFlowElement["attributes"][number];
      try {
        attribute = { type: "mdxJsxAttribute", name: "data", value: JSON.stringify(parseSelfTest(node.value)) };
      } catch (e) {
        attribute = { type: "mdxJsxAttribute", name: "error", value: e instanceof Error ? e.message : String(e) };
      }
      const replacement: MdxJsxFlowElement = {
        type: "mdxJsxFlowElement",
        name: "SelfTest",
        attributes: [attribute],
        children: [],
        position: node.position,
      };
      parent.children[index] = replacement;
    });
  };
}
