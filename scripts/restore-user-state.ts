/**
 * Puts a daily copy of student state (lib/user-state-backup.ts) back into Upstash Redis. Never
 * overwrites: what Redis already has wins, payment session lists are joined. Safe to run twice and
 * for several customers' files.
 *
 *   # From the branch student-log of the customer's users repository (or its folder). Without --day it
 *   # only lists the copies there are.
 *   GITHUB_TOKEN_…=… KV_REST_API_URL=… KV_REST_API_TOKEN=… npx tsx scripts/restore-user-state.ts --customer <id> [--day YYYY-MM-DD] [--dry-run]
 *
 *   # From a downloaded file: a dated copy, or an old user-state/backup.json.
 *   KV_REST_API_URL=… KV_REST_API_TOKEN=… npx tsx scripts/restore-user-state.ts <file.json> [--dry-run]
 *
 * (or UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN). Prints counts only. See docs/user-state.md.
 */
import fs from "node:fs";
import { listDailyCopies, readDailyCopy } from "../lib/log-branch";
import { logErrorText } from "../lib/log-error";
import { parseBackup, restoreUserState } from "../lib/user-state-backup";
import { userStateStore } from "../lib/user-state";

const USAGE = "usage: restore-user-state <file.json> [--dry-run]\n       restore-user-state --customer <id> [--day YYYY-MM-DD] [--dry-run]";

function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args.splice(i, 2)[1];
  if (!v || v.startsWith("--")) throw new Error(USAGE);
  return v;
}

async function textsToRestore(args: string[]): Promise<{ text: string }[] | null> {
  const customer = option(args, "--customer");
  const day = option(args, "--day");
  if (args.length !== (customer ? 0 : 1) || args.some((a) => a.startsWith("--")) || (day && !customer)) throw new Error(USAGE);
  if (!customer) return [{ text: fs.readFileSync(args[0]!, "utf8") }];
  const copies = await listDailyCopies(customer);
  if (!day) {
    console.log(copies.length ? "Copies (choose one with --day; after a loss of data, one from before it):" : "There are no daily copies.");
    for (const c of copies) console.log(`  ${c.day}  ${c.kind}  ${c.size} bytes`);
    return null;
  }
  const chosen = copies.filter((c) => c.day === day);
  if (!chosen.length) throw new Error(`no copy of ${day}`);
  return Promise.all(chosen.map(async (c) => ({ text: await readDailyCopy(c) })));
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const texts = await textsToRestore(args.filter((a) => a !== "--dry-run"));
  if (!texts) return;
  // Every file is checked before anything is written.
  const backups = texts.map((t) => parseBackup(t.text));
  const store = userStateStore();
  if (!store) throw new Error("Redis is not configured (KV_REST_API_URL / KV_REST_API_TOKEN)");
  for (const backup of backups) {
    const r = await restoreUserState(store, backup, { dryRun });
    console.log(`restore-user-state: ${backup.customer}: ${r.people} people, ${r.fieldsChanged} field(s) ${dryRun ? "in the file (dry run: nothing written)" : "changed"}`);
  }
}

main().catch((e) => {
  // A parse error quotes the file, which holds students' data: not printed.
  const why = e instanceof SyntaxError ? "the file is not JSON" : e instanceof Error && e.message === USAGE ? USAGE : logErrorText(e);
  console.error(`restore-user-state: ${why}`);
  process.exit(1);
});
