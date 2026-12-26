"use server";

import { auth } from "@clerk/nextjs/server";
import { canViewOffering, getCurrentUserEmail, loadOfferingForViewer } from "@/lib/authz";
import type { PluggableList } from "unified";
import { logCourseUse } from "@/lib/course-log-visit";
import { logErrorText } from "@/lib/log-error";
import { lessonRemarkPlugins, prepareLessonMdxSource } from "@/lib/mdx-lesson-compile";
import { selfTestsInSource } from "@/lib/mdx-self-test-blocks";
import { loadLessonSource } from "@/lib/offerings";
import { dayNumber, isSelfTestId } from "@/lib/self-test-results";
import { saveSelfTestResult } from "@/lib/self-test-store";
import { isSafeSlug } from "@/lib/slug";

/**
 * Saves a student's score after "Check answers" (#18). Only for a signed-in person who may open the
 * offering, a page they can see, and a self-test that is on that page with that many questions.
 * The score is what the browser computed: these are self-tests, not exams.
 */
export async function saveSelfTestResultAction(input: { offering: string; page: string; id: string; score: number; total: number }): Promise<boolean> {
  const { offering, page, id, score, total } = input ?? ({} as typeof input);
  if (!isSafeSlug(offering) || !isSafeSlug(page) || !isSelfTestId(id)) return false;
  if (!Number.isInteger(score) || !Number.isInteger(total) || score < 0 || score > total || total < 1 || total > 50) return false;
  const { userId } = await auth();
  if (!userId || !(await canViewOffering(await getCurrentUserEmail(), offering))) return false;
  try {
    const { offering: viewer } = await loadOfferingForViewer(offering);
    const mod = viewer.modules.find((m) => m.lessons.some((l) => l.slug === page));
    if (!mod) return false;
    const test = selfTestsInSource(prepareLessonMdxSource(loadLessonSource(offering, mod.slug, page), offering), [...lessonRemarkPlugins()] as PluggableList).find((t) => t.id === id);
    if (!test || test.questions !== total) return false;
    await saveSelfTestResult(userId, offering, id, { score, total, day: dayNumber(Date.now()) });
    await logCourseUse(offering, { kind: "test", page, id, score, total });
    return true;
  } catch (e) {
    console.error(`[selftest] ${offering}: ${logErrorText(e)}`);
    return false;
  }
}
