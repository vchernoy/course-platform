/**
 * Prints the fingerprint of the current branch heads of every GitHub content source in
 * config/sources.yaml — the value the next build would publish in /build-info.json.
 * Used by .github/workflows/redeploy-on-source-change.yml; reads commits only (git ls-remote),
 * never repository contents.
 *
 * Tokens for private repositories: the variable named by the source's `tokenEnv`, or
 * SOURCES_READ_TOKEN (one read-only token for all of them). Exits 1 if any source can't be read,
 * so a missing token never looks like "changed".
 */
import { execFileSync } from "node:child_process";
import { loadSourcesConfig } from "../lib/sources";
import { githubSources, sourcesFingerprint } from "../lib/source-fingerprint";

function headCommit(repo: string, ref: string | undefined, token: string | undefined): string {
  const args: string[] = [];
  if (token) {
    const secret = Buffer.from(`x-access-token:${token}`).toString("base64");
    args.push("-c", `http.https://github.com/.extraheader=AUTHORIZATION: basic ${secret}`);
  }
  args.push("ls-remote", `https://github.com/${repo}.git`, ref ? `refs/heads/${ref}` : "HEAD");
  let out: string;
  try {
    out = execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  } catch {
    throw new Error(`cannot read ${repo}${ref ? `@${ref}` : ""} (missing or insufficient token?)`);
  }
  const sha = out.split(/\s/)[0];
  if (!sha || !/^[0-9a-f]{40}$/.test(sha)) throw new Error(`no commit found for ${repo}${ref ? `@${ref}` : ""}`);
  return sha;
}

const entries = githubSources(loadSourcesConfig(process.cwd())).map((s) => {
  const token = (s.tokenEnv && process.env[s.tokenEnv]?.trim()) || process.env.SOURCES_READ_TOKEN?.trim() || undefined;
  return { repo: s.repo, ref: s.ref, sha: headCommit(s.repo, s.ref, token) };
});
console.error(`[sources-fingerprint] ${entries.length} source(s) read`);
console.log(sourcesFingerprint(entries));
