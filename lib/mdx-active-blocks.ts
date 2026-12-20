import type { Root } from "mdast";
import type { MdxJsxFlowElement, MdxJsxTextElement } from "mdast-util-mdx-jsx";
import { visit } from "unist-util-visit";

/** Undefined means ordinary rendering. Empty marks a malformed request and must fail closed. */
export function activeDatasetName(meta: string | null | undefined): string | undefined {
  if (!meta?.trim()) return undefined;
  return /^data="([a-z][a-z0-9_]{0,63})"$/.exec(meta.trim())?.[1] ?? "";
}

export function activeJsxDatasetName(node: MdxJsxFlowElement | MdxJsxTextElement): string | undefined {
  const attrs = node.attributes.filter((a) => a.type === "mdxJsxAttribute" && a.name === "data");
  if (!attrs.length) return undefined;
  const attr = attrs[0];
  if (node.name !== "ActiveDocument" || attrs.length !== 1 || attr.type !== "mdxJsxAttribute" ||
      typeof attr.value !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(attr.value)) return "";
  return attr.value;
}

/** Explicit fenced islands avoid interpreting ActiveMD braces as MDX JavaScript. */
export function remarkActiveBlocks() {
  return (tree: Root) => {
    // Validate authored attributes before expression removal can silently drop a bad request.
    visit(tree, (node) => {
      if (node.type !== "mdxJsxFlowElement" && node.type !== "mdxJsxTextElement") return;
      if (node.name !== "ActiveDocument" && node.name !== "ActiveDocumentInline") return;
      if (activeJsxDatasetName(node) !== "") return;
      node.attributes = node.attributes.filter((a) => a.type !== "mdxJsxAttribute" || a.name !== "data");
      node.attributes.push({ type: "mdxJsxAttribute", name: "data", value: "" });
    });
    visit(tree, "code", (node, index, parent) => {
      if (node.lang !== "active-md" || index === undefined || !parent) return;
      const replacement: MdxJsxFlowElement = {
        type: "mdxJsxFlowElement",
        name: "ActiveDocumentInline",
        attributes: [{ type: "mdxJsxAttribute", name: "content", value: node.value }],
        children: [],
        position: node.position,
      };
      const data = activeDatasetName(node.meta);
      if (data !== undefined) replacement.attributes.push({ type: "mdxJsxAttribute", name: "data", value: data });
      parent.children[index] = replacement;
    });
  };
}
