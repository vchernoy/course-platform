import type { BunnyVideoState } from "@/lib/bunny-upload";

/**
 * The browser's side of uploading a recording (components/admin/RecordingUploads.tsx): what it asks
 * POST /api/recording-upload, and the answers (lib/recording-upload.ts).
 */
export const BUNNY_TUS_ENDPOINT = "https://video.bunnycdn.com/tusupload";

/** Answers of Bunny to an upload that pass by themselves: too slow, a conflict, locked by the last try, too many requests. */
const PASSING_STATUSES: ReadonlySet<number> = new Set([408, 409, 423, 429]);

/** Whether Bunny won't take this upload any more. Otherwise it can go on later from where it stopped. */
export function uploadRefusedForGood(status: number): boolean {
  return status >= 400 && status < 500 && !PASSING_STATUSES.has(status);
}

export type RecordingRequest =
  | { op: "start"; offering: string; slot: string }
  | { op: "finish"; ticket: string }
  | { op: "list"; offering: string };

export type Refused = { ok: false; error: string; /** Asking the same again later can work. */ retry?: boolean; /** Nothing is wrong: Bunny hasn't noticed yet that the file is complete. */ pending?: boolean };

/** One upload into one video: Bunny's headers, and the ticket to finish with. */
export type StartedUpload = { ok: true; libraryId: string; videoId: string; /** Unix seconds */ expires: number; signature: string; title: string; ticket: string };
export type FinishedUpload = { ok: true; videoId: string };

export type RecordingInfo = {
  videoId: string;
  slot: string;
  title: string;
  /** ISO */
  createdAt: string;
  /** At Bunny; "unknown" when Bunny gave no answer. */
  state: BunnyVideoState | "unknown";
  /** Encoding, 0–100. */
  progress: number;
  /** In the course repository's videos.yaml; `live`: also in this deployment. */
  published: boolean;
  live: boolean;
  /** The file is complete but isn't in the course: it can be added with this. */
  ticket?: string;
};
export type RecordingList = {
  ok: true;
  recordings: RecordingInfo[];
  /** Slots empty in the current deployment; optional for a browser talking to an older build. */
  emptySlots?: { slot: string; title: string }[];
};

export type RecordingAnswer<R extends RecordingRequest> = R extends { op: "start" } ? StartedUpload : R extends { op: "finish" } ? FinishedUpload : RecordingList;

/** Longer than the server's own limits towards Bunny and GitHub. */
const TIMEOUT_MS = 60_000;

/** Never throws: no answer (offline, a deploy, a server error) is a refusal that can be tried again. */
export async function recordingRequest<R extends RecordingRequest>(request: R): Promise<RecordingAnswer<R> | Refused> {
  try {
    const res = await fetch("/api/recording-upload", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
      credentials: "same-origin",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const data = (await res.json()) as { ok?: unknown; error?: unknown } | null;
    if (data?.ok === true || (data?.ok === false && typeof data.error === "string")) return data as RecordingAnswer<R> | Refused;
  } catch {
    // Reported below.
  }
  return { ok: false, error: "The site didn't answer. Check your connection and try again.", retry: true };
}
