/**
 * The renewing player put together (components/mdx/bunny-player/start-player.ts), against an iframe and a
 * page that exist only as far as it uses them. The real ones: tests/browser/video-link-renew.pw.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlayerMemory, startPlayer } from "../components/mdx/bunny-player/start-player";
import type { RenewVideoLinkResult } from "../lib/video-link";

const log: string[] = [];
let answer: (a: RenewVideoLinkResult | null) => void = () => {};
vi.mock("@/lib/video-link-client", () => ({
  requestVideoLink: (input: object) => {
    log.push(`request ${Object.values(input).join(" ")}`);
    return new Promise((resolve) => void (answer = resolve));
  },
}));
vi.mock("@/lib/course-log-client", () => ({
  sendCourseUse: (use: { lesson: string; assetId: string; seconds: number }) => void log.push(`watched ${use.lesson} ${use.assetId} ${use.seconds} s`),
}));

const MIN = 60_000;
const SUBSCRIBED = ["timeupdate", "play", "pause", "ended", "error"].map((e) => `addEventListener ${e}`);

/** An iframe whose window logs the player.js calls it gets. */
function fakeIframe(name: string, top = 100) {
  const contentWindow = {
    postMessage: (text: string) => {
      const { method, value } = JSON.parse(text) as { method: string; value?: unknown };
      log.push([name, method, value].filter((x) => x !== undefined).join(" "));
    },
  };
  return Object.assign(new EventTarget(), { contentWindow, getBoundingClientRect: () => ({ top, bottom: top + 300 }) });
}

function open({ top = 100, pageAgeMs = 1000, signedAgo = 0, start = true } = {}) {
  vi.spyOn(performance, "now").mockReturnValue(pageAgeMs);
  const signed = Date.now() - signedAgo;
  const memory = createPlayerMemory({ expires: signed / 1000 + 3600, serverNowMs: signed });
  const frame = { now: fakeIframe("A", top), src: "https://player.test/A?token=1", note: false };
  const run = () => startPlayer({
    memory,
    view: {
      iframe: () => frame.now as unknown as HTMLIFrameElement,
      src: () => frame.src,
      load(src) {
        log.push(`load ${src}`);
        frame.src = src;
        frame.now = fakeIframe("B");
      },
      showRefusal: (message) => void log.push(`refusal ${message}`),
      showFailed: () => void log.push("failed"),
      showNotReady(shown) {
        if (shown !== frame.note) log.push(shown ? "note" : "note gone");
        frame.note = shown;
      },
    },
    video: { offering: "course-a", lesson: "lesson-1", assetId: "rec-1" },
    ttlSeconds: 3600,
  });
  const say = (event: string, value?: unknown, source: object = frame.now.contentWindow) =>
    window.dispatchEvent(Object.assign(new Event("message"), { source, origin: "https://player.test", data: { context: "player.js", event, value } }));
  return { frame, run, say, player: start ? run() : undefined };
}

