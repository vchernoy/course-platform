/** When the page asks for a new link for a recording (components/mdx/bunny-player/renewal-rules.ts). */
import { describe, expect, it } from "vitest";
import { createRenewalRules, type Step, type Trigger } from "../components/mdx/bunny-player/renewal-rules";
import { renewalPlan } from "../lib/video-link";

const MIN = 60_000;
const START = Date.UTC(2027, 4, 1, 10);
/** For a link that lives an hour: a paused video is renewed 10 min before expiry, a playing one 60 s before. */
const plan = renewalPlan(3600);

/** Rules at `minutes` after the start, for a link signed for an hour `age` ms before it. */
function rules({ age = 0, skew = 0, paused = true } = {}) {
  const signed = START - age - skew;
  const r = createRenewalRules({ expires: (signed + 60 * MIN) / 1000, serverNowMs: signed });
  const at = (minutes: number, isPaused = paused) => ({ now: START + minutes * MIN, paused: isPaused, plan });
  const fresh = (minutes: number, ttlMinutes = 60) => {
    const now = START + minutes * MIN;
    return [{ expires: (now + ttlMinutes * MIN) / 1000, serverNowMs: now }, now] as const;
  };
  return {
    ...r,
    at,
    start: (pageAgeMs = 1000, minutes = 0) => r.start(pageAgeMs, at(minutes)),
    look: (trigger: Trigger, minutes: number, isPaused?: boolean) => r.next(trigger, at(minutes, isPaused)),
    renewed: (minutes: number, ttlMinutes?: number) => r.renewed(...fresh(minutes, ttlMinutes)),
    failed: (minutes: number) => r.failed(START + minutes * MIN),
  };
}

const wait = (ms: number): Step => ({ do: "wait", ms });
const ALL: Trigger[] = ["timer", "wake", "play", "pause", "error"];

describe("the age of the link", () => {
  it("looks again at least every minute, and exactly when the renewal is due", () => {
    const r = rules();
    expect(r.start()).toEqual(wait(MIN));
    expect(r.look("timer", 48)).toEqual(wait(MIN));
    expect(r.look("timer", 49.5)).toEqual(wait(30_000));
    // Playing: 60 s before expiry.
    expect(r.look("timer", 49.5, false)).toEqual(wait(MIN));
    expect(r.look("timer", 58.5, false)).toEqual(wait(30_000));
    // Overdue: at once, not at a time that is over.
    expect(r.waitMs(r.at(600))).toBe(0);
  });

  it("paused: renewed at `lead` before expiry, whatever the trigger, and stays as it is", () => {
    for (const trigger of ALL) {
      const r = rules();
      r.start();
      expect(r.look(trigger, 49.99)).toMatchObject({ do: "wait" });
      expect(r.look(trigger, 50)).toEqual({ do: "renew" });
    }
  });

  it("playing: renewed only at `margin` before expiry, except after an error or when it is paused", () => {
    const r = rules({ paused: false });
    r.start();
    for (const trigger of ["timer", "wake", "play"] as const) expect(r.look(trigger, 58.9)).toEqual(wait(6000));
    expect(r.look("error", 49.9)).toMatchObject({ do: "wait" });
    expect(r.look("error", 50)).toEqual({ do: "renew" });
    expect(r.look("pause", 50, true)).toEqual({ do: "renew" });
    for (const trigger of ["timer", "wake", "pause", "error"] as const) expect(r.look(trigger, 59)).toEqual({ do: "renew" });
  });

  it("expired in a sleep: play plays on, waking up stays paused, and the rest leaves it as it is", () => {
    const r = rules({ paused: false });
    r.start();
    expect(r.look("play", 600)).toEqual({ do: "renew", play: true });
    expect(r.look("wake", 600)).toEqual({ do: "renew", play: false });
    for (const trigger of ["timer", "pause", "error"] as const) expect(r.look(trigger, 600)).toEqual({ do: "renew" });
    // Shown again in the last minute, it isn't expired yet: it goes on playing.
    expect(r.look("wake", 59.5)).toEqual({ do: "renew" });
    expect(r.look("wake", 60)).toEqual({ do: "renew", play: false });
    expect(r.look("play", 59)).toEqual({ do: "renew", play: true });
  });

  it("counts the server's time left from the browser's own now, so a wrong clock doesn't matter", () => {
    for (const skew of [-60 * MIN, 60 * MIN]) {
      const r = rules({ skew });
      r.start();
      expect(r.look("timer", 49.9)).toMatchObject({ do: "wait" });
      expect(r.look("timer", 50)).toEqual({ do: "renew" });
    }
  });

  it("a second start (strict mode) goes on from the first link's time and what happened since", () => {
    const r = rules();
    r.start(1000, 0);
    expect(r.start(1000, 30)).toEqual(wait(MIN));
    expect(r.look("timer", 50)).toEqual({ do: "renew" });
    r.asked();
    expect(r.start(1000, 50)).toEqual({ do: "nothing" });
  });
});

describe("a player mounted by a client navigation", () => {
  const OLD = 7 * 60 * MIN;

  it("is renewed at once when its link may be old, and stays paused", () => {
    expect(rules({ age: OLD }).start(MIN + 1)).toEqual({ do: "renew", play: false });
    // 49 min old: 11 min left, more than `lead`.
    expect(rules({ age: 49 * MIN }).start(MIN + 1)).toEqual(wait(MIN));
    expect(rules({ age: 50 * MIN }).start(MIN + 1)).toEqual({ do: "renew", play: false });
  });

  it("not on the first page load: a fast clock would renew every link there", () => {
    expect(rules({ age: OLD }).start(MIN)).toEqual(wait(MIN));
  });

  it("only for the first link, and not while a request is on its way or after a refusal", () => {
    const r = rules({ age: OLD });
    r.start(10 * MIN);
    r.asked();
    expect(r.start(10 * MIN)).toEqual({ do: "nothing" });
    r.renewed(0);
    expect(r.start(10 * MIN, 5)).toEqual(wait(MIN));
    const refused = rules({ age: OLD });
    refused.asked();
    refused.refused();
    expect(refused.start(10 * MIN)).toEqual({ do: "nothing" });
  });
});

