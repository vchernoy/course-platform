import type { Root } from "mdast";
import type { MdxJsxFlowElement } from "mdast-util-mdx-jsx";
import { createProcessor } from "@mdx-js/mdx";
import type { PluggableList } from "unified";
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

/**
 * The valid self-tests of a lesson's MDX source (as prepared for rendering), in order, with their
 * ids, for saving scores and the owners' report. Pass the lesson's remark plugins: parsed with the
 * same MDX parser and syntax the lesson uses, so whatever renders a self-test is found here too.
 */
export function selfTestsInSource(source: string, remarkPlugins: PluggableList = []): { id: string; title: string; questions: number }[] {
  let tree: Root;
  try {
    // The lesson's own plugins (lessonRemarkPlugins), so syntax like $math$ parses as it renders.
    tree = createProcessor({ format: "mdx", remarkPlugins }).parse(source) as Root;
  } catch {
    return [];
  }
  const out: { id: string; title: string; questions: number }[] = [];
  visit(tree, "code", (node) => {
    if (node.lang !== "selftest") return;
    try {
      const test = parseSelfTest(node.value);
      out.push({ id: selfTestId(JSON.stringify(test)), title: test.title ?? "Self-test", questions: test.questions.length });
    } catch {
      // Shown as an authoring error on the page itself.
    }
  });
  return out;
}
