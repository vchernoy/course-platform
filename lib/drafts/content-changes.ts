/**
 * Structural edits from the admin: files of one course or site that change together, such as a new
 * page and its entry in site.yaml. The planning code (lib/admin-site-page-crud.ts) says what each
 * file holds now and what it should hold; this applies all of it, or nothing. Like publishing a draft
 * (lib/drafts/publish-local.ts), it is a commit when the content source has `publish:`
 * (lib/drafts/git-commit.ts), otherwise a direct write, which doesn't work on Vercel.
 */
import fs from "fs";
import path from "path";
import { assertNoCrossSourceLink, findCollectionItem, type ContentCollection } from "@/lib/content-roots";
import { sitePageFilesystemMutationBlockedReason } from "@/lib/drafts/deployment-policy";
import { commitFilesToGitHub, GitCommitHttpError } from "@/lib/drafts/git-commit";
import { usableGitPublishTarget, type GitPublishDeps } from "@/lib/drafts/git-publish";
import { GIT_SETTINGS_HINT } from "@/lib/drafts/publish-messages";
import { isSafeSlug } from "@/lib/slug";

/**
 * `path` inside the course's or site's folder. `before` null: a new file. `after` null: delete it.
 * `after` equal to `before`: the file isn't written, but nothing is unless it still holds that.
 * With `anyText` too, it only has to exist: its text may be another one by now, and stays.
 */
export type ContentChange = { path: string; before: string | null; after: string | null; anyText?: true };
export type ContentPlan = { ok: true; changes: ContentChange[] } | { ok: false; error: string };

export type ContentChangeResult = { ok: true; live: "now" | "next-deploy" } | { ok: false; error: string };

export const CONTENT_CHANGED_MSG =
  "Nothing was changed: these files are different in the repository now (another change in the last minutes, or a commit). Reload after the next deploy (about 15 minutes) and try again.";
export const CONTENT_CHANGED_ON_DISK_MSG = "Nothing was changed: the files changed meanwhile. Reload the page and try again.";
export const CONTENT_COMMIT_FAILED_MSG =
  "Saving to the content repository failed, or GitHub didn't confirm it. Try again in a minute: a change that did get through isn't made twice.";
export const NEXT_DEPLOY_NOTE = "It shows here and on the site after the next deploy, in about 15 minutes. Until then, another change to the same course or site may have to wait.";

/** Only a site's settings and pages, and a course's outline and lesson pages. */
function allowedPath(collection: ContentCollection, rel: string): boolean {
  const parts = rel.split("/");
  if (parts.length === 1) return rel === (collection === "sites" ? "site.yaml" : "offering.yaml");
  const [dir, name, ...more] = parts as [string, string];
  if (more.length || !name.endsWith(".mdx") || !isSafeSlug(name.slice(0, -4))) return false;
  return collection === "sites" ? dir === "pages" : isSafeSlug(dir);
}

/** Whether a change says "must exist" and nothing else: never a file to create, write or delete. */
const onlyExists = (c: ContentChange) => c.anyText === true && c.before !== null && c.before === c.after;

const readOrNull = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);

/** Undo one step after a failed write; the write's own error is the one to report. */
function restore(undo: () => void): void {
  try {
    undo();
  } catch {
    /* best effort */
  }
}

/**
 * Writes the changes under `dir`; on a failure everything is put back. No `await` between the check
 * and the writes, so two requests at once can't both pass it.
 */
export function writeContentChanges(dir: string, changes: readonly ContentChange[]): { ok: true } | { ok: false; error: string } {
  // New files first, then the YAML that names them; the YAML that drops a file before the file goes.
  const rank = (c: ContentChange) => (c.before === null ? 0 : c.after === null ? 2 : 1);
  const steps = changes.filter((c) => c.after !== c.before).sort((a, b) => rank(a) - rank(b)).map((c) => ({ ...c, file: path.join(/*turbopackIgnore: true*/ dir, c.path) }));
  const done: (() => void)[] = [];
  try {
    const stillThere = (c: ContentChange) => {
      const now = readOrNull(path.join(/*turbopackIgnore: true*/ dir, c.path));
      return onlyExists(c) ? now !== null : now === c.before;
    };
    if (!changes.every(stillThere)) return { ok: false, error: CONTENT_CHANGED_ON_DISK_MSG };
    for (const { file, before, after } of steps) {
      done.unshift(before === null ? () => fs.unlinkSync(file) : () => fs.writeFileSync(file, before, "utf8"));
      if (after === null) fs.unlinkSync(file);
      else {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, after, "utf8");
      }
    }
    return { ok: true };
  } catch (e) {
    for (const undo of done) restore(undo);
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Why the admin can't change this item's structure here, or null; also shown next to the controls. */
export function contentChangesBlockedReason(collection: ContentCollection, slug: string, deps: GitPublishDeps = {}): string | null {
  const item = findCollectionItem(collection, slug);
  if (!item) return "Not found.";
  const git = usableGitPublishTarget(item.dir, deps);
  if (git.target) return null;
  return git.reason ?? sitePageFilesystemMutationBlockedReason();
}

/**
 * Applies a plan to a course or site. The slug must come from the server's own checks; `message` is
 * the commit's, without anyone's email, since repositories may be shared.
 */
export async function applyContentChanges(
  collection: ContentCollection,
  slug: string,
  changes: readonly ContentChange[],
  message: string,
  deps: GitPublishDeps = {}
): Promise<ContentChangeResult> {
  const blocked = contentChangesBlockedReason(collection, slug, deps);
  if (blocked) return { ok: false, error: blocked };
  const item = findCollectionItem(collection, slug)!;
  for (const c of changes) {
    const file = path.join(/*turbopackIgnore: true*/ item.dir, c.path);
    if (!allowedPath(collection, c.path)) return { ok: false, error: "Refusing to change a file outside this course's or site's pages." };
    // A link could lead to another source, and a commit would replace the link with a file.
    assertNoCrossSourceLink(file);
    if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) return { ok: false, error: `${c.path} is a link to another file. Edit it by hand.` };
  }

  const git = usableGitPublishTarget(item.dir, deps);
  if (!git.target) {
    const written = writeContentChanges(item.dir, changes);
    return written.ok ? { ok: true, live: "now" } : written;
  }
  const { target } = git;
  try {
    const result = await commitFilesToGitHub(
      target,
      changes.map((c) => ({ path: `${target.repoPath}/${c.path}`, expected: c.before, content: c.after, ...(onlyExists(c) ? { anyText: true as const } : {}) })),
      message,
      deps
    );
    return result === "committed" ? { ok: true, live: "next-deploy" } : { ok: false, error: CONTENT_CHANGED_MSG };
  } catch (e) {
    // No token or response details: status codes only.
    console.error(`[content] ${target.repo}: ${e instanceof Error ? e.message : String(e)}`);
    return {
      ok: false,
      error: e instanceof GitCommitHttpError && e.status === 422
        ? `${CONTENT_COMMIT_FAILED_MSG} ${GIT_SETTINGS_HINT}`
        : CONTENT_COMMIT_FAILED_MSG,
    };
  }
}
