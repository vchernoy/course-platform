/** Runs git for the history trim (scripts/trim-users-history.ts). */
import { spawn } from "node:child_process";

/** A reason in our own words: safe to print. */
export class TrimError extends Error {}

/** `failure` is what to say when git fails. What git itself says can name files and people, so it is never shown. */
export type Git = (args: string[], failure: string, input?: string | Buffer) => Promise<Buffer>;

/** Variables that point git at another repository, set for example while a git hook runs. */
const OTHER_REPOSITORY = ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"];

function environment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  for (const name of OTHER_REPOSITORY) delete env[name];
  return env;
}

/** Git without a shell. It waits until git is gone, also when `signal` stops it, so its folder can be removed then. */
export function gitRunner(signal: AbortSignal): Git {
  return (args, failure, input = "") =>
    new Promise((resolve, reject) => {
      const stopped = () => new TrimError("stopped");
      if (signal.aborted) return reject(stopped());
      const child = spawn("git", args, { stdio: ["pipe", "pipe", "ignore"], env: environment(), signal });
      const out: Buffer[] = [];
      child.stdout.on("data", (part: Buffer) => out.push(part));
      // Git can end without reading everything.
      child.stdin.on("error", () => {});
      child.on("error", (e: NodeJS.ErrnoException) => {
        if (e.code === "ENOENT") reject(new TrimError("git isn't installed"));
      });
      child.on("close", (code, killedBy) => {
        // Ctrl+C reaches git too, and git can be gone before this program hears of it.
        if (signal.aborted || killedBy) reject(stopped());
        else if (code === 0) resolve(Buffer.concat(out));
        else reject(new TrimError(failure));
      });
      child.stdin.end(input);
    });
}

/** The same git, in the repository at `dir`. */
export const gitIn = (git: Git, dir: string): Git => (args, failure, input) => git([`--git-dir=${dir}`, ...args], failure, input);
