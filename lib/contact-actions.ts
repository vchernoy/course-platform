"use server";

import { redirect } from "next/navigation";
import { getCurrentUserEmail } from "@/lib/authz";
import { canAdminActOnContact } from "@/lib/contact-access";
import { isQuestionId, isQuestionStatus } from "@/lib/questions";
import { customerOfSite } from "@/lib/content-roots";
import { writeContactStatus } from "@/lib/enrollment-writer";
import { pushLive } from "@/lib/live-store";
import { isSafeSlug } from "@/lib/slug";
import { contactMessagesNow } from "@/lib/threads";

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
  // A course's team may answer the messages about their course, wherever the form is.
  const message = offering ? (await contactMessagesNow(customer, { site })).find((m) => m.id === id) : undefined;
  if (!canAdminActOnContact(email, site, offering || undefined, message)) redirect("/admin");
  let state = "saved";
  try {
    const event = { id, site, status, at: new Date().toISOString(), by: email };
    await writeContactStatus(customer, event);
    await pushLive("contact:st", site, event);
  } catch (e) {
    console.error(`[contact] ${site}: status of ${id} not saved: ${e instanceof Error ? e.message : "error"}`);
    state = "error";
  }
  redirect(`${back}?status=${state}&to=${id}#c-${id}`);
}
