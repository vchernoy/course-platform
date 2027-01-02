/**
 * The checks of one lesson or site page: its calculators, self-tests, MDX and the boxes components
 * show instead of themselves. Two callers: the content check (lib/content-check.ts), offline, over
 * every page; and publishing from the admin (lib/drafts/publish-check.ts), on the server, over one draft.
 */
import path from "node:path";
import { createProcessor } from "@mdx-js/mdx";
import type { Root } from "mdast";
import type { ReactElement } from "react";
import remarkDirective from "remark-directive";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import type { PluggableList } from "unified";
import { visit } from "unist-util-visit";
import { ACTIVE_DOCUMENT_MAX_BYTES } from "@/lib/active-document";
import { renderActiveSource, type ActiveRenderResult } from "@/lib/active-render";
import { maskEmails } from "@/lib/alerts"; // "[email]": content output carries no addresses
import { type ActiveOptions, activeFence, activeJsxOptions } from "@/lib/mdx-active-blocks";
import { unknownDirectives } from "@/lib/mdx-colon-text";
import { stripDuplicateTitleHeading } from "@/lib/mdx-lesson-title";
import { releaseState, type ReleaseFields } from "@/lib/offering-release";
import { parseSelfTest } from "@/lib/self-test";
import { renderPublicBundle, renderSiteDataset, type DocumentOwner } from "@/lib/site-dataset";
import { fileErrorText } from "@/lib/yaml-error-text";

export type ProblemLevel = "error" | "warning";

/** One line, no absolute paths, email addresses replaced by [email], and nothing of a file that isn't YAML. */
export function cleanMessage(raw: unknown): string {
  let msg = fileErrorText(raw);
  msg = msg.split(`${process.cwd()}${path.sep}`).join("");
  // Compiler errors carry code frames and stack-like detail on later lines; the first lines say it.
  const lines = msg.split("\n").map((l) => l.trim()).filter(Boolean);
  msg = lines.slice(0, 2).join(" ").replace(/\s+/g, " ");
  if (msg.length > 400) msg = `${msg.slice(0, 397)}...`;
  return maskEmails(msg);
}

export type PageFinding = {
  level: ProblemLevel;
  message: string;
  /** What to do about it, when the message doesn't say (shown to authors in the admin). */
  fix?: string;
  /**
   * The mistake may be in another file than the page (a calculator file, a dataset, videos.yaml), so
   * it can be gone in a newer version of the content than the one on disk.
   */
  otherFile?: true;
};

export type PageStats = {
  calculators: number;
  selfTests: number;
  /** When given, filled with the first line each JSX tag is used on. */
  components?: Map<string, number>;
  /** When given, filled with the line of each calculator ID (`scenario`). */
  scenarios?: Map<string, number>;
};

/** Lines inside a fenced block count from the fence; inside an asset file, from its top. */
function lineNote(line: number | undefined, startLine: number | undefined): string {
  return line === undefined ? "" : startLine !== undefined ? ` (page line ${startLine + line})` : ` (file line ${line})`;
}

/** ActiveMD's own messages about how a quiz is written; quizFindings says what matters here. */
const ACTIVE_QUIZ_MESSAGE_RE = /^(?:(?:choice|numeric) )?quiz\b/;

function activeFindings(r: ActiveRenderResult, at: string, findings: PageFinding[], startLine?: number, hasQuiz = false): void {
  if (!r.ok && r.messages.every((m) => m.severity !== "error")) {
    findings.push({ level: "error", message: `${at}: ${r.error}` });
  }
  for (const m of r.messages) {
    if (hasQuiz && ACTIVE_QUIZ_MESSAGE_RE.test(m.message)) continue;
    findings.push({ level: m.severity === "error" ? "error" : "warning", message: `${at}: ${m.message}${lineNote(m.line, startLine)}` });
  }
}

const QUIZ_DIRECTIVES = new Set(["question", "answer", "choice", "quiz-submit"]);
const DIRECTIVE_COLONS: Record<string, string> = { containerDirective: ":::", leafDirective: "::", textDirective: ":" };

