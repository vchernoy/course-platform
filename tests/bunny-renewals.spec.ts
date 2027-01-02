/** The timer and the requests behind the renewal rules (components/mdx/bunny-player/renewals.ts). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRenewalRules } from "../components/mdx/bunny-player/renewal-rules";
import { createRenewals } from "../components/mdx/bunny-player/renewals";
import { renewalPlan, type RenewVideoLinkResult } from "../lib/video-link";

const MIN = 60_000;
type Answer = RenewVideoLinkResult | null;

/** Renewals of a link that lives an hour, for a player that is paused unless the test says otherwise. */
function setup({ signedAgo = 0, pageAgeMs = 1000 } = {}) {
  const signed = Date.now() - signedAgo;
  const first = { expires: signed / 1000 + 3600, serverNowMs: signed };
  const rules = createRenewalRules(first);
  const log: unknown[] = [];
  const state = { paused: true, answer: (() => {}) as (a: Answer) => void };
  const start = () => {
    const renewals = createRenewals({
      rules,
      plan: renewalPlan(3600),
      isPaused: () => state.paused,
      request: () => {
        log.push("request");
        return new Promise<Answer>((resolve) => void (state.answer = resolve));
      },
      onLink: (src, play) => void log.push(["link", src, play]),
      onRefused: (message) => void log.push(["refused", message]),
      onGivenUp: () => void log.push("given up"),
      onStillSilent: () => void log.push("still silent"),
    });
    renewals.start(pageAgeMs);
    return renewals;
  };
  /** The server answers; what follows has happened when this resolves. */
  const answer = async (a: Answer) => {
    state.answer(a);
    await vi.advanceTimersByTimeAsync(0);
  };
  const newLink = (src = "https://player.test/2"): Answer => ({ ok: true, src, expires: Date.now() / 1000 + 3600, serverNowMs: Date.now() });
  return { log, state, start, answer, newLink, after: (minutes: number) => vi.advanceTimersByTimeAsync(minutes * MIN) };
}

describe("renewals", () => {
  beforeEach(() => void vi.useFakeTimers({ now: Date.UTC(2027, 4, 1, 10) }));
  afterEach(() => void vi.useRealTimers());

  it("ask when the link is due, pass on the new one and go on with its time", async () => {
    const { log, start, after, answer, newLink } = setup();
    start();
    await after(49.9);
    expect(log).toEqual([]);
    await after(0.1);
    expect(log).toEqual(["request"]);
    await answer(newLink());
    expect(log).toEqual(["request", ["link", "https://player.test/2", undefined]]);
    await after(49.9);
    expect(log).toHaveLength(2);
    await after(0.1);
    expect(log).toHaveLength(3);
  });

  it("a slow answer: nothing else is asked and no timer runs until it comes", async () => {
    const { log, start, after, answer, newLink } = setup();
    const r = start();
    await after(50);
    expect(vi.getTimerCount()).toBe(0);
    for (const trigger of ["wake", "play", "pause", "error"] as const) r.check(trigger);
    await after(10);
    expect(log).toEqual(["request"]);
    expect(vi.getTimerCount()).toBe(0);
    await answer(newLink());
    expect(vi.getTimerCount()).toBe(1);
  });

  it("there is one timer, however often the link is looked at", async () => {
    const { start } = setup();
    const r = start();
    for (let i = 0; i < 5; i++) r.check("wake");
    expect(vi.getTimerCount()).toBe(1);
  });

  it("whether the player is paused is asked anew each time, also right after the swap", async () => {
    const { log, state, start, after, answer, newLink } = setup();
    state.paused = false;
    start();
    await after(58.9);
    expect(log).toEqual([]);
    await after(0.1);
    expect(log).toEqual(["request"]);
    state.paused = true;
    await answer(newLink());
    await after(50);
    expect(log.filter((l) => l === "request")).toHaveLength(2);
  });

  it("passes on how the video has to go on", async () => {
    const { log, state, start, answer, newLink } = setup();
    state.paused = false;
    const r = start();
    vi.setSystemTime(Date.now() + 600 * MIN);
    r.check("play");
    await answer(newLink());
    vi.setSystemTime(Date.now() + 600 * MIN);
    r.check("wake");
    await answer(newLink("https://player.test/3"));
    expect(log).toEqual(["request", ["link", "https://player.test/2", true], "request", ["link", "https://player.test/3", false]]);
  });

  it("no answer three times: asks after 30 s and 60 s, says so and stops", async () => {
    const { log, start, after, answer } = setup();
    start();
    await after(50);
    await answer(null);
    await after(0.49);
    expect(log).toHaveLength(1);
    await after(0.01);
    expect(log).toHaveLength(2);
    await answer(null);
    await after(0.99);
    expect(log).toHaveLength(2);
    await after(0.01);
    expect(log).toHaveLength(3);
    await answer(null);
    expect(log).toEqual(["request", "request", "request", "given up"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a refusal is passed on and ends the renewals", async () => {
    const { log, start, after, answer } = setup();
    const r = start();
    await after(50);
    await answer({ ok: false, message: "No access." });
    r.check("play");
    await after(120);
    expect(log).toEqual(["request", ["refused", "No access."]]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a second silent player in a row is reported, not renewed", async () => {
    const { log, start, answer, newLink } = setup();
    const r = start();
    r.check("silent");
    expect(vi.getTimerCount()).toBe(0);
    await answer(newLink());
    r.check("silent");
    expect(log).toEqual(["request", ["link", "https://player.test/2", false], "still silent"]);
    r.playerAnswered();
    await vi.advanceTimersByTimeAsync(MIN);
    r.check("silent");
    expect(log.at(-1)).toBe("request");
  });

  it("stop: nothing is asked from then on, also when something happens that would be a reason", async () => {
    const { log, start } = setup();
    const r = start();
    r.stop();
    vi.setSystemTime(Date.now() + 90 * MIN);
    r.check("wake");
    expect(log).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stop: no timer, and an answer on its way is dropped; then a new start looks at the link", async () => {
    for (const late of [null, { ok: false, message: "No access." }, setup().newLink()] as Answer[]) {
      const { log, start, after, answer, newLink } = setup();
      const r = start();
      await after(50);
      r.stop();
      expect(vi.getTimerCount()).toBe(0);
      r.check("wake");
      expect(vi.getTimerCount()).toBe(0);
      const again = start();
      // The first request still counts as the one on its way.
      expect(log).toEqual(["request"]);
      await answer(late);
      expect(log).toEqual(["request", "request"]);
      await answer(newLink());
      expect(log).toEqual(["request", "request", ["link", "https://player.test/2", undefined]]);
      expect(vi.getTimerCount()).toBe(1);
      again.stop();
    }
  });

  it("stop: an answer that comes when nothing was started again starts nothing", async () => {
    const { log, start, after, answer, newLink } = setup();
    const r = start();
    await after(50);
    r.stop();
    await answer(newLink());
    expect(log).toEqual(["request"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stop: an old link of a client navigation is renewed by the last start", async () => {
    const { log, start, answer, newLink } = setup({ signedAgo: 600 * MIN, pageAgeMs: 2 * MIN });
    start().stop();
    start().stop();
    start();
    expect(log).toEqual(["request"]);
    await answer(newLink());
    expect(log).toEqual(["request", "request"]);
    await answer(newLink());
    expect(log).toEqual(["request", "request", ["link", "https://player.test/2", false]]);
  });
});
