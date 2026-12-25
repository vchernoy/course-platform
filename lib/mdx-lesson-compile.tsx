import { MDXProvider } from "@mdx-js/react";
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
import { createActiveDocument, createInlineActiveDocument } from "@/components/mdx/ActiveDocument";
import { AnchorBlock } from "@/components/mdx/AnchorBlock";
import { Callout } from "@/components/mdx/Callout";
import { CompoundInterestCalculator } from "@/components/mdx/CompoundInterestCalculator";
import { CourseImage } from "@/components/mdx/CourseImage";
import { Details } from "@/components/mdx/Details";
import { DownloadFile } from "@/components/mdx/DownloadFile";
import { createMdxAnchor } from "@/components/mdx/MdxAnchor";
import { createOfferingResourceLink } from "@/components/mdx/ResourceLink";
import { Quiz } from "@/components/mdx/Quiz";
import { SelfTest } from "@/components/mdx/SelfTest";
import { createLessonVideoPlayer } from "@/components/mdx/VideoPlayer";
import { createGlossaryComponents } from "@/components/mdx/Term";
import { EMPTY_GLOSSARY, loadOfferingGlossary, type Glossary } from "@/lib/glossary";
import { remarkGlossaryTerms } from "@/lib/mdx-glossary-auto";
import { rewriteLessonAssetUrls } from "@/lib/mdx-asset-urls";
import { remarkCalloutDirectives } from "@/lib/mdx-callouts";
import { remarkRuNotes } from "@/lib/mdx-ru-notes";
import { rehypeScrollableTables } from "@/lib/mdx-tables";
import { rehypeMdxHtmlAllowlist } from "@/lib/mdx-html-allowlist";
import { remarkActiveBlocks } from "@/lib/mdx-active-blocks";
import { remarkSelfTestBlocks } from "@/lib/mdx-self-test-blocks";
import type { OfferingResourceMap } from "@/lib/offering-resources";
import type { OfferingVideoMap } from "@/lib/offering-videos";

/** Resolve asset paths for MDX and TOC extraction (same as lesson rendering). */
export function prepareLessonMdxSource(source: string, offeringSlug: string, format: "mdx" | "announcement" = "mdx"): string {
  return rewriteLessonAssetUrls(source, offeringSlug, format);
}

export type CompileLessonMdxParams = {
  offeringSlug: string;
  /** Raw lesson MDX (will be passed through {@link prepareLessonMdxSource}). */
  source: string;
  videos: OfferingVideoMap;
  resources: OfferingResourceMap;
  /** The viewer's recordings window (#37, lib/recordings.ts); undefined: not limited. */
  recordings?: { until: string | null; open: boolean };
  /**
   * The lesson page being rendered, set only by the lesson route after its access check. With it,
   * signed Bunny players renew their link before it expires (lib/video-link-renew.ts).
   */
  lessonSlug?: string;
};

/**
 * ---------------------------------------------------------------------------
 * Admin HTML preview — `"use client"` MDX components vs server stubs
 * ---------------------------------------------------------------------------
 * `compileLessonMdxContentForHtmlPreview` feeds `react-dom/server` `renderToString`
 * (see `mdx-lesson-preview-serialize.tsx`). Client Components must not be invoked
 * on that path; `lessonMdxComponentsForHtmlPreview` overrides real MDX tags with
 * server-safe placeholders.
 *
 * **Preview-only client component stubs** (keep in sync when the lesson map changes):
 *
 * - **Quiz** → `HtmlPreviewQuizPlaceholder`
 * - **SelfTest** → `HtmlPreviewSelfTestPlaceholder` (still shows the authoring error, if any)
 * - **CompoundInterestCalculator** → `HtmlPreviewCompoundInterestPlaceholder`
 * - **ActiveDocument** → sanitized HTML; preview clients mount each nested ActiveMD root.
 *
 * When you add a new `"use client"` component to `lessonMdxComponents`, either:
 *
 * - add a matching server placeholder and override it in `lessonMdxComponentsForHtmlPreview`, or
 * - move preview to a dedicated route / iframe that renders through the normal RSC pipeline
 *   (see `docs/admin-authoring.md`).
 * ---------------------------------------------------------------------------
 */

