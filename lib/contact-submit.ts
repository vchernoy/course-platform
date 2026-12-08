import { loadAdminsForCustomer } from "@/lib/admins";
import { sendAlert } from "@/lib/alerts";
import {
  cleanContactEmail,
  cleanContactName,
  cleanMessage,
  composeContactEmail,
  contactFormsInSource,
  siteRecipients,
  type ContactState,
} from "@/lib/contact";
import { contactThrottle, releaseContactThrottle, throttleStore } from "@/lib/contact-throttle";
import { customerOfOffering, customerOfSite } from "@/lib/content-roots";
import { enrollmentsWritable, writeContactMessage } from "@/lib/enrollment-writer";
import { loadOffering, type OfferingMeta } from "@/lib/offerings";
import { fallbackRecipient, sendQuestionEmail } from "@/lib/question-email";
import { helpRecipients } from "@/lib/questions";
import { sitePageViewFor, sitePageSourceOrNull } from "@/lib/site-page-load";
import { sitePageTitle } from "@/lib/site-page-meta";
import { currentSiteViewer } from "@/lib/site-viewer";
import { loadSite, type SiteMeta } from "@/lib/sites";
import { isSafeSlug } from "@/lib/slug";
import { HONEYPOT_FIELD } from "@/lib/subscribe";

/** The page a form is on, from the submitted `site` and `page`, or null when they aren't slugs. */
export function contactPagePath(site: unknown, page: unknown): string | null {
  if (typeof site !== "string" || !isSafeSlug(site)) return null;
  if (page === "index" || page === "" || page === undefined || page === null) return `/s/${site}`;
  return typeof page === "string" && isSafeSlug(page) ? `/s/${site}/${page}` : null;
}

/**
 * Handles one submit of a site's `<ContactForm>` (POST /api/contact). The message goes to the course
 * team (Help's recipients for the form's offering, else the site's owners) with the visitor as
 * reply-to; nothing is ever sent to the address the visitor typed. Order: cheap checks first, then
 * the page's visibility, then Redis limits, and only then GitHub (record) and Resend (email). Logs
 * hold slugs and ids only, never an email, a name, an IP address or the message.
 */
export async function submitContactForm(form: FormData, ctx: { ip: string | null; origin: string; now?: Date }): Promise<ContactState> {
  // A bot filled the invisible field: pretend it worked, store and send nothing.
  if (String(form.get(HONEYPOT_FIELD) ?? "").trim()) return "ok";

  const siteSlug = String(form.get("site") ?? "");
  const pageSlug = String(form.get("page") ?? "") || "index";
  if (!contactPagePath(siteSlug, pageSlug)) return "unavailable";
  let site: SiteMeta;
  try {
    site = loadSite(siteSlug);
  } catch {
    return "unavailable";
  }
  const customer = customerOfSite(siteSlug);
  if (!customer) return "unavailable";

  // Only for a page this visitor can read now, by the page's own rules: not a draft or scheduled page
  // (even for the team), not a private page they aren't shared on, not a locked group page.
  const now = ctx.now ?? new Date();
  const viewer = await currentSiteViewer(siteSlug);
  const hit = sitePageViewFor(siteSlug, site, pageSlug, viewer, now.getTime());
  if (!hit || hit.view.locked || hit.view.release.state !== "open") return "unavailable";
  const source = sitePageSourceOrNull(siteSlug, pageSlug);
  if (source === null) return "unavailable";
  // And only for a form the page really has: its offering comes from the page, not from the visitor.
  const forms = contactFormsInSource(source);
  const offeringSlug = String(form.get("offering") ?? "").trim() || undefined;
  if (!forms.includes(offeringSlug)) return "unavailable";
  let offering: OfferingMeta | undefined;
  if (offeringSlug) {
    if (!isSafeSlug(offeringSlug) || customerOfOffering(offeringSlug) !== customer) return "unavailable";
    try {
      offering = loadOffering(offeringSlug);
    } catch {
      return "unavailable";
    }
  }
  if (!enrollmentsWritable(customer)) return "unavailable";

  // Signed in: the verified account email (the form only shows it). Otherwise what they typed.
  const email = viewer.email ?? cleanContactEmail(form.get("email"));
  if (!email) return "invalid";
  const name = cleanContactName(form.get("name"));
  if ("error" in name) return "long";
  const cleaned = cleanMessage(form.get("message"));
  if ("error" in cleaned) return cleaned.error;

  // Limits before any GitHub call or email. Without Redis only signed-in visitors may write (their
  // daily limit is the write-once files); anonymous ones are asked to sign in.
  const at = now.toISOString();
  const store = throttleStore();
  if (!store && !viewer.email) return "signin";
  if (store) {
    const t = await contactThrottle(siteSlug, ctx.ip, email, at, store);
    if (t === "limit") return "limit";
    if (t === "error" && !viewer.email) return "error";
  }

  let written;
  try {
    written = await writeContactMessage(customer, {
      site: siteSlug,
      page: pageSlug,
      ...(offeringSlug ? { offering: offeringSlug } : {}),
      ...(name.name ? { name: name.name } : {}),
      email,
      verified: Boolean(viewer.email),
      message: cleaned.message,
      at,
    });
  } catch (e) {
    console.error(`[contact] ${siteSlug}/${pageSlug}: could not record a message: ${e instanceof Error ? e.message : "error"}`);
    if (store) await releaseContactThrottle(siteSlug, ctx.ip, email, at, store);
    return "error";
  }
  if (written.result === "limit") return "limit";

  const m = written.message;
  const admins = loadAdminsForCustomer(customer);
  // The same people Help sends "Something else" questions to; the site's owners without a course.
  const team = offeringSlug ? helpRecipients(offering?.help, admins, offeringSlug, "other") : siteRecipients(admins, siteSlug);
  const mail = composeContactEmail(m, {
    siteTitle: site.title,
    offeringTitle: offering?.title,
    pageTitle: sitePageTitle(site, pageSlug, source),
    siteOrigin: ctx.origin,
  });
  const sent = await sendQuestionEmail(customer, { ...mail, to: team.length ? team : [fallbackRecipient(customer)], replyTo: email });
  // Recorded either way (the admin inbox has it); tell the operator when the email didn't go out.
  if (sent === "failed") {
    await sendAlert({ title: "Contact message not emailed", details: { Site: siteSlug, Message: m.id, Where: "the admin inbox has it" } }).catch(() => undefined);
  }
  return "ok";
}
