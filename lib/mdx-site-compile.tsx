import { MDXProvider } from "@mdx-js/react";
import { NotifyMe } from "@/components/NotifyMe";
import { remarkColonText } from "@/lib/mdx-colon-text";
import { compileMDX, type MDXRemoteProps } from "next-mdx-remote/rsc";
import type { ComponentProps, ImgHTMLAttributes, ReactElement } from "react";
import rehypeAutolinkHeadings from "rehype-autolink-headings";
import rehypeKatex from "rehype-katex";
import rehypeSlug from "rehype-slug";
import remarkDirective from "remark-directive";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { Anchor } from "@/components/mdx/Anchor";
import { createInlineActiveDocument, createSiteActiveDocument } from "@/components/mdx/ActiveDocument";
import { AnchorBlock } from "@/components/mdx/AnchorBlock";
import { Callout } from "@/components/mdx/Callout";
import { Details } from "@/components/mdx/Details";
import { SiteImage } from "@/components/mdx/SiteImage";
import { remarkCalloutDirectives } from "@/lib/mdx-callouts";
import { remarkRuNotes } from "@/lib/mdx-ru-notes";
import { rehypeScrollableTables } from "@/lib/mdx-tables";
import { rehypeMdxHtmlAllowlist } from "@/lib/mdx-html-allowlist";
import { remarkActiveBlocks } from "@/lib/mdx-active-blocks";
import { rewriteSiteAssetUrls } from "@/lib/site-assets";

/** Resolve `](../assets/...` for site MDX (same convention as lesson `../assets/`). */
export function prepareSiteMdxSource(source: string, siteSlug: string): string {
  return rewriteSiteAssetUrls(source, siteSlug);
}

export type CompileSitePageMdxParams = {
  siteSlug: string;
  /** Raw page MDX (passed through {@link prepareSiteMdxSource}). */
  source: string;
  /** Admin HTML preview: render ActiveMD as static sanitized HTML (the preview client activates it). */
  preview?: boolean;
};

/**
 * Shared remark/rehype stack with lessons for markdown, math, heading anchors, and callouts.
 * Component map stays public-safe — no offering/video/quiz/course-only MDX tags. ActiveMD is
 * allowed: its output is sanitized server-side and it reads only this site's own assets.
 */
/** The site pages' remark plugins: also used to parse a page the same way outside rendering (lib/content-check.ts). */
export function siteRemarkPlugins() {
  // Fenced ```active-md blocks become ActiveDocumentInline before MDX parses their braces.
  return [[remarkGfm, { singleTilde: false }], remarkActiveBlocks, remarkDirective, remarkColonText, remarkRuNotes, remarkCalloutDirectives, remarkMath] as const;
}

function siteMdxOptions(): NonNullable<MDXRemoteProps["options"]> {
  return {
    mdxOptions: {
      remarkPlugins: [...siteRemarkPlugins()] as NonNullable<NonNullable<MDXRemoteProps["options"]>["mdxOptions"]>["remarkPlugins"],
      rehypePlugins: [
        // First: HTML typed into MDX is limited before other plugins add their own markup (#88).
        rehypeMdxHtmlAllowlist,
        rehypeScrollableTables,
        rehypeKatex,
        rehypeSlug,
        [
          rehypeAutolinkHeadings,
          {
            behavior: "prepend",
            test: ["h2", "h3"],
            properties: {
              className: ["heading-permalink"],
            },
          },
        ],
      ],
    },
  };
}

function siteMdxComponents(siteSlug: string, preview: boolean) {
  return {
    Anchor,
    // ActiveMD calculators for promo/blog pages: site-local ../assets/*.md or fenced active-md blocks.
    ActiveDocument: createSiteActiveDocument(siteSlug, preview),
    ActiveDocumentInline: createInlineActiveDocument(preview),
    AnchorBlock,
    Callout,
    Details,
    // <NotifyMe /> (optional title, text, topic, button, lang="ru"): the "email me about new classes" form. The site is
    // always this page's own, so a page can't subscribe people to another customer's list.
    NotifyMe: (props: { title?: string; text?: string; topic?: string; button?: string; lang?: string }) =>
      preview ? (
        <p className="rounded-md border border-dashed border-zinc-300 p-3 text-sm text-zinc-500">[Notify-me form]</p>
      ) : (
        <NotifyMe
          site={siteSlug}
          title={typeof props.title === "string" ? props.title : undefined}
          text={typeof props.text === "string" ? props.text : undefined}
          button={typeof props.button === "string" ? props.button : undefined}
          lang={props.lang === "ru" ? "ru" : "en"}
          topic={typeof props.topic === "string" ? props.topic : undefined}
        />
      ),
    img: (props: ImgHTMLAttributes<HTMLImageElement>) => (
      <SiteImage
        siteSlug={siteSlug}
        src={typeof props.src === "string" ? props.src : ""}
        alt={props.alt ?? ""}
        className={props.className}
      />
    ),
  };
}

/** Compile site page MDX for `/s/*` (uses {@link SiteImage} + asset URL rewrite). */
export async function compileSitePageMdx(params: CompileSitePageMdxParams): Promise<ReactElement> {
  const { siteSlug, source, preview = false } = params;
  const mdxSource = prepareSiteMdxSource(source, siteSlug);

  const { content } = await compileMDX({
    source: mdxSource,
    options: siteMdxOptions(),
    components: siteMdxComponents(siteSlug, preview) as ComponentProps<typeof MDXProvider>["components"],
  });
  return content;
}
