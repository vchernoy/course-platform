import type { PluggableList } from "unified";
import { lessonRemarkPlugins, prepareLessonMdxSource } from "@/lib/mdx-lesson-compile";
import { selfTestsInSource } from "@/lib/mdx-self-test-blocks";
import type { ViewerOffering } from "@/lib/offering-release";
import { loadLessonSource } from "@/lib/offerings";
import type { SelfTestResult } from "@/lib/self-test-results";

type PageSelfTest = ReturnType<typeof selfTestsInSource>[number];
export type UnfinishedSelfTest = PageSelfTest & { page: string; pageTitle: string };

/**
 * Parsed pages, per server: content changes only with a deploy, and parsing every lesson on each
 * course page view would be slow. The source is compared, so a local edit shows at once.
 */
const parsed = new Map<string, { source: string; tests: PageSelfTest[] }>();

function pageSelfTests(offeringSlug: string, moduleSlug: string, page: string): PageSelfTest[] {
  let source: string;
  try {
    source = loadLessonSource(offeringSlug, moduleSlug, page);
  } catch {
    return []; // The page is "not found" then.
  }
  if (!source.includes("selftest")) return [];
  const key = `${offeringSlug}/${moduleSlug}/${page}`;
  const hit = parsed.get(key);
  if (hit?.source === source) return hit.tests;
  const tests = selfTestsInSource(prepareLessonMdxSource(source, offeringSlug), [...lessonRemarkPlugins()] as PluggableList);
  parsed.set(key, { source, tests });
  return tests;
}

/**
 * The self-tests without a saved score, in course order, each once (#294). `offering` is the
 * viewer's (loadOfferingForViewer), so a student's list has only pages open to them; for owners and
 * editors, pages students can't open yet are left out too.
 */
export function unfinishedSelfTests(offeringSlug: string, offering: ViewerOffering, results: Record<string, SelfTestResult>): UnfinishedSelfTest[] {
  const seen = new Set<string>();
  const out: UnfinishedSelfTest[] = [];
  for (const mod of offering.modules) {
    for (const lesson of mod.lessons) {
      if (lesson.release) continue;
      for (const t of pageSelfTests(offeringSlug, mod.slug, lesson.slug)) {
        // The id is a hash of the questions: the same self-test on two pages shares one score.
        if (seen.has(t.id) || Object.hasOwn(results, t.id)) continue;
        seen.add(t.id);
        out.push({ ...t, page: lesson.slug, pageTitle: lesson.title });
      }
    }
  }
  return out;
}
