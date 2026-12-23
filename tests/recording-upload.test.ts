/** The parts of uploading a recording from the admin (#20) that need no server: signature, ticket, videos.yaml, Bunny's answers, the daily count. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { describe, it } from "node:test";
import { bunnyApiKey, BunnyApiError, bunnyUploadSignature, bunnyVideoStatus, createBunnyVideo } from "../lib/bunny-upload";
import { validateVideosContent } from "../lib/offering-videos";
import { forgetRecordings, giveBackDailyUpload, listRecordings, NEW_VIDEOS_PER_DAY, saveRecording, takeDailyUpload, type RecordingRedis } from "../lib/recording-store";
import { uploadRefusedForGood } from "../lib/recording-upload-client";
import { readRecordingTicket, recordingTicketSecret, signRecordingTicket, type RecordingTicket } from "../lib/recording-ticket";
import { commitVideoEntry, readVideosYaml, videoEntryIn, VideosYamlError, withVideoEntry } from "../lib/videos-yaml-commit";
import yaml from "yaml";

const VIDEO = "0f1e2d3c-4b5a-6978-8a9b-acbdcedf0123";
const OTHER = "11111111-2222-4333-8444-555555555555";
const ENTRY = { provider: "bunny" as const, libraryId: "111", videoId: VIDEO, title: "Lesson 1 · Intro: why" };
const NOW = Date.parse("2027-01-10T12:00:00Z");

describe("Bunny's upload API", () => {
  it("signs library, key, expiry and video, in Bunny's order", () => {
    assert.equal(bunnyUploadSignature("111", "api-key", 1_800_000_000, VIDEO), createHash("sha256").update(`111api-key1800000000${VIDEO}`).digest("hex"));
    // The same, computed with sha256sum.
    assert.equal(bunnyUploadSignature("111", "api-key", 1_800_000_000, VIDEO), "bf7e96b17f67218d67fe908dc694bf1a32cd1592bc0e8aed7865c98ea490cbd7");
  });

  it("the key: only the library's own variable, and only one a header can carry", () => {
    assert.equal(bunnyApiKey("111", { BUNNY_STREAM_API_KEY_111: " k1 ", BUNNY_STREAM_API_KEY: "shared" }), "k1");
    assert.equal(bunnyApiKey("222", { BUNNY_STREAM_API_KEY_111: "k1", BUNNY_STREAM_API_KEY: "shared", BUNNY_STREAM_TOKEN_KEY: "t" }), null);
    assert.equal(bunnyApiKey("111", { BUNNY_STREAM_API_KEY_111: "a\nb" }), null);
    assert.equal(bunnyApiKey("1/../2", { "BUNNY_STREAM_API_KEY_1/../2": "k" }), null);
  });

  it("creates a video with the key in the header only", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const id = await createBunnyVideo("111", "secret-key", "Lesson 1", (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return Response.json({ guid: VIDEO.toUpperCase(), status: 0 });
    }) as typeof fetch);
    assert.equal(id, VIDEO);
    assert.equal(seen!.url, "https://video.bunnycdn.com/library/111/videos");
    assert.equal((seen!.init.headers as Record<string, string>).AccessKey, "secret-key");
    assert.deepEqual(JSON.parse(String(seen!.init.body)), { title: "Lesson 1" });
  });

  it("errors carry a status, never Bunny's text or the key", async () => {
    const fails = [
      [async () => new Response("bad key secret-key", { status: 401 }), 401],
      [async () => { throw new TypeError("invalid header value secret-key"); }, 0],
      [async () => Response.json({ guid: "not-a-guid" }), 0],
      [async () => new Response("<html>", { status: 200 }), 0],
    ] as const;
    for (const [impl, status] of fails) {
      await assert.rejects(createBunnyVideo("111", "secret-key", "x", impl as unknown as typeof fetch), (e: unknown) => {
        assert.ok(e instanceof BunnyApiError);
        assert.equal(e.status, status);
        assert.doesNotMatch(`${e.message} ${JSON.stringify(e)} ${String(e.cause)}`, /secret-key/);
        return true;
      });
    }
  });

  it("reads where a video is", async () => {
    const at = (body: unknown, status = 200) => bunnyVideoStatus("111", "k", VIDEO, (async () => Response.json(body, { status })) as typeof fetch);
    const states = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7, 8, 99].map(async (status) => (await at({ status }))!.state));
    assert.deepEqual(states, ["empty", "uploaded", "encoding", "encoding", "ready", "failed", "failed", "encoding", "ready", "encoding"]);
    assert.deepEqual(await at({ status: 3, encodeProgress: 41.6 }), { state: "encoding", progress: 42 });
    assert.equal(await at({}, 404), null);
    await assert.rejects(at({}, 500), /HTTP 500/);
    await assert.rejects(at({ status: "4" }), BunnyApiError);
  });
});

describe("the ticket of an upload", () => {
  const T: RecordingTicket = { customer: "acme", offering: "course-a", slot: "lesson-01-recording", libraryId: "111", videoId: VIDEO, expires: NOW / 1000 + 60 };
  it("comes back as signed, until it expires", () => {
    const value = signRecordingTicket("s1", T);
    assert.deepEqual(readRecordingTicket("s1", value, NOW), { ok: true, ticket: T });
    assert.deepEqual(readRecordingTicket("s1", value, NOW + 60_000), { ok: false, reason: "expired" });
  });
  it("refuses another secret, a changed value and anything malformed", () => {
    const value = signRecordingTicket("s1", T);
    const [body, sig] = value.split(".") as [string, string];
    assert.equal(readRecordingTicket("s2", value, NOW).ok, false);
    for (const change of [{ offering: "course-b" }, { slot: "lesson-02-recording" }, { videoId: OTHER }, { customer: "other" }, { libraryId: "222" }, { expires: T.expires + 1 }]) {
      const forged = signRecordingTicket("guess", { ...T, ...change }).split(".")[0];
      assert.deepEqual(readRecordingTicket("s1", `${forged}.${sig}`, NOW), { ok: false, reason: "invalid" }, JSON.stringify(change));
    }
    for (const bad of [undefined, null, 5, {}, "", ".", body, `${body}.`, `${body}.${sig.slice(1)}`, `${value}.x`, "x".repeat(5000)]) assert.equal(readRecordingTicket("s1", bad, NOW).ok, false);
  });
  it("is keyed by the server's Clerk secret; none without it", () => {
    assert.equal(recordingTicketSecret({ CLERK_SECRET_KEY: " sk " }), "sk");
    assert.equal(recordingTicketSecret({}), null);
  });
});

describe("adding an entry to videos.yaml", () => {
  const parsed = (text: string) => validateVideosContent(yaml.parse(text));

  it("keeps the other entries and every comment", () => {
    const before = `# Recordings\nvideos:\n  # the first\n  lesson-01-recording: # Bunny\n    provider: bunny\n    libraryId: "111"\n    videoId: "${OTHER}"\n    limited: false # never expires\n\n  intro:\n    provider: youtube\n    videoId: 'dQw4w9WgXcQ'\n    title: ${"a long title ".repeat(12).trim()}\n# the end\n`;
    const after = withVideoEntry(before, "lesson-02-recording", ENTRY);
    const lines = after.split("\n");
    // The library may move a comment beside a key to the line below it; it never drops one.
    for (const line of before.split("\n")) if (!line.includes("# Bunny")) assert.ok(lines.includes(line), `kept: ${line}`);
    assert.match(after, /# Bunny/);
    assert.deepEqual(parsed(after), { ...parsed(before), "lesson-02-recording": ENTRY });
    // Numeric ids stay text.
    assert.match(after, /libraryId: "111"\n {4}videoId: "0f1e2d3c/);
  });

  it("the course template's `videos: {}` becomes a block, its comments stay", () => {
    const before = fs.readFileSync("templates/live-course/videos.yaml", "utf8");
    const after = withVideoEntry(before, "lesson-01-recording", ENTRY);
    assert.match(after, /^videos:\n {2}lesson-01-recording:\n {4}provider: bunny\n/m);
    for (const line of before.split("\n").filter((l) => l.startsWith("#"))) assert.ok(after.includes(line), line);
    assert.deepEqual(parsed(after), { "lesson-01-recording": ENTRY });
    // And a second one.
    assert.deepEqual(Object.keys(parsed(withVideoEntry(after, "lesson-02-recording", { ...ENTRY, videoId: OTHER }))), ["lesson-01-recording", "lesson-02-recording"]);
  });

  it("Windows line ends stay", () => {
    const after = withVideoEntry("# a\r\nvideos: {}\r\n", "lesson-01-recording", ENTRY);
    assert.doesNotMatch(after.replaceAll("\r\n", ""), /[\r\n]/);
  });

  it("refuses an id that is there and a file it can't read", () => {
    const one = withVideoEntry("videos: {}\n", "lesson-01-recording", ENTRY);
    assert.throws(() => withVideoEntry(one, "lesson-01-recording", { ...ENTRY, videoId: OTHER }), /already has/);
    for (const bad of ["videos: [\n", "other: 1\n", "videos:\n", "videos:\n  a: { provider: nope }\n", "videos:\n  a: 1\n  a: 2\n", ""]) assert.throws(() => withVideoEntry(bad, "x", ENTRY), VideosYamlError, bad);
    assert.equal(videoEntryIn(one, "constructor"), undefined);
  });
});

describe("the commit to the content repository", () => {
  const TARGET = { repo: "acme/course", ref: "main", repoPath: "content/offerings/c/videos.yaml", tokenEnv: "TOK" };
  const env = { TOK: "gh-token" };
  /** A repository holding one file; `before(n)` runs ahead of the n-th write, like someone else's push. */
  function repository(text: string, opts: { before?: (n: number, r: { text: string; sha: number }) => void; put?: number } = {}) {
    const state = { text, sha: 1 };
    const puts: Record<string, unknown>[] = [];
    let n = 0;
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      if (init.method === "GET") return Response.json({ sha: String(state.sha), encoding: "base64", content: Buffer.from(state.text).toString("base64") });
      const body = JSON.parse(String(init.body)) as { sha: string; content: string };
      opts.before?.(++n, state);
      puts.push(body);
      if (opts.put) return new Response("gh-token leaked", { status: opts.put });
      if (body.sha !== String(state.sha)) return new Response("{}", { status: 409 });
      state.text = Buffer.from(body.content, "base64").toString("utf8");
      state.sha++;
      return Response.json({});
    }) as typeof fetch;
    return { state, puts, deps: { fetch: fetchImpl, env } };
  }
  const add = (deps: Parameters<typeof commitVideoEntry>[4], id = "lesson-01-recording", entry = ENTRY) => commitVideoEntry(TARGET, id, entry, "Add the recording", deps);

  it("edits the repository's current file, not this build's copy", async () => {
    const r = repository("videos: {}\n");
    assert.equal(await add(r.deps), "added");
    assert.equal(await add(r.deps, "lesson-02-recording", { ...ENTRY, videoId: OTHER }), "added");
    assert.deepEqual(Object.keys(validateVideosContent(yaml.parse(r.state.text))), ["lesson-01-recording", "lesson-02-recording"]);
    assert.deepEqual([r.puts[0]!.branch, r.puts[0]!.message, r.puts[0]!.sha], ["main", "Add the recording", "1"]);
  });

  it("someone else's change in between: read and edited once more, both kept", async () => {
    const r = repository("videos: {}\n", { before: (n, s) => { if (n === 1) { s.text = withVideoEntry(s.text, "other", { ...ENTRY, videoId: OTHER }); s.sha++; } } });
    assert.equal(await add(r.deps), "added");
    assert.equal(r.puts.length, 2);
    assert.deepEqual(Object.keys(validateVideosContent(yaml.parse(r.state.text))), ["other", "lesson-01-recording"]);
    const busy = repository("videos: {}\n", { before: (_n, s) => { s.sha++; } });
    await assert.rejects(add(busy.deps), /kept changing/);
    assert.equal(busy.puts.length, 2);
  });

  it("a request GitHub finds invalid isn't sent again, nor blamed on a file that kept changing", async () => {
    const r = repository("videos: {}\n", { put: 422 });
    await assert.rejects(add(r.deps), { message: "GitHub refused the change to videos.yaml (HTTP 422)." });
    assert.equal(r.puts.length, 1);
  });

  it("never replaces another recording; the same one again is fine", async () => {
    const r = repository("videos: {}\n", { before: (n, s) => { if (n === 1) { s.text = withVideoEntry(s.text, "lesson-01-recording", { ...ENTRY, videoId: OTHER }); s.sha++; } } });
    assert.equal(await add(r.deps), "taken");
    assert.match(r.state.text, new RegExp(OTHER));
    const done = repository(withVideoEntry("videos: {}\n", "lesson-01-recording", ENTRY));
    assert.equal(await add(done.deps), "added");
    assert.equal(done.puts.length, 0);
  });

  it("messages name the status, never the token or GitHub's text", async () => {
    await assert.rejects(add(repository("videos: {}\n", { put: 403 }).deps), (e: Error) => e instanceof VideosYamlError && /HTTP 403/.test(e.message) && !/gh-token/.test(e.message));
    const down = { env, fetch: (async () => { throw new Error("gh-token"); }) as unknown as typeof fetch };
    await assert.rejects(readVideosYaml(TARGET, down), { message: "GitHub didn't answer." });
    await assert.rejects(readVideosYaml(TARGET, { env, fetch: (async () => new Response("", { status: 404 })) as typeof fetch }), /no videos\.yaml/);
    await assert.rejects(readVideosYaml(TARGET, { env: {} }), /TOK token is missing/);
  });
});

