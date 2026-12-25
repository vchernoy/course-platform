/**
 * Uploading a lesson's recording from the admin (#20), into a module whose recording slot
 * (`modules[].video` in offering.yaml) is still empty:
 *
 * 1. startRecordingUpload creates an empty video in the customer's Bunny library and signs an upload
 *    for exactly that video. The browser sends the file straight to Bunny, never through this site.
 * 2. finishRecordingUpload, once Bunny has the file, adds the video to the course's videos.yaml with
 *    a commit. It doesn't wait for encoding: the next deploy takes a while anyway.
 * 3. recordingUploads lists what was started here: encoding status, and uploads never finished.
 *
 * Each checks, on the server, that the person may publish in the course (owners). The browser names
 * a course and a slot, nothing else: the library is the one of the course's customer, and what an
 * upload was started for comes back in a signed ticket (lib/recording-ticket.ts). The library's API
 * key and the publish token never leave the server; errors carry a status code at most.
 *
 * A route handler (app/api/recording-upload) calls these rather than server actions: an upload can
 * outlast a deploy, after which a page can no longer reach the server actions it was loaded with.
 */
import path from "node:path";
import { canAdminPublishOffering } from "@/lib/admin-auth";
import { getCurrentUserEmail } from "@/lib/authz";
import { bunnyApiKey, bunnyApiKeyName, BunnyApiError, bunnyUploadSignature, bunnyVideoStatus, createBunnyVideo } from "@/lib/bunny-upload";
import { customerOfOffering, offeringDir } from "@/lib/content-roots";
import { usableGitPublishTarget, type GitPublishTarget } from "@/lib/drafts/git-publish";
import { logProdDiagnostic } from "@/lib/logger";
import { loadOfferingVideos } from "@/lib/offering-videos";
import { loadOffering, type OfferingMeta } from "@/lib/offerings";
import { recordingTicketSecret, readRecordingTicket, signRecordingTicket, TICKET_TTL_SECONDS } from "@/lib/recording-ticket";
import { forgetRecordings, giveBackDailyUpload, listRecordings, NEW_VIDEOS_PER_DAY, recordingRedis, saveRecording, takeDailyUpload, type RecordingRedis } from "@/lib/recording-store";
import type { FinishedUpload, RecordingInfo, RecordingList, Refused, StartedUpload } from "@/lib/recording-upload-client";
import { isSafeSlug } from "@/lib/slug";
import { customerBunnyLibraries } from "@/lib/sources";
import { commitVideoEntry, readVideosYaml, VideosYamlError, videoEntryIn } from "@/lib/videos-yaml-commit";

/** How long the browser may take to upload. Bunny checks it on every request of the upload. */
export const UPLOAD_TTL_SECONDS = 24 * 60 * 60;
/** After this long a commit has been deployed; until then "added" is taken from our own note of it. */
const DEPLOY_WAIT_MS = 3 * 60 * 60 * 1000;
/** Uploads shown per course, the newest. */
const LIST_MAX = 20;

type Env = Record<string, string | undefined>;
type Answer<T> = { status: number; result: T | Refused };

const refuse = (status: number, error: string, retry = false): Answer<never> => ({ status, result: { ok: false, error, ...(retry ? { retry: true } : {}) } });
const FORBIDDEN = "Only owners of this course can upload recordings.";

export type RecordingSetup = { customer: string; libraryId: string; apiKey: string; target: GitPublishTarget; secret: string; redis: RecordingRedis };

/**
 * Everything uploads need, or in one line what isn't set up. Server only: it holds the API key.
 * `inLibrary`: for a video that is already in that library, which must still be this customer's.
 */
