import { createHash } from "node:crypto";
import { approvedPythonSite } from "@/lib/site-python-trust";
import { remarkPythonFences } from "@/lib/mdx-python-fences";
import { SitePythonHighlight } from "@/components/mdx/SitePythonHighlight";
import { MDXProvider } from "@mdx-js/react";
import { NotifyMe } from "@/components/NotifyMe";
import { ContactForm } from "@/components/site/ContactForm";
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
import type { ArticleTaxonomy } from "@/lib/article-taxonomy";
import { ArticleTopics } from "@/components/mdx/ArticleTopics";
import { CalculatorCatalog } from "@/components/mdx/CalculatorCatalog";
import { createInlineActiveDocument, createSiteActiveDocument } from "@/components/mdx/ActiveDocument";
import { AnchorBlock } from "@/components/mdx/AnchorBlock";
import { Button, Buttons } from "@/components/mdx/ButtonLink";
import { Callout } from "@/components/mdx/Callout";
import { Details } from "@/components/mdx/Details";
import { SiteImage } from "@/components/mdx/SiteImage";
import { createSiteArticlePreviews } from "@/components/mdx/SiteArticlePreviews";
import { remarkCalloutDirectives } from "@/lib/mdx-callouts";
import { remarkRuNotes } from "@/lib/mdx-ru-notes";
import { rehypeScrollableTables } from "@/lib/mdx-tables";
import { rehypeMdxHtmlAllowlist } from "@/lib/mdx-html-allowlist";
import { remarkActiveBlocks } from "@/lib/mdx-active-blocks";
import { rewriteSiteAssetUrls } from "@/lib/mdx-asset-urls";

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
  /** The page being rendered ("index" for the home page): forms on it post for this page. */
  pageSlug?: string;
  /** The page's language (sitePageLanguage): the default language of forms' own words. */
  language?: "en" | "ru";
  /** Render for every signed-out reader at once (app/s-anon, cached by the CDN): forms don't look up the user. */
  signedOut?: boolean;
  /** Host-only opt-in, independently checked against the canonical site source. */
  highlightPython?: boolean;
  /** Server-projected data, only for an opted-in public article index. */
  articleTaxonomy?: ArticleTaxonomy;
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

/** The site pages' rehype plugins: also used to read a page's tree outside rendering (lib/contact-forms.ts). */
export function siteRehypePlugins() {
  return [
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
  ] as const;
}

function siteMdxOptions(onPythonMarked?: () => void): NonNullable<MDXRemoteProps["options"]> {
  return {
    mdxOptions: {
      remarkPlugins: [...siteRemarkPlugins(), ...(onPythonMarked ? [() => remarkPythonFences(onPythonMarked)] : [])] as NonNullable<NonNullable<MDXRemoteProps["options"]>["mdxOptions"]>["remarkPlugins"],
      rehypePlugins: [...siteRehypePlugins()] as NonNullable<NonNullable<MDXRemoteProps["options"]>["mdxOptions"]>["rehypePlugins"],
    },
  };
}

type SitePageContext = { pageSlug?: string; language?: "en" | "ru"; signedOut?: boolean; cards?: boolean; catalog?: boolean; articleTaxonomy?: ArticleTaxonomy };

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