describe("requests and their answers", () => {
  it("asks for one link at a time", () => {
    const r = rules();
    r.start();
    r.asked();
    for (const trigger of [...ALL, "silent"] as const) expect(r.look(trigger, 600)).toEqual({ do: "nothing" });
  });

  it("a new link counts from its own expiry", () => {
    const r = rules();
    r.start();
    r.asked();
    r.renewed(50);
    expect(r.look("timer", 99.9)).toMatchObject({ do: "wait" });
    expect(r.look("timer", 100)).toEqual({ do: "renew" });
  });

  it("two renewals are at least `minGap` apart, even when the new link is as good as expired", () => {
    const r = rules();
    r.start();
    r.asked();
    r.renewed(50, 0);
    for (const trigger of ALL) expect(r.look(trigger, 50.25)).toEqual(wait(15_000));
    expect(r.look("timer", 50.5)).toEqual({ do: "renew" });
  });

  it("no answer: asks again after 30 s, then 60 s, whatever the trigger, and gives up after the third", () => {
    const r = rules();
    r.start();
    r.asked();
    expect(r.failed(50)).toBe(true);
    for (const trigger of ALL) expect(r.look(trigger, 50.25)).toEqual(wait(15_000));
    expect(r.waitMs(r.at(50))).toBe(30_000);
    expect(r.look("wake", 50.5)).toEqual({ do: "renew" });
    r.asked();
    expect(r.failed(51)).toBe(true);
    expect(r.look("play", 51.5)).toEqual(wait(30_000));
    expect(r.look("timer", 52)).toEqual({ do: "renew" });
    r.asked();
    expect(r.failed(52)).toBe(false);
    for (const trigger of ALL) expect(r.look(trigger, 600)).toEqual({ do: "nothing" });
  });

  it("only failures in a row count", () => {
    const r = rules();
    r.start();
    for (let hour = 1; hour < 4; hour++) {
      r.asked();
      expect(r.failed(hour * 60)).toBe(true);
      r.asked();
      expect(r.failed(hour * 60)).toBe(true);
      r.asked();
      r.renewed(hour * 60, 0);
      // The backoff is over too: only `minGap` is left, 30 s.
      expect(r.look("error", hour * 60 + 0.5)).toEqual({ do: "renew" });
    }
  });

  it("a refusal is the end, also for a silent player", () => {
    const r = rules();
    r.start();
    r.asked();
    r.refused();
    for (const trigger of [...ALL, "silent"] as const) expect(r.look(trigger, 600)).toEqual({ do: "nothing" });
  });

  it("an answer to a stopped player changes nothing, but the next request is free", () => {
    const r = rules();
    r.start();
    r.asked();
    r.abandoned();
    expect(r.look("timer", 49)).toEqual(wait(MIN));
    expect(r.look("timer", 50)).toEqual({ do: "renew" });
  });
});

describe("a silent player", () => {
  it("is renewed at once, though its link looks fresh, and stays paused", () => {
    const r = rules();
    r.start();
    expect(r.look("silent", 1)).toEqual({ do: "renew", play: false });
  });

  it("is renewed once: when the new one is silent too, there is only the note", () => {
    const r = rules();
    r.start();
    r.look("silent", 1);
    r.asked();
    r.renewed(1);
    expect(r.look("silent", 2)).toEqual({ do: "note" });
    expect(r.look("timer", 3)).toEqual(wait(MIN));
    // The age of its link still counts.
    expect(r.look("timer", 51)).toEqual({ do: "renew" });
  });

  it("is renewed again after a player has answered", () => {
    const r = rules();
    r.start();
    r.look("silent", 1);
    r.asked();
    r.renewed(1);
    r.playerAnswered();
    expect(r.look("silent", 2)).toEqual({ do: "renew", play: false });
  });

  it("that answers in the meantime isn't renewed", () => {
    const r = rules();
    r.start();
    r.asked();
    r.failed(1);
    // After a failure it has to wait as well, but no longer than that.
    expect(r.look("silent", 1.25)).toEqual(wait(15_000));
    r.playerAnswered();
    expect(r.look("timer", 1.5)).toEqual(wait(MIN));
  });

  it("its silence during a request isn't forgotten: if that fails, it is renewed as soon as it may be", () => {
    const r = rules();
    r.start();
    r.asked();
    expect(r.look("silent", 1)).toEqual({ do: "nothing" });
    r.failed(1);
    expect(r.look("timer", 1.5)).toEqual({ do: "renew", play: false });
  });

  it("a failed or abandoned request doesn't use up its one renewal", () => {
    const r = rules();
    r.start();
    r.look("silent", 1);
    r.asked();
    r.failed(1);
    expect(r.waitMs(r.at(1))).toBe(30_000);
    expect(r.look("timer", 1.5)).toEqual({ do: "renew", play: false });
    r.asked();
    r.abandoned();
    expect(r.start(1000, 2)).toEqual({ do: "renew", play: false });
  });

  it("a later failure, for the age of the link, doesn't give it another one", () => {
    const r = rules();
    r.start();
    r.look("silent", 1);
    r.asked();
    r.renewed(1);
    r.asked();
    r.failed(51);
    expect(r.look("silent", 52)).toEqual({ do: "note" });
  });
});