export function recordingUploadSetup(offeringSlug: string, inLibrary?: string, env: Env = process.env): { setup: RecordingSetup } | { setup: null; reason: string } {
  const no = (reason: string) => ({ setup: null, reason });
  const customer = customerOfOffering(offeringSlug);
  const dir = offeringDir(offeringSlug);
  if (!customer || !dir) return no("This course wasn't found.");
  // New videos go to the first library with a key: normally a customer has one library.
  const libraries = customerBunnyLibraries(customer).filter((id) => inLibrary === undefined || id === inLibrary);
  if (!libraries.length) return no("No Bunny library is listed for this customer (bunnyLibraries in config/sources.yaml).");
  const libraryId = libraries.find((id) => bunnyApiKey(id, env));
  const apiKey = libraryId ? bunnyApiKey(libraryId, env) : null;
  if (!libraryId || !apiKey) return no(`The ${bunnyApiKeyName(libraries[0]!)} variable is missing in this deployment.`);
  const git = usableGitPublishTarget(path.join(/*turbopackIgnore: true*/ dir, "videos.yaml"), { env });
  if (!git.target) return no(git.reason ?? "This course's repository isn't set up for publishing from the admin (publish in config/sources.yaml).");
  const redis = recordingRedis();
  if (!redis) return no("Redis isn't set up in this deployment, and uploads are counted there.");
  const secret = recordingTicketSecret(env);
  if (!secret) return no("CLERK_SECRET_KEY is missing in this deployment.");
  return { setup: { customer, libraryId, apiKey, target: git.target, secret, redis } };
}

/** The recording slots of the course's modules, in order. A slot named by two modules shows both titles. */
export function recordingSlots(offering: Pick<OfferingMeta, "modules">): { slot: string; title: string }[] {
  const slots = new Map<string, string[]>();
  for (const m of offering.modules) if (m.video) slots.set(m.video, [...(slots.get(m.video) ?? []), m.title]);
  return [...slots].map(([slot, titles]) => ({ slot, title: titles.join(" / ") }));
}

function slotTitle(offeringSlug: string, slot: string): string | null {
  try {
    return recordingSlots(loadOffering(offeringSlug)).find((s) => s.slot === slot)?.title ?? null;
  } catch {
    return null;
  }
}

const has = (o: object, key: string) => Object.hasOwn(o, key);

function bunnyError(e: unknown, libraryId: string): string {
  const status = e instanceof BunnyApiError ? e.status : 0;
  if (status === 401 || status === 403) return `Bunny refused the library's API key. Check ${bunnyApiKeyName(libraryId)}.`;
  return status ? `Bunny answered with an error (HTTP ${status}). Try again in a moment.` : "Bunny didn't answer. Try again in a moment.";
}

const NO_SLOT = "This course has no module with that recording slot.";
const TAKEN = "This lesson already has a recording, so nothing was changed.";

export async function startRecordingUpload(offeringSlug: unknown, slot: unknown): Promise<Answer<StartedUpload>> {
  if (typeof offeringSlug !== "string" || typeof slot !== "string" || !isSafeSlug(offeringSlug) || !isSafeSlug(slot)) return refuse(400, NO_SLOT);
  const email = await getCurrentUserEmail();
  if (!email || !canAdminPublishOffering(email, offeringSlug)) return refuse(403, FORBIDDEN);

  const ready = recordingUploadSetup(offeringSlug);
  if (!ready.setup) return refuse(503, `Uploads aren't set up: ${ready.reason}`);
  const { setup } = ready;
  const title = slotTitle(offeringSlug, slot);
  if (!title) return refuse(404, NO_SLOT);

  // Before a large upload: the repository can be read, and the slot is still empty there. This
  // build's copy may be older.
  try {
    if (videoEntryIn((await readVideosYaml(setup.target)).text, slot)) return refuse(409, `${TAKEN} If you just uploaded it, it appears with the next deploy.`);
  } catch (e) {
    return refuse(502, e instanceof VideosYamlError ? e.message : "The course repository couldn't be read.", true);
  }

  const now = Date.now();
  try {
    if (!(await takeDailyUpload(setup.redis, email, now))) return refuse(429, `You have started ${NEW_VIDEOS_PER_DAY} uploads today, the most in one day. Try again tomorrow.`);
  } catch {
    return refuse(503, "Uploads are counted in Redis, which didn't answer. Try again in a moment.", true);
  }

  const { libraryId, apiKey, customer, secret } = setup;
  const bunnyTitle = `${title} (${offeringSlug}/${slot})`;
  let videoId: string;
  try {
    videoId = await createBunnyVideo(libraryId, apiKey, bunnyTitle);
  } catch (e) {
    const status = e instanceof BunnyApiError ? e.status : 0;
    // Only when Bunny said no. After a timeout or a server error the video may exist, so it stays counted.
    if (status >= 400 && status < 500 && status !== 408) await giveBackDailyUpload(setup.redis, email, now);
    logProdDiagnostic("recording-upload", `create_failed_${status}`);
    return refuse(502, bunnyError(e, libraryId), true);
  }
  // Only for the list on the page: without it the upload still works.
  await saveRecording(setup.redis, offeringSlug, { videoId, libraryId, slot, title, createdAt: new Date(now).toISOString() }).catch(() => logProdDiagnostic("recording-upload", "list_write_failed"));

  const nowSeconds = Math.floor(now / 1000);
  const expires = nowSeconds + UPLOAD_TTL_SECONDS;
  return {
    status: 200,
    result: {
      ok: true,
      libraryId,
      videoId,
      expires,
      signature: bunnyUploadSignature(libraryId, apiKey, expires, videoId),
      title: bunnyTitle,
      ticket: signRecordingTicket(secret, { customer, offering: offeringSlug, slot, libraryId, videoId, expires: nowSeconds + TICKET_TTL_SECONDS }),
    },
  };
}

