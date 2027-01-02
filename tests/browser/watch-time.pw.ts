import { expect, test, type Frame, type Page } from "@playwright/test";
import { pageMessagesHandled, playerMessagesHandled } from "./fake-player";

// The player tells the course log how long a recording played (components/mdx/RenewingBunnyPlayer.tsx,
// lib/watch-time.ts), on the same page and fake player as video-link-renew.pw.ts.

type Fake = { play(): void; pause(): void; advance(s: number): void; calls: string[] };
type Report = { offering: string; lesson: string; kind: string; assetId: string; seconds: number };

async function open(page: Page, answer: (reports: Report[]) => { status: number } | "abort" = () => ({ status: 204 })) {
  const reports: Report[] = [];
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/api/course-log", async (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().headers()["content-type"]).toBe("application/json");
    reports.push(route.request().postDataJSON() as Report);
    const a = answer(reports);
    await (a === "abort" ? route.abort() : route.fulfill(a));
  });
  await page.clock.install({ time: new Date("2027-05-01T10:00:00Z") });
  await page.goto("/video?ttl=21600");
  let player!: Frame;
  await expect
    .poll(async () => {
      player = (await (await page.locator("[data-testid=player] iframe").elementHandle())!.contentFrame())!;
      return player.evaluate(() => (window as unknown as { fake?: Fake }).fake?.calls.includes('addEventListener "timeupdate"')).catch(() => false);
    })
    .toBe(true);
  // The page subscribes to one event after another: wait for the rest of them too.
  await pageMessagesHandled(player);
  // Before the clock jumps, the page must have heard from the player: it replaces one that stays silent.
  // This comes second, because the page may have missed "ready" and then hears only the answer to its probe.
  await playerMessagesHandled(player);
  // The installed clock also runs on in real time. From here only runFor moves it, so that the time
  // counted doesn't depend on how fast the machine is.
  await page.clock.pauseAt(new Date("2027-05-01T10:01:00Z"));
  const call = async (method: "play" | "pause") => {
    await player.evaluate((m) => (window as unknown as { fake: Fake }).fake[m as "play"](), method);
    await playerMessagesHandled(player);
  };
  /** The video plays on: the clock moves, and the player reports its position every 10 seconds. */
  const watch = async (seconds: number) => {
    for (let t = 0; t < seconds; t += 10) {
      await page.clock.runFor(10_000);
      await player.evaluate(() => (window as unknown as { fake: Fake }).fake.advance(10));
      await playerMessagesHandled(player);
    }
  };
  return { reports, errors, call, watch };
}

const total = (reports: Report[]) => reports.reduce((n, r) => n + r.seconds, 0);

test("reports the time played: after a minute, then every five, and the rest on pause", async ({ page }) => {
  const { reports, errors, call, watch } = await open(page);
  await watch(30); // the position moves, but it isn't playing
  await call("play");
  await watch(60);
  await expect.poll(() => reports.length).toBe(1);
  expect(reports[0]).toMatchObject({ offering: "course-a", lesson: "lesson-1", kind: "video", assetId: "rec-1" });
  await watch(310);
  await expect.poll(() => reports.length).toBe(2);
  await watch(30);
  await call("pause");
  await expect.poll(() => reports.length).toBe(3);
  expect(total(reports)).toBeGreaterThanOrEqual(385);
  expect(total(reports)).toBeLessThanOrEqual(401);
  // Paused: the hours that pass don't count.
  await page.clock.runFor(3_600_000);
  // Watching on for 10 seconds gives a report to wait for. If the pause counted, it would say 40 (MAX_GAP_MS).
  await call("play");
  await watch(10);
  await call("pause");
  await expect.poll(() => reports.length).toBe(4);
  expect(reports[3]!.seconds).toBe(10);
  expect(errors).toEqual([]);
});

test("leaving the page sends what is left", async ({ page }) => {
  const { reports, call, watch } = await open(page);
  await call("play");
  await watch(40);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
  await expect.poll(() => reports.length).toBe(1);
  expect(reports[0]!.seconds).toBeGreaterThanOrEqual(30);
});

test("a log that can't be reached changes nothing for the student", async ({ page }) => {
  const { reports, errors, call, watch } = await open(page, (r) => (r.length === 1 ? "abort" : { status: 500 }));
  await call("play");
  await watch(420);
  await expect.poll(() => reports.length).toBe(2);
  await expect(page.locator("[data-testid=player] iframe")).toHaveCount(1);
  await expect(page.locator("[data-video-link-failed], [data-video-link-denied], [data-video-not-ready]")).toHaveCount(0);
  expect(errors).toEqual([]);
});
