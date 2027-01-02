/** A player that says nothing after loading (components/mdx/bunny-player/silence-watch.ts). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSilenceWatch } from "../components/mdx/bunny-player/silence-watch";

describe("the watch for a silent player", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("tells after 10 s without a word, once", () => {
    const watch = createSilenceWatch();
    const silent = vi.fn();
    watch.loaded(silent);
    vi.advanceTimersByTime(9_999);
    expect(silent).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(silent).toHaveBeenCalledTimes(1);
  });

  it("starts again with every load", () => {
    const watch = createSilenceWatch();
    const silent = vi.fn();
    watch.loaded(silent);
    vi.advanceTimersByTime(9_000);
    watch.loaded(silent);
    vi.advanceTimersByTime(9_000);
    expect(silent).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(silent).toHaveBeenCalledTimes(1);
  });

  it("one word is enough; later loads of the same player aren't watched or probed", () => {
    const watch = createSilenceWatch();
    const [silent, probe] = [vi.fn(), vi.fn()];
    watch.loaded(silent, probe);
    expect(probe).toHaveBeenCalledTimes(1);
    watch.heard();
    watch.loaded(silent, probe);
    vi.advanceTimersByTime(60_000);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(silent).not.toHaveBeenCalled();
  });

  it("the next player has to answer for itself", () => {
    const watch = createSilenceWatch();
    const silent = vi.fn();
    watch.heard();
    watch.replaced();
    watch.loaded(silent);
    vi.advanceTimersByTime(10_000);
    expect(silent).toHaveBeenCalledTimes(1);
  });

  it("the time of the player before doesn't run on for the next one", () => {
    const watch = createSilenceWatch();
    const silent = vi.fn();
    watch.loaded(silent);
    vi.advanceTimersByTime(9_000);
    watch.replaced();
    vi.advanceTimersByTime(60_000);
    expect(silent).not.toHaveBeenCalled();
  });

  it("stop ends the watch, and a later load starts it again (strict mode)", () => {
    const watch = createSilenceWatch();
    const silent = vi.fn();
    watch.loaded(silent);
    watch.stop();
    vi.advanceTimersByTime(60_000);
    expect(silent).not.toHaveBeenCalled();
    watch.loaded(silent);
    vi.advanceTimersByTime(10_000);
    expect(silent).toHaveBeenCalledTimes(1);
  });
});
