/**
 * Uploading a recording from the admin (#20), the server's part from request to commit: who may, which
 * library, what the ticket allows, and what happens when Bunny, GitHub or Redis say no. The real policy
 * runs on a test admins.yaml; Bunny, GitHub and Redis are fakes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import yaml from "yaml";

const VIDEO = "0f1e2d3c-4b5a-6978-8a9b-acbdcedf0123";
const API_KEY = "bunny-library-secret";
const TOKEN = "github-publish-secret";

const state = vi.hoisted(() => ({
  email: undefined as string | undefined,
  redis: null as unknown,
  /** The deployed videos.yaml. */
  deployed: {} as Record<string, unknown>,
  target: { repo: "acme/courses", repoPath: "content/offerings/course-a/videos.yaml", tokenEnv: "TOK" } as object | null,
}));

vi.mock("@/lib/authz", () => ({ getCurrentUserEmail: async () => state.email }));
vi.mock("@/lib/content-roots", () => ({
  listCustomerIds: () => ["acme", "other"],
  customerOfOffering: (slug: string) => (({ "course-a": "acme", "course-b": "acme", "course-x": "other" }) as Record<string, string>)[slug] ?? null,
  customerOfSite: () => null,
  offeringDir: (slug: string) => `/content/${slug}`,
}));
vi.mock("@/lib/offerings", () => ({
  listOfferingSlugs: () => ["course-a", "course-b", "course-x"],
  loadOffering: () => ({ modules: [{ slug: "m1", title: "Lesson 1 · Intro", video: "lesson-01-recording" }, { slug: "m2", title: "Lesson 2", video: "lesson-02-recording" }, { slug: "m3", title: "No slot" }] }),
}));
vi.mock("@/lib/offering-videos", async (orig) => ({ ...(await orig<object>()), loadOfferingVideos: () => state.deployed }));
vi.mock("@/lib/sources", () => ({ customerBunnyLibraries: (c: string) => (({ acme: ["111"], other: ["222"] }) as Record<string, string[]>)[c] ?? [] }));
vi.mock("@/lib/drafts/git-publish", () => ({ usableGitPublishTarget: () => (state.target ? { target: state.target } : { target: null, reason: null }) }));
vi.mock("@/lib/redis-env", () => ({ redisFromEnv: () => state.redis }));
vi.mock("@/lib/admins", async (orig) => {
  const real = await orig<typeof import("@/lib/admins")>();
  const config = real.validateAdminsContent({
    admins: [
      { email: "owner@x.com", assignments: [{ role: "owner", scope: { type: "offering", slug: "course-a" } }] },
      { email: "owner-b@x.com", assignments: [{ role: "owner", scope: { type: "offering", slug: "course-b" } }, { role: "editor", scope: { type: "offering", slug: "course-a" } }] },
      { email: "editor@x.com", assignments: [{ role: "editor", scope: { type: "offering", slug: "course-a" } }] },
      { email: "viewer@x.com", assignments: [{ role: "viewer", scope: { type: "offering", slug: "course-a" } }] },
    ],
  });
  return { ...real, loadAdminsForCustomer: (c: string) => (c === "acme" ? config : { admins: [] }) };
});

import { POST } from "@/app/api/recording-upload/route";
import { bunnyUploadSignature } from "@/lib/bunny-upload";
import { finishRecordingUpload, recordingSlots, recordingUploads, recordingUploadSetup, startRecordingUpload } from "@/lib/recording-upload";
import { saveRecording } from "@/lib/recording-store";
import { signRecordingTicket } from "@/lib/recording-ticket";
import { NextRequest } from "next/server";

