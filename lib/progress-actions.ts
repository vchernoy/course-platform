"use server";

import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { canViewOffering, getCurrentUserEmail, loadOfferingForViewer } from "@/lib/authz";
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
  let pageSlugs: string[];
  try {
    const { offering: viewer } = await loadOfferingForViewer(offering);
    pageSlugs = viewer.modules.flatMap((m) => m.lessons.map((l) => l.slug));
  } catch {
    return;
  }
  if (!pageSlugs.includes(page)) return;
  try {
    await savePageDone(userId, offering, page, done, pageSlugs);
  } catch (e) {
    console.error(`[progress] ${offering}: ${e instanceof Error ? e.message : "save failed"}`);
    return;
  }
  revalidatePath(`/offerings/${offering}`, "layout");
  revalidatePath("/dashboard");
}
