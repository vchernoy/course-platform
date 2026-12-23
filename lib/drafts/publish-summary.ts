/**
 * What publishing a draft will change, shown to the owner before they confirm it (server actions
 * in lib/draft-lesson-actions.ts and lib/draft-site-actions.ts, components/admin/PublishDialog.tsx).
 * `sourceHash` and `publishedHash` name exactly what was compared: the publish that follows sends
 * them back, and nothing is published when either has changed since.
 */
import { createProcessor } from "@mdx-js/mdx";
import type { Heading, Root } from "mdast";
import type { PluggableList } from "unified";
import { visit } from "unist-util-visit";
import type { PublishCheckResult } from "@/lib/drafts/publish-check";
import { hashPublishedMdxSource } from "@/lib/drafts/source-hash";
import { activeFence } from "@/lib/mdx-active-blocks";

export type LineChanges = {
  added: number;
  removed: number;
  /** The texts differ too much to compare line by line: the numbers are the most it can be. */
  atMost?: true;
};

export type CalculatorChange = {
  change: "added" | "changed" | "removed";
  /** The heading it is under, its scenario, or its file. */
  name: string;
  /** In the draft, or for a removed one in the published file. */
  line: number;
};

export type PublishSummary = {
  title: string;
  /** The published file this replaces. */
  file: string;
  /** The GitHub repository the change is committed to, or null when the file is written on this server. */
  repo: string | null;
  lines: LineChanges;
  /** Null when either text has a syntax error, so its calculators can't be told. */
  calculators: CalculatorChange[] | null;
  /** Null when the content check could not run. Errors stop the publish. */
  check: { errors: string[]; warnings: string[] } | null;
  sourceHash: string;
  publishedHash: string;
  /** The draft's text, when it isn't the one the owner has on the page (`seenSourceHash`). */
  source?: string;
};

/** Beyond this many changed lines the count isn't worth the time. */
const MAX_LINE_CHANGES = 5000;

function linesOf(text: string): string[] {
  // The editor's textarea turns Windows line breaks into plain ones: not a change to a reader.
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** Lines added and removed, as a diff counts them (Myers' algorithm, without keeping the script). */
export function lineChanges(before: string, after: string): LineChanges {
  let a = linesOf(before);
  let b = linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  a = a.slice(start, a.length - end);
  b = b.slice(start, b.length - end);
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, MAX_LINE_CHANGES);
  // furthest[mid + k]: how far into `a` the diagonal k = x - y gets with the changes made so far.
  const mid = max + 1;
  const furthest = new Int32Array(2 * max + 3);
  for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && furthest[mid + k - 1]! < furthest[mid + k + 1]!);
      let x = down ? furthest[mid + k + 1]! : furthest[mid + k - 1]! + 1;
      while (x < n && x - k < m && a[x] === b[x - k]) x++;
      furthest[mid + k] = x;
      if (x >= n && x - k >= m) return { added: (d + m - n) / 2, removed: (d + n - m) / 2 };
    }
  }
  return { added: m, removed: n, atMost: true };
}

function headingText(heading: Heading): string {
  let text = "";
  visit(heading, (node) => {
    if (node.type === "text" || node.type === "inlineCode") text += node.value;
  });
  return text.trim();
}

type Calculator = {
  name: string;
  line: number;
  /** Its ID, which saved values belong to: it stays the same calculator while it keeps that. */
  scenario?: string;
  /** The calculator is in a file of its own. */
  file?: string;
  content: string;
};