/** Bunny and GitHub: the calls made, one library's videos (id → status) and one videos.yaml. */
const world = { calls: [] as { method: string; url: string }[], videos: new Map<string, { status: number; encodeProgress?: number }>(), text: "videos: {}\n", /** 0: no answer */ createStatus: 200, createBody: null as string | null, putStatus: 200 };
const fakeFetch = async (input: unknown, init?: RequestInit): Promise<Response> => {
  const url = String(input);
  const method = init?.method ?? "GET";
  world.calls.push({ method, url });
  if (url.startsWith("https://video.bunnycdn.com/library/")) {
    if (method === "POST") {
      if (world.createStatus === 0) throw new DOMException("timed out", "TimeoutError");
      if (world.createBody !== null) return new Response(world.createBody);
      if (world.createStatus !== 200) return new Response(`bad ${API_KEY}`, { status: world.createStatus });
      world.videos.set(VIDEO, { status: 0 });
      return Response.json({ guid: VIDEO });
    }
    const v = world.videos.get(url.split("/").pop()!);
    return v ? Response.json(v) : new Response("", { status: 404 });
  }
  if (url.startsWith("https://api.github.com/repos/acme/courses/contents/")) {
    if (method === "GET") return Response.json({ sha: "s", encoding: "base64", content: Buffer.from(world.text).toString("base64") });
    if (world.putStatus !== 200) return new Response(`bad ${TOKEN}`, { status: world.putStatus });
    world.text = Buffer.from((JSON.parse(String(init?.body)) as { content: string }).content, "base64").toString("utf8");
    return Response.json({});
  }
  throw new Error(`unexpected request to ${url}`);
};

function fakeRedis(over: object = {}) {
  let n = 0;
  const hash = new Map<string, Record<string, unknown>>();
  return {
    eval: async () => ++n,
    decr: async () => --n,
    hset: async (k: string, v: object) => void hash.set(k, { ...hash.get(k), ...v }),
    hgetall: async (k: string) => hash.get(k) ?? null,
    hdel: async (k: string, id: string) => void delete hash.get(k)?.[id],
    count: () => n,
    ...over,
  };
}

const SLOT = "lesson-01-recording";
const started = async (slot = SLOT) => {
  const { result } = await startRecordingUpload("course-a", slot);
  if (!result.ok) throw new Error(result.error);
  return result;
};

beforeEach(() => {
  vi.stubEnv("BUNNY_STREAM_API_KEY_111", API_KEY);
  vi.stubEnv("CLERK_SECRET_KEY", "sk_test_ticket");
  vi.stubEnv("TOK", TOKEN);
  vi.stubGlobal("fetch", fakeFetch);
  Object.assign(state, { email: "owner@x.com", redis: fakeRedis(), deployed: {}, target: { repo: "acme/courses", repoPath: "content/offerings/course-a/videos.yaml", tokenEnv: "TOK" } });
  Object.assign(world, { calls: [], videos: new Map(), text: "videos: {}\n", createStatus: 200, createBody: null, putStatus: 200 });
});

describe("who may upload a recording: owners of that course", () => {
  const ticket = () => signRecordingTicket("sk_test_ticket", { customer: "acme", offering: "course-a", slot: SLOT, libraryId: "111", videoId: VIDEO, expires: Math.floor(Date.now() / 1000) + 60 });
  for (const who of ["editor@x.com", "viewer@x.com", "owner-b@x.com", "stranger@x.com", undefined]) {
    it(`refuses ${who ?? "signed out"}, before asking Bunny or GitHub anything`, async () => {
      state.email = who;
      for (const answer of [await startRecordingUpload("course-a", SLOT), await finishRecordingUpload(ticket()), await recordingUploads("course-a")]) {
        expect(answer).toEqual({ status: 403, result: { ok: false, error: "Only owners of this course can upload recordings." } });
      }
      expect(world.calls).toEqual([]);
    });
  }
  it("refuses an owner in another course, another customer's course and forged names", async () => {
    expect((await startRecordingUpload("course-b", SLOT)).status).toBe(403);
    expect((await startRecordingUpload("course-x", SLOT)).status).toBe(403);
    for (const [o, s] of [["../course-a", SLOT], ["course-a", "../x"], ["course-a", null], [{}, SLOT]]) expect((await startRecordingUpload(o, s)).status).toBe(400);
    expect(world.calls).toEqual([]);
  });
});