const BAD_TICKET = "This upload can't be finished from this page. Reload it and try again.";

export async function finishRecordingUpload(ticketValue: unknown): Promise<Answer<FinishedUpload>> {
  const secret = recordingTicketSecret();
  const check = secret ? readRecordingTicket(secret, ticketValue) : null;
  // Signed out or not an owner: the same answer whatever the ticket says.
  const email = await getCurrentUserEmail();
  if (!email) return refuse(403, FORBIDDEN);
  if (!check?.ok) return refuse(400, check?.reason === "expired" ? "Too much time has passed since this upload was started. Reload the page and look for it there." : BAD_TICKET);
  const { customer, offering, slot, libraryId, videoId } = check.ticket;
  if (!canAdminPublishOffering(email, offering)) return refuse(403, FORBIDDEN);

  const ready = recordingUploadSetup(offering, libraryId);
  if (!ready.setup) return refuse(503, `Uploads aren't set up: ${ready.reason}`, true);
  const { setup } = ready;
  // The course may have moved to another customer since.
  if (setup.customer !== customer) return refuse(409, BAD_TICKET);
  const title = slotTitle(offering, slot);
  if (!title) return refuse(409, "This course no longer has a module with this recording slot. The video is in Bunny; nothing was added to the course.");

  try {
    const video = await bunnyVideoStatus(libraryId, setup.apiKey, videoId);
    if (!video) return refuse(409, "This video is no longer in the Bunny library. Upload the file again.");
    if (video.state === "failed") return refuse(409, "Bunny couldn't use this file. Check that it plays on your computer, then upload it again.");
    if (video.state === "empty") {
      return { status: 409, result: { ok: false, error: "Bunny hasn't confirmed the whole file yet. Try again in a moment.", retry: true, pending: true } };
    }
  } catch (e) {
    return refuse(502, bunnyError(e, libraryId), true);
  }

  try {
    // No email in the commit message: repositories (and their history) may be shared.
    const done = await commitVideoEntry(setup.target, slot, { provider: "bunny", libraryId, videoId, title }, `Add the recording ${offering}/${slot} from the admin`);
    if (done === "taken") return refuse(409, `${TAKEN} The video you uploaded stays in Bunny.`);
  } catch (e) {
    logProdDiagnostic("recording-upload", "commit_failed");
    return refuse(502, `The file is uploaded, but it couldn't be added to the course. ${e instanceof VideosYamlError ? e.message : ""}`.trim(), true);
  }

  const now = new Date().toISOString();
  await (async () => {
    const known = (await listRecordings(setup.redis, offering)).find((r) => r.videoId === videoId);
    await saveRecording(setup.redis, offering, { videoId, libraryId, slot, title, createdAt: known?.createdAt ?? now, publishedAt: now });
  })().catch(() => logProdDiagnostic("recording-upload", "list_write_failed"));
  return { status: 200, result: { ok: true, videoId } };
}

