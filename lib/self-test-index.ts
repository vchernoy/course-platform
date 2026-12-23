/**
 * Each lesson's self-tests, collected at build time (#332), so the course overview
 * (lib/offering-self-tests.ts) lists them without reading and parsing every lesson.
 *
 * scripts/build-asset-index.ts writes {@link SELF_TEST_INDEX_FILE} next to the asset index, and it
 * is read under the same rule (lib/asset-index.ts `usesPrebuiltIndex`): in production on Vercel,
 * for content that is fixed for the deployment. Everywhere else, and for a lesson the file lacks or
 * whose size no longer matches, the caller reads the lesson as before.
 *
 * The file lists every lesson, drafts and scheduled ones too, and stays on the server: who may see
 * a lesson is decided per request from the viewer's offering, never from here.
 */
import fs from "node:fs";
import path from "node:path";
import type { PluggableList } from "unified";
import { usesPrebuiltIndex } from "@/lib/asset-index";
import { offeringDir } from "@/lib/content-roots";
import { lessonRemarkPlugins, prepareLessonMdxSource } from "@/lib/mdx-lesson-compile";
import { selfTestsInSource } from "@/lib/mdx-self-test-blocks";
import { getLessonFilePath, loadLessonSource, loadOffering } from "@/lib/offerings";
import { isSelfTestId } from "@/lib/self-test-results";

export type PageSelfTest = ReturnType<typeof selfTestsInSource>[number];
/** `bytes`: the lesson file's size when it was indexed; another size means the entry is stale. */
type IndexedLesson = { bytes: number; tests: PageSelfTest[] };
/** Offering slug → `<module>/<lesson>` → its self-tests (an empty list when it has none). */
export type SelfTestIndexFile = { version: 1; offerings: Record<string, Record<string, IndexedLesson>> };

export const SELF_TEST_INDEX_FILE = path.join("generated", "self-test-index.json");

/** The self-tests of a lesson's source, found with the lesson's own parser. */
export function lessonSelfTests(offeringSlug: string, source: string): PageSelfTest[] {
  if (!source.includes("selftest")) return [];
  return selfTestsInSource(prepareLessonMdxSource(source, offeringSlug), [...lessonRemarkPlugins()] as PluggableList);
}

/** The index of these offerings, for the build. What can't be read is left out: the server then reads it itself. */
export function buildSelfTestIndex(offeringSlugs: readonly string[]): SelfTestIndexFile {
  const file: SelfTestIndexFile = { version: 1, offerings: {} };
  for (const slug of offeringSlugs) {
    let offering;
    try {
      offering = loadOffering(slug);
    } catch {
      continue;
    }
    const lessons: Record<string, IndexedLesson> = {};
    for (const mod of offering.modules) {
      for (const lesson of mod.lessons) {
        try {
          const tests = lessonSelfTests(slug, loadLessonSource(slug, mod.slug, lesson.slug));
          lessons[`${mod.slug}/${lesson.slug}`] = { bytes: fs.statSync(getLessonFilePath(slug, mod.slug, lesson.slug)).size, tests };
        } catch {
          // No such file, or one its page refuses to read.
        }
      }
    }
    file.offerings[slug] = lessons;
  }
  return file;
}

let loaded: { file: string; data: SelfTestIndexFile | null } | null = null;

/** The build's file, read once per process; null when it is missing or unreadable. */
function indexFile(): SelfTestIndexFile | null {
  const file = path.join(/*turbopackIgnore: true*/ process.cwd(), SELF_TEST_INDEX_FILE);
  if (loaded?.file === file) return loaded.data;
  let data: SelfTestIndexFile | null = null;
  try {
    const raw = JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ file, "utf8")) as SelfTestIndexFile;
    if (raw?.version === 1 && raw.offerings && typeof raw.offerings === "object") data = raw;
  } catch {
    // Missing or broken: the lessons are read instead.
  }
  loaded = { file, data };
  return data;
}

function isPageSelfTest(v: unknown): v is PageSelfTest {
  const t = v as Partial<PageSelfTest> | null;
  return Boolean(t) && isSelfTestId(t!.id) && typeof t!.title === "string" && Number.isInteger(t!.questions);
}

/**
 * Looks up an offering's lessons in the build's index: a lesson's self-tests, or null when the
 * lesson must be read instead (no index here, no entry, or a stale one).
 */
export function indexedSelfTests(offeringSlug: string): (moduleSlug: string, page: string) => PageSelfTest[] | null {
  const none = () => null;
  const data = usesPrebuiltIndex("offerings", offeringSlug) ? indexFile() : null;
  if (!data || !Object.hasOwn(data.offerings, offeringSlug)) return none;
  const lessons = data.offerings[offeringSlug];
  const dir = offeringDir(offeringSlug); // found once, not per lesson
  if (!dir || !lessons || typeof lessons !== "object") return none;
  return (moduleSlug, page) => {
    const key = `${moduleSlug}/${page}`;
    const entry = Object.hasOwn(lessons, key) ? lessons[key] : undefined;
    if (!Array.isArray(entry?.tests) || !entry.tests.every(isPageSelfTest)) return null;
    try {
      const { size } = fs.statSync(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ dir, moduleSlug, `${page}.mdx`));
      return size === entry.bytes ? entry.tests : null;
    } catch {
      return null;
    }
  };
}

/** Forget the loaded file (tests). */
export function clearSelfTestIndexCache(): void {
  loaded = null;
}
