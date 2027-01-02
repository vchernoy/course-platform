/** Puts the trimmed history on the branch, only if nobody changed the branch meanwhile. */
import { TrimError, type Git } from "./git";

async function remoteCommit(git: Git, ref: string): Promise<string> {
  try {
    return (await git(["ls-remote", "origin", ref], "")).toString().split("\t")[0]!;
  } catch {
    throw new TrimError("the push didn't finish, and the branch can't be read. Run it without --push to see what is there");
  }
}

/** Replaces the branch. `before` is the commit it must still have: git checks that and replaces it in one step. */
export async function replaceBranch(git: Git, branch: string, before: string, after: string): Promise<void> {
  const ref = `refs/heads/${branch}`;
  try {
    await git(["push", "--quiet", "--no-follow-tags", `--force-with-lease=${ref}:${before}`, "origin", `${after}:${ref}`], "");
    return;
  } catch {
    // Why it failed: see what the branch has now.
  }
  const now = await remoteCommit(git, ref);
  if (now === after) return;
  if (now !== before) throw new TrimError("the branch changed meanwhile, so nothing was replaced and nothing is lost. Run it again");
  throw new TrimError("the push was refused and the branch is as it was. Check that you may write to it and that its rules allow a forced push");
}
