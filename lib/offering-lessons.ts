/**
 * The lessons of a course and their pages, as offering.yaml lists them.
 *
 * Two spellings of the same structure: `lessons:` → `pages:` (what students see), or the original
 * `modules:` → `lessons:`. Internally a ModuleMeta is one lesson and its `lessons` are its pages.
 * Errors name the keys that the file uses.
 */
import { isIsoCalendarDate } from "@/lib/dates";
import { LIVE_KEYS, parseLiveSession, parseSessionDuration, type LiveSession } from "@/lib/live-sessions";
import { parseReleaseFields, type ReleaseFields } from "@/lib/offering-release";
import { RESERVED_LESSON_SLUGS, RESERVED_PAGE_SLUGS } from "@/lib/reserved-slugs";
import { isSafeSlug } from "@/lib/slug";
import { definedFields, requireObject, requireText } from "@/lib/yaml-fields";
import type { KnownKeys } from "@/lib/yaml-keys";

export type LessonMeta = { slug: string; title: string } & ReleaseFields;
/**
 * A module is one live lesson (e.g. one Zoom session); its `lessons` are the topic pages.
 * Optional fields describe the live session itself.
 */
export type ModuleMeta = ReleaseFields & {
  slug: string;
  title: string;
  lessons: LessonMeta[];
  /** Session date, YYYY-MM-DD. */
  date?: string;
  /**
   * Optional heading that groups consecutive lessons, e.g. "Module 1 · Stocks and bonds" (YAML key
   * `module:`). Lessons with the same value next to each other appear under one heading.
   */
  group?: string;
  /** The lesson's live session (lib/live-sessions.ts). Zoom details are stripped before reaching the browser. */
  live?: LiveSession;
  /** One or two sentences shown on the course overview. */
  description?: string;
  /** Asset id in videos.yaml: the session recording, shown at the top of the module's first page. */
  video?: string;
};

const FILE = "offering.yaml";

function prefix(msg: string) {
  return `${FILE}: ${msg}`;
}

type OutlineKeys = ["lessons", "pages"] | ["modules", "lessons"];

/** The file's keys for the list of lessons and for the pages of each. */
export function outlineKeys(o: Record<string, unknown>): OutlineKeys {
  return "lessons" in o ? ["lessons", "pages"] : ["modules", "lessons"];
}

const PAGE_KEYS: KnownKeys<keyof LessonMeta> = { name: "a page", keys: { slug: true, title: true, draft: true, opensAt: true } };

/** A lesson's own keys: those of ModuleMeta, whose `group` is `module` in the file. */
const LESSON_KEYS: KnownKeys<Exclude<keyof ModuleMeta, "lessons" | "group"> | "module">["keys"] = {
  slug: true,
  title: true,
  module: true,
  description: true,
  date: true,
  draft: true,
  opensAt: true,
  live: LIVE_KEYS,
  video: true,
};

/** The keys of one lesson, in the file's spelling. */
export function lessonKeys([top, inner]: OutlineKeys): KnownKeys {
  return { name: top === "lessons" ? "a lesson" : "a module", keys: { ...LESSON_KEYS, [inner]: PAGE_KEYS } };
}

/** The course's lessons, from the whole parsed file: the two spellings, and `opensBeforeLive`. */
export function parseLessons(o: Record<string, unknown>): ModuleMeta[] {
  if ("lessons" in o && "modules" in o) {
    throw new Error(prefix('use either "lessons" (with "pages") or "modules" (with "lessons"), not both'));
  }
  const [top, inner] = outlineKeys(o);
  const rows = o[top];
  if (rows === undefined) throw new Error(prefix('"lessons" is required'));
  if (!Array.isArray(rows)) throw new Error(prefix(`"${top}" must be an array`));
  if (rows.length === 0) {
    throw new Error(prefix(`"${top}" must contain at least one ${top === "modules" ? "module" : "lesson"}`));
  }
  // Array.from, here and below: map would skip a hole in the array, and the result would have it too.
  const modules = Array.from(rows, (row: unknown, i) => parseModule(row, `${top}[${i}]`, inner));
  return openBeforeLive(modules, o.opensBeforeLive);
}

/** `where` names the lesson in errors, e.g. "lessons[2]"; `inner` is the file's key for its pages. */
function parseModule(raw: unknown, where: string, inner: string): ModuleMeta {
  const m = requireObject(raw, where, FILE);
  // The first problem is the one reported, so the fields are checked in this order.
  return definedFields<ModuleMeta>({
    slug: parseSlug(m.slug, `${where}.slug`, RESERVED_LESSON_SLUGS),
    title: requireText(m.title, `${where}.title`, FILE),
    lessons: parsePages(m[inner], where, inner),
    ...parseReleaseFields(m, where),
    date: parseSessionDate(m.date, `${where}.date`),
    description: m.description === undefined ? undefined : requireText(m.description, `${where}.description`, FILE),
    video: parseVideoId(m.video, `${where}.video`),
    group: parseGroup(m.module, `${where}.module`),
    live: m.live === undefined ? undefined : parseLiveSession(m.live, `${where}.live`),
  });
}