/**
 * ActiveMD's own quiz directives in a calculator document. Pages render documents without quizzes
 * (lib/active-render.ts passes no `quizManifest`), and ActiveMD then leaves the directives as
 * source text without a message: readers get no controls and can read the right answers. Parsed with
 * the Markdown syntax ActiveMD uses, so an example inside a code fence or code span doesn't count.
 * With a misplaced one (`:answer` outside a question) ActiveMD refuses the document instead, and
 * readers see an error box; putting it into a question, as ActiveMD says, wouldn't help here, so
 * this finding replaces ActiveMD's own (activeFindings).
 */
function quizFindings(source: string, renders: boolean, owner: DocumentOwner, at: string, findings: PageFinding[], startLine?: number): boolean {
  if (!/:(?:question|answer|choice|quiz-submit)/.test(source) || Buffer.byteLength(source, "utf8") > ACTIVE_DOCUMENT_MAX_BYTES) return false;
  let tree: Root;
  try {
    tree = createProcessor({ format: "md", remarkPlugins: [remarkGfm, remarkDirective, remarkMath] }).parse(source) as Root;
  } catch {
    return false;
  }
  const names = new Set<string>();
  let first: number | undefined;
  visit(tree, (node) => {
    const colons = DIRECTIVE_COLONS[node.type];
    const name = (node as { name?: string }).name;
    if (!colons || !name || !QUIZ_DIRECTIVES.has(name)) return;
    names.add(colons + name);
    first ??= node.position?.start.line;
  });
  if (!names.size) return false;
  const fix = owner.collection === "offerings" ? "use a ```selftest block instead" : "site pages have no self-tests, so remove it or move it to a lesson as a ```selftest block";
  findings.push({
    level: "error",
    message: `${at}: ActiveMD quizzes (${[...names].join(", ")}) don't work here, readers see ${renders ? "their source text" : "an error instead of the calculator"}; ${fix}${lineNote(first, startLine)}`,
  });
  return true;
}

function jsxAttribute(node: { attributes?: unknown[] }, name: string): string | undefined {
  for (const a of node.attributes ?? []) {
    const attr = a as { type?: string; name?: string; value?: unknown };
    if (attr.type === "mdxJsxAttribute" && attr.name === name && typeof attr.value === "string") return attr.value;
  }
  return undefined;
}

/**
 * Calculators and self-tests of one page, found with the page's own MDX parser and remark plugins
 * (as lib/mdx-self-test-blocks.ts finds self-tests), and checked with the renderers the page uses.
 * The page shows these mistakes as a message box instead of failing, so rendering alone wouldn't
 * tell; here they get line numbers in the page file.
 */
