import { createHash } from "crypto";
import fs from "fs";
import yaml from "yaml";
import path from "path";
import {
  enrollmentRecordPath,
  refundRecordPath,
  serializeEnrollmentRecord,
  serializeRefundRecord,
  SUBSCRIBERS_DIR,
  validateEnrollmentRecord,
  validateRefundRecord,
  type EnrollmentRecord,
  type RefundRecord,
} from "@/lib/enrollment-records";
import { disputeRecordPath, disputeStanding, serializeDisputeRecord, validateDisputeRecord, type DisputeRecord, type DisputeState } from "@/lib/disputes";
import { HOUSEHOLD_DIR, isHostKey, householdEventPath, householdEventSeq, serializeHouseholdEvent, validateHouseholdEvent, type HouseholdEvent } from "@/lib/household";
import {
  DAILY_LIMIT,
  questionId,
  questionPath,
  questionStatusPath,
  serializeQuestion,
  serializeQuestionStatus,
  validateQuestion,
  type Question,
  type QuestionStatusEvent,
} from "@/lib/questions";
import {
  contactId,
  contactPath,
  contactStatusPath,
  EMAIL_DAILY_LIMIT as CONTACT_EMAIL_DAILY_LIMIT,
  serializeContactMessage,
  serializeContactStatus,
  validateContactMessage,
  type ContactMessage,
  type ContactStatusEvent,
} from "@/lib/contact";
import { REPLY_TRIES, replyId, replyPath, serializeReply, type Reply, type ReplyKind } from "@/lib/replies";
import { creditEnrollmentPath, creditPath, serializeCredit, serializeCreditEnrollment, validateCredit, validateCreditEnrollment, type Credit, type CreditEnrollment } from "@/lib/credits";
import { referralPayoutPath, serializeReferralPayout, validateReferralPayout, type ReferralPayout } from "@/lib/referral-rewards";
import { enrollmentsSource, sourceRootDir, type SourceSpec } from "@/lib/sources";
import { accessChangePath, serializeAccessChange, type AccessChange } from "@/lib/access-changes";
import { discountCodePath, discountCodeStopPath, serializeDiscountCode, serializeDiscountCodeStop, type AdminDiscountCode, type DiscountCodeStop } from "@/lib/discount-codes";
import { logErrorText } from "@/lib/log-error";
import { parseYaml } from "@/lib/parse-yaml";

type Fetch = typeof fetch;

/**
 * True when a paid checkout for this customer could be recorded: an enrollments target exists and,
 * for a GitHub target, its write token is set. Checked before showing "Pay & enroll" and before
 * creating a Stripe session, so nobody is charged when the record could not be written.
 */
export function enrollmentsWritable(
  customer: string,
  env: Record<string, string | undefined> = process.env,
  projectRoot: string = process.cwd()
): boolean {
  const source = enrollmentsSource(customer, projectRoot);
  if (!source) return false;
  if (source.type === "dir") return true;
  const tokenEnv = source.enrollments?.tokenEnv;
  return Boolean(tokenEnv && env[tokenEnv]?.trim());
}

/**
 * Writes one enrollment record to the customer's enrollments source (`enrollments:` in
 * sources.yaml). Never overwrites: a record that already exists (a Stripe retry of the same
 * checkout) is reported as "exists". The new file goes live with the next deploy of the site.
 */
export async function writeEnrollmentRecord(
  customer: string,
  record: EnrollmentRecord,
  deps: WriteDeps = {}
): Promise<"created" | "exists"> {
  validateEnrollmentRecord(record);
  // No email or name in the commit message: repositories (and their history) may be shared.
  return writeNewFile(customer, enrollmentRecordPath(record), serializeEnrollmentRecord(record), `Enroll in ${record.offering} (Stripe ${record.stripeSession})`, deps);
}

/**
 * Writes a refund record next to the enrollments (same source, same rules: never overwrites, so a
 * Stripe retry of the same refund is "exists").
 */
export async function writeRefundRecord(customer: string, refund: RefundRecord, deps: WriteDeps = {}): Promise<"created" | "exists"> {
  validateRefundRecord(refund);
  return writeNewFile(customer, refundRecordPath(refund), serializeRefundRecord(refund), `Refund ${refund.offering} (Stripe ${refund.stripeSession})`, deps);
}

/** Writes one event of a card dispute (lib/disputes.ts) next to the refunds; never overwrites, so a Stripe retry is "exists". */
export async function writeDisputeRecord(customer: string, d: DisputeRecord, deps: WriteDeps = {}): Promise<"created" | "exists"> {
  validateDisputeRecord(d);
  return writeNewFile(customer, disputeRecordPath(d), serializeDisputeRecord(d), `Dispute ${d.state} for ${d.offering} (Stripe ${d.stripeSession})`, deps);
}

