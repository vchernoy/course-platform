import { clerkClient } from "@clerk/nextjs/server";
import { NextResponse, type NextRequest } from "next/server";
import { cleanName, firstNameOf } from "@/lib/account-name";
import { getCurrentPerson } from "@/lib/authz";
import { clientIp } from "@/lib/client-ip";
import { contactHashSecret, throttleStore } from "@/lib/contact-throttle";
import { customerOfOffering, customerOfSite } from "@/lib/content-roots";
import { enrollmentsWritable, writeSubscriberRecord } from "@/lib/enrollment-writer";
import { kitSubscribe, kitTags } from "@/lib/kit";
import { isKnownPerson, loadPersonNames, nameOf } from "@/lib/person-names";
import { isSafeSlug } from "@/lib/slug";
import { normalizeEmail } from "@/lib/students";
import { subscribeThrottle } from "@/lib/subscribe-throttle";
import { HONEYPOT_FIELD, subscribeReturnPath, validSubscriberEmail, type SubscribeState } from "@/lib/subscribe";

/**
 * "Notify me about the next class" (form on /p/<slug> and sites). Fields: `email` (ignored when
 * signed in: the verified account email is used), `name` (optional, also ignored when signed in: the
 * account's name is used), `offering` or `site` (decides the customer and
 * the topic), `topic` ("all" for any new class), `return`, and the hidden honeypot. No
 * confirmation email (owner's choice): signed-in emails are verified, bots are dropped by the
 * honeypot, and every Kit email carries an unsubscribe link. Only signed-in subscriptions get a copy
 * in the users repository (#89).
 *
 * Daily limits (lib/subscribe-throttle.ts) are checked before any Kit or GitHub call, the same way
 * as the contact form: per address, IP, account and customer. Without Redis only signed-in visitors
 * can subscribe, and a Redis error refuses everyone. A refused try gets the same "error" redirect as
 * any failure, whichever limit it hit. `topic` is "all" or the slug of one of the customer's offerings.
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
  // "all", or an offering of this customer; anything else counts as "all" (no tag of its own).
  const topic = topicRaw !== "all" && isSafeSlug(topicRaw) && customerOfOffering(topicRaw) === customer ? topicRaw : "all";

  const { email: accountEmail, name: accountName } = await getCurrentPerson();
  const email = accountEmail ?? validSubscriberEmail(form.get("email"));
  if (!email) return back("invalid");

  // Limits before any Kit or GitHub call. Without Redis (or a secret to hash its keys) anonymous
  // visitors can't subscribe; signed-in ones can (their topics and records are bounded below).
  // Redis configured but failing: nobody (fails closed).
  const secret = contactHashSecret();
  const store = secret ? throttleStore() : null;
  if (store && secret) {
    const t = await subscribeThrottle({ customer, ip: clientIp(request.headers), email, verified: Boolean(accountEmail) }, new Date().toISOString(), store, secret);
    if (t !== "ok") return back("error");
  } else if (!accountEmail) {
    return back("error");
  }

  try {
    const result = await kitSubscribe(
      customer,
      email,
      [kitTags.interested(topic)],
      accountEmail ? { firstNameIfNone: verifiedFirstName(customer, accountEmail, accountName) } : { newFirstName: await typedFirstName(customer, email, form.get("name")) }
    );
    if (result === "disabled") return back("error");
    // Unsubscribed earlier (or never confirmed): Kit's API can't bring them back. Only the signed-in
    // owner of the address is told; anyone else gets the same answer as for any other address.
    if (result === "not-active") return back(accountEmail ? "inactive" : "ok");
  } catch (e) {
    console.error(`[subscribe] ${customer} ${topic}: ${e instanceof Error ? e.message : String(e)}`);
    return back("error");
  }
  // Our own copy, best effort: Kit already has them. Signed-in (verified) emails only: an anonymous
  // form anyone can post in a loop must not spend the GitHub token that records payments (#89).
  if (accountEmail && enrollmentsWritable(customer)) {
    const source = offering ? `/p/${offering}` : `/s/${site}`;
    await writeSubscriberRecord(customer, { email, ...(accountName ? { name: accountName } : {}), topic, source, subscribedAt: new Date().toISOString() }).catch((e) =>
      console.error(`[subscribe] copy for ${customer} ${topic}: ${e instanceof Error ? e.message : String(e)}`)
    );
  }
  return back("ok");
}

/** How long to wait for Clerk about a typed name; the sign-up then goes on without the name. */
const ACCOUNT_LOOKUP_MS = 2_500;

/** The first name for a signed-in person: from their best known name (lib/person-names.ts), else their account's. */
function verifiedFirstName(customer: string, email: string, accountName: string | undefined): string | undefined {
  return firstNameOf(nameOf(loadPersonNames(customer, accountName ? [{ email, name: accountName }] : []), email));
}

/**
 * The first name someone signed out typed, unless the address belongs to a person with an account or
 * a place in the customer's records: anyone can type anyone's email, and the name would greet its
 * owner in our emails. When that can't be checked in time, no name (the sign-up itself goes on).
 * Both are always looked up, so the answer takes the same time for either.
 */
async function typedFirstName(customer: string, email: string, raw: unknown): Promise<string | undefined> {
  const first = firstNameOf(cleanName(raw));
  if (!first) return undefined;
  try {
    const known = isKnownPerson(customer, email);
    const account = await hasAccount(email);
    return known || account ? undefined : first;
  } catch {
    return undefined;
  }
}

/** Whether Clerk has an account with this address. Throws when it fails or doesn't answer in time. */
async function hasAccount(email: string): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Clerk took too long")), ACCOUNT_LOOKUP_MS);
  });
  const lookup = async () => (await (await clerkClient()).users.getUserList({ emailAddress: [normalizeEmail(email)], limit: 1 })).data.length > 0;
  try {
    return await Promise.race([lookup(), late]);
  } finally {
    clearTimeout(timer);
  }
}