export function inspectPage(
  prepared: string,
  remarkPlugins: PluggableList,
  readDocument: (source: string) => string,
  owner: DocumentOwner,
  findings: PageFinding[],
  stats: PageStats
): void {
  let tree: Root;
  try {
    tree = createProcessor({ format: "mdx", remarkPlugins }).parse(prepared) as Root;
  } catch {
    return; // the compile step reports the syntax error
  }
  for (const { name, line } of unknownDirectives(tree, prepared)) {
    findings.push({
      level: "warning",
      message: `unknown directive ${name} at line ${line ?? "?"}: ${name.startsWith("::") ? "pages have no such block, so readers see at most its text" : "readers see it as written"}`,
      fix: "check the name and the number of colons; docs/mdx-authoring.md lists the directives pages have",
    });
  }
  const scenarios = stats.scenarios ?? new Map<string, number>();
  function checkDocument(source: string, options: ActiveOptions | null, at: string, startLine?: number) {
    const before = findings.length;
    const report = (r: ActiveRenderResult, where: string) => {
      const hasQuiz = quizFindings(source, r.ok, owner, at, findings, startLine);
      activeFindings(r, where, findings, startLine, hasQuiz);
    };
    if (!options) {
      findings.push({
        level: "error",
        message: `${at}: expected a single data="name" or shared="name" on a calculator, and at most one scenario="name", optionally followed by persist="false" or persist="opt-in"`,
        fix: "a scenario is a lowercase letter, then lowercase letters, digits or hyphens; in a block's first line it follows any data/shared option; only named site scenarios may add a literal persist option",
      });
      return;
    }
    if (options.memoryOnly && owner.collection !== "sites") {
      findings.push({ level: "error", message: `${at}: memory-only and opt-in calculators are only available on site pages` });
      return;
    }
    const data = options.selection;
    if (!data) {
      report(renderActiveSource(source), at);
    } else if (data.kind === "shared") {
      report(renderPublicBundle(owner, source, data.name), `${at} (shared ${data.name})`);
    } else if (owner.collection === "sites") {
      report(renderSiteDataset(owner.slug, source, data.name), `${at} (dataset ${data.name})`);
    } else {
      findings.push({ level: "error", message: `${at}: local datasets are only available on site pages` });
      return;
    }
    // The document is a file of its own, or its values come from one.
    if (startLine === undefined || data) for (const f of findings.slice(before)) f.otherFile = true;
  }
  /** Two calculators with one ID can't tell their saved values apart, so the page saves neither's. */
  function checkScenario(id: string | undefined, at: string, line: number | undefined) {
    if (id === undefined) return;
    if (scenarios.has(id)) {
      findings.push({
        level: "error",
        message: `${at}: scenario must be unique on a page; "${id}" is already used at line ${scenarios.get(id) || "?"}; give the newer calculator another name`,
      });
    } else {
      scenarios.set(id, line ?? 0);
    }
  }
  visit(tree, (node) => {
    const line = node.position?.start.line;
    if (node.type === "code") {
      if (node.lang === "active-md") {
        stats.calculators++;
        const fence = activeFence(node.meta);
        const at = `active-md block at line ${line ?? "?"}`;
        checkScenario(fence?.scenario, at, line);
        checkDocument(node.value, fence, at, line);
      } else if (node.lang === "selftest" && owner.collection === "offerings") {
        stats.selfTests++;
        try {
          parseSelfTest(node.value);
        } catch (e) {
          findings.push({
            level: "error",
            message: `selftest block at line ${line ?? "?"}: ${cleanMessage(e)}`,
            fix: "correct the block's YAML; each answer must repeat one of its choices",
          });
        }
      }
    } else if (node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") {
      if (stats.components && node.name && line !== undefined && !stats.components.has(node.name)) stats.components.set(node.name, line);
      if (node.name === "ActiveDocumentInline" && activeJsxOptions(node) === null) {
        findings.push({ level: "error", message: `ActiveDocumentInline at line ${line ?? "?"}: use a fenced active-md block for datasets, scenarios and memory-only options` });
      }
      if (node.name !== "ActiveDocument") return;
      stats.calculators++;
      const src = jsxAttribute(node, "source");
      const at = `<ActiveDocument source="${src ?? ""}"> at line ${line ?? "?"}`;
      const options = activeJsxOptions(node);
      checkScenario(options?.scenario, at, line);
      let text: string;
      try {
        text = readDocument(src ?? "");
      } catch (e) {
        // Missing or too large: a newer version of the content may have it right.
        const code = (e as NodeJS.ErrnoException | null)?.code;
        findings.push({
          level: "error",
          message: `${at}: could not load the file (${cleanMessage(e)})`,
          fix:
            code === "EFBIG"
              ? "make the file smaller, or split it into two calculators"
              : `check the name in source; the file must be in this ${owner.collection === "offerings" ? "course" : "site"}'s assets/ folder`,
          ...(code === "ENOENT" || code === "EFBIG" ? { otherFile: true as const } : {}),
        });
        return;
      }
      checkDocument(text, options, at);
    }
  });
}

/**
 * The pages that can show a module's live note: it is on the first page a viewer has. For the
 * course's team that is the first one of all; for students the first open one, and any page before
 * it once that opens. The module's own release doesn't matter: it holds for all its pages alike.
 */
export function liveNotePages<L extends ReleaseFields>(lessons: readonly L[], nowMs: number): L[] {
  const open = lessons.findIndex((l) => releaseState({}, l, nowMs).state === "open");
  return open < 0 ? [...lessons] : lessons.slice(0, open + 1);
}

/** A live note is part of the page that shows it, so the two share one set of calculator IDs. */
export function repeatedIdMessage(id: string, line: number, other: { line: number; file: string; what: string }): string {
  return `calculator at line ${line || "?"}: scenario must be unique on a page; "${id}" is already used at line ${other.line || "?"} of ${other.file}, ${other.what}; give the newer calculator another name`;
}

