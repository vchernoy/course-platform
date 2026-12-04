import { NextResponse, type NextRequest } from "next/server";
import { getCurrentUserEmail } from "@/lib/authz";
import { customerOfOffering, customerOfSite } from "@/lib/content-roots";
import { enrollmentsWritable, writeSubscriberRecord } from "@/lib/enrollment-writer";
import { kitSubscribe, kitTags } from "@/lib/kit";
import { isSafeSlug } from "@/lib/slug";
import { HONEYPOT_FIELD, subscribeReturnPath, validSubscriberEmail, type SubscribeState } from "@/lib/subscribe";

/**
 * "Notify me about the next class" (form on /p/<slug> and sites). Fields: `email` (ignored when
 * signed in: the verified account email is used), `offering` or `site` (decides the customer and
 * the topic), `topic` ("all" for any new class), `return`, and the hidden honeypot. No
 * confirmation email (owner's choice): signed-in emails are verified, bots are dropped by the
 * honeypot, and every Kit email carries an unsubscribe link. Only signed-in subscriptions get a copy
 * in the users repository (#89).
 */
export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (origin && origin !== request.nextUrl.origin) return new NextResponse("Forbidden", { status: 403 });
  const form = await request.formData().catch(() => null);
  if (!form) return new NextResponse("Bad request", { status: 400 });
  const back = (state: SubscribeState) => NextResponse.redirect(new URL(subscribeReturnPath(form.get("return"), state), request.nextUrl.origin), 303);

  // A bot filled the invisible field: pretend it worked, store nothing.
  if (String(form.get(HONEYPOT_FIELD) ?? "").trim()) return back("ok");

  const offering = String(form.get("offering") ?? "");
  const site = String(form.get("site") ?? "");
  const customer = offering && isSafeSlug(offering) ? customerOfOffering(offering) : site && isSafeSlug(site) ? customerOfSite(site) : null;
  if (!customer) return back("error");
  const topicRaw = String(form.get("topic") ?? (offering || "all"));
  const topic = topicRaw === "all" || isSafeSlug(topicRaw) ? topicRaw : "all";

  const accountEmail = await getCurrentUserEmail();
  const email = accountEmail ?? validSubscriberEmail(form.get("email"));
  if (!email) return back("invalid");

  try {
    const result = await kitSubscribe(customer, email, [kitTags.interested(topic)]);
    if (result === "disabled") return back("error");
    // Unsubscribed earlier (or never confirmed): Kit's API can't bring them back, so say so.
    if (result === "not-active") return back("inactive");
  } catch (e) {
    console.error(`[subscribe] ${customer} ${topic}: ${e instanceof Error ? e.message : String(e)}`);
    return back("error");
  }
  // Our own copy, best effort: Kit already has them. Signed-in (verified) emails only: an anonymous
  // form anyone can post in a loop must not spend the GitHub token that records payments (#89).
  if (accountEmail && enrollmentsWritable(customer)) {
    const source = offering ? `/p/${offering}` : `/s/${site}`;
    await writeSubscriberRecord(customer, { email, topic, source, subscribedAt: new Date().toISOString() }).catch((e) =>
      console.error(`[subscribe] copy for ${customer} ${topic}: ${e instanceof Error ? e.message : String(e)}`)
    );
  }
  return back("ok");
}
