import { loadAdminsForCustomer } from "@/lib/admins";
import { sendAlert } from "@/lib/alerts";
import {
  cleanContactEmail,
  cleanContactName,
  cleanMessage,
  composeContactEmail,
  contactMonthDir,
  contactPagePath,
  STORED_CUSTOMER_DAILY_LIMIT,
  STORED_SITE_DAILY_LIMIT,
  siteRecipients,
  type ContactState,
} from "@/lib/contact";
import { contactFormsInPage } from "@/lib/contact-forms";
import { contactHashSecret, contactThrottle, releaseContactThrottle, throttleStore } from "@/lib/contact-throttle";
import { customerOfOffering, customerOfSite } from "@/lib/content-roots";
import { countFilesWithPrefix, enrollmentsWritable, writeContactMessage } from "@/lib/enrollment-writer";
import { threadReplyTo } from "@/lib/inbound-email";
import { pushLive } from "@/lib/live-store";
import { loadOffering, type OfferingMeta } from "@/lib/offerings";
import { fallbackRecipient, sendQuestionEmail } from "@/lib/question-email";
import { helpRecipients } from "@/lib/questions";
import { sitePageViewFor, sitePageSourceOrNull } from "@/lib/site-page-load";
import { sitePageTitle } from "@/lib/site-page-meta";
import { currentSiteViewer } from "@/lib/site-viewer";
import { listSiteSlugs, loadSite, type SiteMeta } from "@/lib/sites";
import { isStrictEmail } from "@/lib/email-address";
import { isSafeSlug } from "@/lib/slug";
import { HONEYPOT_FIELD } from "@/lib/subscribe";

/**
 * Handles one submit of a site's `<ContactForm>` (POST /api/contact). The message goes to the course
 * team (Help's recipients for the form's offering, else the site's owners) with the visitor as
 * reply-to; nothing is ever sent to the address the visitor typed. Order: cheap checks first, then
 * the page's visibility, the input, Redis limits, the page's forms (parsed MDX), the stored daily
 * cap, and only then GitHub (record) and Resend (email). Logs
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
  const offeringSlug = String(form.get("offering") ?? "").trim() || undefined;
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
  const verified = Boolean(viewer.email);
  const email = viewer.email ?? cleanContactEmail(form.get("email"));
  // Even an account's address must be a strict single address: it becomes the reply-to and a link.
  if (!email || !isStrictEmail(email)) return "invalid";
  const name = cleanContactName(form.get("name"));
  if ("error" in name) return "long";
  // Signed in and left empty: the name on their account.
  const givenName = name.name ?? (verified ? viewer.name : undefined);
  const cleaned = cleanMessage(form.get("message"));
  if ("error" in cleaned) return cleaned.error;

  // Redis limits before parsing the page or any GitHub call or email. Without Redis (or a secret to
  // hash its keys) only signed-in visitors may write; anonymous ones are asked to sign in. A Redis
  // error refuses anonymous visitors and leaves signed-in ones to the stored cap below.
  const at = now.toISOString();
  const secret = contactHashSecret();
  const store = secret ? throttleStore() : null;
  if (!store && !verified) return "signin";
  const who = { site: siteSlug, customer, ip: ctx.ip, email, verified };
  let holding = false;
  if (store && secret) {
    const t = await contactThrottle(who, at, store, secret);
    if (t === "limit") return "limit";
    if (t === "error" && !verified) return "error";
    holding = t === "ok";
  }
  const giveBack = async () => {
    if (holding && store && secret) await releaseContactThrottle(who, at, store, secret);
  };

  // Only for a form the page really has (read from its parsed MDX): the offering comes from the
  // page, not from the visitor.
  const forms = await contactFormsInPage(siteSlug, source);
  if (!forms?.includes(offeringSlug)) {
    await giveBack();
    return "unavailable";
  }

  // The cap that needs no Redis: today's stored messages of this site and of the customer's sites.
  const day = at.slice(0, 10).replace(/-/g, "");
  const siteDir = contactMonthDir(siteSlug, at);
  const otherDirs = listSiteSlugs()
    .filter((s) => s !== siteSlug && customerOfSite(s) === customer)
    .map((s) => contactMonthDir(s, at));
  const siteCount = await countFilesWithPrefix(customer, [siteDir], day);
  const otherCount = siteCount === null || siteCount >= STORED_SITE_DAILY_LIMIT ? 0 : await countFilesWithPrefix(customer, otherDirs, day);
  if (siteCount === null || otherCount === null) {
    console.error(`[contact] ${siteSlug}: could not count today's messages`);
    await giveBack();
    return "error";
  }
  if (siteCount >= STORED_SITE_DAILY_LIMIT || siteCount + otherCount >= STORED_CUSTOMER_DAILY_LIMIT) {
    console.error(`[contact] ${siteSlug}: daily cap of stored messages reached`);
    await giveBack();
    return "limit";
  }

  let written;
  try {
    written = await writeContactMessage(customer, {
      site: siteSlug,
      page: pageSlug,
      ...(offeringSlug ? { offering: offeringSlug } : {}),
      ...(givenName ? { name: givenName } : {}),
      email,
      verified,
      message: cleaned.message,
      at,
    });
  } catch (e) {
    console.error(`[contact] ${siteSlug}/${pageSlug}: could not record a message: ${e instanceof Error ? e.message : "error"}`);
    await giveBack();
    return "error";
  }
  if (written.result === "limit") {
    // Nothing recorded: the try holds no slot of the other limits.
    await giveBack();
    return "limit";
  }

  const m = written.message;
  // Recorded: the instant copy shows it in the admin before the next deploy.
  await pushLive("contact:m", siteSlug, m);
  const admins = loadAdminsForCustomer(customer);
  // The same people Help sends "Something else" questions to; the site's owners without a course.
  const team = offeringSlug ? helpRecipients(offering?.help, admins, offeringSlug, "other") : siteRecipients(admins, siteSlug);
  const mail = composeContactEmail(m, {
    siteTitle: site.title,
    offeringTitle: offering?.title,
    pageTitle: sitePageTitle(site, pageSlug, source),
    siteOrigin: ctx.origin,
  });
  // Reply-to the conversation when replies by email are set up (lib/inbound-email.ts), else the visitor.
  const replyTo = threadReplyTo({ customer, kind: "contact", scope: siteSlug, id: m.id, audience: "team" }, email);
  const sent = await sendQuestionEmail(customer, { ...mail, to: team.length ? team : [fallbackRecipient(customer)], replyTo });
  // Recorded either way (the admin inbox has it); tell the operator when the email didn't go out.
  if (sent === "failed") {
    await sendAlert({ title: "Contact message not emailed", details: { Site: siteSlug, Message: m.id, Where: "the admin inbox has it" } }).catch(() => undefined);
  }
  return "ok";
}
