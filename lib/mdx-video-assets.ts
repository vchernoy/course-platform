import type { MdxJsxFlowElement, MdxJsxTextElement } from "mdast-util-mdx-jsx";
import { createProcessor } from "@mdx-js/mdx";
import type { PluggableList } from "unified";
import type { Node } from "unist";
import { visit } from "unist-util-visit";

/**
 * The `assetId`s of `<VideoPlayer assetId="…" />` elements a lesson's MDX renders. Runs the lesson's
 * own remark and rehype plugins (lessonRemarkPlugins(), lessonRehypePlugins()) and reads the tree
 * they leave, so a player the page drops, such as one inside a `<template>` that the HTML allowlist
 * removes, doesn't count. Only literal string attributes count: an expression (`assetId={…}`) isn't
 * resolved here, so such a video is never treated as on the page.
 */
export async function videoAssetIdsInSource(
  source: string,
  plugins: { remark?: PluggableList; rehype?: PluggableList } = {}
): Promise<Set<string>> {
  const ids = new Set<string>();
  // Last: collect from the tree the page's plugins produced.
  const collect = () => (tree: Node) => {
    visit(tree, (node) => {
      if (node.type !== "mdxJsxFlowElement" && node.type !== "mdxJsxTextElement") return;
      const el = node as unknown as MdxJsxFlowElement | MdxJsxTextElement;
      if (el.name !== "VideoPlayer") return;
      for (const attr of el.attributes) {
        if (attr.type === "mdxJsxAttribute" && attr.name === "assetId" && typeof attr.value === "string" && attr.value.trim()) {
          ids.add(attr.value.trim());
        }
      }
    });
  };
  try {
    const processor = createProcessor({ format: "mdx", remarkPlugins: plugins.remark ?? [], rehypePlugins: [...(plugins.rehype ?? []), collect] });
    // run() is typed for the compiled program; it takes the parsed mdast tree.
    await processor.run(processor.parse(source) as never);
  } catch {
    // The page itself fails to compile then, so it shows no player either.
    return new Set();
  }
  return ids;
}