/** What recording a dispute event came to. */
export type DisputeRecorded = {
  /** What stands of this dispute now, this event included; undefined when nothing is recorded of it. */
  standing?: DisputeRecord;
  /** The Stripe event that wrote this event's file: this one (also on its retry) or an earlier one that said the same. */
  writtenBy?: string;
  /** The event only closes a pause, and there was none: nothing was written. */
  nothingToLift?: true;
  /** What stood of this dispute before this event, if anything; the same on this event's retry. */
  before?: DisputeState;
  /** This event had written its file already: Stripe sent it again. */
  retried?: true;
};

/**
 * Records one dispute event and says what stands, by the files as they are stored now (the deployed
 * copy lags). `lift` (lib/disputes.ts): `d` says "won", and is written only over a pause, or, when the
 * dispute was `prevented`, also when nothing is known of it: that is final, so "opened", heard after it,
 * must not pause. An inquiry that closes may still become a dispute, so it leaves nothing behind.
 */
export async function recordDispute(customer: string, d: DisputeRecord, opts: { lift?: boolean; prevented?: boolean } = {}, deps: WriteDeps = {}): Promise<DisputeRecorded> {
  const file = disputeRecordPath(d);
  const holder = (records: readonly DisputeRecord[]) => records.find((r) => disputeRecordPath(r) === file);
  let known = await readDisputesNow(customer, d, deps);
  const retried = d.event !== undefined && holder(known)?.event === d.event;
  const before = disputeStanding(known.filter((r) => !retried || r.event !== d.event))?.state;
  if (opts.lift && !holder(known) && before !== "open" && (before || !opts.prevented)) return { standing: disputeStanding(known), nothingToLift: true };
  const written = await writeDisputeRecord(customer, d, deps);
  // Another event wrote it between the read and the write.
  if (written === "exists" && !holder(known)) known = await readDisputesNow(customer, d, deps);
  return { standing: disputeStanding([...known, d]), writtenBy: written === "created" ? d.event : holder(known)?.event, ...(before ? { before } : {}), ...(retried ? { retried } : {}) };
}

/** What stands of one dispute, by the files as they are stored now; undefined when nothing is recorded of it. */
export async function disputeInSource(customer: string, d: Pick<DisputeRecord, "stripeSession" | "dispute">, deps: WriteDeps = {}): Promise<DisputeRecord | undefined> {
  return disputeStanding(await readDisputesNow(customer, d, deps));
}

/** The recorded events of one dispute as they are stored now. A malformed file is skipped, as by the loader. */
async function readDisputesNow(customer: string, d: Pick<DisputeRecord, "stripeSession" | "dispute">, deps: WriteDeps): Promise<DisputeRecord[]> {
  const out: DisputeRecord[] = [];
  for (const f of await readFilesNow(customer, `config/disputes/${d.stripeSession}`, (name) => name.startsWith(`${d.dispute}-`) && /\.ya?ml$/.test(name), "dispute record", deps)) {
    try {
      const r = validateDisputeRecord(parseYaml(f.text));
      if (r.stripeSession === d.stripeSession && r.dispute === d.dispute) out.push(r);
    } catch (e) {
      console.error(`[disputes] skipped ${d.stripeSession}/${f.name}: ${logErrorText(e)}`);
    }
  }
  return out;
}

