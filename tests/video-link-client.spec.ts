/**
 * The player's renewal request (lib/video-link-client.ts): a stalled connection or a body that
 * never finishes ends after 15 s as a failure (null), so the player's backoff and "reload the page"
 * message still run instead of the player waiting forever.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestVideoLink, VIDEO_LINK_TIMEOUT_MS } from "@/lib/video-link-client";

const input = { offering: "course-a", lesson: "lesson-1", assetId: "rec-1" };
const aborted = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError"))));

/** Watches a promise: `done()` says whether it has settled yet. */
const watch = <T,>(p: Promise<T>) => {
  let settled = false;
  void p.finally(() => {
    settled = true;
  });
  return () => settled;
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("requestVideoLink", () => {
  it("a request that never answers ends as a failure after 15 s", async () => {
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => aborted(init.signal!)));
    const p = requestVideoLink(input);
    const done = watch(p);
    await vi.advanceTimersByTimeAsync(VIDEO_LINK_TIMEOUT_MS - 1);
    expect(done()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toBeNull();
  });

  it("a response whose body never finishes ends as a failure after 15 s", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => ({ json: () => aborted(init.signal!) })));
    const p = requestVideoLink(input);
    const done = watch(p);
    await vi.advanceTimersByTimeAsync(VIDEO_LINK_TIMEOUT_MS - 1);
    expect(done()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toBeNull();
  });

  it("passes answers through, checks their shape, and leaves no timer behind", async () => {
    const answer = (body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })));
    answer({ ok: true, src: "https://player.mediadelivery.net/embed/1/v?token=a&expires=2", expires: 2, serverNowMs: 1 });
    expect(await requestVideoLink(input)).toEqual({ ok: true, src: "https://player.mediadelivery.net/embed/1/v?token=a&expires=2", expires: 2, serverNowMs: 1 });
    expect(vi.getTimerCount()).toBe(0);
    answer({ ok: false, message: "You do not have access to this offering." });
    expect(await requestVideoLink(input)).toEqual({ ok: false, message: "You do not have access to this offering." });
    answer({ ok: true, src: 42 });
    expect(await requestVideoLink(input)).toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>502</html>", { status: 502 })));
    expect(await requestVideoLink(input)).toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    expect(await requestVideoLink(input)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sends a same-origin JSON POST with only the names", async () => {
    const fetchMock = vi.fn(async (..._args: unknown[]) => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    await requestVideoLink(input);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/video-link");
    expect(init).toMatchObject({ method: "POST", credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json" } });
    expect(JSON.parse(String(init.body))).toEqual(input);
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
});
