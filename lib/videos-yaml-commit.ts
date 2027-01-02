/**
 * Adding one recording to an offering's `videos.yaml` in the content repository, as a commit through
 * GitHub's Contents API (the upload from the admin, lib/recording-upload.ts).
 *
 * Unlike publishing a draft (lib/drafts/git-publish.ts), this doesn't ask that the file still equals
 * what this build serves: it edits the repository's current file, so a second upload doesn't have to
 * wait for the deploy after the first. Everything else in the file, comments included, stays as it is.
 */
import { isDeepStrictEqual } from "node:util";
import { isMap, isScalar, YAMLMap } from "yaml";
import type { GitPublishTarget } from "@/lib/drafts/git-publish";
import { validateVideosContent, type OfferingVideoEntry, type OfferingVideoMap } from "@/lib/offering-videos";
import { parseYamlDocument, yamlError } from "@/lib/parse-yaml";

type Fetch = typeof fetch;
export type VideosYamlDeps = { fetch?: Fetch; env?: Record<string, string | undefined> };

const TIMEOUT_MS = 10_000;

/** A message that may be shown to the owner: never an answer's text, a header or a token. */
export class VideosYamlError extends Error {}

function parseVideos(text: string) {
  const doc = parseYamlDocument(text);
  let videos: OfferingVideoMap;
  try {
    if (doc.errors.length) throw yamlError(doc.errors[0]);
    videos = validateVideosContent(doc.toJS());
  } catch {
    throw new VideosYamlError("videos.yaml in the course repository isn't valid, so nothing was added. Fix the file first.");
  }
  return { doc, videos };
}

const entryOf = (videos: OfferingVideoMap, id: string): OfferingVideoEntry | undefined => (Object.hasOwn(videos, id) ? videos[id] : undefined);

/** The entry of this id in the file's text, if any. */
export function videoEntryIn(text: string, id: string): OfferingVideoEntry | undefined {
  return entryOf(parseVideos(text).videos, id);
}

/**
 * The file's text with one more entry at the end of `videos`. The caller has checked that `id` isn't
 * there; the result is read back, and must be the old entries plus exactly this one.
 */
export function withVideoEntry(text: string, id: string, entry: OfferingVideoEntry): string {
  const { doc, videos } = parseVideos(text);
  if (entryOf(videos, id)) throw new VideosYamlError(`videos.yaml already has an entry "${id}".`);
  const map = doc.get("videos");
  if (!isMap(map)) throw new VideosYamlError("videos.yaml in the course repository can't be edited automatically.");
  // The templates start with `videos: {}`: the first entry turns it into an ordinary block.
  if (map.items.length === 0) (map as YAMLMap).flow = false;
  const node = doc.createNode(entry) as YAMLMap;
  // Ids are quoted, as in the docs and the templates.
  for (const key of ["libraryId", "videoId"]) {
    const value = node.get(key, true);
    if (isScalar(value)) value.type = "QUOTE_DOUBLE";
  }
  map.set(doc.createNode(id), node);
  // Long lines (titles, comments) stay on one line.
  const out = doc.toString({ lineWidth: 0 });
  const next = text.includes("\r\n") ? out.replace(/\r?\n/g, "\r\n") : out;
  if (!isDeepStrictEqual({ ...parseVideos(next).videos }, { ...videos, [id]: entry })) {
    throw new VideosYamlError("videos.yaml in the course repository can't be edited automatically.");
  }
  return next;
}

function api(target: GitPublishTarget, deps: VideosYamlDeps) {
  const token = (deps.env ?? process.env)[target.tokenEnv]?.trim();
  if (!token) throw new VideosYamlError(`Publishing isn't set up yet: the ${target.tokenEnv} token is missing in this deployment.`);
  const url = `https://api.github.com/repos/${target.repo}/contents/${target.repoPath.split("/").map(encodeURIComponent).join("/")}`;
  return async (query: string, init: { method: string; body?: string }): Promise<Response> => {
    try {
      return await (deps.fetch ?? fetch)(url + query, {
        ...init,
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "course-platform",
          ...(init.body ? { "content-type": "application/json" } : {}),
        },
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new VideosYamlError("GitHub didn't answer.");
    }
  };
}

/** The repository's current `videos.yaml` (not this build's copy). */
export async function readVideosYaml(target: GitPublishTarget, deps: VideosYamlDeps = {}): Promise<{ text: string; sha: string }> {
  const res = await api(target, deps)(target.ref ? `?ref=${encodeURIComponent(target.ref)}` : "", { method: "GET" });
  if (res.status === 404) throw new VideosYamlError("The course repository has no videos.yaml for this course, or the publish token can't read it.");
  if (!res.ok) throw new VideosYamlError(`GitHub refused to read videos.yaml (HTTP ${res.status}).`);
  const file = (await res.json().catch(() => null)) as { sha?: unknown; content?: unknown; encoding?: unknown } | null;
  if (typeof file?.sha !== "string" || typeof file.content !== "string" || file.encoding !== "base64") throw new VideosYamlError("GitHub returned an unexpected file.");
  return { text: Buffer.from(file.content, "base64").toString("utf8"), sha: file.sha };
}

/**
 * Commits the entry. "added": it is there now, also when an earlier try whose answer got lost had
 * added this same video. "taken": the id holds another video, and nothing was changed. When the file
 * changes between reading and writing, it is read and edited once more.
 */
export async function commitVideoEntry(
  target: GitPublishTarget,
  id: string,
  entry: OfferingVideoEntry & { provider: "bunny" },
  message: string,
  deps: VideosYamlDeps = {}
): Promise<"added" | "taken"> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { text, sha } = await readVideosYaml(target, deps);
    const there = videoEntryIn(text, id);
    if (there) return there.provider === "bunny" && there.videoId === entry.videoId && there.libraryId === entry.libraryId ? "added" : "taken";
    const res = await api(target, deps)("", {
      method: "PUT",
      body: JSON.stringify({
        message,
        content: Buffer.from(withVideoEntry(text, id, entry), "utf8").toString("base64"),
        sha,
        ...(target.ref ? { branch: target.ref } : {}),
      }),
    });
    if (res.status === 200 || res.status === 201) return "added";
    // 409: the file has changed since it was read. Everything else, 422 (an invalid request) included,
    // would only be refused again.
    if (res.status !== 409) throw new VideosYamlError(`GitHub refused the change to videos.yaml (HTTP ${res.status}).`);
  }
  throw new VideosYamlError("videos.yaml kept changing in the course repository.");
}
