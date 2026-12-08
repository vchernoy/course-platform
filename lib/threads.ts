/**
 * What the Help page and the admin inboxes show now: the users source as of the last deploy
 * (lib/enrollment-records.ts) merged with the instant copy in Redis (lib/live-store.ts), without
 * repeats. Without Redis this is exactly the users source.
 */
import { foldContactMessages, validateContactMessage, validateContactStatus, type ContactWithStatus } from "@/lib/contact";
import { customerOfSite } from "@/lib/content-roots";
import { loadContactRecords, loadContactReplies, loadQuestionRecords, loadQuestionReplies } from "@/lib/enrollment-records";
import { liveStore, readLive, type LiveStore } from "@/lib/live-store";
import { foldQuestions, validateQuestion, validateQuestionStatus, type QuestionWithStatus } from "@/lib/questions";
import { mergeReplies, validateReply, type Reply } from "@/lib/replies";
import { listSiteSlugs } from "@/lib/sites";

/** One offering's Help questions with their latest status, newest first. */
export async function questionsNow(customer: string, offering: string, store: LiveStore | null = liveStore()): Promise<QuestionWithStatus[]> {
  const { questions, events } = loadQuestionRecords(customer, offering);
  const [liveQ, liveE] = await Promise.all([
    readLive("help:q", offering, validateQuestion, store),
    readLive("help:st", offering, validateQuestionStatus, store),
  ]);
  return foldQuestions(
    [...questions, ...liveQ.filter((q) => q.offering === offering)],
    [...events, ...liveE.filter((e) => e.offering === offering)]
  );
}

/** Conversations on one offering's Help questions: question id -> replies, oldest first. */
export async function questionRepliesNow(customer: string, offering: string, store: LiveStore | null = liveStore()): Promise<Map<string, Reply[]>> {
  const live = await readLive("help:r", offering, validateReply, store);
  return mergeReplies(loadQuestionReplies(customer, offering), live.filter((r) => r.scope === offering));
}

/**
 * Contact messages with their latest status, newest first: of one site, or (with `offering`) those
 * about one course from any of the customer's sites.
 */
export async function contactMessagesNow(customer: string, filter: { site: string } | { offering: string }, store: LiveStore | null = liveStore()): Promise<ContactWithStatus[]> {
  const { messages, events } = loadContactRecords(customer, filter);
  const sites = "site" in filter ? [filter.site] : listSiteSlugs().filter((s) => customerOfSite(s) === customer);
  const live = await Promise.all(
    sites.map(async (site) => {
      const [m, e] = await Promise.all([readLive("contact:m", site, validateContactMessage, store), readLive("contact:st", site, validateContactStatus, store)]);
      return { m: m.filter((x) => x.site === site && ("offering" in filter ? x.offering === filter.offering : true)), e: e.filter((x) => x.site === site) };
    })
  );
  return foldContactMessages([...messages, ...live.flatMap((l) => l.m)], [...events, ...live.flatMap((l) => l.e)]);
}

/** Conversations on contact messages of these sites: message id -> replies, oldest first. */
export async function contactRepliesNow(customer: string, sites: readonly string[], store: LiveStore | null = liveStore()): Promise<Map<string, Reply[]>> {
  const unique = [...new Set(sites)];
  const live = await Promise.all(unique.map(async (site) => (await readLive("contact:r", site, validateReply, store)).filter((r) => r.scope === site)));
  const out = new Map<string, Reply[]>();
  // Ids are unique per site only: keep each site's conversations apart, keyed `<site>/<id>`.
  unique.forEach((site, i) => {
    for (const [parent, thread] of mergeReplies(loadContactReplies(customer, site), live[i]!)) out.set(`${site}/${parent}`, thread);
  });
  return out;
}