function parsePages(rows: unknown, where: string, inner: string): LessonMeta[] {
  if (rows === undefined) throw new Error(prefix(`${where} is missing "${inner}"`));
  if (!Array.isArray(rows)) throw new Error(prefix(`${where}.${inner} must be an array`));
  if (rows.length === 0) throw new Error(prefix(`${where}.${inner} must contain at least one page`));
  return Array.from(rows, (row: unknown, i) => parsePage(row, `${where}.${inner}[${i}]`));
}

function parsePage(raw: unknown, where: string): LessonMeta {
  const l = requireObject(raw, where, FILE);
  return {
    slug: parseSlug(l.slug, `${where}.slug`, RESERVED_PAGE_SLUGS),
    title: requireText(l.title, `${where}.title`, FILE),
    ...parseReleaseFields(l, where),
  };
}

function parseSlug(raw: unknown, where: string, reserved: readonly string[]): string {
  const slug = requireText(raw, where, FILE);
  if (!isSafeSlug(slug)) throw new Error(prefix(`${where} has invalid format: ${JSON.stringify(slug)}`));
  // Such a page or lesson could never be opened, or its text would stand in for something else.
  if (reserved.includes(slug)) throw new Error(prefix(`${where} "${slug}" is used by the course itself; choose another`));
  return slug;
}

function parseSessionDate(raw: unknown, where: string): string | undefined {
  if (raw === undefined) return undefined;
  // YAML parses unquoted 2027-01-10 as a Date; accept both forms.
  const date = raw instanceof Date ? raw.toISOString().slice(0, 10) : typeof raw === "string" ? raw.trim() : "";
  if (!isIsoCalendarDate(date)) throw new Error(prefix(`${where} must be a real date, YYYY-MM-DD`));
  return date;
}

function parseVideoId(raw: unknown, where: string): string | undefined {
  if (raw === undefined) return undefined;
  const video = typeof raw === "string" ? raw.trim() : "";
  if (!isSafeSlug(video)) throw new Error(prefix(`${where} must be an asset id from videos.yaml`));
  return video;
}

function parseGroup(raw: unknown, where: string): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error(prefix(`${where} must be a non-empty string (a heading that groups lessons)`));
  }
  return raw.trim().slice(0, 120);
}

/**
 * `opensBeforeLive: 1h`: a lesson with a live session and no opensAt of its own opens that long
 * before the session starts. An explicit opensAt (or draft) on the lesson wins.
 */
function openBeforeLive(modules: ModuleMeta[], raw: unknown): ModuleMeta[] {
  if (raw === undefined) return modules;
  const lead = raw === 0 || raw === "0" ? 0 : parseSessionDuration(raw);
  if (lead === null) throw new Error(prefix('"opensBeforeLive" must be like 1h, 30m or 0'));
  return modules.map((mod) =>
    mod.live && mod.opensAt === undefined ? { ...mod, opensAt: new Date(mod.live.startMs - lead * 60_000).toISOString() } : mod
  );
}

/**
 * A page is found by its slug alone, whichever lesson it is in, so a second one with the same slug
 * could never be opened. Pages of a second lesson with the same slug could be, but their files were in
 * one folder with the first lesson's, and what is looked up by the lesson's own slug, such as the live
 * session, was the first one's. The two are looked up apart, so a lesson and a page may share a slug.
 */
export function refuseRepeatedSlugs(modules: readonly ModuleMeta[], [top, inner]: OutlineKeys): void {
  const lessons = new Map<string, string>();
  const pages = new Map<string, string>();
  const add = (seen: Map<string, string>, slug: string, where: string, rule: string) => {
    const first = seen.get(slug);
    if (first) throw new Error(prefix(`${where}.slug "${slug}" is already the slug of ${first}; ${rule}`));
    seen.set(slug, where);
  };
  for (const [i, mod] of modules.entries()) {
    const where = `${top}[${i}]`;
    add(lessons, mod.slug, where, `each ${top === "modules" ? "module" : "lesson"} of a course needs its own`);
    for (const [j, page] of mod.lessons.entries()) {
      add(pages, page.slug, `${where}.${inner}[${j}]`, "each page of a course needs its own, whichever lesson it is in");
    }
  }
}
