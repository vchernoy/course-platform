import type { Root } from "mdast";
import { visit, SKIP } from "unist-util-visit";

type DirectiveLike = { type: string; name?: string; attributes?: Record<string, string | null | undefined> | null; children?: { type: string; value?: string }[] };

/**
 * remark-directive reads "60:40", "9:00" or "50:30:20" as text directives named "40", "00", "30"
 * and the text after the colon disappears. Real directive names (ru, value, callouts…) start with a
 * letter, so a text directive whose name starts with a digit is put back as the literal text it was.
 * Run right after remark-directive.
 */
export function remarkColonText() {
  return (tree: Root) => {
    visit(tree, "textDirective", (node, index, parent) => {
      const d = node as unknown as DirectiveLike;
      if (!parent || index === undefined || !/^\d/.test(d.name ?? "")) return;
      const label = d.children?.length ? `[${d.children.map((c) => c.value ?? "").join("")}]` : "";
      const attrs = d.attributes && Object.keys(d.attributes).length
        ? `{${Object.entries(d.attributes).map(([k, v]) => (v ? `${k}=${v}` : k)).join(" ")}}`
        : "";
      (parent.children as unknown[]).splice(index, 1, { type: "text", value: `:${d.name}${label}${attrs}` });
      return [SKIP, index];
    });
  };
}
