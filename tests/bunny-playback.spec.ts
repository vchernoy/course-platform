/** Where a recording is, and how it goes on in the next player (components/mdx/bunny-player/playback.ts). */
import { describe, expect, it } from "vitest";
import { createPlayback } from "../components/mdx/bunny-player/playback";

const fakePlayer = () => {
  const calls: string[] = [];
  return { calls, seek: (seconds: number) => void calls.push(`seek ${seconds}`), play: () => void calls.push("play") };
};
/** A new player that is ready at `now`: what it is told. */
const resumed = (playback: ReturnType<typeof createPlayback>, now = 0) => {
  const player = fakePlayer();
  playback.resumeOn(player, now);
  return player.calls;
};

describe("the playback of a recording", () => {
  it("starts paused at 0, and a first player has nothing to resume", () => {
    const p = createPlayback();
    expect(p.isPaused()).toBe(true);
    expect(resumed(p)).toEqual([]);
  });

  it("goes on in the next player from the same place, playing or paused as before", () => {
    const p = createPlayback();
    p.started();
    p.position(95.5, 0);
    expect(p.replaced()).toBe(95.5);
    expect(resumed(p)).toEqual(["seek 95.5", "play"]);
    p.started();
    p.stopped();
    expect(p.replaced()).toBe(95.5);
    expect(resumed(p)).toEqual(["seek 95.5"]);
    p.position(0.5, 5000);
    p.replaced();
    expect(resumed(p)).toEqual(["seek 0.5"]);
  });

  it("plays or stays paused when told so, whatever it did before", () => {
    const p = createPlayback();
    p.started();
    p.replaced(false);
    expect(resumed(p)).toEqual([]);
    p.replaced(true);
    expect(resumed(p)).toEqual(["play"]);
  });

  it("the new player is paused until it says that it plays", () => {
    const p = createPlayback();
    p.started();
    p.replaced();
    expect(p.isPaused()).toBe(true);
  });

  it("is resumed once, though a player may say twice that it is ready", () => {
    const p = createPlayback();
    p.position(10, 0);
    p.replaced(true);
    expect(resumed(p)).toEqual(["seek 10", "play"]);
    expect(resumed(p)).toEqual([]);
  });

  it("the 0 that a new player reports before the seek lands doesn't count", () => {
    const p = createPlayback();
    p.position(600, 0);
    p.replaced();
    resumed(p, 1000);
    expect(p.position(0, 1200)).toBe(false);
    expect(p.position(594.9, 1200)).toBe(false);
    expect(p.replaced()).toBe(600);
    // The seek has landed: from now on every position counts, also a jump back to the start.
    expect(p.position(595, 1300)).toBe(true);
    expect(p.position(0, 1400)).toBe(true);
    expect(p.replaced()).toBe(0);
  });

  it("a seek that never lands is forgotten after 5 s", () => {
    const p = createPlayback();
    p.position(600, 0);
    p.replaced();
    resumed(p, 1000);
    expect(p.position(20, 5999)).toBe(false);
    expect(p.position(20, 6000)).toBe(true);
    expect(p.replaced()).toBe(20);
  });
});