function siteMdxComponents(siteSlug: string, preview: boolean, page: SitePageContext = {}) {
  return {
    Anchor,
    ...createSiteArticlePreviews(siteSlug, page.pageSlug, page.cards, preview),
    // A client component, which the admin's preview and content check can't run on the server.
    ArticleTopics: () =>
      preview ? (
        <p className="rounded-md border border-dashed border-zinc-300 p-3 text-sm text-zinc-500">[Article search and topics]</p>
      ) : (
        <ArticleTopics language={page.language ?? "en"} taxonomy={page.articleTaxonomy} />
      ),
    // A standalone site-page marker opts into the wide two-column calculator index, whose documents are cards that open.
    CalculatorCatalog: () => preview ? <div data-calculator-catalog="" hidden /> : <CalculatorCatalog language={page.language ?? "en"} />,
    // ActiveMD calculators for promo/blog pages: site-local ../assets/*.md or fenced active-md blocks.
    ActiveDocument: createSiteActiveDocument(siteSlug, preview, page.language, page.catalog),
    ActiveDocumentInline: createInlineActiveDocument({ collection: "sites", slug: siteSlug }, preview, page.language, page.catalog),
    AnchorBlock,
    // <Buttons><Button href="#notify-me">…</Button><Button href="/s/…" secondary>…</Button></Buttons>: call-to-action links.
    Button: (props: ComponentProps<typeof Button>) => <Button {...props} preview={preview} />,
    Buttons,
    Callout,
    Details,
    // <NotifyMe /> (optional title, text, topic, button, lang="ru"): the "email me about new classes" form. The site is
    // always this page's own, so a page can't subscribe people to another customer's list.
    NotifyMe: (props: { title?: string; text?: string; topic?: string; button?: string; lang?: string; titleEn?: string; textEn?: string; buttonEn?: string }) =>
      preview ? (
        <p className="rounded-md border border-dashed border-zinc-300 p-3 text-sm text-zinc-500">[Notify-me form]</p>
      ) : (
        <NotifyMe
          site={siteSlug}
          page={page.pageSlug}
          title={typeof props.title === "string" ? props.title : undefined}
          text={typeof props.text === "string" ? props.text : undefined}
          button={typeof props.button === "string" ? props.button : undefined}
          lang={props.lang === "ru" ? "ru" : "en"}
          topic={typeof props.topic === "string" ? props.topic : undefined}
          titleEn={str(props.titleEn)}
          textEn={str(props.textEn)}
          buttonEn={str(props.buttonEn)}
          signedOut={page.signedOut}
        />
      ),
    // <ContactForm /> (optional offering, title, text, button, lang): "Write to us", a visitor's question
    // emailed to the course team (lib/contact-submit.ts). id="contact", so [Write to us](#contact) links
    // to it. Its words follow the page's language unless lang= says otherwise.
    ContactForm: (props: { offering?: string; title?: string; text?: string; button?: string; lang?: string; titleEn?: string; textEn?: string; buttonEn?: string }) =>
      preview || !page.pageSlug ? (
        <p id="contact" className="rounded-md border border-dashed border-zinc-300 p-3 text-sm text-zinc-500">
          [Contact form]
        </p>
      ) : (
        <ContactForm
          siteSlug={siteSlug}
          pageSlug={page.pageSlug}
          offering={str(props.offering)?.trim() || undefined}
          lang={props.lang === "ru" || props.lang === "en" ? props.lang : (page.language ?? "en")}
          title={str(props.title)}
          text={str(props.text)}
          button={str(props.button)}
          titleEn={str(props.titleEn)}
          textEn={str(props.textEn)}
          buttonEn={str(props.buttonEn)}
          signedOut={page.signedOut}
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
  const { siteSlug, source, preview = false, pageSlug, language, signedOut } = params;
  const mdxSource = prepareSiteMdxSource(source, siteSlug);
  const approved = params.highlightPython === true && approvedPythonSite(siteSlug);
  let marked = false;

  const { content } = await compileMDX({
    source: mdxSource,
    options: siteMdxOptions(approved ? () => { marked = true; } : undefined),
    components: siteMdxComponents(siteSlug, preview, { pageSlug, language, signedOut, articleTaxonomy: params.articleTaxonomy, cards: /^\s*<ArticleTopics\b/m.test(source), catalog: /^\s*<CalculatorCatalog\b/m.test(source) }) as ComponentProps<typeof MDXProvider>["components"],
  });
  return marked && !preview ? <>{content}<SitePythonHighlight revision={createHash("sha256").update(source).digest("hex")} language={language} /></> : content;
}