describe("starting", () => {
  it("creates one video in the customer's library and signs for exactly it", async () => {
    const r = await started();
    expect(r).toMatchObject({ libraryId: "111", videoId: VIDEO, title: "Lesson 1 · Intro (course-a/lesson-01-recording)" });
    expect(r.signature).toBe(bunnyUploadSignature("111", API_KEY, r.expires, VIDEO));
    expect(Math.abs(r.expires - Date.now() / 1000 - 24 * 3600)).toBeLessThan(5);
    expect(world.calls.filter((c) => c.method === "POST")).toEqual([{ method: "POST", url: "https://video.bunnycdn.com/library/111/videos" }]);
    expect(JSON.stringify(r)).not.toContain(API_KEY);
  });

  it("only into an empty recording slot of the course", async () => {
    expect((await startRecordingUpload("course-a", "lesson-09-recording")).status).toBe(404);
    // Filled in the repository, not yet in this deployment.
    world.text = `videos:\n  ${SLOT}: { provider: youtube, videoId: dQw4w9WgXcQ }\n`;
    expect((await startRecordingUpload("course-a", SLOT)).result).toMatchObject({ ok: false, error: expect.stringContaining("already has a recording") });
    expect(world.calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("20 new videos a day; none when they can't be counted; a refused creation doesn't count", async () => {
    world.createStatus = 401;
    const refused = await startRecordingUpload("course-a", SLOT);
    expect(refused.result).toMatchObject({ ok: false, error: "Bunny refused the library's API key. Check BUNNY_STREAM_API_KEY_111." });
    expect(JSON.stringify(refused)).not.toContain(API_KEY);
    world.createStatus = 200;
    for (let i = 0; i < 20; i++) await started();
    expect((await startRecordingUpload("course-a", SLOT)).status).toBe(429);

    const posts = () => world.calls.filter((c) => c.method === "POST").length;
    const before = posts();
    state.redis = fakeRedis({ eval: async () => { throw new Error("down"); } });
    expect((await startRecordingUpload("course-a", SLOT)).status).toBe(503);
    state.redis = null;
    expect((await startRecordingUpload("course-a", SLOT)).result).toMatchObject({ ok: false, error: expect.stringContaining("Redis") });
    expect(posts()).toBe(before);
  });

  it("a creation counts unless Bunny said no: after a timeout or a server error the video may exist", async () => {
    const count = () => (state.redis as { count: () => number }).count();
    for (const status of [400, 401, 403, 404, 429]) {
      world.createStatus = status;
      expect((await startRecordingUpload("course-a", SLOT)).status).toBe(502);
      expect(count(), String(status)).toBe(0);
    }
    for (const [i, status] of [0, 408, 500, 504].entries()) {
      world.createStatus = status;
      expect((await startRecordingUpload("course-a", SLOT)).result).toMatchObject({ ok: false, retry: true });
      expect(count(), String(status)).toBe(i + 1);
    }
    // Created, but the answer can't be read.
    world.createStatus = 200;
    world.createBody = "<html>";
    expect((await startRecordingUpload("course-a", SLOT)).result.ok).toBe(false);
    expect(count()).toBe(5);
  });
});

describe("what isn't set up is said in one line", () => {
  const reason = () => {
    const s = recordingUploadSetup("course-a");
    return s.setup ? null : s.reason;
  };
  it("names the missing part", () => {
    expect(reason()).toBeNull();
    vi.stubEnv("BUNNY_STREAM_API_KEY_111", "");
    // No shared fallback.
    vi.stubEnv("BUNNY_STREAM_API_KEY", "shared");
    expect(reason()).toBe("The BUNNY_STREAM_API_KEY_111 variable is missing in this deployment.");
    vi.stubEnv("BUNNY_STREAM_API_KEY_111", API_KEY);
    state.target = null;
    expect(reason()).toMatch(/publishing from the admin/);
    state.target = {};
    state.redis = null;
    expect(reason()).toMatch(/Redis/);
  });
});

describe("finishing", () => {
  it("adds the uploaded video to videos.yaml under its slot", async () => {
    const { ticket } = await started();
    world.videos.set(VIDEO, { status: 1 });
    expect((await finishRecordingUpload(ticket)).result).toEqual({ ok: true, videoId: VIDEO });
    expect(yaml.parse(world.text)).toEqual({ videos: { [SLOT]: { provider: "bunny", libraryId: "111", videoId: VIDEO, title: "Lesson 1 · Intro" } } });
    // The answer got lost and the browser asks again: the same result, no second commit.
    expect((await finishRecordingUpload(ticket)).result.ok).toBe(true);
    expect(world.calls.filter((c) => c.method === "PUT")).toHaveLength(1);
  });

  it("waits for the whole file, and refuses one Bunny can't use or no longer has", async () => {
    const { ticket } = await started();
    expect((await finishRecordingUpload(ticket)).result).toMatchObject({ ok: false, retry: true, pending: true });
    world.videos.set(VIDEO, { status: 5 });
    expect((await finishRecordingUpload(ticket)).result).toMatchObject({ ok: false, error: expect.stringContaining("upload it again") });
    world.videos.clear();
    const gone = (await finishRecordingUpload(ticket)).result;
    expect(gone).toMatchObject({ ok: false });
    expect(gone).not.toHaveProperty("retry");
    expect(world.text).toBe("videos: {}\n");
  });

  it("a commit that fails can be tried again with the same ticket", async () => {
    const { ticket } = await started();
    world.videos.set(VIDEO, { status: 3 });
    world.putStatus = 403;
    const failed = await finishRecordingUpload(ticket);
    expect(failed.result).toMatchObject({ ok: false, retry: true, error: expect.stringContaining("HTTP 403") });
    expect(failed.result).not.toHaveProperty("pending");
    expect(JSON.stringify(failed)).not.toContain(TOKEN);
    world.putStatus = 200;
    expect((await finishRecordingUpload(ticket)).result.ok).toBe(true);
  });

  it("doesn't replace a recording that got there meanwhile", async () => {
    const { ticket } = await started();
    world.videos.set(VIDEO, { status: 4 });
    world.text = `videos:\n  ${SLOT}: { provider: youtube, videoId: dQw4w9WgXcQ }\n`;
    const before = world.text;
    expect((await finishRecordingUpload(ticket)).status).toBe(409);
    expect(world.text).toBe(before);
  });

  it("refuses a forged, expired or foreign ticket", async () => {
    world.videos.set(VIDEO, { status: 4 });
    const t = { customer: "acme", offering: "course-a", slot: SLOT, libraryId: "111", videoId: VIDEO, expires: Math.floor(Date.now() / 1000) + 60 };
    const sign = (over: object, secret = "sk_test_ticket") => signRecordingTicket(secret, { ...t, ...over });
    expect((await finishRecordingUpload(sign({}, "guess"))).status).toBe(400);
    expect((await finishRecordingUpload(sign({ expires: t.expires - 120 }))).status).toBe(400);
    expect((await finishRecordingUpload("x"))).toMatchObject({ status: 400 });
    // Signed here, but the library isn't this customer's, or the course has moved.
    expect((await finishRecordingUpload(sign({ libraryId: "222" }))).result.ok).toBe(false);
    expect((await finishRecordingUpload(sign({ customer: "other" }))).status).toBe(409);
    expect((await finishRecordingUpload(sign({ slot: "lesson-09-recording" }))).status).toBe(409);
    expect((await finishRecordingUpload(sign({ offering: "course-b" }))).status).toBe(403);
    expect(world.text).toBe("videos: {}\n");
    expect((await finishRecordingUpload(sign({}))).result.ok).toBe(true);
  });
});

describe("the list on the page", () => {
  const list = async () => {
    const { result } = await recordingUploads("course-a");
    if (!result.ok) throw new Error(result.error);
    return result.recordings;
  };
  it("follows an upload from empty to watchable, and offers to add a complete one", async () => {
    await started();
    expect(await list()).toMatchObject([{ videoId: VIDEO, slot: SLOT, state: "empty", published: false }]);
    expect((await list())[0]).not.toHaveProperty("ticket");
    // The tab was closed after the last byte.
    world.videos.set(VIDEO, { status: 3, encodeProgress: 40 });
    const [complete] = await list();
    expect(complete).toMatchObject({ state: "encoding", progress: 40, published: false });
    expect((await finishRecordingUpload(complete!.ticket)).result.ok).toBe(true);
    expect(await list()).toMatchObject([{ published: true, live: false }]);
    state.deployed = { [SLOT]: { provider: "bunny", libraryId: "111", videoId: VIDEO } };
    expect(await list()).toMatchObject([{ published: true, live: true }]);
    world.videos.set(VIDEO, { status: 4 });
    expect(await list()).toEqual([]);
    // A browser opened on the earlier deployment still has the old empty-slot props.
    // Even after the ready record is forgotten, the current list reports only truly empty slots.
    expect((await recordingUploads("course-a")).result).toMatchObject({
      ok: true, recordings: [], emptySlots: [{ slot: "lesson-02-recording", title: "Lesson 2" }],
    });
    expect(await list()).toEqual([]);
  });

  it("a published recording that was replaced is no longer called published", async () => {
    const second = "1a2b3c4d-4b5a-6978-8a9b-acbdcedf0456";
    const deployed = (videoId: string) => ({ [SLOT]: { provider: "bunny", libraryId: "111", videoId } });
    const now = Date.now();
    const record = (videoId: string, minutesAgo: number) => {
      const at = new Date(now - minutesAgo * 60_000).toISOString();
      return { videoId, libraryId: "111", slot: SLOT, title: "Lesson 1", createdAt: at, publishedAt: at };
    };
    const store = state.redis as Parameters<typeof saveRecording>[0];
    await saveRecording(store, "course-a", record(VIDEO, 60));
    await saveRecording(store, "course-a", record(second, 5));
    world.videos.set(VIDEO, { status: 5 }); // Bunny couldn't encode it
    world.videos.set(second, { status: 3, encodeProgress: 40 });
    const published = async () => Object.fromEntries((await list()).map((r) => [r.videoId, r.published]));

    // The second one waits for the deploy, with the slot empty or still holding the first one.
    expect(await published()).toEqual({ [VIDEO]: false, [second]: true });
    state.deployed = deployed(VIDEO);
    expect(await published()).toEqual({ [VIDEO]: true, [second]: true });
    // Live, then ready: the list forgets it, and the first one doesn't take its place.
    state.deployed = deployed(second);
    expect(await published()).toEqual({ [VIDEO]: false, [second]: true });
    world.videos.set(second, { status: 4 });
    expect(await published()).toEqual({ [VIDEO]: false });
    expect(await published()).toEqual({ [VIDEO]: false });

    // The same when the second one was uploaded here, but added to videos.yaml by hand.
    await saveRecording(store, "course-a", { ...record(second, 5), publishedAt: undefined });
    expect(await published()).toEqual({ [VIDEO]: false });
  });

  it("an abandoned empty video stays listed until it is deleted in Bunny; nothing here deletes one", async () => {
    await started();
    state.deployed = { [SLOT]: { provider: "youtube", videoId: "dQw4w9WgXcQ" } };
    expect(await list()).toMatchObject([{ state: "empty" }]);
    expect(world.calls.some((c) => c.method === "DELETE")).toBe(false);
    world.videos.clear();
    expect(await list()).toEqual([]);
  });
});

it("slots: modules without one are left out; a shared one names every module", () => {
  const m = (title: string, video?: string) => ({ slug: "m", title, lessons: [], ...(video ? { video } : {}) });
  expect(recordingSlots({ modules: [m("A", "r1"), m("B"), m("C", "r2"), m("D", "r1")] })).toEqual([{ slot: "r1", title: "A / D" }, { slot: "r2", title: "C" }]);
});

describe("POST /api/recording-upload", () => {
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    POST(new NextRequest("https://school.example/api/recording-upload", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin: "https://school.example", ...headers } }));
  it("answers the page's own requests, uncached", async () => {
    const res = await post({ op: "start", offering: "course-a", slot: SLOT });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    for (const secret of [API_KEY, TOKEN, "sk_test_ticket"]) expect(text).not.toContain(secret);
    expect((await post({ op: "list", offering: "course-a" })).status).toBe(200);
    expect((await post({ op: "finish", ticket: "x" })).status).toBe(400);
    expect((await post({ op: "delete" })).status).toBe(400);
    expect((await post(null)).status).toBe(400);
  });
  it("bounds the small JSON request before the recording operation", async () => {
    // Actual bytes matter even when Content-Length is absent or too small.
    const large = { op: "start", offering: "course-a", slot: SLOT, padding: "😀".repeat(1200) };
    expect((await post(large)).status).toBe(413);
    expect((await post(large, { "content-length": "1" })).status).toBe(413);
    expect((await post({ op: "list", offering: "course-a" }, { "content-length": "4097" })).status).toBe(413);
    expect(world.calls).toEqual([]);
  });
  it("refuses other sites and other content types", async () => {
    expect((await post({}, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post({}, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post({}, { "content-type": "text/plain" })).status).toBe(415);
    expect(world.calls).toEqual([]);
  });
});
