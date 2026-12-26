import { latestAccessChanges, accessChangeFor, type AccessChange } from "@/lib/access-changes";
import { courseLogStore, isPersonId, logKey, parseCourseLog, personId, type CourseLog, type LogEntry } from "@/lib/course-log";
import type { CreditEnrollment } from "@/lib/credits";
import { loadAccessChanges, loadAllEnrollmentRecords, loadCreditEnrollments } from "@/lib/enrollment-records";
import { logErrorText } from "@/lib/log-error";
import { offeringForViewer } from "@/lib/offering-release";
import { unfinishedSelfTests } from "@/lib/offering-self-tests";
import { loadOfferingVideos } from "@/lib/offering-videos";
import { loadOffering } from "@/lib/offerings";
import { loadPersonNames, nameOf } from "@/lib/person-names";
import type { Reply } from "@/lib/replies";
import { loadRoster } from "@/lib/roster-load";
import type { RosterRow } from "@/lib/roster";
import { parseSelfTestResults } from "@/lib/self-test-results";
import { normalizeEmail } from "@/lib/students";
import { contactMessagesNow, contactRepliesNow, questionRepliesNow, questionsNow } from "@/lib/threads";
import { clerkStateOf, readPersonState, userStateStore } from "@/lib/user-state";

/**
 * Everything the platform knows about one person in one course (#395), for the owner's printable page
 * (app/admin/offerings/[offeringSlug]/students/[person]/page.tsx): payment, access, the dated log,
 * self-test scores and messages. Only this course's data, and only this person's: a household's payer
 * isn't named on a member's page. The caller has checked that the viewer owns the course's data
 * (canAdminSeeEnrollments).
 */
export type CourseRecord = {
  email: string;
  name?: string;
  row?: RosterRow;
  payments: ReturnType<typeof loadAllEnrollmentRecords>;
  credits: CreditEnrollment[];
  /** Owners' changes of their access, oldest first. */
  changes: AccessChange[];
  latestChange?: AccessChange;
  /** Null: nothing logged. "error": it couldn't be read just now. "off": no Redis, so no log is kept. */
  log: CourseLog | null | "error" | "off";
  /** Last score per self-test, from their saved results. Null when they couldn't be read. */
  scores: { title: string; page: string; score: number; total: number; day: string }[] | null;
  /** Messages with their conversation, oldest first. Null when they couldn't be read. */
  messages: { kind: "question" | "contact"; at: string; message: string; about?: string; verified: boolean; replies: Pick<Reply, "from" | "message" | "at">[] }[] | null;
};

export type CourseTitles = { page(slug: string): string; asset(id: string): string; test(id: string): string };

/** Titles for the log's slugs; a page, recording or self-test that is gone or edited keeps its slug or a plain name. */
export function courseTitles(offeringSlug: string): CourseTitles {
  const offering = loadOffering(offeringSlug);
  const pages = new Map(offering.modules.flatMap((m) => m.lessons.map((l) => [l.slug, l.title] as const)));
  const assets = new Map<string, string>();
  try {
    for (const [id, v] of Object.entries(loadOfferingVideos(offeringSlug))) if (v.title) assets.set(id, v.title);
  } catch {
    // The ids are shown then.
  }
  for (const m of offering.modules) if (m.video && !assets.has(m.video)) assets.set(m.video, m.title);
  const tests = new Map<string, string>();
  try {
    for (const t of unfinishedSelfTests(offeringSlug, offeringForViewer(offering, { showUnreleased: false }), {})) tests.set(t.id, t.title);
  } catch {
    // "a self-test" then.
  }
  return { page: (s) => pages.get(s) ?? s, asset: (id) => assets.get(id) ?? id, test: (id) => tests.get(id) ?? "a self-test (since changed)" };
}

const failed = (offering: string, what: string, e: unknown) => {
  console.error(`[course-record] ${offering}: ${what} not read: ${logErrorText(e)}`);
};

/** The record of the person with this id (personId of their email), or null when this course has nobody by it. */
export async function loadCourseRecord(customer: string, offering: string, person: string, viewer: string | undefined): Promise<CourseRecord | null> {
  if (!isPersonId(person)) return null;
  let log: CourseRecord["log"] = "off";
  const store = courseLogStore();
  if (store) {
    try {
      log = parseCourseLog(await store.read(logKey(offering, person)));
    } catch (e) {
      failed(offering, "log", e);
      log = "error";
    }
  }
  const row = loadRoster(customer, viewer).rows.find((r) => r.offering === offering && personId(r.email) === person);
  const allChanges = loadAccessChanges(customer);
  // Someone with only a closure, or whose row in students.yaml is gone, isn't on the roster.
  const email = row?.email ?? allChanges.find((c) => c.offering === offering && personId(c.email) === person)?.email ?? (log && typeof log === "object" ? log.email : undefined);
  if (!email) return null;
  const is = (e: string) => normalizeEmail(e) === normalizeEmail(email);
  const own = <T extends { email: string; offering: string }>(list: readonly T[]) => list.filter((x) => x.offering === offering && is(x.email));

  const [scores, messages] = await Promise.all([ownScores(offering, email), ownMessages(customer, offering, is)]);
  // A roster row has the best name known; someone who isn't on it may still have one.
  const name = row ? row.name : nameOf(loadPersonNames(customer), email);
  const latestChange = accessChangeFor(latestAccessChanges(allChanges), email, offering);
  return {
    email: normalizeEmail(email),
    ...(name ? { name } : {}),
    ...(row ? { row } : {}),
    payments: own(loadAllEnrollmentRecords(customer)).sort((a, b) => a.paidAt.localeCompare(b.paidAt)),
    credits: own(loadCreditEnrollments(customer)).sort((a, b) => a.enrolledAt.localeCompare(b.enrolledAt)),
    changes: own(allChanges).sort((a, b) => a.at.localeCompare(b.at)),
    ...(latestChange ? { latestChange } : {}),
    log,
    scores,
    messages,
  };
}

