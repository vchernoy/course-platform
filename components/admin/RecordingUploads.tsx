"use client";

import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import type { Upload } from "tus-js-client";
import { BUNNY_TUS_ENDPOINT, recordingRequest, uploadRefusedForGood, type RecordingInfo, type StartedUpload } from "@/lib/recording-upload-client";

/**
 * Uploads a lesson's recording from the owner's browser straight to Bunny (#20): one control per
 * module whose recording slot is empty, and what became of the uploads started here.
 *
 * The file goes over TUS (tus-js-client), which continues from where it stopped after a pause or a
 * dropped connection, as long as this page stays open. When it is complete, the server adds it to
 * the course (lib/recording-upload.ts). A page closed after that point loses nothing: the list then
 * offers to add the uploaded video.
 */

/** Short drops are retried without a word; after the last delay the upload waits for "Resume". */
const RETRY_DELAYS_MS = [0, 3_000, 5_000, 10_000, 20_000, 30_000];
/** Bunny may take a moment to notice that a file is complete. */
const FINISH_TRIES = 8;
const FINISH_WAIT_MS = 5_000;
const REFRESH_MS = 20_000;

const VIDEO_FILE_RE = /\.(mp4|m4v|mov|mkv|webm|avi|mpe?g|ts)$/i;
const isVideoFile = (f: File) => f.type.startsWith("video/") || (!f.type && VIDEO_FILE_RE.test(f.name));

const buttonClass = "inline-flex rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-sm font-medium text-zinc-800 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50";
const primaryClass = "inline-flex rounded-lg bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-50";
/** The browser draws the picker's own button; without these it reads as plain text. Transparent, so it follows the page style (app/styles.css darkens only .bg-white). */
const fileInputClass = "mt-1 block w-full cursor-pointer text-sm text-zinc-600 file:mr-3 file:cursor-pointer file:rounded-lg file:border file:border-solid file:border-zinc-300 file:bg-transparent file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-zinc-800 hover:file:bg-zinc-50";

