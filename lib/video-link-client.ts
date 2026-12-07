import type { RenewVideoLinkInput, RenewVideoLinkResult } from "@/lib/video-link";

/** The whole request, response body included, must finish within this. */
export const VIDEO_LINK_TIMEOUT_MS = 15_000;

/**
 * Asks POST /api/video-link (app/api/video-link/route.ts) for a fresh link. Returns the server's
 * answer, or null when there is none to act on (offline, a server error, a non-JSON response, or
 * no complete answer within {@link VIDEO_LINK_TIMEOUT_MS}), so the player counts a failure and
 * tries again later instead of waiting forever on a stalled connection.
 */
export async function requestVideoLink(input: RenewVideoLinkInput): Promise<RenewVideoLinkResult | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VIDEO_LINK_TIMEOUT_MS);
  try {
    const res = await fetch("/api/video-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    });
    // The signal also aborts reading the body.
    const data: unknown = await res.json();
    if (!data || typeof data !== "object") return null;
    const r = data as Record<string, unknown>;
    if (r.ok === true && typeof r.src === "string" && typeof r.expires === "number" && typeof r.serverNowMs === "number") {
      return { ok: true, src: r.src, expires: r.expires, serverNowMs: r.serverNowMs };
    }
    if (r.ok === false && typeof r.message === "string") return { ok: false, message: r.message };
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