async function ownScores(offering: string, email: string): Promise<CourseRecord["scores"]> {
  try {
    const store = userStateStore();
    const state = store ? await readPersonState(store, { email, clerkId: "" }, ["selftests"]) : await clerkStateOf(email, ["selftests"]);
    const saved = parseSelfTestResults(state.selftests);
    const results = Object.hasOwn(saved, offering) ? saved[offering]! : {};
    const tests = new Map(unfinishedSelfTests(offering, offeringForViewer(loadOffering(offering), { showUnreleased: false }), {}).map((t) => [t.id, t]));
    return Object.entries(results)
      .map(([id, r]) => ({ title: tests.get(id)?.title ?? "A self-test (since changed)", page: tests.get(id)?.pageTitle ?? "", score: r.score, total: r.total, day: new Date(r.day * 86_400_000).toISOString().slice(0, 10) }))
      .sort((a, b) => a.day.localeCompare(b.day));
  } catch (e) {
    failed(offering, "self-test scores", e);
    return null;
  }
}

async function ownMessages(customer: string, offering: string, is: (email: string) => boolean): Promise<CourseRecord["messages"]> {
  try {
    const [questions, replies, contacts] = await Promise.all([questionsNow(customer, offering), questionRepliesNow(customer, offering), contactMessagesNow(customer, { offering })]);
    const ownContacts = contacts.filter((m) => is(m.email));
    const contactReplies = await contactRepliesNow(customer, ownContacts.map((m) => m.site));
    const thread = (list: readonly Reply[] | undefined) => (list ?? []).map(({ from, message, at }) => ({ from, message, at }));
    return [
      ...questions.filter((q) => is(q.email)).map((q) => ({ kind: "question" as const, at: q.at, message: q.message, ...(q.page ? { about: q.page } : {}), verified: true, replies: thread(replies.get(q.id)) })),
      ...ownContacts.map((m) => ({ kind: "contact" as const, at: m.at, message: m.message, verified: m.verified, replies: thread(contactReplies.get(`${m.site}/${m.id}`)) })),
    ].sort((a, b) => a.at.localeCompare(b.at));
  } catch (e) {
    failed(offering, "messages", e);
    return null;
  }
}

/** The entries in plain words, for the timeline. `browser`: told by the student's browser, not seen by the site. */
export function describeEntry(e: LogEntry, titles: CourseTitles): { what: string; detail: string; browser: boolean } {
  const times = e.n === 1 ? "" : `${e.n} times`;
  switch (e.kind) {
    case "page":
      return { what: `Opened the page “${titles.page(e.item)}”`, detail: times, browser: false };
    case "done":
      return { what: `Marked the page “${titles.page(e.item)}” as done`, detail: times, browser: false };
    case "test": {
      const [page, id] = e.item.split("/");
      return { what: `Took ${quoted(titles.test(id ?? ""))} on the page “${titles.page(page!)}”`, detail: `${e.score} of ${e.total} right${times ? ` (last of ${times})` : ""}`, browser: false };
    }
    case "video":
      return { what: `Played the recording “${titles.asset(e.item)}”`, detail: playedText(e.n), browser: true };
    case "zoom":
      return { what: `Opened the Zoom link of the live session on “${titles.page(e.item)}”`, detail: times, browser: true };
  }
}

const quoted = (title: string) => (title.startsWith("a self-test") ? title : `the self-test “${title}”`);

export function playedText(seconds: number): string {
  if (seconds < 60) return "less than a minute";
  const min = Math.round(seconds / 60);
  return min < 60 ? `about ${min} min` : `about ${Math.floor(min / 60)} h ${min % 60} min`;
}

export type LogSummary = { firstAt: number; lastAt: number; days: number; pages: number; done: number; played: number; tests: number; zoom: number };

export function summarizeLog(entries: readonly LogEntry[]): LogSummary | null {
  if (!entries.length) return null;
  const items = (kind: LogEntry["kind"]) => new Set(entries.filter((e) => e.kind === kind).map((e) => e.item)).size;
  return {
    firstAt: Math.min(...entries.map((e) => e.first)),
    lastAt: Math.max(...entries.map((e) => e.last)),
    days: new Set(entries.map((e) => e.day)).size,
    pages: items("page"),
    done: items("done"),
    played: entries.filter((e) => e.kind === "video").reduce((n, e) => n + e.n, 0),
    tests: items("test"),
    zoom: entries.filter((e) => e.kind === "zoom").length,
  };
}

/** "2027-03-14 09:05", in UTC (the page says so once). */
export function utcTime(at: number | string): string {
  return new Date(typeof at === "number" ? at * 1000 : at).toISOString().slice(0, 16).replace("T", " ");
}
