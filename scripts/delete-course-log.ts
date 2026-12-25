/**
 * Deletes one person's course log (lib/course-log.ts) from Upstash Redis, for a request to delete
 * their data: of every course, or of one. The daily copies drop it by themselves: today's next copy
 * has it no more, and the last dated file that does goes after 7 days,
 * or at most 30 if it is held as the last good one (lib/log-branch.ts).
 *
 *   KV_REST_API_URL=… KV_REST_API_TOKEN=… npx tsx scripts/delete-course-log.ts <email> [--course <slug>] [--dry-run]
 *
 * (or UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN). Prints course names and counts, never the
 * email. The rest of a deletion request: docs/course-log.md.
 */
import { courseLogStore, parseLogKey, personId } from "../lib/course-log";
import { logKeysOf } from "../lib/course-log-backup";
import { isSafeSlug } from "../lib/slug";

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const rest = args.filter((a) => a !== "--dry-run");
  const at = rest.indexOf("--course");
  const course = at >= 0 ? rest.splice(at, 2)[1] : undefined;
  const email = rest[0]?.trim() ?? "";
  if (rest.length !== 1 || !/^[^\s@]+@[^\s@]+$/.test(email) || (at >= 0 && !(course && isSafeSlug(course)))) {
    throw new Error("usage: delete-course-log <email> [--course <slug>] [--dry-run]");
  }
  const store = courseLogStore();
  if (!store) throw new Error("Redis is not configured (KV_REST_API_URL / KV_REST_API_TOKEN)");
  const keys = await logKeysOf(store, personId(email), course);
  const courses = keys.map((k) => parseLogKey(k)!.offering).join(", ") || "none";
  if (dryRun) console.log(`delete-course-log: ${keys.length} log(s) (courses: ${courses}); dry run: nothing deleted`);
  else console.log(`delete-course-log: ${await store.remove(keys)} log(s) deleted (courses: ${courses})`);
}

main().catch((e) => {
  console.error(`delete-course-log: ${e instanceof Error ? e.message.split(/,? *command was:/)[0] : "failed"}`);
  process.exit(1);
});