function size(bytes: number): string {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${Math.max(bytes / 1e6, 0.1).toFixed(bytes >= 1e7 ? 0 : 1)} MB`;
}

const day = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Phase =
  | { at: "idle"; error?: string }
  | { at: "confirm"; file: File | null; error?: string }
  | { at: "starting" }
  /** `sent`: bytes that left the browser. Bunny may have fewer: it says how many only when the upload goes on after a stop. */
  | { at: "uploading"; sent: number; total: number }
  /** `dropped`: not by the owner; `status`: what Bunny answered, 0 for no answer. */
  | { at: "paused"; sent: number; total: number; dropped: boolean; status: number }
  | { at: "saving" }
  | { at: "unsaved"; error: string }
  | { at: "done" };

/** Bunny can't say right now how much of the file it has (see onAfterResponse). */
class NoOffsetNow extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

const CANCEL = "Cancel this upload? What was sent so far can't be used, and the next upload starts from the beginning.";
const LEAVE = "A recording is still uploading. Leave this page and stop the upload?";

/** Asks before the page is left while `active`: closing or reloading it, or following a link. */
function useLeaveWarning(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    // Links inside the site change the page without unloading it. Before Next.js sees the click.
    const onClick = (e: MouseEvent) => {
      const link = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (!link || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (link.getAttribute("target") === "_blank" || link.getAttribute("href")!.startsWith("#")) return;
      if (window.confirm(LEAVE)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("beforeunload", onUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [active]);
}

type SlotProps = {
  offering: string;
  slot: string;
  title: string;
  canStart: boolean;
  /** The video this page puts into the slot (null: none any more). */
  onVideo: (slot: string, videoId: string | null) => void;
  onChange: () => void;
  onActive: (slot: string, active: boolean) => void;
};

function SlotUpload({ offering, slot, title, canStart, onVideo, onChange, onActive }: SlotProps) {
  const [phase, setPhase] = useState<Phase>({ at: "idle" });
  const upload = useRef<Upload | null>(null);
  const started = useRef<StartedUpload | null>(null);
  const gone = useRef(false);

  const active = phase.at === "starting" || phase.at === "uploading" || phase.at === "paused" || phase.at === "saving";
  const reportActive = useEffectEvent((on: boolean) => onActive(slot, on));
  useEffect(() => {
    reportActive(active);
    return () => reportActive(false);
  }, [active]);

  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      void upload.current?.abort();
    };
  }, []);

  const finish = async () => {
    const ticket = started.current?.ticket;
    if (!ticket) return;
    setPhase({ at: "saving" });
    let answer = await recordingRequest({ op: "finish", ticket });
    for (let i = 1; i < FINISH_TRIES && !answer.ok && answer.pending && !gone.current; i++) {
      await wait(FINISH_WAIT_MS);
      if (gone.current) return;
      answer = await recordingRequest({ op: "finish", ticket });
    }
    if (gone.current) return;
    if (answer.ok) {
      // The video stays this page's own: a list from before it was published would call it unfinished.
      setPhase({ at: "done" });
      onChange();
      return;
    }
    if (answer.retry) {
      // The ticket stays, so "Try again" adds the same video without uploading it again.
      setPhase({ at: "unsaved", error: answer.error });
      return;
    }
    setPhase({ at: "idle", error: answer.error });
    onVideo(slot, null);
    onChange();
  };

  const start = async (file: File) => {
    if (!canStart) return;
    setPhase({ at: "starting" });
    // Loaded first (after a deploy it may be gone), so that no empty video is created for nothing.
    const tus = await import("tus-js-client").catch(() => null);
    const answer = tus ? await recordingRequest({ op: "start", offering, slot }) : null;
    if (gone.current) return;
    if (!tus || !answer?.ok) {
      setPhase({ at: "confirm", file, error: answer && !answer.ok ? answer.error : "The upload couldn't be started. Reload the page and try again." });
      if (answer && !answer.ok) onChange(); // The slot may have been filled since this page loaded.
      return;
    }
    started.current = answer;
    onVideo(slot, answer.videoId);
    let sent = 0;
    const u = new tus.Upload(file, {
      endpoint: BUNNY_TUS_ENDPOINT,
      retryDelays: RETRY_DELAYS_MS,
      headers: {
        AuthorizationSignature: answer.signature,
        AuthorizationExpire: String(answer.expires),
        VideoId: answer.videoId,
        LibraryId: answer.libraryId,
      },
      metadata: { filetype: file.type || "video/mp4", title: answer.title },
      // The upload can only continue while this page and its ticket are here, so nothing is kept in the browser.
      storeFingerprintForResuming: false,
      onProgress: (bytes) => {
        if (upload.current !== u) return;
        sent = bytes;
        setPhase({ at: "uploading", sent, total: file.size });
      },
      onAfterResponse: (req, res) => {
        // To go on, the client asks where it stopped (HEAD), and after most errors there it starts the
        // file again from the beginning. When the error passes by itself, it asks again instead.
        const status = res.getStatus();
        if (req.getMethod() === "HEAD" && status >= 400 && !uploadRefusedForGood(status)) throw new NoOffsetNow(status);
      },
      onSuccess: () => {
        if (upload.current === u) void finish();
      },
      onError: (e) => {
        if (upload.current !== u) return; // cancelled
        const cause = "causingError" in e ? e.causingError : null;
        const status = cause instanceof NoOffsetNow ? cause.status : "originalResponse" in e ? (e.originalResponse?.getStatus() ?? 0) : 0;
        if (uploadRefusedForGood(status)) {
          // Not a matter of the connection: Bunny no longer takes this upload.
          setPhase({ at: "idle", error: `Bunny refused the upload (HTTP ${status}). Start it again.` });
          onVideo(slot, null);
          onChange();
        } else {
          setPhase({ at: "paused", sent, total: file.size, dropped: true, status });
        }
      },
    });
    upload.current = u;
    setPhase({ at: "uploading", sent: 0, total: file.size });
    u.start();
  };

  const pause = () => {
    if (phase.at !== "uploading") return;
    void upload.current?.abort();
    setPhase({ ...phase, at: "paused", dropped: false, status: 0 });
  };
  const resume = () => {
    if (phase.at !== "paused") return;
    setPhase({ at: "uploading", sent: phase.sent, total: phase.total });
    upload.current?.start();
  };
  /** Only here in the browser: the video Bunny made for it stays, and is listed as unfinished. */
  const cancel = () => {
    if (phase.at !== "paused" || !window.confirm(CANCEL)) return;
    void upload.current?.abort();
    upload.current = null;
    started.current = null;
    setPhase({ at: "idle" });
    onVideo(slot, null);
    onChange();
  };

  // Back online after a drop: go on without a click.
  const dropped = phase.at === "paused" && phase.dropped;
  const onOnline = useEffectEvent(resume);
  useEffect(() => {
    if (!dropped) return;
    const go = () => onOnline();
    window.addEventListener("online", go);
    return () => window.removeEventListener("online", go);
  }, [dropped]);

  // Never 100: the last bytes are sent before Bunny has them, and its answer ends this phase.
  const percent = (p: { sent: number; total: number }) => (p.total ? Math.min(99, Math.floor((p.sent / p.total) * 100)) : 0);

  if (phase.at === "idle") {
    return (
      <div className="space-y-2">
        <button type="button" className={buttonClass} disabled={!canStart} onClick={() => setPhase({ at: "confirm", file: null })} aria-label={`Upload recording for ${title}`}>
          Upload recording
        </button>
        {phase.error ? <Problem>{phase.error}</Problem> : null}
      </div>
    );
  }
  if (phase.at === "confirm") {
    const { file } = phase;
    const pick = (f: File | null) =>
      setPhase(!f ? { at: "confirm", file: null } : !isVideoFile(f) ? { at: "confirm", file: null, error: `${f.name} isn't a video file.` } : f.size === 0 ? { at: "confirm", file: null, error: `${f.name} is empty.` } : { at: "confirm", file: f });
    return (
      <div className="space-y-3">
        <p className="text-sm text-zinc-700">
          Students will see this recording in <strong className="text-zinc-900">{title}</strong>. Check that it is the right lesson: a recording can&apos;t be replaced from here yet.
        </p>
        <label className="block text-sm text-zinc-700">
          Video file
          <input type="file" accept="video/*,.mp4,.m4v,.mov,.mkv,.webm" className={fileInputClass} onChange={(e) => pick(e.target.files?.[0] ?? null)} />
        </label>
        {file ? <p className="text-sm text-zinc-600">{file.name}, {size(file.size)}</p> : null}
        <p className="text-xs text-zinc-500">It is published right after the upload, with the next deploy (about 15 minutes). Keep this tab open until the upload ends.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={primaryClass} disabled={!file || !canStart} onClick={() => file && void start(file)}>Upload and publish</button>
          <button type="button" className={buttonClass} onClick={() => setPhase({ at: "idle" })}>Cancel</button>
        </div>
        {phase.error ? <Problem>{phase.error}</Problem> : null}
      </div>
    );
  }
  if (phase.at === "starting") return <p role="status" className="text-sm text-zinc-600">Starting the upload…</p>;
  if (phase.at === "uploading" || phase.at === "paused") {
    return (
      <div className="space-y-2">
        <progress max={100} value={percent(phase)} aria-label={`Upload of ${title}`} className="h-2 w-full" />
        <p className="text-sm text-zinc-700">
          {phase.at === "paused" ? "Paused at" : "Uploading:"} {percent(phase)}% ({size(phase.sent)} of {size(phase.total)} sent).{" "}
          {phase.at === "uploading" ? "Keep this tab open." : "Bunny may have received a little less; the upload goes on from what it has."}
        </p>
        {phase.at === "paused" && phase.dropped ? <Problem>{phase.status ? `Bunny can't take more of the file right now (HTTP ${phase.status}). Wait a moment, then resume: the upload continues from here.` : "The connection was lost. The upload continues from here when you resume."}</Problem> : null}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={buttonClass} onClick={phase.at === "paused" ? resume : pause}>{phase.at === "paused" ? "Resume" : "Pause"}</button>
          {phase.at === "paused" ? <button type="button" className={buttonClass} onClick={cancel} aria-label={`Cancel the upload for ${title}`}>Cancel</button> : null}
        </div>
      </div>
    );
  }
  if (phase.at === "saving") return <p role="status" className="text-sm text-zinc-600">Uploaded. Adding it to the course…</p>;
  if (phase.at === "unsaved") {
    return (
      <div className="space-y-2">
        <Problem>{phase.error}</Problem>
        <button type="button" className={buttonClass} onClick={() => void finish()}>Try again</button>
      </div>
    );
  }
  return <p role="status" className="text-sm text-emerald-800">Published. Students see it after the next deploy, in about 15 minutes.</p>;
}