/**
 * MDX components mark the box they show instead of themselves on an authoring mistake (unknown video
 * or resource, bad quiz, unloadable calculator...) with `data-content-error="<Component>"`; students
 * see the same box. The content is plain text and inline markup, so the first closing tag of the
 * same name ends it.
 */
const CONTENT_ERROR_RE = /<(\w+)\b[^>]*\bdata-content-error="([^"]*)"[^>]*>([\s\S]*?)<\/\1>/g;
/** <Term> for a term glossary.yaml doesn't have: shown as plain text. */
const TERM_MISSING_RE = /<span data-term-missing="">([\s\S]*?)<\/span>/g;
/** A box about videos.yaml, resources.yaml or a file they name (VideoPlayer, ResourceLink). */
const REGISTRY_ERROR_RE = /^(?:Unknown (?:video|resource)|Local resource) /;
/** Boxes the page inspection already reports with line numbers (see inspectPage). */
const INSPECTED = new Set(["ActiveDocument", "SelfTest"]);

function htmlText(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

/** How a caller renders a compiled page, which depends on where it runs. */
export type PageRenderer = {
  /** The page's HTML. Errors are thrown, or collected in `errors` when rendering can go on. */
  render: (element: ReactElement, errors: unknown[]) => Promise<string>;
  /** What an error thrown while rendering means. */
  renderProblem: (e: unknown) => PageFinding;
};

/** Compile and render one page with the pipeline its route uses, then inspect it. */
export async function checkPage(
  compile: () => Promise<ReactElement>,
  inspect: (findings: PageFinding[], stats: PageStats) => void,
  stats: PageStats,
  { render, renderProblem }: PageRenderer
): Promise<PageFinding[]> {
  const findings: PageFinding[] = [];
  inspect(findings, stats);
  let element: ReactElement;
  try {
    element = await compile();
  } catch (e) {
    findings.push({
      level: "error",
      message: `MDX does not compile: ${cleanMessage(e)}`,
      fix: "look at that place for a tag that isn't closed, or a { or < meant as text (write \\{ or &lt;)",
    });
    return findings;
  }
  let html: string;
  const renderErrors: unknown[] = [];
  try {
    html = await render(element, renderErrors);
  } catch (e) {
    renderErrors.push(e);
    html = "";
  }
  if (renderErrors.length) {
    for (const e of renderErrors.filter((e, i) => renderErrors.findIndex((x) => cleanMessage(x) === cleanMessage(e)) === i)) {
      findings.push(renderProblem(e));
    }
    return findings;
  }
  // Every error box a component shows instead of itself. Calculator and self-test boxes are already
  // reported above with their lines, unless the inspection found none (e.g. <SelfTest> written by hand).
  const inspectedErrors = findings.some((f) => f.level === "error");
  for (const m of html.matchAll(CONTENT_ERROR_RE)) {
    const component = m[2]!;
    if (INSPECTED.has(component) && inspectedErrors) continue;
    const text = cleanMessage(htmlText(m[3]!));
    findings.push({
      level: "error",
      message: `${component || "component"} shows an error box: ${text}`,
      ...(REGISTRY_ERROR_RE.test(text) ? { otherFile: true as const } : {}),
    });
  }
  for (const m of html.matchAll(TERM_MISSING_RE)) {
    findings.push({ level: "warning", message: `<Term>${cleanMessage(htmlText(m[1]!))}</Term> is not in glossary.yaml (shown as plain text)` });
  }
  return findings;
}

/**
 * What the lesson page compiles: the file without a leading "# <title>" (stripDuplicateTitleHeading),
 * with the removed lines left blank so line numbers in messages still match the file.
 */
export function withoutTitleHeading(source: string, title: string): string {
  const stripped = stripDuplicateTitleHeading(source, title);
  if (stripped === source) return source;
  const before = source.split("\n");
  const after = stripped.split("\n");
  let i = 0;
  while (i < after.length && before[i] === after[i]) i++;
  return [...after.slice(0, i), ...Array<string>(before.length - after.length).fill(""), ...after.slice(i)].join("\n");
}
