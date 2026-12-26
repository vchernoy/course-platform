"use server";

import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { canViewOffering, getCurrentUserEmail, loadOfferingForViewer } from "@/lib/authz";
import { loadOffering } from "@/lib/offerings";
import { logCourseUse } from "@/lib/course-log-visit";
import { logErrorText } from "@/lib/log-error";
import { savePageDone } from "@/lib/progress-store";
import { isSafeSlug } from "@/lib/slug";

/**
 * "Mark as done" / "Done ✓" on a lesson page (#63). Only for a signed-in person who may open the
 * offering, and only for a page this viewer can see; anything else is ignored.
 */
export async function setPageDoneAction(formData: FormData): Promise<void> {
  const offering = String(formData.get("offering") ?? "");
  const page = String(formData.get("page") ?? "");
  const done = formData.get("done") === "1";
  if (!isSafeSlug(offering) || !isSafeSlug(page)) return;
  const { userId } = await auth();
  if (!userId) return;
  if (!(await canViewOffering(await getCurrentUserEmail(), offering))) return;
  const slugsOf = (o: { modules: { lessons: { slug: string }[] }[] }) => o.modules.flatMap((m) => m.lessons.map((l) => l.slug));
  let pageSlugs: string[];
  let hiddenSlugs: string[];
  try {
    const { offering: viewer } = await loadOfferingForViewer(offering);
    pageSlugs = slugsOf(viewer);
    hiddenSlugs = slugsOf(loadOffering(offering)).filter((slug) => !pageSlugs.includes(slug));
  } catch {
    return;
  }
  if (!pageSlugs.includes(page)) return;
  try {
    await savePageDone(userId, offering, page, done, pageSlugs, hiddenSlugs);
  } catch (e) {
    console.error(`[progress] ${offering}: ${logErrorText(e)}`);
    return;
  }
  if (done) await logCourseUse(offering, { kind: "done", page });
  revalidatePath(`/offerings/${offering}`, "layout");
  revalidatePath("/dashboard");
}
