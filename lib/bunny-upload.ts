import { createHash } from "node:crypto";
import { BUNNY_LIBRARY_ID_RE, isValidBunnyVideoId } from "@/lib/bunny-stream";

/**
 * Bunny Stream's management API, for uploading recordings from the admin (server-side only; never
 * import this from a client component, because it reads the library's API key).
 *
 * The key is `BUNNY_STREAM_API_KEY_<libraryId>`. It can change everything in its library, so there
 * is no variable shared by all libraries, and nothing here puts it, or an answer or error that could
 * repeat it, into a message or a log: callers only ever see a status code.
 *
 * Docs: https://bunny.net/docs/stream/tus-resumable-uploads, https://bunny.net/docs/stream/http-api
 */
export const BUNNY_API = "https://video.bunnycdn.com";
const TIMEOUT_MS = 10_000;

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

export function bunnyApiKeyName(libraryId: string): string {
  return `BUNNY_STREAM_API_KEY_${libraryId}`;
}

/** The library's API key, or null: missing, or not something that can be sent in a header. */
export function bunnyApiKey(libraryId: string, env: Env = process.env): string | null {
  if (!BUNNY_LIBRARY_ID_RE.test(libraryId)) return null;
  const key = env[bunnyApiKeyName(libraryId)]?.trim();
  return key && /^[\x21-\x7e]+$/.test(key) ? key : null;
}

/** What lets a browser upload one file into one video until `expires` (Unix seconds). */
export function bunnyUploadSignature(libraryId: string, apiKey: string, expires: number, videoId: string): string {
  return createHash("sha256").update(`${libraryId}${apiKey}${expires}${videoId}`).digest("hex");
}

/** Bunny said no (`status`), or there was no usable answer (status 0). */
export class BunnyApiError extends Error {
  constructor(readonly status: number) {
    super(status ? `Bunny answered HTTP ${status}` : "Bunny didn't answer");
  }
}

async function call(path: string, apiKey: string, init: { method: string; body?: string }, fetchImpl: Fetch): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetchImpl(`${BUNNY_API}${path}`, {
      ...init,
      headers: { AccessKey: apiKey, accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}) },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new BunnyApiError(0);
  }
  if (!res.ok) throw new BunnyApiError(res.status);
  const data: unknown = await res.json().catch(() => null);
  if (!data || typeof data !== "object") throw new BunnyApiError(0);
  return data as Record<string, unknown>;
}

/** Creates an empty video to upload into; returns its id. */
export async function createBunnyVideo(libraryId: string, apiKey: string, title: string, fetchImpl: Fetch = fetch): Promise<string> {
  const v = await call(`/library/${libraryId}/videos`, apiKey, { method: "POST", body: JSON.stringify({ title }) }, fetchImpl);
  // The API reference calls the id `guid`; the HTTP API guide calls it `videoId`.
  const id = typeof v.guid === "string" ? v.guid : v.videoId;
  if (typeof id !== "string" || !isValidBunnyVideoId(id)) throw new BunnyApiError(0);
  return id.toLowerCase();
}

/**
 * - empty: created, no complete file yet;
 * - uploaded: the file is there, encoding hasn't started;
 * - encoding, ready;
 * - failed: Bunny couldn't use the file.
 */
export type BunnyVideoState = "empty" | "uploaded" | "encoding" | "ready" | "failed";
export type BunnyVideoStatus = { state: BunnyVideoState; /** 0–100 */ progress: number };

// Bunny's VideoModelStatus: 0 created, 1 uploaded, 2 processing, 3 transcoding, 4 finished, 5 error,
// 6 upload failed, 7 just-in-time segmenting, 8 just-in-time playlists created.
const STATES: BunnyVideoState[] = ["empty", "uploaded", "encoding", "encoding", "ready", "failed", "failed", "encoding", "ready"];

/** Where Bunny is with a video; null when the library has no such video (any more). */
export async function bunnyVideoStatus(libraryId: string, apiKey: string, videoId: string, fetchImpl: Fetch = fetch): Promise<BunnyVideoStatus | null> {
  if (!isValidBunnyVideoId(videoId)) return null;
  let v: Record<string, unknown>;
  try {
    v = await call(`/library/${libraryId}/videos/${videoId}`, apiKey, { method: "GET" }, fetchImpl);
  } catch (e) {
    if (e instanceof BunnyApiError && e.status === 404) return null;
    throw e;
  }
  if (typeof v.status !== "number") throw new BunnyApiError(0);
  const progress = typeof v.encodeProgress === "number" && Number.isFinite(v.encodeProgress) ? Math.round(v.encodeProgress) : 0;
  return { state: STATES[v.status] ?? "encoding", progress: Math.min(100, Math.max(0, progress)) };
}
