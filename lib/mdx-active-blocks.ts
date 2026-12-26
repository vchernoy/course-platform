import type { Root } from "mdast";
import type { MdxJsxFlowElement, MdxJsxTextElement } from "mdast-util-mdx-jsx";
import { SCENARIO_ID } from "./active-scenario";
import { visit } from "unist-util-visit";

export type ActiveSelection = { kind: "data" | "shared"; name: string };
export type ActiveOptions = { selection?: ActiveSelection; scenario?: string; memoryOnly?: true; localOptIn?: true };
/** Scenario IDs are explicit and independent of a block's data source. */
export function activeFence(meta: string | null | undefined): ActiveOptions | null {
  if (!meta?.trim()) return {};
  const match = /^(?:(data|shared)="([a-z][a-z0-9_]{0,63})"(?: +|$))?(?:scenario="([^"]+)"(?: +persist="(false|opt-in)")?)?$/.exec(meta.trim());
  if (!match || (match[3] && !SCENARIO_ID.test(match[3]))) return null;
  const selection = match[1] === "data" || match[1] === "shared" ? { kind: match[1], name: match[2]! } as ActiveSelection : undefined;
  return { selection, scenario: match[3], ...(match[4] ? { memoryOnly: true, ...(match[4] === "opt-in" ? { localOptIn: true } : {}) } : {}) };
}

function selects(name: string): name is ActiveSelection["kind"] {
  return name === "data" || name === "shared";
}

/** The same options as attributes of `<ActiveDocument>`, in any order; null when they are wrong. */
export function activeJsxOptions(node: MdxJsxFlowElement | MdxJsxTextElement): ActiveOptions | null {
  if (node.attributes.some(a => a.type === "mdxJsxExpressionAttribute")) return null;
  const attrs = node.attributes.flatMap((a) => (a.type === "mdxJsxAttribute" && (selects(a.name) || a.name === "scenario" || a.name === "persist") ? [a] : []));
  if (!attrs.length) return {};
  const scenarios = attrs.filter((a) => a.name === "scenario");
  const persistence = attrs.filter(a => a.name === "persist");
  const selections = attrs.filter(a => selects(a.name));
  if (node.name !== "ActiveDocument" || scenarios.length > 1 || selections.length > 1 || persistence.length > 1) return null;
  const options: ActiveOptions = {};
  const [scenario] = scenarios;
  if (scenario) {
    if (typeof scenario.value !== "string" || !SCENARIO_ID.test(scenario.value)) return null;
    options.scenario = scenario.value;
  }
  if (persistence.length) {
    if (!options.scenario || (persistence[0].value !== "false" && persistence[0].value !== "opt-in")) return null;
    options.memoryOnly = true;
    if (persistence[0].value === "opt-in") options.localOptIn = true;
  }
  const [selection] = selections;
  if (selection) {
    if (!selects(selection.name) || typeof selection.value !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(selection.value)) return null;
    options.selection = { kind: selection.name, name: selection.value };
  }
  return options;
}

/** Explicit fenced islands avoid interpreting ActiveMD braces as MDX JavaScript. */
export function remarkActiveBlocks() {
  return (tree: Root) => {
    // Validate authored attributes before expression removal can silently drop a bad request.
    visit(tree, (node) => {
      if (node.type !== "mdxJsxFlowElement" && node.type !== "mdxJsxTextElement") return;
      if (node.name !== "ActiveDocument" && node.name !== "ActiveDocumentInline") return;
      if (activeJsxOptions(node) !== null) return;
      node.attributes = node.attributes.filter((a) => a.type === "mdxJsxAttribute" && !selects(a.name) && a.name !== "scenario" && a.name !== "persist");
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
      if (fence?.memoryOnly) replacement.attributes.push({ type: "mdxJsxAttribute", name: "persist", value: fence.localOptIn ? "opt-in" : "false" });
      const selection = fence && fence.selection;
      if (selection !== undefined) {
        replacement.attributes.push({ type: "mdxJsxAttribute", name: selection?.kind ?? "data", value: selection?.name ?? "" });
      }
      parent.children[index] = replacement;
    });
  };
}
