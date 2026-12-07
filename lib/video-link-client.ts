import type { RenewVideoLinkInput, RenewVideoLinkResult } from "@/lib/video-link";

/**
 * Asks POST /api/video-link (app/api/video-link/route.ts) for a fresh link. Returns the server's
 * answer, or null when there is none to act on (offline, a server error, a non-JSON response), so
 * the player can try again later.
 */
export async function requestVideoLink(input: RenewVideoLinkInput): Promise<RenewVideoLinkResult | null> {
  try {
    const res = await fetch("/api/video-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      credentials: "same-origin",
      cache: "no-store",
    });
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
  }
}
