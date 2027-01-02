/**
 * Shortens the Git history of a customer's private users repository to the last months: older commits
 * become one starting commit with the same files, later commits stay. The owner runs it by hand, once a
 * year (docs/course-log.md).
 *
 *   npx tsx scripts/trim-users-history.ts <repository> --branch <name> [--months 12] [--push [--drop-side-commits]]
 *
 * <repository> is the address you clone it from. Git uses your own access to it: the script reads no
 * token, and the platform's tokens must not be used for this. Without --push (or with --dry-run) it
 * does everything in a temporary copy and changes nothing. Prints numbers and dates only, also when
 * something fails: no file names, emails or commit messages. Needs Git 2.32 or later.
 */
import { trimHistory, TrimError, type TrimReport } from "../lib/history-trim";
import { readArguments } from "../lib/history-trim/options";

const say = (line: string) => console.log(`trim-users-history: ${line}`);

function describe(r: TrimReport): string[] {
  const lines = [`commits: ${r.commits}, dated ${r.firstDay} to ${r.lastDay}`];
  if (r.outcome !== "nothing to do") {
    lines.push(`older than ${r.limitDay}: ${r.older}, which become one starting commit dated ${r.startDay}`);
    lines.push(`later commits that stay: ${r.stay}`);
    if (r.leftOut) lines.push(`later commits of side branches from before the start: ${r.leftOut}, of which only the merge stays, with the same files. --push needs --drop-side-commits then`);
    lines.push("checked: the files are the same as before, in the newest version and in every version that stays");
  }
  if (r.olderDates) lines.push(`note: commits with an older date that stay, because they are built on a later one: ${r.olderDates}`);
  if (r.otherRefs) lines.push(`note: other branches and tags with older commits: ${r.otherRefs}. Trim or delete them too, or the old history stays there`);
  return lines;
}

const OUTCOMES: Record<TrimReport["outcome"], string> = {
  "nothing to do": "nothing to do: no older history on this branch",
  "dry run": "dry run: nothing was pushed. Run it again with --push to replace the branch",
  pushed: "done: the branch has the shorter history now",
};

/** Ctrl+C and the like stop git and this run, and the temporary copy is still removed. */
function stopSignal(): AbortSignal {
  const stop = new AbortController();
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(name, () => stop.abort());
  return stop.signal;
}

async function main() {
  const options = readArguments(process.argv.slice(2));
  say("copying the repository");
  const report = await trimHistory({ ...options, now: new Date(), signal: stopSignal() });
  for (const line of [...describe(report), OUTCOMES[report.outcome]]) say(line);
}

/** Only our own texts: another error can quote a path or an argument. */
function reason(e: unknown): string {
  if (e instanceof TrimError) return e.message;
  const code = e instanceof Error && "code" in e ? String(e.code) : "";
  return `unexpected error${/^[A-Z_]+$/.test(code) ? ` (${code})` : ""}`;
}

main().catch((e) => {
  console.error(`trim-users-history: ${reason(e)}`);
  process.exit(1);
});