/** The accepted files of one small folder of the enrollments source as they are stored now (none for a missing folder). */
async function readFilesNow(customer: string, dir: string, accept: (name: string) => boolean, what: string, deps: WriteDeps): Promise<{ name: string; text: string }[]> {
  const projectRoot = deps.projectRoot ?? process.cwd();
  const source = enrollmentsSource(customer, projectRoot);
  if (!source) throw new Error(`customer ${customer} has no source with "enrollments:" in sources.yaml`);
  const files: { name: string; text: string }[] = [];
  if (source.type === "dir") {
    const full = path.join(/*turbopackIgnore: true*/ sourceRootDir(projectRoot, customer, source), dir);
    let names: string[] = [];
    try {
      names = fs.readdirSync(/*turbopackIgnore: true*/ full);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    for (const name of names) {
      if (!accept(name)) continue;
      const file = path.join(/*turbopackIgnore: true*/ full, name);
      if (!fs.lstatSync(/*turbopackIgnore: true*/ file).isFile()) continue;
      files.push({ name, text: fs.readFileSync(/*turbopackIgnore: true*/ file, "utf8") });
    }
  } else {
    const env = deps.env ?? process.env;
    const fetchImpl = deps.fetch ?? fetch;
    const tokenEnv = source.enrollments?.tokenEnv;
    const token = tokenEnv ? env[tokenEnv]?.trim() : undefined;
    if (!token) throw new Error(`enrollments token ${tokenEnv ?? "(none)"} is not set`);
    const repoPath = source.path ? `${source.path}/${dir}` : dir;
    const base = `https://api.github.com/repos/${source.repo}/contents/${repoPath.split("/").map(encodeURIComponent).join("/")}`;
    const ref = source.ref ? `?ref=${encodeURIComponent(source.ref)}` : "";
    const headers = { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "course-platform" };
    const list = await fetchImpl(`${base}${ref}`, { headers, cache: "no-store" });
    if (list.status !== 404) {
      if (!list.ok) throw new Error(`GitHub listing of ${what}s failed (HTTP ${list.status})`);
      const entries = (await list.json()) as { name?: string; type?: string }[];
      for (const entry of Array.isArray(entries) ? entries : []) {
        if (entry.type !== "file" || !entry.name || !accept(entry.name)) continue;
        const res = await fetchImpl(`${base}/${encodeURIComponent(entry.name)}${ref}`, { headers: { ...headers, accept: "application/vnd.github.raw" }, cache: "no-store" });
        if (!res.ok) throw new Error(`GitHub read of a ${what} failed (HTTP ${res.status})`);
        files.push({ name: entry.name, text: await res.text() });
      }
    }
  }
  return files;
}

/**
 * The household events of one payment (or of a host's household, lib/household.ts) as they are stored now (not as of the last deploy), and the
 * number the next event takes. Read from the same source writes go to: the folder, or GitHub.
 */
export async function readHouseholdEvents(
  customer: string,
  stripeSession: string,
  deps: WriteDeps = {}
): Promise<{ events: HouseholdEvent[]; nextSeq: number }> {
  if (!/^cs_(test|live)_[A-Za-z0-9]{10,200}$/.test(stripeSession) && !isHostKey(stripeSession)) throw new Error("not a checkout session id or household host key");
  const files = await readFilesNow(customer, `${HOUSEHOLD_DIR}/${stripeSession}`, (name) => householdEventSeq(name) !== null, "household event", deps);
  const events: HouseholdEvent[] = [];
  let maxSeq = 0;
  for (const f of files) {
    maxSeq = Math.max(maxSeq, householdEventSeq(f.name)!);
    try {
      const e = validateHouseholdEvent(parseYaml(f.text));
      if (e.stripeSession === stripeSession) events.push(e);
    } catch (err) {
      console.error(`[household] skipped ${stripeSession}/${f.name}: ${logErrorText(err)}`);
    }
  }
  return { events, nextSeq: maxSeq + 1 };
}

/**
 * Writes one household event (#96) as number `seq` of its payment; never overwrites, so "exists" means
 * another change took that number first (re-read and try again). No email in the commit message.
 */
export async function writeHouseholdEvent(customer: string, event: HouseholdEvent, seq: number, deps: WriteDeps = {}): Promise<"created" | "exists"> {
  return writeNewFile(customer, householdEventPath(event, seq), serializeHouseholdEvent(event), `Household ${event.kind} for ${event.offering} (Stripe ${event.stripeSession})`, deps);
}

/**
 * Our own copy of a subscription to announcements (the list itself lives in Kit):
 * config/subscribers/<topic>/<sha256(email)[0..16]>.yaml in the enrollments source. Written once;
 * a repeat is "exists". No email in the path or the commit message.
 */
export async function writeSubscriberRecord(
  customer: string,
  sub: { email: string; name?: string; topic: string; source: string; subscribedAt: string },
  deps: WriteDeps = {}
): Promise<"created" | "exists"> {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(sub.topic)) throw new Error("subscriber topic must be a slug");
  const hash = createHash("sha256").update(sub.email.trim().toLowerCase()).digest("hex").slice(0, 16);
  const body =
    "# Written by the course platform when someone asked to hear about new classes. Delete to forget them here (also remove them in Kit).\n" +
    yaml.stringify({ email: sub.email, ...(sub.name ? { name: sub.name } : {}), topic: sub.topic, source: sub.source, subscribedAt: sub.subscribedAt }, { lineWidth: 0 });
  return writeNewFile(customer, `${SUBSCRIBERS_DIR}/${sub.topic}/${hash}.yaml`, body, `Subscriber for ${sub.topic}`, deps);
}

/**
 * Writes a Help-page question (#98) under the first free id of today (n = 1..DAILY_LIMIT), so the
 * daily limit holds without a read. "limit" when all of today's ids are taken.
 *
 * In a GitHub source each taken id costs a refused PUT plus a GET, ~20 calls with the token that
 * records paid enrollments once the limit is reached (#103). So one listing of the month's folder
 * comes first: ids it shows are skipped, and with all of today's taken it stops there. The listing
 * only skips ids that exist, so the limit still rests on write-once files (a race or a listing that
 * fails just means trying ids as before).
 */
export async function writeQuestion(
  customer: string,
  q: Omit<Question, "id">,
  deps: WriteDeps = {}
): Promise<{ result: "created"; question: Question } | { result: "limit" }> {
  const taken = await takenGitHubFiles(customer, path.posix.dirname(questionPath({ ...q, id: "x" })), deps);
  for (let n = 1; n <= DAILY_LIMIT; n++) {
    const question: Question = { ...q, id: questionId(q.email, q.at, n) };
    if (taken.has(`${question.id}.yaml`)) continue;
    const body = serializeQuestion(question);
    if ((await writeNewFile(customer, questionPath(question), body, `Question about ${q.offering}`, deps)) === "created") return { result: "created", question };
  }
  return { result: "limit" };
}

