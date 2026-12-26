/** How long a recording played in the browser, and when that is sent (lib/watch-time.ts). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MAX_REPORT_SECONDS, WatchTime } from "../lib/watch-time";

function meter() {
  let now = 1_000_000;
  const sent: number[] = [];
  const w = new WatchTime((s) => sent.push(s), () => now);
  return {
    w,
    sent,
    /** Real time passes, with a sign of life from the player every `every` seconds. */
    play(seconds: number, every = 1) {
      for (let t = 0; t < seconds; t += every) {
        now += every * 1000;
        w.tick();
      }
    },
    wait: (seconds: number) => void (now += seconds * 1000),
  };
}

describe("watch time", () => {
  it("reports after the first minute, then every five, and the rest on pause", () => {
    const m = meter();
    m.w.play();
    m.play(59);
    assert.deepEqual(m.sent, []);
    m.play(1);
    assert.deepEqual(m.sent, [60]);
    m.play(299);
    assert.deepEqual(m.sent, [60]);
    m.play(1 + 300 + 20);
    m.w.stop();
    assert.deepEqual(m.sent, [60, 300, 300, 20]);
    // An hour and a half in one go: about twenty requests.
    const long = meter();
    long.w.play();
    long.play(90 * 60);
    long.w.stop();
    assert.equal(long.sent.reduce((a, b) => a + b, 0), 5400);
    assert.ok(long.sent.length <= 20);
  });

  it("counts nothing while paused, and keeps a few seconds for the next report", () => {
    const m = meter();
    m.play(100); // positions change (a seek) without playing
    m.w.play();
    m.play(3);
    m.w.stop();
    m.w.stop();
    m.wait(600);
    m.w.play();
    m.play(4);
    m.w.stop();
    assert.deepEqual(m.sent, [7]);
  });

  it("a laptop asleep in the middle adds next to nothing", () => {
    const m = meter();
    m.w.play();
    m.play(10);
    m.wait(8 * 3600);
    m.w.tick();
    m.w.stop();
    assert.deepEqual(m.sent, [40]);
  });

  it("leaving the page sends what is there, and playing on goes on counting", () => {
    const m = meter();
    m.w.play();
    m.play(30);
    m.w.flush();
    m.w.flush();
    m.play(30);
    m.w.stop();
    assert.deepEqual(m.sent, [30, 30]);
    assert.ok(MAX_REPORT_SECONDS > 330);
  });
});