/** What was logged since the last call. */
const since = () => log.splice(0);
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
async function answerWith(a: RenewVideoLinkResult | null) {
  answer(a);
  await pass(0);
}
const newLink = (): RenewVideoLinkResult => ({ ok: true, src: "https://player.test/B?token=2", expires: Date.now() / 1000 + 3600, serverNowMs: Date.now() });

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2027, 4, 1, 10) });
  vi.stubGlobal("window", Object.assign(new EventTarget(), { innerHeight: 800 }));
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
});
afterEach(() => {
  since();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the renewing player", () => {
  it("subscribes, and probes a first iframe that is in view", () => {
    open();
    expect(since()).toEqual([...SUBSCRIBED.map((s) => `A ${s}`), "A getPaused"]);
  });

  it("an iframe out of view isn't loaded yet: it is watched from its load on", async () => {
    const { frame } = open({ top: 5000 });
    expect(since()).toEqual(SUBSCRIBED.map((s) => `A ${s}`));
    await pass(20_000);
    expect(since()).toEqual([]);
    frame.now.dispatchEvent(new Event("load"));
    expect(since()).toEqual(["A getPaused"]);
    await pass(10_000);
    expect(since()).toEqual(["request course-a lesson-1 rec-1"]);
  });

  it("a renewal while playing: the watch time is sent, then the new player goes on from there", async () => {
    const { player, say } = open();
    say("ready");
    say("play");
    for (let s = 20; s <= 40; s += 20) {
      await pass(20_000);
      say("timeupdate", { seconds: s + 0.5 });
    }
    since();
    vi.setSystemTime(Date.now() + 59 * MIN);
    say("error");
    expect(since()).toEqual(["request course-a lesson-1 rec-1"]);
    await answerWith(newLink());
    // At most half a minute of the sleep counts.
    expect(since()).toEqual(["watched lesson-1 rec-1 70 s", "load https://player.test/B?token=2&t=40"]);
    player!.onSwappedLoad();
    expect(since()).toEqual([]);
    say("ready");
    expect(since()).toEqual([...SUBSCRIBED.map((s) => `B ${s}`), "B setCurrentTime 40.5", "B play"]);
    say("play");
    say("timeupdate", { seconds: 0 });
    say("timeupdate", { seconds: 40.5 });
    await pass(20_000);
    say("pause");
    expect(since()).toEqual(["watched lesson-1 rec-1 20 s"]);
  });

  it("pressing play in the last ten minutes of the link plays on, without a new one yet", async () => {
    const { say } = open();
    say("ready");
    vi.setSystemTime(Date.now() + 55 * MIN);
    since();
    say("play");
    expect(since()).toEqual([]);
    // What is due for a paused player comes with the pause.
    say("pause");
    expect(since()).toEqual(["request course-a lesson-1 rec-1"]);
  });

  it("pausing reports the watch time before it asks for a link that is due", async () => {
    const { say } = open();
    say("play");
    await pass(20_000);
    say("timeupdate", { seconds: 20 });
    since();
    vi.setSystemTime(Date.now() + 52 * MIN);
    say("ended");
    expect(since()).toEqual(["watched lesson-1 rec-1 50 s", "request course-a lesson-1 rec-1"]);
  });

  it("a slept-in tab is renewed when it is shown or focused again, and stays paused", async () => {
    for (const [target, event] of [["document", "visibilitychange"], ["window", "focus"], ["window", "pageshow"]] as const) {
      const { player, say } = open();
      say("play");
      since();
      vi.setSystemTime(Date.now() + 600 * MIN);
      globalThis[target].dispatchEvent(new Event(event));
      expect(since()).toEqual(["request course-a lesson-1 rec-1"]);
      await answerWith(newLink());
      say("ready");
      expect(since()).not.toContain("B play");
      player!.stop();
      since();
    }
  });

  it("hiding or leaving the page sends the watch time and asks for nothing", async () => {
    const { say } = open();
    say("play");
    await pass(20_000);
    since();
    Object.assign(document, { visibilityState: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(since()).toEqual(["watched lesson-1 rec-1 20 s"]);
    Object.assign(document, { visibilityState: "visible" });
    await pass(10_000);
    window.dispatchEvent(new Event("pagehide"));
    expect(since()).toEqual(["watched lesson-1 rec-1 10 s"]);
  });

  it("a silent player is renewed, and the new one isn't probed; if that is silent too, a note shows until it speaks", async () => {
    const { player, say } = open();
    since();
    await pass(10_000);
    expect(since()).toEqual(["request course-a lesson-1 rec-1"]);
    await answerWith(newLink());
    player!.onSwappedLoad();
    expect(since()).toEqual(["load https://player.test/B?token=2"]);
    await pass(9_999);
    expect(since()).toEqual([]);
    await pass(1);
    expect(since()).toEqual(["note"]);
    say("play", undefined, {});
    expect(since()).toEqual([]);
    say("getPaused", true);
    expect(since()).toEqual(["note gone"]);
    player!.onSwappedLoad();
    await pass(20_000);
    expect(since()).toEqual([]);
  });

  it("a player that has answered may be renewed for its silence again", async () => {
    const { player, say } = open();
    await pass(10_000);
    await answerWith(newLink());
    say("ready");
    vi.setSystemTime(Date.now() + 600 * MIN);
    say("error");
    await answerWith(newLink());
    player!.onSwappedLoad();
    since();
    await pass(MIN + 10_000);
    expect(since()).toEqual(["request course-a lesson-1 rec-1"]);
  });

  it("a position alone isn't playing, and another \"ready\" doesn't lose it", async () => {
    const { player, say } = open();
    say("ready");
    say("timeupdate", { seconds: 40 });
    await pass(20_000);
    say("timeupdate", { seconds: 60 });
    say("ready");
    vi.setSystemTime(Date.now() + 600 * MIN);
    say("error");
    await answerWith(newLink());
    expect(log.at(-1)).toBe("load https://player.test/B?token=2&t=60");
    since();
    say("ready");
    expect(since()).not.toContain("B play");
    player!.stop();
    expect(since()).toEqual([]);
  });

  it("a new player has to answer for itself, whatever the one before it did", async () => {
    const { player, say } = open();
    say("ready");
    since();
    vi.setSystemTime(Date.now() + 600 * MIN);
    say("play");
    await answerWith(newLink());
    player!.onSwappedLoad();
    expect(since()).toEqual(["request course-a lesson-1 rec-1", "load https://player.test/B?token=2"]);
    // Silent for 10 s, but two renewals are never that close to each other.
    await pass(10_000);
    expect(since()).toEqual([]);
    await pass(MIN);
    expect(since()).toEqual(["request course-a lesson-1 rec-1"]);
  });

  it("mounted by a client navigation with an old link: renewed at once, and a refusal is shown", async () => {
    open({ pageAgeMs: 2 * MIN, signedAgo: 600 * MIN });
    expect(since().at(-1)).toBe("request course-a lesson-1 rec-1");
    await answerWith({ ok: false, message: "No access." });
    expect(since()).toEqual(["refusal No access."]);
  });

  it("three requests without an answer: says that the renewal failed", async () => {
    const { say } = open();
    say("ready");
    since();
    vi.setSystemTime(Date.now() + 600 * MIN);
    say("play");
    for (let i = 0; i < 3; i++) {
      await answerWith(null);
      await pass(MIN);
    }
    expect(since()).toEqual([...Array(3).fill("request course-a lesson-1 rec-1"), "failed"]);
  });

  it("started again while the video plays: the watch time goes on", async () => {
    const { player, run, say } = open();
    say("play");
    await pass(20_000);
    player!.stop();
    expect(since().at(-1)).toBe("watched lesson-1 rec-1 20 s");
    const again = run();
    await pass(10_000);
    since();
    again.stop();
    expect(since()).toEqual(["watched lesson-1 rec-1 10 s"]);
  });

  it("strict mode: a stop leaves nothing behind, and the second start is like the first", async () => {
    const { frame, run, say } = open({ start: false });
    const listening = vi.spyOn(window, "addEventListener");
    const ended = vi.spyOn(window, "removeEventListener");
    const first = run();
    const once = since();
    first.stop();
    frame.now.dispatchEvent(new Event("load"));
    expect(since()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(ended.mock.calls).toEqual(listening.mock.calls);
    const player = run();
    expect(since()).toEqual(once);
    say("ready");
    say("play");
    // One listener each, so everything once.
    expect(since()).toEqual(SUBSCRIBED.map((s) => `A ${s}`));
    await pass(20_000);
    player.stop();
    expect(since()).toEqual(["watched lesson-1 rec-1 20 s"]);
    say("play");
    for (const event of ["focus", "pageshow", "pagehide"]) window.dispatchEvent(new Event(event));
    document.dispatchEvent(new Event("visibilitychange"));
    frame.now.dispatchEvent(new Event("load"));
    await pass(600 * MIN);
    expect(since()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