/** GitHub's contents API lists at most this many entries of a folder (sorted by name). */
const CONTENTS_LIST_MAX = 1000;

/**
 * File names in one folder of a GitHub enrollments source, read now: one contents listing. A folder
 * of 1,000 or more entries is cut off by that API (question names start with the date, so today's
 * would be the ones missing): then the folder's git tree is read instead (its sha from the parent's
 * listing, then the tree: two more calls, exact up to 100,000 entries). Empty for a folder source
 * (writes there cost no API calls), a missing folder, or a failed listing: callers use it only to
 * skip files known to exist.
 */
async function takenGitHubFiles(customer: string, dir: string, deps: WriteDeps): Promise<Set<string>> {
  const source = enrollmentsSource(customer, deps.projectRoot ?? process.cwd());
  if (!source || source.type === "dir") return new Set();
  // A cut-off listing still names files that exist: enough to skip them.
  return (await listGitHubFolder(source, dir, deps))?.names ?? new Set();
}

/**
 * File names in one folder of a GitHub source (see takenGitHubFiles): none for a missing folder, null
 * when it could not be read (no token, an HTTP error). `complete` is false for a listing cut off at
 * 1,000 entries whose full tree could not be read.
 */
async function listGitHubFolder(
  source: Extract<SourceSpec, { type: "github" }>,
  dir: string,
  deps: WriteDeps
): Promise<{ names: Set<string>; complete: boolean } | null> {
  const tokenEnv = source.enrollments?.tokenEnv;
  const token = tokenEnv ? (deps.env ?? process.env)[tokenEnv]?.trim() : undefined;
  if (!token) return null;
  const fetchImpl = deps.fetch ?? fetch;
  const headers = { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "course-platform" };
  const api = `https://api.github.com/repos/${source.repo}`;
  const ref = source.ref ? `?ref=${encodeURIComponent(source.ref)}` : "";
  const contents = async (relative: string): Promise<{ name?: unknown; type?: unknown; sha?: unknown }[] | "missing" | null> => {
    const repoPath = source.path ? `${source.path}/${relative}` : relative;
    const res = await fetchImpl(`${api}/contents/${repoPath.split("/").map(encodeURIComponent).join("/")}${ref}`, { headers, cache: "no-store" });
    if (res.status === 404) return "missing";
    if (!res.ok) return null;
    const body = await res.json();
    return Array.isArray(body) ? body : null;
  };
  const files = (entries: { name?: unknown; type?: unknown }[]) => new Set(entries.filter((e) => e?.type === "file" && typeof e.name === "string").map((e) => e.name as string));
  try {
    const entries = await contents(dir);
    if (entries === "missing") return { names: new Set(), complete: true };
    if (!entries) return null;
    if (entries.length < CONTENTS_LIST_MAX) return { names: files(entries), complete: true };
    // Cut off: the folder's own tree lists everything (non-recursive, so only this folder).
    const partial = { names: files(entries), complete: false };
    const parent = await contents(path.posix.dirname(dir));
    const sha = Array.isArray(parent) ? parent.find((e) => e?.type === "dir" && e.name === path.posix.basename(dir))?.sha : undefined;
    if (typeof sha !== "string" || !/^[0-9a-f]{40,64}$/.test(sha)) return partial;
    const res = await fetchImpl(`${api}/git/trees/${sha}`, { headers, cache: "no-store" });
    if (!res.ok) return partial;
    const tree = (await res.json()) as { tree?: { path?: unknown; type?: unknown }[]; truncated?: unknown };
    if (tree.truncated !== false || !Array.isArray(tree.tree)) return partial;
    return { names: new Set(tree.tree.filter((e) => e?.type === "blob" && typeof e.path === "string").map((e) => e.path as string)), complete: true };
  } catch {
    return null;
  }
}

/**
 * How many files whose names start with `prefix` the given folders of the customer's enrollments
 * source hold now (a folder source is read from disk, a GitHub one through one listing per folder).
 * A missing folder counts 0; null when any folder could not be read.
 */
export async function countFilesWithPrefix(customer: string, dirs: readonly string[], prefix: string, deps: WriteDeps = {}): Promise<number | null> {
  const projectRoot = deps.projectRoot ?? process.cwd();
  const source = enrollmentsSource(customer, projectRoot);
  if (!source) return null;
  let total = 0;
  for (const dir of dirs) {
    let names: Iterable<string>;
    if (source.type === "github") {
      const listed = await listGitHubFolder(source, dir, deps);
      if (!listed?.complete) return null;
      names = listed.names;
    } else {
      try {
        names = fs
          .readdirSync(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ sourceRootDir(projectRoot, customer, source), dir), { withFileTypes: true })
          .filter((d) => d.isFile())
          .map((d) => d.name);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
        return null;
      }
    }
    for (const n of names) if (n.startsWith(prefix)) total++;
  }
  return total;
}