/** The lesson's remark plugins: also used to parse a lesson the same way outside rendering (#18). */
export function lessonRemarkPlugins() {
  return [[remarkGfm, { singleTilde: false }], remarkActiveBlocks, remarkSelfTestBlocks, remarkDirective, remarkColonText, remarkRuNotes, remarkCalloutDirectives, remarkMath] as const;
}

/** The course's glossary, or none when glossary.yaml is broken (logged; terms show as plain text). */
function glossaryFor(offeringSlug: string): Glossary {
  try {
    return loadOfferingGlossary(offeringSlug);
  } catch (e) {
    console.error(`[glossary] ${offeringSlug}: ${e instanceof Error ? e.message : String(e)}`);
    return EMPTY_GLOSSARY;
  }
}

function lessonMdxOptions(glossary: Glossary = EMPTY_GLOSSARY): NonNullable<MDXRemoteProps["options"]> {
  return {
    mdxOptions: {
      // Last: glossary terms are found in the text once callouts, notes and math are in place.
      remarkPlugins: [...lessonRemarkPlugins(), remarkGlossaryTerms(glossary)] as NonNullable<NonNullable<MDXRemoteProps["options"]>["mdxOptions"]>["remarkPlugins"],
      rehypePlugins: [...lessonRehypePlugins()] as NonNullable<NonNullable<MDXRemoteProps["options"]>["mdxOptions"]>["rehypePlugins"],
    },
  };
}

/**
 * The lesson's rehype plugins: also used to find the videos a lesson renders (lib/mdx-video-assets.ts),
 * so a player that the HTML allowlist strips (e.g. inside `<template>`) doesn't count.
 */
