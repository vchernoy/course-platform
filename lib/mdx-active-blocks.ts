import type { Root } from "mdast";
import type { MdxJsxFlowElement, MdxJsxTextElement } from "mdast-util-mdx-jsx";
import { SCENARIO_ID } from "./active-scenario";
import { visit } from "unist-util-visit";

export type ActiveSelection = { kind: "data" | "shared"; name: string };
/** Scenario IDs are explicit and independent of a block's data source. */
export function activeFence(meta: string | null | undefined): { selection?: ActiveSelection; scenario?: string } | null {
  if (!meta?.trim()) return {};
  const match = /^(?:(data|shared)="([a-z][a-z0-9_]{0,63})"(?: +|$))?(?:scenario="([^"]+)")?$/.exec(meta.trim());
  if (!match || (match[3] && !SCENARIO_ID.test(match[3]))) return null;
  const selection = match[1] === "data" || match[1] === "shared" ? { kind: match[1], name: match[2]! } as ActiveSelection : undefined;
  return { selection, scenario: match[3] };
}

function selects(name: string): name is ActiveSelection["kind"] {
  return name === "data" || name === "shared";
}

export function activeJsxSelection(node: MdxJsxFlowElement | MdxJsxTextElement): ActiveSelection | null | undefined {
  if (node.attributes.some(a => a.type === "mdxJsxAttribute" && a.name === "scenario")) return null;
  const attrs = node.attributes.filter((a) => a.type === "mdxJsxAttribute" && selects(a.name));
  if (!attrs.length) return undefined;
  const attr = attrs[0];
  if (node.name !== "ActiveDocument" || attrs.length !== 1 || attr?.type !== "mdxJsxAttribute" ||
      !selects(attr.name) || typeof attr.value !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(attr.value)) return null;
  return { kind: attr.name, name: attr.value };
}

/** Explicit fenced islands avoid interpreting ActiveMD braces as MDX JavaScript. */
export function remarkActiveBlocks() {
  return (tree: Root) => {
    // Validate authored attributes before expression removal can silently drop a bad request.
    visit(tree, (node) => {
      if (node.type !== "mdxJsxFlowElement" && node.type !== "mdxJsxTextElement") return;
      if (node.name !== "ActiveDocument" && node.name !== "ActiveDocumentInline") return;
      if (activeJsxSelection(node) !== null) return;
      node.attributes = node.attributes.filter((a) => a.type !== "mdxJsxAttribute" || !selects(a.name));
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
      const fence = activeFence(node.meta);
      if (fence?.scenario) {
        replacement.attributes.push({ type: "mdxJsxAttribute", name: "scenario", value: fence.scenario });
      }
      const selection = fence && fence.selection;
      if (selection !== undefined) {
        replacement.attributes.push({ type: "mdxJsxAttribute", name: selection?.kind ?? "data", value: selection?.name ?? "" });
      }
      parent.children[index] = replacement;
    });
  };
}