/** The page's calculators in order, found with its own parser; null when it has a syntax error. */
function calculatorsOf(source: string, remarkPlugins: PluggableList): Calculator[] | null {
  let tree: Root;
  try {
    tree = createProcessor({ format: "mdx", remarkPlugins }).parse(source.replace(/\r\n/g, "\n")) as Root;
  } catch {
    return null;
  }
  const found: Calculator[] = [];
  let heading: string | null = null;
  visit(tree, (node) => {
    const line = node.position?.start.line ?? 1;
    if (node.type === "heading") {
      heading = headingText(node) || null;
    } else if (node.type === "code" && node.lang === "active-md") {
      const scenario = activeFence(node.meta)?.scenario;
      found.push({
        name: scenario ?? heading ?? "Calculator",
        line,
        ...(scenario ? { scenario } : {}),
        content: `${node.meta ?? ""}\n${node.value}`,
      });
    } else if ((node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") && node.name === "ActiveDocument") {
      const attributes = node.attributes.flatMap((a) => (a.type === "mdxJsxAttribute" ? [`${a.name}=${typeof a.value === "string" ? a.value : ""}`] : []));
      const value = (name: string) => attributes.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
      const file = value("source") ?? "";
      const scenario = value("scenario");
      const name = file.split("/").at(-1) || "Calculator";
      // One file can be on a page more than once, each time with an ID of its own.
      found.push({ name: scenario ? `${name}, ${scenario}` : name, line, ...(scenario ? { scenario } : {}), file, content: attributes.sort().join("\n") });
    }
  });
  return found;
}

/** How much two calculators have in common, 0 to 1, by their lines (the calc fence is in every one). */
function similarity(a: string, b: string): number {
  const lines = (s: string) => s.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("```"));
  const left = lines(a);
  const right = lines(b);
  const counts = new Map<string, number>();
  for (const l of left) counts.set(l, (counts.get(l) ?? 0) + 1);
  let common = 0;
  for (const l of right) {
    const c = counts.get(l) ?? 0;
    if (c > 0) {
      common++;
      counts.set(l, c - 1);
    }
  }
  return left.length + right.length === 0 ? 1 : (2 * common) / (left.length + right.length);
}

/**
 * Calculators added, changed and removed. Moving one isn't a change. One keeps its place by its ID,
 * then, unless both have an ID, by its file. One without a name of its own counts as changed, rather
 * than removed and added, when it keeps a good part of its lines.
 */
export function calculatorChanges(before: string, after: string, remarkPlugins: PluggableList): CalculatorChange[] | null {
  const old = calculatorsOf(before, remarkPlugins);
  const now = calculatorsOf(after, remarkPlugins);
  if (!old || !now) return null;
  const changes: CalculatorChange[] = [];
  const take = (c: Calculator, same: (o: Calculator) => boolean) => {
    const i = old.findIndex(same);
    if (i < 0) return false;
    old.splice(i, 1);
    now.splice(now.indexOf(c), 1);
    return true;
  };
  for (const c of [...now]) take(c, (o) => o.scenario === c.scenario && o.file === c.file && o.content === c.content);
  const changed = (c: Calculator) => changes.push({ change: "changed", name: c.name, line: c.line });
  for (const c of [...now]) if (c.scenario && take(c, (o) => o.scenario === c.scenario)) changed(c);
  for (const c of [...now]) if (c.file !== undefined && take(c, (o) => o.file === c.file && !(o.scenario && c.scenario))) changed(c);
  // The rest by likeness, the most alike first.
  const pairs = now
    .flatMap((c) => old.map((o) => ({ c, o, like: c.file !== undefined || o.file !== undefined ? 0 : similarity(o.content, c.content) })))
    .filter((p) => p.like >= 0.4)
    .sort((a, b) => b.like - a.like);
  for (const { c, o } of pairs) if (now.includes(c) && take(c, (x) => x === o)) changed(c);
  for (const c of now) changes.push({ change: "added", name: c.name, line: c.line });
  changes.sort((a, b) => a.line - b.line);
  for (const o of old) changes.push({ change: "removed", name: o.name, line: o.line });
  return changes;
}

export async function summarizePublish(p: {
  title: string;
  file: string;
  repo: string | null;
  published: string;
  draft: string;
  remarkPlugins: PluggableList;
  check: (source: string) => Promise<PublishCheckResult>;
  /** Hash of the draft text the owner has on the page, when they read it there. */
  seenSourceHash?: string;
}): Promise<PublishSummary> {
  let check: PublishSummary["check"] = null;
  try {
    const { found } = await p.check(p.draft);
    check = found;
  } catch (e) {
    // As in publishing (lib/drafts/publish-local.ts): a check that breaks says nothing about the page.
    console.error(`[publish] content check: ${e instanceof Error ? e.message : String(e)}`);
  }
  const sourceHash = hashPublishedMdxSource(p.draft);
  return {
    title: p.title,
    file: p.file,
    repo: p.repo,
    lines: lineChanges(p.published, p.draft),
    calculators: calculatorChanges(p.published, p.draft, p.remarkPlugins),
    check,
    sourceHash,
    publishedHash: hashPublishedMdxSource(p.published),
    ...(p.seenSourceHash !== undefined && p.seenSourceHash !== sourceHash ? { source: p.draft } : {}),
  };
}
