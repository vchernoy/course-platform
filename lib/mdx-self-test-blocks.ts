import type { Root } from "mdast";
import type { MdxJsxFlowElement } from "mdast-util-mdx-jsx";
import { visit } from "unist-util-visit";
import { parseSelfTest } from "@/lib/self-test";
import { selfTestId } from "@/lib/self-test-results";

/**
 * ```selftest fenced YAML → <SelfTest data="…validated JSON…" />. Parsed here, on the server, so the
 * component only receives checked data, and an authoring mistake shows as a message on the page.
 */
export function remarkSelfTestBlocks() {
  return (tree: Root) => {
    visit(tree, "code", (node, index, parent) => {
      if (node.lang !== "selftest" || index === undefined || !parent) return;
      let attributes: MdxJsxFlowElement["attributes"];
      try {
        const data = JSON.stringify(parseSelfTest(node.value));
        attributes = [
          { type: "mdxJsxAttribute", name: "data", value: data },
          // Saved results (#18) are keyed by this; editing the questions starts afresh.
          { type: "mdxJsxAttribute", name: "id", value: selfTestId(data) },
        ];
      } catch (e) {
        attributes = [{ type: "mdxJsxAttribute", name: "error", value: e instanceof Error ? e.message : String(e) }];
      }
      const replacement: MdxJsxFlowElement = {
        type: "mdxJsxFlowElement",
        name: "SelfTest",
        attributes,
        children: [],
        position: node.position,
      };
      parent.children[index] = replacement;
    });
  };
}

/** The valid self-tests of a lesson's MDX source, in order, with their ids (for the owners' report). */
export function selfTestsInSource(source: string): { id: string; title: string; questions: number }[] {
  const out: { id: string; title: string; questions: number }[] = [];
  for (const m of source.matchAll(/^```selftest[^\n]*\n([\s\S]*?)^```\s*$/gm)) {
    try {
      const test = parseSelfTest(m[1]!);
      out.push({ id: selfTestId(JSON.stringify(test)), title: test.title ?? "Self-test", questions: test.questions.length });
    } catch {
      // Shown as an authoring error on the page itself.
    }
  }
  return out;
}
