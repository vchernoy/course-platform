/**
 * Puts a daily student-state backup (`user-state/backup.json` from a customer's users repository,
 * lib/user-state-backup.ts) back into Upstash Redis. Never overwrites: what Redis already has wins,
 * payment session lists are joined. Safe to run twice and for several customers' files.
 *
 *   KV_REST_API_URL=… KV_REST_API_TOKEN=… npx tsx scripts/restore-user-state.ts <backup.json> [--dry-run]
 *
 * (or UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN). Prints counts only. See docs/user-state.md.
 */
import fs from "node:fs";
import { parseBackup, restoreUserState } from "../lib/user-state-backup";
import { userStateStore } from "../lib/user-state";

async function main() {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith("--"));
  const dryRun = args.includes("--dry-run");
  if (!file) throw new Error("usage: restore-user-state <backup.json> [--dry-run]");
  const backup = parseBackup(fs.readFileSync(file, "utf8"));
  const store = userStateStore();
  if (!store) throw new Error("Redis is not configured (KV_REST_API_URL / KV_REST_API_TOKEN)");
  const r = await restoreUserState(store, backup, { dryRun });
  console.log(`restore-user-state: ${backup.customer}: ${r.people} people, ${r.fieldsChanged} field(s) ${dryRun ? "in the file (dry run: nothing written)" : "changed"}`);
}

main().catch((e) => {
  console.error(`restore-user-state: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
