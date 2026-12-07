import type { Root } from "mdast";
import type { MdxJsxFlowElement, MdxJsxTextElement } from "mdast-util-mdx-jsx";
import { createProcessor } from "@mdx-js/mdx";
import type { PluggableList } from "unified";
import { visit } from "unist-util-visit";

/**
 * The `assetId`s of `<VideoPlayer assetId="…" />` elements in a lesson's MDX, parsed with the
 * lesson's own remark plugins (pass lessonRemarkPlugins()). Only literal string attributes count: an
 * expression (`assetId={…}`) isn't resolved here, so such a video is never treated as on the page.
 */
export function videoAssetIdsInSource(source: string, remarkPlugins: PluggableList = []): Set<string> {
  const ids = new Set<string>();
  let tree: Root;
  try {
    tree = createProcessor({ format: "mdx", remarkPlugins }).parse(source) as Root;
  } catch {
    // The page itself fails to compile then, so it shows no player either.
    return ids;
  }
  visit(tree, (node) => {
    if (node.type !== "mdxJsxFlowElement" && node.type !== "mdxJsxTextElement") return;
    const el = node as MdxJsxFlowElement | MdxJsxTextElement;
    if (el.name !== "VideoPlayer") return;
    for (const attr of el.attributes) {
      if (attr.type === "mdxJsxAttribute" && attr.name === "assetId" && typeof attr.value === "string" && attr.value.trim()) {
        ids.add(attr.value.trim());
      }
    }
  });
  return ids;
}
