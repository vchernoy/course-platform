import { createProcessor } from "@mdx-js/mdx";
import type { Root } from "mdast";

/** Read only top-level literal article cards. The caller supplies the public page allowlist. */
export function articleGuides(source: string, visible: (id: string) => boolean, current: string) {
  const tree = createProcessor({ format: "mdx" }).parse(source) as Root;
  const paths = new Map<string, Map<string, number>>();
  let active = false;
  for (const node of tree.children) {
    if (node.type !== "mdxJsxFlowElement") continue;
    if (node.name === "ArticleTopics") active = true;
    if (!active || node.name !== "ArticleRow") continue;
    let id = "", steps = "";
    for (const attr of node.attributes) {
      if (attr.type !== "mdxJsxAttribute" || typeof attr.value !== "string") continue;
      if (attr.name === "page") id = attr.value;
      if (attr.name === "steps") steps = attr.value;
    }
    if (!steps || !visible(id)) continue;
    for (const pair of steps.split("|")) {
      const match = /^([^=]+)=([1-9]\d{0,3})$/.exec(pair.trim());
      const title = match?.[1]?.trim();
      if (!match || !title) continue;
      const members = paths.get(title) ?? new Map<string, number>();
      if (!members.has(id)) members.set(id, Number(match[2]));
      paths.set(title, members);
    }
  }
  return Array.from(paths).filter(([, group]) => group.has(current)).map(([title, group]) => ({
    title, pages: Array.from(group.keys()).sort((a, b) => group.get(a)! - group.get(b)!),
  }));
}
