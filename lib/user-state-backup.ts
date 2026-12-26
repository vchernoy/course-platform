/**
 * Daily backup of per-person state (lib/user-state.ts) into each customer's private users
 * repository (or folder): one dated file a day on the branch `student-log`, which no deploy is built
 * from (lib/log-branch.ts). Each customer's file holds only what belongs to that customer:
 *
 * - `progress`, `selftests`, `lastPages`, `zoomPayments`, `referrals`: only the keys of that customer's offerings;
 * - `telegram`: the link (Telegram id, username, linkedAt) only for a person who joined a group of
 *   that customer's offerings, with only those groups in `chats`;
 * - a person with nothing left for the customer is left out.
 *
 * People are keyed by their verified email (the users repository already holds students' emails).
 * The copy of the course logs (lib/course-log-backup.ts) goes into the same commit, but never holds
 * the state's copy up: when the two together are refused, the state is written alone.
 *
 * Restore: see restoreUserState and docs/user-state.md. Logs and results carry counts only.
 */
import { listCollectionSlugs } from "@/lib/content-roots";
import type { CourseLogStore } from "@/lib/course-log";
import { logCopyWithout, readAllLogs, serializeLogCopy, type CopiedLog } from "@/lib/course-log-backup";
import { logOverCheck, type TimedLog } from "@/lib/course-log-expiry";
import type { WriteDeps } from "@/lib/enrollment-writer";
import { writeDailyCopies, type CopyKind, type DailyCopy, type ReplaceResult } from "@/lib/log-branch";
import { logErrorText } from "@/lib/log-error";
import { loadSourcesConfig } from "@/lib/sources";
import { normalizeEmail } from "@/lib/students";
import { parseTelegramLink } from "@/lib/telegram";
import { listPeople, markMigrated, mergeStateField, patchPersonState, STATE_FIELDS, type StateField, type StateValues, type UserStateRedis } from "@/lib/user-state";

/** The one file earlier versions kept on the source's own branch. No longer written; a restore still reads it. */
export const BACKUP_PATH = "user-state/backup.json";
export const BACKUP_VERSION = 1;

/** `migratedClerkIds`: Clerk accounts already copied into Redis (restore marks them, see restoreUserState). */
export type BackupPerson = { email: string; migratedClerkIds?: string[] } & StateValues;
export type UserStateBackup = { version: number; customer: string; people: BackupPerson[] };

const OFFERING_KEYED: readonly StateField[] = ["progress", "selftests", "lastPages", "zoomPayments", "referrals"];

function onlyOfferings(value: unknown, offerings: ReadonlySet<string>): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) {
    if (offerings.has(k) && v !== null && v !== undefined) Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true });
  }
  return Object.keys(out).length ? out : null;
}

/** One person's entry for a customer, or null when nothing of theirs belongs to it. */
export function personForCustomer(email: string, values: StateValues, offerings: ReadonlySet<string>, migratedClerkIds: readonly string[] = []): BackupPerson | null {
  const out: BackupPerson = { email: normalizeEmail(email) };
  let any = false;
  for (const f of OFFERING_KEYED) {
    const kept = onlyOfferings(values[f], offerings);
    if (kept) {
      out[f] = kept;
      any = true;
    }
  }
  const tg = parseTelegramLink(values.telegram);
  const chats = tg?.chats ? Object.entries(tg.chats).filter(([, offering]) => offerings.has(offering)) : [];
  if (tg && chats.length) {
    out.telegram = { ...tg, chats: Object.fromEntries(chats.sort(([a], [b]) => a.localeCompare(b))) };
    any = true;
  }
  if (any && migratedClerkIds.length) out.migratedClerkIds = [...migratedClerkIds].sort();
  return any ? out : null;
}

export function backupForCustomer(customer: string, offerings: ReadonlySet<string>, people: readonly { email: string; values: StateValues; migratedClerkIds?: readonly string[] }[]): UserStateBackup {
  const out = people.flatMap((p) => personForCustomer(p.email, p.values, offerings, p.migratedClerkIds) ?? []).sort((a, b) => a.email.localeCompare(b.email));
  return { version: BACKUP_VERSION, customer, people: out };
}

export function serializeBackup(b: UserStateBackup): string {
  return `${JSON.stringify(b, null, 2)}\n`;
}

export type CustomerBackupResult = { customer: string; people: number; /** Course logs copied. */ logs?: number; result?: "created" | "replaced"; shrunk?: CopyKind[]; skipped?: string; error?: string };

export type BackupDeps = WriteDeps & {
  /** Customers and their offering slugs (default: sources.yaml and the content on disk). */
  customers?: () => { id: string; offerings: string[] }[];
  write?: typeof writeDailyCopies;
  /** Where the course logs are; none are copied without it. */
  courseLog?: CourseLogStore | null;
  /** Whether a log in an older copy was due to be deleted by now (default: from today's access). */
  logOver?: (log: TimedLog) => boolean;
  /** The day the copies are named after (default: today, UTC). */
  day?: string;
};

