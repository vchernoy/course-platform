/**
 * Courses on disk: loads offering.yaml and the lesson files, lists the courses, and finds a page in a
 * course's outline. What offering.yaml may say is in lib/offering-yaml.ts; its names are also
 * exported from here.
 */
import fs from "fs";
import path from "path";
import yaml from "yaml";
import { listCollectionSlugs, offeringDir, readContentFile } from "@/lib/content-roots";
import type { LessonMeta, ModuleMeta } from "@/lib/offering-lessons";
import { releaseState } from "@/lib/offering-release";
import { validateOfferingContent, type OfferingMeta, type OfferingVisibility } from "@/lib/offering-yaml";
import { parseYaml } from "@/lib/parse-yaml";
import { assertSafeSlug } from "@/lib/slug";

export type { RecordingsFrom } from "@/lib/offering-access-length";
export { CHECKOUT_CURRENCIES, formatMoney, type OfferingEnrollment } from "@/lib/offering-enrollment";
export type { LessonMeta, ModuleMeta } from "@/lib/offering-lessons";
export { validateOfferingContent, type CourseMeta, type OfferingFormat, type OfferingMeta, type OfferingSalesPage, type OfferingVisibility } from "@/lib/offering-yaml";

export function loadOffering(offeringSlug: string): OfferingMeta {
  assertSafeSlug("offeringSlug", offeringSlug);
  const dir = offeringDir(offeringSlug);
  if (!dir) {
    throw new Error(`Offering not found: ${offeringSlug} (no configured source has it)`);
  }
  const raw = parseYaml(readContentFile(path.join(/*turbopackIgnore: true*/ dir, "offering.yaml")));
  return validateOfferingContent(raw);
}

/** Treat missing visibility as private (safest default). */
export function effectiveOfferingVisibility(meta: OfferingMeta): OfferingVisibility {
  return meta.visibility ?? "private";
}

/** Whether the offering as a whole is open now (not `draft`, past its `opensAt`), #73. */
export function offeringReleased(meta: Pick<OfferingMeta, "draft" | "opensAt">, nowMs: number = Date.now()): boolean {
  return releaseState({}, { draft: meta.draft, opensAt: meta.opensAt }, nowMs).state === "open";
}

/** The landing's visibility allows a page at all (public or unlisted), whether or not it's open yet. */
export function hasOfferingLanding(meta: OfferingMeta): boolean {
  const v = effectiveOfferingVisibility(meta);
  return v === "public" || v === "unlisted";
}

/**
 * Whether `/p/[offeringSlug]` renders for everyone: public or unlisted, and open. Owners and editors
 * also see the landing of a draft or scheduled offering (see the page), never through this.
 */
export function isPublicOfferingLanding(meta: OfferingMeta, nowMs: number = Date.now()): boolean {
  return hasOfferingLanding(meta) && offeringReleased(meta, nowMs);
}

/** Offering slugs (folders with `offering.yaml`) across the public and private content roots. */
export function listOfferingSlugs(): string[] {
  return listCollectionSlugs("offerings");
}

export type LessonNavItem = {
  moduleSlug: string;
  lessonSlug: string;
  title: string;
};

export function getOrderedLessons(offering: OfferingMeta): LessonNavItem[] {
  const items: LessonNavItem[] = [];
  for (const mod of offering.modules) {
    for (const les of mod.lessons) {
      items.push({
        moduleSlug: mod.slug,
        lessonSlug: les.slug,
        title: les.title,
      });
    }
  }
  return items;
}

export function getLessonNeighbors(
  offering: OfferingMeta,
  lessonSlug: string
): { prev: LessonNavItem | null; next: LessonNavItem | null } {
  const items = getOrderedLessons(offering);
  const idx = items.findIndex((i) => i.lessonSlug === lessonSlug);
  if (idx === -1) return { prev: null, next: null };
  return {
    prev: idx > 0 ? items[idx - 1]! : null,
    next: idx < items.length - 1 ? items[idx + 1]! : null,
  };
}

export function findLessonMeta(
  offering: OfferingMeta,
  lessonSlug: string
): (LessonMeta & { moduleSlug: string }) | null {
  for (const mod of offering.modules) {
    const lesson = mod.lessons.find((l) => l.slug === lessonSlug);
    if (lesson) return { ...lesson, moduleSlug: mod.slug };
  }
  return null;
}

export function getLessonFilePath(
  offeringSlug: string,
  moduleSlug: string,
  lessonSlug: string
): string {
  const dir = offeringDir(offeringSlug);
  if (!dir) {
    throw new Error(`Offering not found: ${offeringSlug} (no configured source has it)`);
  }
  return path.join(/*turbopackIgnore: true*/ dir, moduleSlug, `${lessonSlug}.mdx`);
}

export function loadLessonSource(
  offeringSlug: string,
  moduleSlug: string,
  lessonSlug: string
): string {
  assertSafeSlug("offeringSlug", offeringSlug);
  assertSafeSlug("moduleSlug", moduleSlug);
  assertSafeSlug("lessonSlug", lessonSlug);
  const filePath = getLessonFilePath(offeringSlug, moduleSlug, lessonSlug);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Lesson file missing: ${filePath}`);
  }
  return readContentFile(filePath);
}

/** The module (live lesson) a page belongs to, and whether the page is that module's first. */
export function findLessonModule(
  offering: OfferingMeta,
  lessonSlug: string
): { module: ModuleMeta; index: number; isFirstPage: boolean } | null {
  for (let index = 0; index < offering.modules.length; index++) {
    const mod = offering.modules[index]!;
    const at = mod.lessons.findIndex((l) => l.slug === lessonSlug);
    if (at >= 0) return { module: mod, index, isFirstPage: at === 0 };
  }
  return null;
}

/** "3 lessons · 8 pages" (pages only when there are more pages than lessons). */
export function describeOfferingSize(offering: OfferingMeta): string {
  const lessons = offering.modules.length;
  const pages = offering.modules.reduce((n, m) => n + m.lessons.length, 0);
  const lessonPart = lessons === 1 ? "1 lesson" : `${lessons} lessons`;
  return pages > lessons ? `${lessonPart} · ${pages} pages` : lessonPart;
}

