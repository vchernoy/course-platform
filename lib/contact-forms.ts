import type { MdxJsxFlowElement, MdxJsxTextElement } from "mdast-util-mdx-jsx";
import { createProcessor } from "@mdx-js/mdx";
import type { PluggableList } from "unified";
import type { Node } from "unist";
import { visit } from "unist-util-visit";
import { prepareSiteMdxSource, siteRehypePlugins, siteRemarkPlugins } from "@/lib/mdx-site-compile";

/**
 * The `<ContactForm>` elements a site page renders, as the `offering` each one posts (undefined for
 * none). Runs the site's own remark and rehype plugins and reads the tree they leave, like
 * lib/mdx-video-assets.ts does for VideoPlayer: a form in a code fence, an MDX comment or an HTML
 * tag the allowlist drops doesn't count, and other props (`text="a -> b"`) can't confuse it.
 *
 * Only a string literal `offering="…"` names an offering. The renderer drops expression props
 * (`offering={"c1"}`, `{...spread}`), so such a form renders, and posts, without one: it counts as
 * a form with no offering here too. Null when the page doesn't compile (it shows no form then).
 */
export async function contactFormsInPage(siteSlug: string, source: string): Promise<(string | undefined)[] | null> {
  const forms: (string | undefined)[] = [];
  const collect = () => (tree: Node) => {
    visit(tree, (node) => {
      if (node.type !== "mdxJsxFlowElement" && node.type !== "mdxJsxTextElement") return;
      const el = node as unknown as MdxJsxFlowElement | MdxJsxTextElement;
      if (el.name !== "ContactForm") return;
      let offering: string | undefined;
      for (const attr of el.attributes) {
        if (attr.type === "mdxJsxAttribute" && attr.name === "offering" && typeof attr.value === "string") offering = attr.value.trim() || undefined;
      }
      forms.push(offering);
    });
  };
  try {
    const processor = createProcessor({
      format: "mdx",
      remarkPlugins: [...siteRemarkPlugins()] as PluggableList,
      rehypePlugins: [...(siteRehypePlugins() as unknown as PluggableList), collect],
    });
    // run() is typed for the compiled program; it takes the parsed mdast tree.
    await processor.run(processor.parse(prepareSiteMdxSource(source, siteSlug)) as never);
  } catch {
    return null;
  }
  return forms;
}