function Problem({ children }: { children: React.ReactNode }) {
  return <p role="alert" className="text-sm text-red-700">{children}</p>;
}

/** What to say about an upload that is in the course already. */
function publishedText(r: RecordingInfo): string {
  const where = r.live ? "" : "Published; it appears after the next deploy. ";
  if (r.state === "ready") return `${where}Ready to watch.`;
  if (r.state === "failed") return `Bunny couldn't encode this file, so students can't watch it. Check that "${r.slot}" in the course's videos.yaml still refers to Bunny video ${r.videoId}. If it does, remove that entry, wait for the deploy, then reload this page before uploading again.`;
  if (r.state === "unknown") return `${where}Bunny gave no encoding status.`;
  return `${where}Bunny is encoding it${r.progress ? ` (${r.progress}%)` : ""}. Until that ends, the video may not start for students.`;
}

/** `replaced`: the slot has its recording, or this page is uploading one, so there is nothing to upload again. */
function Unfinished({ r, replaced, onAdd }: { r: RecordingInfo; replaced: boolean; onAdd: (r: RecordingInfo) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="space-y-2 text-sm text-zinc-600">
      <p>
        {r.state === "empty" && replaced ? `An earlier upload, started ${day(r.createdAt)}, didn't finish. If it isn't running in another tab, delete its empty video in Bunny.`
          : r.state === "empty" ? `An upload started ${day(r.createdAt)} hasn't finished. If it isn't running in another tab, upload the file again and delete the empty video in Bunny.`
          : r.state === "failed" ? `The upload of ${day(r.createdAt)} failed: Bunny couldn't use the file.${replaced ? "" : " Upload it again."}`
          : r.state === "unknown" ? `An upload was started ${day(r.createdAt)}. Bunny gave no status for it.`
          : r.ticket ? `The upload of ${day(r.createdAt)} is complete, but isn't in the course yet.`
          : `The upload of ${day(r.createdAt)} isn't used in the course, which has another recording there.`}{" "}
        <span className="text-xs text-zinc-500">Bunny video {r.videoId}</span>
      </p>
      {r.ticket && !replaced ? (
        <button
          type="button"
          className={buttonClass}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await onAdd(r);
            setBusy(false);
          }}
        >
          {busy ? "Publishing…" : "Publish this upload"}
        </button>
      ) : null}
    </div>
  );
}

