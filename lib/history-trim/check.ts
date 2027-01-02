/** Checks the trimmed history before it is pushed, with what git reads back, not with what was planned. */
import { TrimError, type Git } from "./git";
import { parseHistory, type Commit } from "./plan";
import { treesOf } from "./rewrite";

/** Every commit that `id` is built on, and itself, each after its parents. */
export async function readHistory(git: Git, id: string): Promise<Commit[]> {
  const out = await git(["rev-list", "--timestamp", "--parents", "--topo-order", "--reverse", id, "--"], "the history could not be read");
  return parseHistory(out.toString());
}

/** Stops unless every commit has the same files as the one it was made from. `newIds`: old id → new id. */
export async function checkSameFiles(git: Git, newIds: Map<string, string>): Promise<void> {
  const before = await treesOf(git, [...newIds.keys()]);
  const after = await treesOf(git, [...newIds.values()]);
  if (before.some((tree, i) => tree !== after[i])) throw new TrimError("the files before and after are not the same, so nothing was pushed");
}

/** Stops unless the history of `head` has exactly the planned commits, so nothing older hangs on to it. */
export async function checkOnlyPlanned(git: Git, head: string, newIds: Map<string, string>): Promise<void> {
  const planned = new Set(newIds.values());
  const found = await readHistory(git, head);
  if (found.length !== planned.size || found.some((c) => !planned.has(c.id))) {
    throw new TrimError("the new history doesn't have the commits it should, so nothing was pushed");
  }
}