it("which of Bunny's answers end an upload, and which only pause it", () => {
  for (const status of [0, 408, 409, 423, 429, 500, 503]) assert.equal(uploadRefusedForGood(status), false, String(status));
  for (const status of [400, 401, 403, 404, 410, 413]) assert.equal(uploadRefusedForGood(status), true, String(status));
});

describe("what Redis keeps", () => {
  function fake() {
    const counts = new Map<string, number>();
    const hashes = new Map<string, Record<string, unknown>>();
    const redis = {
      eval: async (_s: string, [key]: string[]) => { counts.set(key!, (counts.get(key!) ?? 0) + 1); return counts.get(key!); },
      decr: async (key: string) => { counts.set(key, (counts.get(key) ?? 0) - 1); return counts.get(key); },
      hset: async (key: string, v: Record<string, unknown>) => { hashes.set(key, { ...hashes.get(key), ...v }); return 1; },
      hgetall: async (key: string) => hashes.get(key) ?? null,
      hdel: async (key: string, ...ids: string[]) => { for (const id of ids) delete hashes.get(key)?.[id]; return ids.length; },
    } as unknown as RecordingRedis;
    return { redis, counts, hashes };
  }

  it("counts new videos per owner and UTC day", async () => {
    const { redis, counts } = fake();
    for (let i = 0; i < NEW_VIDEOS_PER_DAY; i++) assert.equal(await takeDailyUpload(redis, "Owner@x.com", NOW), true);
    assert.equal(await takeDailyUpload(redis, "owner@x.com", NOW), false);
    assert.equal(await takeDailyUpload(redis, "other@x.com", NOW), true);
    assert.equal(await takeDailyUpload(redis, "owner@x.com", NOW + 24 * 3600_000), true);
    assert.ok([...counts.keys()].every((k) => !/x\.com/i.test(k)));
    await giveBackDailyUpload(redis, "other@x.com", NOW);
    assert.ok([...counts.values()].includes(0));
  });

  it("lists a course's uploads, newest first, without broken ones", async () => {
    const { redis, hashes } = fake();
    assert.deepEqual(await listRecordings(redis, "course-a"), []);
    const a = { videoId: VIDEO, libraryId: "111", slot: "s1", title: "One", createdAt: "2027-01-01T00:00:00.000Z" };
    const b = { videoId: OTHER, libraryId: "111", slot: "s2", title: "Two", createdAt: "2027-01-02T00:00:00.000Z", publishedAt: "2027-01-02T01:00:00.000Z" };
    await saveRecording(redis, "course-a", a);
    await saveRecording(redis, "course-a", b);
    const key = [...hashes.keys()][0]!;
    Object.assign(hashes.get(key)!, { bad: {}, "22222222-2222-4333-8444-555555555555": { ...a, slot: "../x" } });
    assert.deepEqual(await listRecordings(redis, "course-a"), [b, a]);
    assert.deepEqual(await listRecordings(redis, "course-b"), []);
    await forgetRecordings(redis, "course-a", [OTHER]);
    assert.deepEqual(await listRecordings(redis, "course-a"), [a]);
  });
});