function defaultCustomers(projectRoot: string): { id: string; offerings: string[] }[] {
  return loadSourcesConfig(projectRoot).customers.map((c) => ({ id: c.id, offerings: listCollectionSlugs("offerings", c.id) }));
}

/** Writes every customer's backup from the Redis people (sequentially; usually one customer). */
export async function backupUserState(store: UserStateRedis, deps: BackupDeps = {}): Promise<CustomerBackupResult[]> {
  const people = await listPeople(store, STATE_FIELDS);
  const customers = (deps.customers ?? (() => defaultCustomers(deps.projectRoot ?? process.cwd())))();
  const write = deps.write ?? writeDailyCopies;
  const day = deps.day ?? new Date().toISOString().slice(0, 10);
  // A failure to read the logs doesn't hold up the copy of the state; it is reported per customer.
  let logs: CopiedLog[] | null = null;
  let logsError: string | undefined;
  if (deps.courseLog) {
    try {
      logs = await readAllLogs(deps.courseLog);
    } catch (e) {
      logsError = `course logs not copied: ${logErrorText(e)}`;
    }
  }
  const logOver = deps.logOver ?? logOverCheck();
  const out: CustomerBackupResult[] = [];
  for (const c of customers) {
    const offerings = new Set(c.offerings);
    const backup = backupForCustomer(c.id, offerings, people);
    try {
      const state: DailyCopy = { kind: "user-state", body: serializeBackup(backup) };
      let written: ReplaceResult | undefined;
      let error = logsError;
      if (logs) {
        try {
          const log: DailyCopy = { kind: "course-log", body: serializeLogCopy(c.id, offerings, logs), withoutExpired: (older) => logCopyWithout(older, logOver) };
          written = await write(c.id, day, [state, log], deps);
        } catch (e) {
          error = `course logs not copied: ${logErrorText(e)}`;
        }
      }
      const withLogs = written !== undefined;
      // The branch moves last (lib/log-branch.ts), so after a failure nothing was written: once more, without the logs.
      written ??= await write(c.id, day, [state], deps);
      out.push({
        customer: c.id,
        people: backup.people.length,
        ...(withLogs ? { logs: logs!.filter((l) => offerings.has(l.course)).length } : {}),
        result: written.result,
        ...(written.shrunk.length ? { shrunk: written.shrunk } : {}),
        ...(error ? { error } : {}),
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (/has no source with "enrollments:"/.test(message)) out.push({ customer: c.id, people: backup.people.length, skipped: "no users repository (enrollments source)" });
      else out.push({ customer: c.id, people: backup.people.length, error: message.slice(0, 200) });
    }
  }
  return out;
}

/** A backup file, validated (throws on anything else). */
export function parseBackup(text: string): UserStateBackup {
  const raw = JSON.parse(text) as Partial<UserStateBackup>;
  if (!raw || raw.version !== BACKUP_VERSION || typeof raw.customer !== "string" || !Array.isArray(raw.people)) throw new Error("not a user state backup (version 1)");
  for (const p of raw.people) {
    if (!p || typeof p.email !== "string" || !p.email.includes("@")) throw new Error("a backup entry has no email");
    if (p.migratedClerkIds !== undefined && (!Array.isArray(p.migratedClerkIds) || p.migratedClerkIds.some((id) => typeof id !== "string"))) throw new Error("a backup entry has invalid migratedClerkIds");
  }
  return raw as UserStateBackup;
}

/**
 * Puts a backup back into Redis without overwriting anything (the same conservative merge as the
 * migration: what Redis already has wins; payment session lists are joined). Safe to run twice, and
 * for several customers' backups one after another. The Clerk accounts the backup lists as migrated
 * are marked first, so their (older) Clerk metadata is never copied over the restored state.
 * Returns counts only.
 */
export async function restoreUserState(store: UserStateRedis, backup: UserStateBackup, opts: { dryRun?: boolean } = {}): Promise<{ people: number; fieldsChanged: number }> {
  let fieldsChanged = 0;
  for (const p of backup.people) {
    const person = { email: normalizeEmail(p.email), clerkId: "" };
    if (!opts.dryRun && p.migratedClerkIds?.length) await markMigrated(store, person.email, p.migratedClerkIds);
    for (const f of STATE_FIELDS) {
      const v = p[f];
      if (v === undefined || v === null) continue;
      if (opts.dryRun) {
        fieldsChanged++;
        continue;
      }
      // A patch that is the merged value itself: mergePatch(current, merged) === merged for objects.
      const r = await patchPersonState(store, person, f, (cur) => {
        const merged = mergeStateField(f, cur, v);
        return JSON.stringify(merged) === JSON.stringify(cur) ? null : merged;
      });
      if (JSON.stringify(r.before) !== JSON.stringify(r.after)) fieldsChanged++;
    }
  }
  return { people: backup.people.length, fieldsChanged };
}