/** Records a status change of a question (new / answered / closed). */
export async function writeQuestionStatus(customer: string, e: QuestionStatusEvent, deps: WriteDeps = {}): Promise<"created" | "exists"> {
  return writeNewFile(customer, questionStatusPath(e), serializeQuestionStatus(e), `Question ${e.id} ${e.status}`, deps);
}

/**
 * Writes a site contact-form message (lib/contact.ts) under the first free id of today, like
 * writeQuestion: "limit" when all of this email's ids for today are taken.
 */
export async function writeContactMessage(
  customer: string,
  m: Omit<ContactMessage, "id">,
  deps: WriteDeps = {}
): Promise<{ result: "created"; message: ContactMessage } | { result: "limit" }> {
  const taken = await takenGitHubFiles(customer, path.posix.dirname(contactPath({ ...m, id: "x" })), deps);
  for (let n = 1; n <= CONTACT_EMAIL_DAILY_LIMIT; n++) {
    const message: ContactMessage = { ...m, id: contactId(m.email, m.at, n, m.verified) };
    if (taken.has(`${message.id}.yaml`)) continue;
    const body = serializeContactMessage(message);
    if ((await writeNewFile(customer, contactPath(message), body, `Contact message on ${m.site}`, deps)) === "created") return { result: "created", message };
  }
  return { result: "limit" };
}

/** Records a status change of a contact-form message (new / answered / closed). */
export async function writeContactStatus(customer: string, e: ContactStatusEvent, deps: WriteDeps = {}): Promise<"created" | "exists"> {
  return writeNewFile(customer, contactStatusPath(e), serializeContactStatus(e), `Contact message ${e.id} ${e.status}`, deps);
}

/**
 * Writes a reply on a Help question or a contact message (lib/replies.ts) under the first free id of
 * its millisecond (n = 1..REPLY_TRIES); never overwrites. Throws when it can't be recorded. No email
 * in the commit message.
 */
export async function writeReply(customer: string, kind: ReplyKind, r: Omit<Reply, "id">, deps: WriteDeps = {}): Promise<Reply> {
  for (let n = 1; n <= REPLY_TRIES; n++) {
    const reply: Reply = { ...r, id: replyId(r.at, n) };
    const body = serializeReply(reply);
    const what = kind === "question" ? `question ${r.parent}` : `contact message ${r.parent}`;
    if ((await writeNewFile(customer, replyPath(kind, reply), body, `Reply (${r.from}) on ${what}`, deps)) === "created") return reply;
  }
  throw new Error("no free reply id");
}

export type WriteDeps = { fetch?: Fetch; env?: Record<string, string | undefined>; projectRoot?: string };

/** Records a credit the owner gave (no email in the commit message). */
export async function writeCredit(customer: string, credit: Credit, deps: WriteDeps = {}): Promise<"created" | "exists"> {
  validateCredit(credit);
  return writeNewFile(customer, creditPath(credit.id), serializeCredit(credit), `Credit ${credit.id}`, deps);
}

/** An enrollment paid with a credit. Write-once per credit: a second use of it is "exists". */
export async function writeCreditEnrollment(customer: string, e: CreditEnrollment, deps: WriteDeps = {}): Promise<"created" | "exists"> {
  validateCreditEnrollment(e);
  return writeNewFile(customer, creditEnrollmentPath(e.creditId), serializeCreditEnrollment(e), `Enroll in ${e.offering} with ${e.creditId}`, deps);
}

/** One owner's access change (lib/access-changes.ts); never overwrites. No email in the commit message. */
export async function writeAccessChange(customer: string, change: AccessChange, deps: WriteDeps = {}): Promise<"created" | "exists"> {
  return writeNewFile(customer, accessChangePath(change), serializeAccessChange(change), `Access ${change.action} for ${change.offering} (${change.id})`, deps);
}

/** A discount or promo code made in the admin (lib/discount-codes.ts); never overwrites. */
export async function writeDiscountCode(customer: string, code: AdminDiscountCode, deps: WriteDeps = {}): Promise<"created" | "exists"> {
  return writeNewFile(customer, discountCodePath(code.id), serializeDiscountCode(code), `Discount ${code.id} for ${code.fromOffering}`, deps);
}

/** Stops an admin-made discount from `at` on. Write-once: stopping it again is "exists". */
export async function writeDiscountCodeStop(customer: string, stop: DiscountCodeStop, deps: WriteDeps = {}): Promise<"created" | "exists"> {
  return writeNewFile(customer, discountCodeStopPath(stop.id), serializeDiscountCodeStop(stop), `Stop discount ${stop.id}`, deps);
}

/** Records a paid referral reward (#24). Write-once: a second payout of the same reward is "exists". */

