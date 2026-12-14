/**
 * "Your messages" (#266): a signed-in person's own conversations from site contact forms
 * (`<ContactForm />`), across every customer's sites. The visitor never had a page for them; once
 * they have an account with the same address, they read and answer them here.
 *
 * Which messages: the message's address must be one of the account's **verified** addresses
 * (lib/verified-email.ts accountEmails), and the message must be one the owner of that address
 * already has, or wrote:
 * - sent signed in (`verified: true`): they wrote it themselves; or
 * - answered by the team at least once: the team's reply, with the message quoted, was emailed to
 *   that address (lib/reply-core.ts deliverContactReply).
 * A message someone typed with another person's address and the team never answered was never sent
 * to that address, so it stays hidden from its owner too.
 */
import type { ContactWithStatus } from "@/lib/contact";
import { customerOfSite } from "@/lib/content-roots";
import type { Reply } from "@/lib/replies";
import { listSiteSlugs } from "@/lib/sites";
import { normalizeEmail } from "@/lib/students";
import { contactMessagesNow, contactRepliesNow } from "@/lib/threads";

export type MyThread = { message: ContactWithStatus; replies: Reply[] };

/** Whether the owner of `emails` (verified account addresses) may see this message and its replies. */
export function visibleToOwner(m: Pick<ContactWithStatus, "email" | "verified">, replies: readonly Pick<Reply, "from">[], emails: readonly string[]): boolean {
  const mine = new Set(emails.map(normalizeEmail));
  if (!mine.has(normalizeEmail(m.email))) return false;
  return m.verified === true || replies.some((r) => r.from === "team");
}

/** When the conversation last moved: its newest reply, else the message. */
export function lastActivity(t: MyThread): string {
  return t.replies.reduce((at, r) => (r.at > at ? r.at : at), t.message.at);
}

/** The person's visible conversations on every site, the most recently active first. */
export async function myContactThreads(emails: readonly string[], sites: readonly string[] = listSiteSlugs()): Promise<MyThread[]> {
  if (!emails.length) return [];
  const out: MyThread[] = [];
  for (const site of sites) {
    const customer = customerOfSite(site);
    if (!customer) continue;
    let messages: ContactWithStatus[];
    let replies: Map<string, Reply[]>;
    try {
      messages = (await contactMessagesNow(customer, { site })).filter((m) => m.site === site);
      if (!messages.some((m) => emails.some((e) => normalizeEmail(e) === normalizeEmail(m.email)))) continue;
      replies = await contactRepliesNow(customer, [site]);
    } catch (e) {
      console.error(`[my-messages] ${site}: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    for (const m of messages) {
      const thread = replies.get(`${site}/${m.id}`) ?? [];
      if (visibleToOwner(m, thread, emails)) out.push({ message: m, replies: thread });
    }
  }
  return out.sort((a, b) => (lastActivity(b) > lastActivity(a) ? 1 : lastActivity(b) < lastActivity(a) ? -1 : 0));
}

/**
 * The policy check for acting on a contact conversation as its owner: one of the person's visible
 * conversations (the rule above), or undefined (not theirs, not visible, or gone).
 */
export async function canOwnerActOnContact(emails: readonly string[], site: string, id: string): Promise<MyThread | undefined> {
  return (await myContactThreads(emails, [site])).find((t) => t.message.id === id);
}
