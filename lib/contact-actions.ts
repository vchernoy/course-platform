"use server";

import { redirect } from "next/navigation";
import { canAdminMutateOffering, canAdminMutateSite } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { isQuestionId, isQuestionStatus } from "@/lib/questions";
import { customerOfSite } from "@/lib/content-roots";
import { loadContactMessages } from "@/lib/enrollment-records";
import { writeContactStatus } from "@/lib/enrollment-writer";
import { isSafeSlug } from "@/lib/slug";

/**
 * Owners and editors mark a contact-form message answered, closed, or new again: the site's, or (from
 * a course's Questions page, `offering`) the course's for a message about that course.
 */
export async function setContactStatusAction(formData: FormData): Promise<void> {
  const site = String(formData.get("site") ?? "");
  const offering = String(formData.get("offering") ?? "");
  const id = formData.get("id");
  const status = formData.get("status");
  if (!isSafeSlug(site) || (offering && !isSafeSlug(offering))) redirect("/admin");
  const back = offering ? `/admin/offerings/${offering}/questions` : `/admin/sites/${site}/messages`;
  const email = await getCurrentUserEmail();
  const customer = customerOfSite(site);
  if (!email || !customer || !isQuestionId(id) || !isQuestionStatus(status)) redirect("/admin");
  const allowed =
    canAdminMutateSite(email, site) ||
    // A course's team may answer the messages about their course, wherever the form is.
    Boolean(offering && canAdminMutateOffering(email, offering) && loadContactMessages(customer, { site }).some((m) => m.id === id && m.offering === offering));
  if (!allowed) redirect("/admin");
  let state = "saved";
  try {
    await writeContactStatus(customer, { id, site, status, at: new Date().toISOString(), by: email });
  } catch (e) {
    console.error(`[contact] ${site}: status of ${id} not saved: ${e instanceof Error ? e.message : "error"}`);
    state = "error";
  }
  redirect(`${back}?status=${state}#c-${id}`);
}
