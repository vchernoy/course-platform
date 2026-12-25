import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { EXTERNAL_CONTENT_DIR, type SourceSpec } from "./sources";

type GitHubSource = Extract<SourceSpec, { type: "github" }>;
export type FreshSourceProof = { identity: string; commit: string };
// Reserved at the platform's external-content root, OUTSIDE every customer/source clone
// and customer freeze snapshot. Customer/source IDs are slugs, never this filename.
export const FRESH_SOURCE_PROOF_FILE = path.join(EXTERNAL_CONTENT_DIR, "source-provenance.json");
const validSha = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
const validIdentity = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

/** Exact configured source identity, hashed so private repo names aren't in the manifest. */
function identity(customer: string, source: GitHubSource): string {
  return createHash("sha256").update(JSON.stringify([
    customer, source.id, source.type, source.repo, source.ref ?? null, source.path ?? "",
  ])).digest("hex");
}
export function freshSourceProof(customer: string, source: GitHubSource, commit: string): FreshSourceProof | null {
  return validSha(commit) ? { identity: identity(customer, source), commit } : null;
}

/** Only sync-sources writes these proofs, after clone/prune/validation and after snapshot copying.
 * The sync removes external-content entirely before clone, and the proof is outside good copies.
 * A frozen/left-out/partially fetched customer has no fresh proofs, even for a same-tuple source.
 * Failure to write is safe provided we remove any incomplete/unexpected file first. */
export function writeFreshSourceProofs(projectRoot: string, entries: readonly FreshSourceProof[]): void {
  const file = path.join(projectRoot, FRESH_SOURCE_PROOF_FILE);
  fs.rmSync(file, { force: true });
  if (!entries.length) return;
  try {
    const ids = new Set<string>();
    for (const entry of entries) {
      if (!validIdentity(entry.identity) || !validSha(entry.commit) || ids.has(entry.identity)) throw Error("invalid materialization proof");
      ids.add(entry.identity);
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, entries }) + "\n", { flag: "wx" });
  } catch {
    // Never leave a partial/old proof in the materialized tree. If deletion itself
    // is refused, fail the sync instead of trusting unknown metadata on a deploy.
    fs.rmSync(file, { force: true });
    console.warn("[content-sources] materialization proof unavailable; optional Python coloring stays off for GitHub sources.");
  }
}

export function isFreshGitHubSource(projectRoot: string, customer: string, source: GitHubSource): boolean {
  const file = path.join(projectRoot, FRESH_SOURCE_PROOF_FILE);
  try {
    // A source-provided or restored symlink is not a platform materialization proof.
    if (!fs.lstatSync(path.dirname(file)).isDirectory() || !fs.lstatSync(file).isFile()) return false;
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { version?: unknown; entries?: unknown } | null;
    if (raw?.version !== 1 || !Array.isArray(raw.entries) || Object.keys(raw).length !== 2) return false;
    const ids = new Set<string>();
    for (const entry of raw.entries) {
      if (!entry || typeof entry !== "object" || Object.keys(entry).length !== 2 || !validIdentity(entry.identity) || !validSha(entry.commit) || ids.has(entry.identity)) return false;
      ids.add(entry.identity);
    }
    return ids.has(identity(customer, source));
  } catch {
    return false;
  }
}
