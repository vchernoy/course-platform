/**
 * Shortens the history of one branch of a private repository: the last commit before the limit becomes
 * a starting commit with the same files, and the later commits follow with their authors, dates and
 * messages. Used by scripts/trim-users-history.ts; what it is for: docs/course-log.md.
 *
 * All the work is done in a fresh copy in a temporary folder. The branch itself changes only at the
 * end, with `push`, and only if it still has the commit that was copied.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkOnlyPlanned, checkSameFiles, readHistory } from "./check";
import { gitIn, gitRunner, TrimError, type Git } from "./git";
import { limitDay, planTrim, secondsOf, type Commit, type TrimPlan } from "./plan";
import { replaceBranch } from "./publish";
import { writeTrimmed } from "./rewrite";

export { TrimError };

export type TrimOptions = {
  repository: string;
  branch: string;
  months: number;
  push: boolean;
  /** Push also when later commits of a side branch go (`leftOut`). */
  dropSideCommits: boolean;
  now: Date;
  signal: AbortSignal;
};

/** Numbers and days (UTC) only: nothing in it names a file or a person. */
export type TrimReport = {
  commits: number;
  firstDay: string;
  lastDay: string;
  limitDay: string;
  /** The day of the starting commit, if anything is older than the limit. */
  startDay?: string;
  older: number;
  stay: number;
  /** Of `stay`: with a date before the limit, but built on a later commit. */
  olderDates: number;
  leftOut: number;
  /** Other branches and tags that hold commits from before the limit. */
  otherRefs: number;
  outcome: "nothing to do" | "dry run" | "pushed";
};

type Ref = { id: string; name: string };

const dayOf = (at: number) => new Date(at * 1000).toISOString().slice(0, 10);

/** Runs `work` in a new folder that only this user can open, and removes it also after an error. */
async function inTemporaryFolder<T>(work: (folder: string) => Promise<T>): Promise<T> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "history-trim-"));
  try {
    return await work(folder);
  } finally {
    try {
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      console.error(`The temporary copy could not be removed. Delete it yourself: ${folder}`);
    }
  }
}

/** A full copy without checked-out files: every branch and tag, and all their history. */
async function copyRepository(git: Git, repository: string, folder: string): Promise<Git> {
  const dir = path.join(folder, "copy.git");
  const failure = "the repository could not be copied. Check its address and that your own Git access can read it";
  // The owner's own settings can give the remote another name than "origin".
  const named = ["-c", "clone.defaultRemoteName=origin"];
  await git([...named, "clone", "--bare", "--quiet", "--reject-shallow", "--", repository, dir], failure);
  return gitIn(git, dir);
}

async function branchesAndTags(git: Git): Promise<Ref[]> {
  const out = await git(["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads", "refs/tags"], "the branches could not be read");
  return out
    .toString()
    .split("\n")
    .filter(Boolean)
    .map((line) => ({ id: line.slice(0, line.indexOf(" ")), name: line.slice(line.indexOf(" ") + 1) }));
}

/** How many of `refs` hold a commit from before the limit that isn't in the new history. */
async function countOldRefs(git: Git, refs: Ref[], limit: number, newIds: Set<string>): Promise<number> {
  let count = 0;
  for (const ref of refs) {
    const history = await readHistory(git, ref.id);
    if (history.some((c) => c.at < limit && !newIds.has(c.id))) count++;
  }
  return count;
}

function summary(history: Commit[], plan: TrimPlan, limit: number): Omit<TrimReport, "otherRefs" | "outcome"> {
  const times = history.map((c) => c.at).sort((a, b) => a - b);
  return {
    commits: history.length,
    firstDay: dayOf(times[0]!),
    lastDay: dayOf(times.at(-1)!),
    limitDay: dayOf(limit),
    startDay: plan.start && dayOf(plan.start.at),
    older: plan.older,
    stay: plan.stay.length,
    olderDates: plan.stay.filter((c) => c.at < limit).length,
    leftOut: plan.leftOut,
  };
}

/** Writes the shorter history into the copy and checks it; the new id of each commit that stays. */
async function shorten(git: Git, before: string, plan: TrimPlan): Promise<Map<string, string>> {
  const newIds = await writeTrimmed(git, plan);
  await checkSameFiles(git, newIds);
  await checkOnlyPlanned(git, newIds.get(before)!, newIds);
  return newIds;
}

/** Later commits are what the history is kept for, so the owner has to agree before some of them go. */
const sideCommitsGo = (count: number) =>
  `nothing was pushed: ${count} later commit${count === 1 ? "" : "s"} of side branches would go, and only the merge would stay. Look at them in the repository (git log --graph). To push without them, add --drop-side-commits`;

export async function trimHistory({ repository, branch, months, push, dropSideCommits, now, signal }: TrimOptions): Promise<TrimReport> {
  return inTemporaryFolder(async (folder) => {
    const git = await copyRepository(gitRunner(signal), repository, folder);
    const refs = await branchesAndTags(git);
    const named = refs.find((r) => r.name === `refs/heads/${branch}`);
    if (!named) throw new TrimError("the repository has no such branch");

    const before = named.id;
    const history = await readHistory(git, before);
    const limit = secondsOf(limitDay(now, months));
    const plan = planTrim(history, limit);
    const newIds = await shorten(git, before, plan);
    const after = newIds.get(before)!;

    const others = refs.filter((r) => r !== named);
    const report = { ...summary(history, plan, limit), otherRefs: await countOldRefs(git, others, limit, new Set(newIds.values())) };
    if (after === before) return { ...report, outcome: "nothing to do" };
    if (!push) return { ...report, outcome: "dry run" };
    if (plan.leftOut && !dropSideCommits) throw new TrimError(sideCommitsGo(plan.leftOut));
    await replaceBranch(git, branch, before, after);
    return { ...report, outcome: "pushed" };
  });
}