export async function writeReferralPayout(customer: string, payout: ReferralPayout, deps: WriteDeps = {}): Promise<"created" | "exists"> {
  validateReferralPayout(payout);
  return writeNewFile(customer, referralPayoutPath(payout.referredSession), serializeReferralPayout(payout), `Referral reward for ${payout.offering} (Stripe ${payout.referredSession})`, deps);
}

/**
 * Whether a reward's payout record is already in the enrollments source now: a fresh look (the
 * deployed copy lags until the next deploy), so a reward isn't paid twice in between.
 */
export async function referralPayoutRecorded(customer: string, referredSession: string, deps: WriteDeps = {}): Promise<boolean> {
  const relative = referralPayoutPath(referredSession);
  const projectRoot = deps.projectRoot ?? process.cwd();
  const source = enrollmentsSource(customer, projectRoot);
  if (!source) throw new Error(`customer ${customer} has no source with "enrollments:" in sources.yaml`);
  if (source.type === "dir") {
    try {
      return fs.lstatSync(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ sourceRootDir(projectRoot, customer, source), relative)).isFile();
    } catch {
      return false;
    }
  }
  const env = deps.env ?? process.env;
  const tokenEnv = source.enrollments?.tokenEnv;
  const token = tokenEnv ? env[tokenEnv]?.trim() : undefined;
  if (!token) throw new Error(`enrollments token ${tokenEnv ?? "(none)"} is not set`);
  const repoPath = source.path ? `${source.path}/${relative}` : relative;
  const url = `https://api.github.com/repos/${source.repo}/contents/${repoPath.split("/").map(encodeURIComponent).join("/")}${source.ref ? `?ref=${encodeURIComponent(source.ref)}` : ""}`;
  const res = await (deps.fetch ?? fetch)(url, { headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "course-platform" } });
  if (res.status === 200) return true;
  if (res.status === 404) return false;
  throw new Error(`GitHub: could not check ${source.repo} (HTTP ${res.status})`);
}

/**
 * A credit as it is in the enrollments source now (a fresh look, like referralPayoutRecorded), or
 * null when there is no such file. Used to find a credit given for a referral reward whose payout
 * record wasn't written, so the reward isn't paid a second time (lib/referral-payouts.ts).
 */
export async function creditInSource(customer: string, creditId: string, deps: WriteDeps = {}): Promise<Credit | null> {
  const text = await enrollmentsFileText(customer, creditPath(creditId), deps);
  return text === null ? null : validateCredit(parseYaml(text));
}

/** The month (and a time in it) a question or contact id's day falls in: their files are kept by month. */
function atOfId(id: string): string {
  return `${id.slice(0, 4)}-${id.slice(4, 6)}-${id.slice(6, 8)}T00:00:00.000Z`;
}

/**
 * A Help question as it is in the users source now (a fresh look: the deployed copy lags until the
 * next deploy), or null when there is no such file. Throws when the source can't be read.
 */
export async function questionInSource(customer: string, offering: string, id: string, deps: WriteDeps = {}): Promise<Question | null> {
  const text = await enrollmentsFileText(customer, questionPath({ offering, id, at: atOfId(id) }), deps);
  if (text === null) return null;
  const q = validateQuestion(parseYaml(text));
  return q.offering === offering && q.id === id ? q : null;
}

/** A site contact message as it is in the users source now, like questionInSource. */
export async function contactMessageInSource(customer: string, site: string, id: string, deps: WriteDeps = {}): Promise<ContactMessage | null> {
  const text = await enrollmentsFileText(customer, contactPath({ site, id, at: atOfId(id) }), deps);
  if (text === null) return null;
  const m = validateContactMessage(parseYaml(text));
  return m.site === site && m.id === id ? m : null;
}