export function RecordingUploads({ offering, emptySlots }: { offering: string; emptySlots: { slot: string; title: string }[] }) {
  const [recordings, setRecordings] = useState<RecordingInfo[]>([]);
  const [latestEmptySlots, setLatestEmptySlots] = useState<typeof emptySlots | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [addError, setAddError] = useState<{ videoId: string; error: string } | null>(null);
  /** Slot → the video this page is uploading or has just published: not listed as unfinished. */
  const [mine, setMine] = useState<Record<string, string | null>>({});
  const [active, setActive] = useState<Record<string, boolean>>({});
  useLeaveWarning(Object.values(active).some(Boolean));

  const listSession = useRef<{ offering: string; generation: number; pending: boolean } | null>(null);
  const refresh = useCallback(async (poll = false) => {
    // The interval, a completed upload, and a refused start can overlap. Only the
    // newest request for this mounted offering may change the available slots.
    const session = listSession.current;
    if (session?.offering !== offering) return;
    // Do not let slow successful polling starve itself by issuing a new request
    // every interval. Explicit refreshes may still supersede an in-flight list.
    if (poll && session.pending) return;
    session.pending = true;
    const generation = ++session.generation;
    const answer = await recordingRequest({ op: "list", offering });
    if (listSession.current !== session || generation !== session.generation) return;
    session.pending = false;
    if (answer.ok) {
      setRecordings(answer.recordings);
      if (answer.emptySlots !== undefined) setLatestEmptySlots(answer.emptySlots);
    }
    setListError(answer.ok ? null : answer.error);
  }, [offering]);

  useEffect(() => {
    listSession.current = { offering, generation: 0, pending: false };
    // The state is set when the answer arrives, not while rendering.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
    return () => {
      listSession.current = null;
    };
  }, [offering, refresh]);

  // While Bunny is still working on something, keep looking (not in a hidden tab).
  const working = recordings.some((r) => r.state === "uploaded" || r.state === "encoding" || (r.published && r.state === "empty"));
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh(true);
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [working, refresh]);

  const add = async (r: RecordingInfo) => {
    if (!r.ticket) return;
    setAddError(null);
    const answer = await recordingRequest({ op: "finish", ticket: r.ticket });
    if (!answer.ok) setAddError({ videoId: r.videoId, error: answer.error });
    await refresh();
  };
  const onVideo = useCallback((slot: string, videoId: string | null) => setMine((m) => ({ ...m, [slot]: videoId })), []);
  const onActive = useCallback((slot: string, on: boolean) => setActive((a) => (Boolean(a[slot]) === on ? a : { ...a, [slot]: on })), []);

  // Recordings uploaded here whose slot is filled in this deployment are listed until they can be watched.
  const currentEmptySlots = latestEmptySlots ?? emptySlots;
  const others = recordings.filter((r) => !currentEmptySlots.some((s) => s.slot === r.slot));
  const rows = [...currentEmptySlots, ...[...new Map(others.map((r) => [r.slot, { slot: r.slot, title: r.title }])).values()]];
  if (!rows.length && !listError) return <p className="mt-2 text-sm text-zinc-600">Every module with a recording slot has its recording.</p>;
  return (
    <>
      <p className="mt-1 text-sm text-zinc-600">Modules without a recording yet. The file goes straight from your browser to Bunny.</p>
      {listError ? <div className="mt-2 space-y-2"><Problem>{listError} Refresh recording status before starting another upload.</Problem><button type="button" className={buttonClass} onClick={() => void refresh()}>Refresh recording status</button></div> : null}
      <ul className="mt-4 space-y-3">
        {rows.map(({ slot, title }) => {
          const all = recordings.filter((r) => r.slot === slot && (r.published || r.videoId !== mine[slot]));
          const published = all.find((r) => r.published);
          const empty = currentEmptySlots.some((s) => s.slot === slot);
          const uploadingHere = Boolean(mine[slot]) && mine[slot] !== published?.videoId;
          // Once the recording is live and ready, the list leaves it out; its slot is no longer empty then.
          const replaced = uploadingHere || Boolean(published) || !empty || Boolean(listError);
          return (
            <li key={slot} data-recording-slot={slot} className="space-y-3 rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
              <div>
                <p className="font-medium text-zinc-900">{title}</p>
                <p className="text-xs text-zinc-500">{slot}</p>
              </div>
              {published ? <p role="status" className="text-sm text-zinc-700">{publishedText(published)}</p> : null}
              {empty && !published ? <SlotUpload offering={offering} slot={slot} title={title} canStart={!listError} onVideo={onVideo} onChange={refresh} onActive={onActive} /> : null}
              {all.filter((r) => !r.published).map((r) => (
                <div key={r.videoId} className="border-t border-zinc-100 pt-3">
                  <Unfinished r={r} replaced={replaced} onAdd={add} />
                  {addError?.videoId === r.videoId ? <Problem>{addError.error}</Problem> : null}
                </div>
              ))}
            </li>
          );
        })}
      </ul>
    </>
  );
}
