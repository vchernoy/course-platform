import { createHmac, timingSafeEqual } from "node:crypto";
import { isValidBunnyLibraryId, isValidBunnyVideoId } from "@/lib/bunny-stream";
import { isSafeSlug } from "@/lib/slug";

/**
 * What an upload of a recording was started for (lib/recording-upload.ts). The browser holds it
 * during the upload and hands it back to finish, so the server doesn't take the course, the slot or
 * the video from the browser: it is signed, for these exact values and until `expires`. It gives no
 * rights by itself; finishing checks the person again.
 *
 * Signed with the Clerk secret key, domain-separated like the calendar and referral links.
 */
export type RecordingTicket = { customer: string; offering: string; slot: string; libraryId: string; videoId: string; /** Unix seconds */ expires: number };

/** Longer than the upload itself may take (24 h), so that adding it to the course can be retried later. */
export const TICKET_TTL_SECONDS = 7 * 24 * 60 * 60;

export function recordingTicketSecret(env: Record<string, string | undefined> = process.env): string | null {
  return env.CLERK_SECRET_KEY?.trim() || null;
}

const mac = (secret: string, body: string) => createHmac("sha256", `course-platform recording upload v1:${secret}`).update(body).digest();

export function signRecordingTicket(secret: string, t: RecordingTicket): string {
  const body = Buffer.from(JSON.stringify([t.customer, t.offering, t.slot, t.libraryId, t.videoId, t.expires]), "utf8").toString("base64url");
  return `${body}.${mac(secret, body).toString("base64url")}`;
}

export type TicketCheck = { ok: true; ticket: RecordingTicket } | { ok: false; reason: "invalid" | "expired" };

export function readRecordingTicket(secret: string, value: unknown, nowMs: number = Date.now()): TicketCheck {
  const invalid = { ok: false, reason: "invalid" } as const;
  if (typeof value !== "string" || value.length > 2000) return invalid;
  const [body, sig, ...rest] = value.split(".");
  if (!body || !sig || rest.length) return invalid;
  const want = mac(secret, body);
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return invalid;
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return invalid;
  }
  if (!Array.isArray(raw) || raw.length !== 6) return invalid;
  const [customer, offering, slot, libraryId, videoId, expires] = raw as unknown[];
  if (typeof customer !== "string" || typeof offering !== "string" || typeof slot !== "string" || typeof libraryId !== "string" || typeof videoId !== "string") return invalid;
  if (!isSafeSlug(offering) || !isSafeSlug(slot) || !isValidBunnyLibraryId(libraryId) || !isValidBunnyVideoId(videoId)) return invalid;
  if (typeof expires !== "number" || !Number.isSafeInteger(expires)) return invalid;
  if (expires * 1000 <= nowMs) return { ok: false, reason: "expired" };
  return { ok: true, ticket: { customer, offering, slot, libraryId, videoId, expires } };
}
