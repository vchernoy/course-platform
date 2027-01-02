/** Writes the trimmed history: new commits with the same files (trees), only their parents change. */
import { TrimError, type Git } from "./git";
import type { Commit, TrimPlan } from "./plan";

/** What stays of a commit besides its parents and message. A signature doesn't: it is for the old parents. */
const KEPT_HEADERS = /^(tree|author|committer|encoding) /;

/** The raw commit with other parents. Byte by byte (latin1), so names and messages stay as they are in any encoding. */
export function withParents(raw: Buffer, parents: string[]): Buffer {
  const text = raw.toString("latin1");
  const end = text.indexOf("\n\n");
  const [tree, ...people] = text.slice(0, end).split("\n").filter((line) => KEPT_HEADERS.test(line));
  return Buffer.from([tree, ...parents.map((p) => `parent ${p}`), ...people].join("\n") + text.slice(end), "latin1");
}

/** The starting commit: the files and the date of `start`, without its author and message. */
function startingCommit(tree: string, at: number): string {
  const who = `History trim <history-trim@invalid> ${at} +0000`;
  return `tree ${tree}\nauthor ${who}\ncommitter ${who}\n\nStart of the history that was kept\n`;
}

/** The ids of the commits' trees (all their files, names and modes), in the same order. */
export async function treesOf(git: Git, ids: string[]): Promise<string[]> {
  const out = await git(["cat-file", "--batch-check=%(objectname)"], "the commits could not be read", ids.map((id) => `${id}^{tree}\n`).join(""));
  const trees = out.toString().split("\n").slice(0, -1);
  if (trees.length !== ids.length || !trees.every((t) => /^[0-9a-f]+$/.test(t))) throw new TrimError("the commits could not be read");
  return trees;
}

/** The raw commits, in the same order. `cat-file --batch` answers "<id> commit <size>\n<bytes>\n" for each. */
async function rawCommits(git: Git, ids: string[]): Promise<Buffer[]> {
  const out = await git(["cat-file", "--batch"], "the commits could not be read", ids.map((id) => `${id}\n`).join(""));
  let at = 0;
  return ids.map(() => {
    const start = out.indexOf("\n", at) + 1;
    const size = Number(out.subarray(at, start).toString().split(" ")[2]);
    at = start + size + 1;
    return out.subarray(start, start + size);
  });
}

async function writeCommit(git: Git, commit: string | Buffer): Promise<string> {
  return (await git(["hash-object", "-t", "commit", "-w", "--stdin"], "a commit could not be written", commit)).toString().trim();
}

/** A commit without parents can be the start as it is. */
async function writeStart(git: Git, start: Commit): Promise<string> {
  if (!start.parents.length) return start.id;
  const [tree] = await treesOf(git, [start.id]);
  return writeCommit(git, startingCommit(tree!, start.at));
}

/** Writes the planned commits; the new id of each. One whose parents stay the same isn't written again. */
export async function writeTrimmed(git: Git, plan: TrimPlan): Promise<Map<string, string>> {
  const newIds = new Map<string, string>();
  if (plan.start) newIds.set(plan.start.id, await writeStart(git, plan.start));
  const raw = await rawCommits(git, plan.stay.map((c) => c.id));
  for (const [i, c] of plan.stay.entries()) {
    const parents = c.parents.flatMap((p) => newIds.get(p) ?? []);
    const same = parents.join() === c.parents.join();
    newIds.set(c.id, same ? c.id : await writeCommit(git, withParents(raw[i]!, parents)));
  }
  return newIds;
}