async function enrollmentsFileText(customer: string, relative: string, deps: WriteDeps): Promise<string | null> {
  const projectRoot = deps.projectRoot ?? process.cwd();
  const source = enrollmentsSource(customer, projectRoot);
  if (!source) throw new Error(`customer ${customer} has no source with "enrollments:" in sources.yaml`);
  if (source.type === "dir") {
    const file = path.join(/*turbopackIgnore: true*/ sourceRootDir(projectRoot, customer, source), relative);
    try {
      if (!fs.lstatSync(/*turbopackIgnore: true*/ file).isFile()) return null;
    } catch {
      return null;
    }
    return fs.readFileSync(/*turbopackIgnore: true*/ file, "utf8");
  }
  const env = deps.env ?? process.env;
  const tokenEnv = source.enrollments?.tokenEnv;
  const token = tokenEnv ? env[tokenEnv]?.trim() : undefined;
  if (!token) throw new Error(`enrollments token ${tokenEnv ?? "(none)"} is not set`);
  const repoPath = source.path ? `${source.path}/${relative}` : relative;
  const url = `https://api.github.com/repos/${source.repo}/contents/${repoPath.split("/").map(encodeURIComponent).join("/")}${source.ref ? `?ref=${encodeURIComponent(source.ref)}` : ""}`;
  const res = await (deps.fetch ?? fetch)(url, { headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github.raw+json", "user-agent": "course-platform" } });
  if (res.status === 200) return res.text();
  if (res.status === 404) return null;
  throw new Error(`GitHub: could not read ${source.repo} (HTTP ${res.status})`);
}

async function writeNewFile(customer: string, relative: string, body: string, message: string, deps: WriteDeps): Promise<"created" | "exists"> {
  const projectRoot = deps.projectRoot ?? process.cwd();
  const source = enrollmentsSource(customer, projectRoot);
  if (!source) throw new Error(`customer ${customer} has no source with "enrollments:" in sources.yaml`);
  if (source.type === "dir") return writeToFolder(projectRoot, customer, source, relative, body);
  return writeToGitHub(source, relative, body, message, deps.fetch ?? fetch, deps.env ?? process.env);
}

/** The checked directory (see writeToFolder) a file under the source's own folder goes into. */
function safeFolderFor(projectRoot: string, customer: string, source: SourceSpec, relative: string): { dir: string; fileName: string } {
  const root = fs.realpathSync(/*turbopackIgnore: true*/ sourceRootDir(projectRoot, customer, source));
  const parts = relative.split("/");
  const fileName = parts.pop()!;
  let dir = root;
  for (const part of parts) {
    if (!part || part === "." || part === "..") throw new Error(`unsafe enrollment path ${relative}`);
    dir = path.join(/*turbopackIgnore: true*/ dir, part);
    let stat: fs.Stats | null = null;
    try {
      stat = fs.lstatSync(/*turbopackIgnore: true*/ dir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    if (!stat) {
      try {
        fs.mkdirSync(/*turbopackIgnore: true*/ dir);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
      stat = fs.lstatSync(/*turbopackIgnore: true*/ dir);
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`refusing to write enrollments through ${path.relative(root, dir)}: not a plain directory inside the source`);
    }
  }
  if (path.relative(root, fs.realpathSync(/*turbopackIgnore: true*/ dir)).startsWith("..")) {
    throw new Error("refusing to write enrollments outside the source");
  }
  return { dir, fileName };
}

/**
 * Writes under the source's own folder only. Every directory between the source root and the file is
 * created or checked one at a time and must be a real directory (no symlinks), so a symlinked
 * `config/enrollments` can't send one customer's buyer data into another source. The file itself is
 * opened with O_EXCL | O_NOFOLLOW.
 */
function writeToFolder(projectRoot: string, customer: string, source: SourceSpec, relative: string, body: string): "created" | "exists" {
  const { dir, fileName } = safeFolderFor(projectRoot, customer, source, relative);
  const file = path.join(/*turbopackIgnore: true*/ dir, fileName);
  let fd: number;
  try {
    fd = fs.openSync(/*turbopackIgnore: true*/ file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o644);
  } catch (e) {
    // Already recorded only if a real file is there; a symlink in its place is an error, not success.
    if ((e as NodeJS.ErrnoException).code === "EEXIST" && fs.lstatSync(/*turbopackIgnore: true*/ file).isFile()) return "exists";
    throw (e as NodeJS.ErrnoException).code === "EEXIST" ? new Error("refusing to treat a non-file enrollment record as recorded") : e;
  }
  try {
    fs.writeFileSync(fd, body);
  } finally {
    fs.closeSync(fd);
  }
  return "created";
}

/**
 * GitHub answers 409 to one of two commits made to a branch at the same moment, whatever files they
 * touch: how long to wait (ms, on average) before each new try.
 */
const CONFLICT_WAITS = [200, 500];

/**
 * Throws unless GitHub says that the repository is private: people's names, emails and messages never
 * go to a repository that anyone can read, whatever sources.yaml says. A failed request stops the
 * write, like any other GitHub error (Stripe sends its event again).
 */
async function requirePrivateRepo(repo: string, token: string, fetchImpl: Fetch): Promise<void> {
  const res = await fetchImpl(`https://api.github.com/repos/${repo}`, {
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "course-platform" },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`GitHub: could not read ${repo} (HTTP ${res.status})`);
  if (((await res.json()) as { private?: unknown }).private !== true) throw new Error(`refusing to write to ${repo}: the repository is not private`);
}

async function writeToGitHub(
  source: Extract<SourceSpec, { type: "github" }>,
  relative: string,
  body: string,
  message: string,
  fetchImpl: Fetch,
  env: Record<string, string | undefined>
): Promise<"created" | "exists"> {
  const tokenEnv = source.enrollments?.tokenEnv;
  const token = tokenEnv ? env[tokenEnv]?.trim() : undefined;
  if (!token) throw new Error(`enrollments token ${tokenEnv ?? "(none)"} is not set`);
  const repoPath = source.path ? `${source.path}/${relative}` : relative;
  const url = `https://api.github.com/repos/${source.repo}/contents/${repoPath.split("/").map(encodeURIComponent).join("/")}`;
  await requirePrivateRepo(source.repo, token, fetchImpl);
  for (let attempt = 0; ; attempt++) {
    // Never with a sha, so no try can replace a file.
    const res = await fetchImpl(url, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "content-type": "application/json",
        "user-agent": "course-platform",
      },
      body: JSON.stringify({
        message,
        content: Buffer.from(body, "utf8").toString("base64"),
        ...(source.ref ? { branch: source.ref } : {}),
      }),
    });
    if (res.status === 201) return "created";
    // Creating a file that already exists (no sha given) is refused with 422: a retry of the same checkout.
    // After a 409 the other commit may have been this very file.
    if (res.status === 422 || res.status === 409) {
      const exists = await fetchImpl(`${url}${source.ref ? `?ref=${encodeURIComponent(source.ref)}` : ""}`, {
        headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "course-platform" },
        cache: "no-store",
      });
      if (exists.status === 200) return "exists";
    }
    const wait = res.status === 409 ? CONFLICT_WAITS[attempt] : undefined;
    if (wait === undefined) throw new Error(`GitHub refused the record for ${source.repo} (HTTP ${res.status})`);
    // Half to one and a half of it, so the two don't meet again.
    await new Promise((resolve) => setTimeout(resolve, wait * (0.5 + Math.random())));
  }
}

/**
 * Creates or replaces one file in the customer's enrollments source (the private users repository
 * or folder), unless it already holds exactly `body` ("unchanged": no commit). Unlike the records
 * above, this file is rewritten (the daily copies in a folder source, lib/log-branch.ts; in a GitHub
 * source those go to a branch of their own, since each commit here starts a deploy). A GitHub
 * repository must be private: anything else is refused before writing, so student data can never
 * land in a public repository.
 */
export async function putEnrollmentsFile(customer: string, relative: string, body: string, message: string, deps: WriteDeps = {}): Promise<"created" | "updated" | "unchanged"> {
  const projectRoot = deps.projectRoot ?? process.cwd();
  const source = enrollmentsSource(customer, projectRoot);
  if (!source) throw new Error(`customer ${customer} has no source with "enrollments:" in sources.yaml`);
  if (source.type === "dir") {
    const { dir, fileName } = safeFolderFor(projectRoot, customer, source, relative);
    const file = path.join(/*turbopackIgnore: true*/ dir, fileName);
    let current: string | null = null;
    try {
      if (fs.lstatSync(/*turbopackIgnore: true*/ file).isFile()) current = fs.readFileSync(/*turbopackIgnore: true*/ file, "utf8");
      else throw new Error(`refusing to replace ${relative}: not a plain file`);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    if (current === body) return "unchanged";
    const tmp = path.join(/*turbopackIgnore: true*/ dir, `.${fileName}.${process.pid}.${Date.now()}.tmp`);
    const fd = fs.openSync(/*turbopackIgnore: true*/ tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try {
      fs.writeFileSync(fd, body);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(/*turbopackIgnore: true*/ tmp, file);
    return current === null ? "created" : "updated";
  }
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetch ?? fetch;
  const tokenEnv = source.enrollments?.tokenEnv;
  const token = tokenEnv ? env[tokenEnv]?.trim() : undefined;
  if (!token) throw new Error(`enrollments token ${tokenEnv ?? "(none)"} is not set`);
  const headers = { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "course-platform" };
  await requirePrivateRepo(source.repo, token, fetchImpl);
  const repoPath = source.path ? `${source.path}/${relative}` : relative;
  const url = `https://api.github.com/repos/${source.repo}/contents/${repoPath.split("/").map(encodeURIComponent).join("/")}`;
  const ref = source.ref ? `?ref=${encodeURIComponent(source.ref)}` : "";
  const existing = await fetchImpl(`${url}${ref}`, { headers, cache: "no-store" });
  let sha: string | undefined;
  if (existing.status === 200) {
    const file = (await existing.json()) as { sha?: string; content?: string; encoding?: string };
    sha = file.sha;
    // Files over 1 MB come without content: compared by their git blob sha instead.
    const same = file.content && file.encoding === "base64" ? Buffer.from(file.content, "base64").toString("utf8") === body : sha === gitBlobSha(body);
    if (same) return "unchanged";
  } else if (existing.status !== 404) {
    throw new Error(`GitHub: could not read ${relative} in ${source.repo} (HTTP ${existing.status})`);
  }
  const res = await fetchImpl(url, {
    method: "PUT",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ message, content: Buffer.from(body, "utf8").toString("base64"), ...(sha ? { sha } : {}), ...(source.ref ? { branch: source.ref } : {}) }),
  });
  if (res.status === 200 || res.status === 201) return sha ? "updated" : "created";
  throw new Error(`GitHub refused ${relative} for ${source.repo} (HTTP ${res.status})`);
}

/** Git's blob id of a file's content. */
export function gitBlobSha(body: string): string {
  const buf = Buffer.from(body, "utf8");
  return createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");
}