export function lessonRehypePlugins() {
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

function HtmlPreviewQuizPlaceholder() {
  return (
    <aside
      className="my-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950"
      role="note"
    >
      <strong className="font-semibold">Quiz</strong> — not interactive in this admin preview (client-only
      block). Open the published lesson for the full experience.
    </aside>
  );
}

function HtmlPreviewSelfTestPlaceholder({ data, error }: { data?: string; error?: string }) {
  let count = 0;
  try {
    count = data ? (JSON.parse(data) as { questions?: unknown[] }).questions?.length ?? 0 : 0;
  } catch {
    /* shown as "0 questions" */
  }
  return (
    <aside
      className="my-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950"
      role="note"
    >
      <strong className="font-semibold">Self-test</strong>
      {error ? ` could not load: ${error}` : ` — ${count} ${count === 1 ? "question" : "questions"}; not interactive in this admin preview. Open the published lesson to try it.`}
    </aside>
  );
}

function HtmlPreviewCompoundInterestPlaceholder() {
  return (
    <aside
      className="my-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950"
      role="note"
    >
      <strong className="font-semibold">Compound interest calculator</strong> — not interactive in this admin
      preview. Open the published lesson to use it.
    </aside>
  );
}

function lessonMdxComponents(
  offeringSlug: string,
  videos: OfferingVideoMap,
  resources: OfferingResourceMap,
  recordings?: CompileLessonMdxParams["recordings"],
  lessonSlug?: string
) {
  const VideoPlayerMdx = createLessonVideoPlayer(videos, offeringSlug, recordings, lessonSlug);
  const ResourceLinkMdx = createOfferingResourceLink(resources, offeringSlug);
  const LessonMdxAnchor = createMdxAnchor(offeringSlug);
  const glossary = glossaryFor(offeringSlug);

  return {
    ...createGlossaryComponents(offeringSlug, glossary),
    Anchor,
    ActiveDocument: createActiveDocument(offeringSlug),
    ActiveDocumentInline: createInlineActiveDocument({ collection: "offerings", slug: offeringSlug }),
    AnchorBlock,
    Callout,
    CompoundInterestCalculator,
    CourseImage: (props: { src?: string; alt?: string; className?: string }) => (
      <CourseImage
        courseSlug={offeringSlug}
        src={props.src ?? ""}
        alt={props.alt ?? ""}
        className={props.className}
      />
    ),
    Details,
    img: (props: ImgHTMLAttributes<HTMLImageElement>) => (
      <CourseImage
        courseSlug={offeringSlug}
        src={typeof props.src === "string" ? props.src : ""}
        alt={props.alt ?? ""}
        className={props.className}
      />
    ),
    VideoPlayer: VideoPlayerMdx,
    ResourceLink: ResourceLinkMdx,
    DownloadFile,
    Quiz,
    SelfTest,
    a: LessonMdxAnchor,
  };
}

/**
 * Same wiring as learner lessons, but swaps client-only interactive blocks for server placeholders so
 * static HTML preview does not invoke Client Components.
 */
function lessonMdxComponentsForHtmlPreview(
  offeringSlug: string,
  videos: OfferingVideoMap,
  resources: OfferingResourceMap
) {
  const base = lessonMdxComponents(offeringSlug, videos, resources);
  return {
    ...base,
    ActiveDocument: createActiveDocument(offeringSlug, true),
    ActiveDocumentInline: createInlineActiveDocument({ collection: "offerings", slug: offeringSlug }, true),
    Quiz: HtmlPreviewQuizPlaceholder,
    SelfTest: HtmlPreviewSelfTestPlaceholder,
    CompoundInterestCalculator: HtmlPreviewCompoundInterestPlaceholder,
  };
}

/**
 * Compile lesson MDX with the same pipeline as learner lesson pages (remark/rehype + component map).
 */
export async function compileLessonMdxContent(params: CompileLessonMdxParams): Promise<ReactElement> {
  const { offeringSlug, videos, resources, recordings, lessonSlug } = params;
  const mdxSource = prepareLessonMdxSource(params.source, offeringSlug);

  const { content } = await compileMDX({
    source: mdxSource,
    options: lessonMdxOptions(glossaryFor(offeringSlug)),
    components: lessonMdxComponents(offeringSlug, videos, resources, recordings, lessonSlug) as ComponentProps<
      typeof MDXProvider
    >["components"],
  });

  return content;
}

/** Announcement bodies' remark plugins (plain Markdown): also used to parse them outside rendering. */
export function announcementRemarkPlugins() {
  return [[remarkGfm, { singleTilde: false }], remarkDirective, remarkColonText, remarkRuNotes, remarkCalloutDirectives] as const;
}

/**
 * A short Markdown text (course announcements): no MDX components, expressions, calculators or
 * self-tests, so nothing in it can fail later while the page renders. Tables, links, callouts and
 * Russian notes (:ru[…], :::ru) still work.
 */
export async function compileAnnouncementMarkdown(params: CompileLessonMdxParams): Promise<ReactElement> {
  const { offeringSlug, videos, resources, recordings } = params;
  const { content } = await compileMDX({
    source: prepareLessonMdxSource(params.source, offeringSlug, "announcement"),
    options: {
      mdxOptions: {
        format: "md",
        remarkPlugins: [...announcementRemarkPlugins()] as NonNullable<NonNullable<MDXRemoteProps["options"]>["mdxOptions"]>["remarkPlugins"],
        rehypePlugins: [rehypeScrollableTables],
      },
    },
    components: lessonMdxComponents(offeringSlug, videos, resources, recordings) as ComponentProps<typeof MDXProvider>["components"],
  });
  return content;
}

/**
 * The team page (/admin/guide, lib/admin-guide.ts): plain Markdown, no MDX components or
 * expressions, raw HTML is not parsed. Tables, links, headings with anchors, callouts and Russian
 * notes work.
 */
export async function compileAdminGuideMarkdown(source: string): Promise<ReactElement> {
  const { content } = await compileMDX({
    source,
    options: {
      mdxOptions: {
        format: "md",
        remarkPlugins: [[remarkGfm, { singleTilde: false }], remarkDirective, remarkColonText, remarkRuNotes, remarkCalloutDirectives],
        rehypePlugins: [rehypeSlug, rehypeScrollableTables],
      },
    },
    // Every component the callout directives can produce (`:::tip`, `:::details[…]`).
    components: { Callout, Details } as ComponentProps<typeof MDXProvider>["components"],
  });
  return content;
}

/** Same pipeline as {@link compileLessonMdxContent}, with placeholders for HTML serialization preview. */
export async function compileLessonMdxContentForHtmlPreview(
  params: CompileLessonMdxParams
): Promise<ReactElement> {
  const { offeringSlug, videos, resources } = params;
  const mdxSource = prepareLessonMdxSource(params.source, offeringSlug);

  const { content } = await compileMDX({
    source: mdxSource,
    options: lessonMdxOptions(glossaryFor(offeringSlug)),
    components: lessonMdxComponentsForHtmlPreview(offeringSlug, videos, resources) as ComponentProps<
      typeof MDXProvider
    >["components"],
  });

  return content;
}