export async function recordingUploads(offeringSlug: unknown): Promise<Answer<RecordingList>> {
  if (typeof offeringSlug !== "string" || !isSafeSlug(offeringSlug)) return refuse(400, NO_SLOT);
  const email = await getCurrentUserEmail();
  if (!email || !canAdminPublishOffering(email, offeringSlug)) return refuse(403, FORBIDDEN);
  const ready = recordingUploadSetup(offeringSlug);
  if (!ready.setup) return refuse(503, `Uploads aren't set up: ${ready.reason}`);
  const { setup } = ready;
  const { redis, customer, secret } = setup;
  const owned = customerBunnyLibraries(customer);

  const now = Date.now();
  let records;
  let videos: ReturnType<typeof loadOfferingVideos>;
  let emptySlots: ReturnType<typeof recordingSlots>;
  try {
    records = (await listRecordings(redis, offeringSlug)).filter((r) => owned.includes(r.libraryId)).slice(0, LIST_MAX);
    videos = loadOfferingVideos(offeringSlug);
    emptySlots = recordingSlots(loadOffering(offeringSlug)).filter(s => !has(videos, s.slot));
  } catch {
    return refuse(502, "The uploads started from here couldn't be read. Try again in a moment.", true);
  }

  /**
   * Added to videos.yaml a short while ago, and not deployed yet. Not one that was replaced since: by a
   * later upload, or by the video its slot has in this deployment. That one can be missing from
   * `records`, because a recording is forgotten once it can be watched, or be there without
   * `publishedAt`, when it was added by hand.
   */
  const waitsForDeploy = (r: (typeof records)[number], current: (typeof videos)[string] | undefined) => {
    if (r.publishedAt === undefined || now - Date.parse(r.publishedAt) >= DEPLOY_WAIT_MS) return false;
    const at = Date.parse(r.publishedAt);
    if (records.some((o) => o.slot === r.slot && o.publishedAt !== undefined && Date.parse(o.publishedAt) > at)) return false;
    return !current || ("videoId" in current && records.some((o) => o.slot === r.slot && o.videoId === current.videoId && o.publishedAt !== undefined));
  };

  const gone: string[] = [];
  const all = await Promise.all(
    records.map(async (r): Promise<RecordingInfo | null> => {
      const current = has(videos, r.slot) ? videos[r.slot] : undefined;
      const live = current?.provider === "bunny" && current.videoId === r.videoId;
      const published = live || waitsForDeploy(r, current);
      const apiKey = bunnyApiKey(r.libraryId);
      let status: Awaited<ReturnType<typeof bunnyVideoStatus>> | { state: "unknown"; progress: number };
      try {
        status = apiKey ? await bunnyVideoStatus(r.libraryId, apiKey, r.videoId) : { state: "unknown", progress: 0 };
      } catch {
        status = { state: "unknown", progress: 0 };
      }
      // Deleted in Bunny, or done in every way: nothing left to say about it.
      if (!status || (live && status.state === "ready")) {
        gone.push(r.videoId);
        return null;
      }
      const complete = status.state === "uploaded" || status.state === "encoding" || status.state === "ready";
      return {
        videoId: r.videoId,
        slot: r.slot,
        title: r.title,
        createdAt: r.createdAt,
        state: status.state,
        progress: status.progress,
        published,
        live,
        // Uploaded, but the page was closed before it was added: a new ticket for our own record of it.
        ...(complete && !published && !current
          ? { ticket: signRecordingTicket(secret, { customer, offering: offeringSlug, slot: r.slot, libraryId: r.libraryId, videoId: r.videoId, expires: Math.floor(now / 1000) + TICKET_TTL_SECONDS }) }
          : {}),
      };
    })
  );
  await forgetRecordings(redis, offeringSlug, gone).catch(() => {});
  return { status: 200, result: { ok: true, recordings: all.filter((r): r is RecordingInfo => r !== null), emptySlots } };
}
