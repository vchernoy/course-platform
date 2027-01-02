import { expect, test, type Frame, type Page } from "@playwright/test";
import { pageMessagesHandled, playerMessagesHandled } from "./fake-player";

// The renewing Bunny player (components/mdx/RenewingBunnyPlayer.tsx) with a fake player.js iframe
// and a stubbed renewal action (tests/browser/video-link-stubs.ts). Link lifetime: 1 h, so the
// player renews 10 min before expiry when paused and swaps 60 s before expiry while playing.

type Fake = { token: string; t: string | null; time: number; paused: boolean; calls: string[]; play(): void; pause(): void; advance(s: number): void; answer(): void };
const START = new Date("2027-05-01T10:00:00Z");

async function player(page: Page): Promise<Frame> {
  const frame = await (await page.locator("[data-testid=player] iframe").elementHandle())?.contentFrame();
  if (!frame) throw new Error("no player iframe");
  return frame;
}

/**
 * The current player once it has `token` and has handled all the page sent when it got ready (subscribe,
 * seek, play), and the page has heard from it: when the clock moves on, a player that stays silent is
 * replaced. In this order, because the page may have missed "ready" and then hears only the answer to its probe.
 */
async function playerWith(page: Page, token: string): Promise<Frame> {
  await expect
    .poll(() =>
      // While the iframe is being replaced, there may be no frame for a moment.
      player(page)
        .then((frame) => frame.evaluate(() => {
          const f = (window as unknown as { fake?: Fake }).fake;
          return f && f.calls.includes('addEventListener "timeupdate"') ? f.token : null;
        }))
        .catch(() => null)
    )
    .toBe(token);
  const frame = await player(page);
  await pageMessagesHandled(frame);
  await playerMessagesHandled(frame);
  return frame;
}

const state = (frame: Frame) => frame.evaluate(() => {
  const f = (window as unknown as { fake: Fake }).fake;
  return { token: f.token, t: f.t, time: f.time, paused: f.paused, calls: f.calls.filter((c) => !c.startsWith("addEventListener")) };
});
const renewCalls = (page: Page) => page.evaluate(() => (window as unknown as { __renewCalls?: unknown[] }).__renewCalls ?? []);

async function open(page: Page, query = "") {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.install({ time: START });
  await page.goto(`/video?ttl=3600${query}`);
  // A dead first player never gets subscribed; wait for its frame to load instead.
  const first = query.includes("noready") ? await loadedPlayer(page) : await playerWith(page, "t1");
  return { errors, first };
}

async function loadedPlayer(page: Page): Promise<Frame> {
  await expect.poll(() => player(page).then((f) => f.evaluate(() => Boolean((window as unknown as { fake?: unknown }).fake))).catch(() => false)).toBe(true);
  return player(page);
}

test("renewal while paused keeps the position and stays paused", async ({ page }) => {
  const { errors, first } = await open(page);
  await first.evaluate(() => {
    const f = (window as unknown as { fake: Fake }).fake;
    f.play();
    f.advance(95.5);
    f.pause();
  });
  await playerMessagesHandled(first);
  // 49 min in: more than 10 min left, nothing happens yet.
  await page.clock.runFor(49 * 60_000);
  expect(await renewCalls(page)).toEqual([]);
  await page.clock.runFor(2 * 60_000);
  const next = await playerWith(page, "t2");
  expect(await renewCalls(page)).toEqual([{ offering: "course-a", lesson: "lesson-1", assetId: "rec-1" }]);
  expect(await state(next)).toEqual({ token: "t2", t: "95", time: 95.5, paused: true, calls: ["setCurrentTime 95.5"] });
  expect(errors).toEqual([]);
});

test("playing: swapped only just before expiry, and keeps playing from the same place", async ({ page }) => {
  const { errors, first } = await open(page);
  await first.evaluate(() => {
    const f = (window as unknown as { fake: Fake }).fake;
    f.play();
    f.advance(120);
  });
  await playerMessagesHandled(first);
  // Past the paused-renewal point (50 min), still playing: no reload yet.
  await page.clock.runFor(55 * 60_000);
  expect(await renewCalls(page)).toEqual([]);
  await page.clock.runFor(5 * 60_000);
  const next = await playerWith(page, "t2");
  await expect.poll(async () => (await state(next)).calls).toEqual(["setCurrentTime 120", "play"]);
  expect(await state(next)).toMatchObject({ time: 120, paused: false });
  expect(await renewCalls(page)).toHaveLength(1);
  expect(errors).toEqual([]);
});

test("expired while the laptop slept, then play: renews, seeks and plays", async ({ page }) => {
  const { errors, first } = await open(page);
  await first.evaluate(() => {
    const f = (window as unknown as { fake: Fake }).fake;
    f.play();
    f.advance(42);
    f.pause();
  });
  await playerMessagesHandled(first);
  // The lid was closed overnight: the clock jumps without the page's timers running.
  await page.clock.setSystemTime(new Date(START.getTime() + 10 * 3600_000));
  expect(await renewCalls(page)).toEqual([]);
  await first.locator("#play").click();
  const next = await playerWith(page, "t2");
  await expect.poll(async () => (await state(next)).calls).toEqual(["setCurrentTime 42", "play"]);
  expect(await state(next)).toMatchObject({ t: "42", time: 42, paused: false });
  // play and the expired player's error both asked; one renewal.
  expect(await renewCalls(page)).toHaveLength(1);
  expect(errors).toEqual([]);
});

test("expired while the tab slept, tab shown again: renews and stays paused where it was", async ({ page }) => {
  const { errors, first } = await open(page);
  await first.evaluate(() => {
    const f = (window as unknown as { fake: Fake }).fake;
    f.play();
    f.advance(42);
  });
  await playerMessagesHandled(first);
  await page.clock.setSystemTime(new Date(START.getTime() + 10 * 3600_000));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  const next = await playerWith(page, "t2");
  expect(await state(next)).toEqual({ token: "t2", t: "42", time: 42, paused: true, calls: ["setCurrentTime 42"] });
  expect(errors).toEqual([]);
});

test("a last message of the old player doesn't count as the new one's", async ({ page }) => {
  const { errors, first } = await open(page);
  await first.evaluate(() => {
    const f = (window as unknown as { fake: Fake }).fake;
    f.play();
    f.advance(42);
    f.pause();
  });
  await playerMessagesHandled(first);
  await page.clock.setSystemTime(new Date(START.getTime() + 10 * 3600_000));
  await page.evaluate(async () => {
    const source = document.querySelector<HTMLIFrameElement>("[data-testid=player] iframe")!.contentWindow;
    document.dispatchEvent(new Event("visibilitychange"));
    // The stub answers at once: after a few microtasks the new link is loaded, and no other task has run since.
    for (let i = 0; i < 20; i++) await null;
    // Not a MessageEvent: WebKit's takes no window of another document as its source.
    window.dispatchEvent(Object.assign(new Event("message"), { source, origin: location.origin, data: { context: "player.js", event: "ready" } }));
  });
  const next = await playerWith(page, "t2");
  expect(await state(next)).toEqual({ token: "t2", t: "42", time: 42, paused: true, calls: ["setCurrentTime 42"] });
  expect(errors).toEqual([]);
});

test("renewal denied: shows the message instead of the player", async ({ page }) => {
  const { errors } = await open(page);
  await page.evaluate(() => {
    (window as unknown as { __renewDeny?: string }).__renewDeny = "This recording was available until May 26, 2027.";
  });
  await page.clock.runFor(51 * 60_000);
  await expect(page.getByTestId("player").getByRole("status")).toHaveText("This recording was available until May 26, 2027.");
  await expect(page.locator("[data-testid=player] iframe")).toHaveCount(0);
  expect(await renewCalls(page)).toHaveLength(1);
  // Nothing more is asked once refused.
  await page.clock.runFor(60 * 60_000);
  expect(await renewCalls(page)).toHaveLength(1);
  expect(errors).toEqual([]);
});

test("client clock 1 h fast, TTL 1 h: renews once, 10 min before expiry, and doesn't loop", async ({ page }) => {
  const { errors } = await open(page, "&skew=3600");
  await page.clock.runFor(49 * 60_000);
  expect(await renewCalls(page)).toEqual([]);
  await page.clock.runFor(2 * 60_000);
  await playerWith(page, "t2");
  await page.clock.runFor(5 * 60_000);
  expect(await renewCalls(page)).toHaveLength(1);
  expect(errors).toEqual([]);
});

/** The current iframe's token, read from its URL (works for a dead player too). */
const tokenNow = (page: Page) =>
  page.locator("[data-testid=player] iframe").getAttribute("src").then((src) => (src ? new URL(src).searchParams.get("token") : null)).catch(() => null);

test("router cache: an old, expired link whose player never answers is renewed after 10 s", async ({ page }) => {
  // Signed 7 h ago, restored on Back: the props look fresh, but Bunny never sends ready or error.
  const { errors } = await open(page, "&age=25200&noready");
  await page.clock.runFor(5_000);
  expect(await renewCalls(page)).toEqual([]);
  await page.clock.runFor(6_000);
  const next = await playerWith(page, "t2");
  expect(await state(next)).toMatchObject({ paused: true, calls: [] });
  // The new player answers: nothing more is asked.
  await page.clock.runFor(5 * 60_000);
  expect(await renewCalls(page)).toHaveLength(1);
  expect(errors).toEqual([]);
});

test("router cache: a silent player is renewed once, not again while the new one is silent too", async ({ page }) => {
  const { errors } = await open(page, "&age=25200&noready");
  await page.evaluate(() => {
    (window as unknown as { __renewDead?: boolean }).__renewDead = true;
  });
  await page.clock.runFor(11_000);
  await expect.poll(() => tokenNow(page)).toBe("t2");
  const note = page.locator("[data-video-not-ready]");
  await expect(note).toHaveCount(0);
  const frame = await loadedPlayer(page);
  await frame.evaluate(() => { document.title = "same document"; });
  // No word with a fresh link either: blocked, still being encoded, or a player that just doesn't say.
  await expect.poll(async () => {
    await page.clock.runFor(5_000);
    return note.count();
  }).toBe(1);
  await expect(note).toHaveText("If the video doesn't start, reload the page or check that nothing blocks it. A recording added today may still be being prepared.");
  await page.clock.runFor(5 * 60_000);
  expect(await renewCalls(page)).toHaveLength(1);
  expect(await tokenNow(page)).toBe("t2");
  // The video may be playing all the same: the player is neither covered nor reloaded.
  const iframe = page.locator("[data-testid=player] iframe");
  await expect(iframe).toBeVisible();
  const [box, noteBox] = [(await iframe.boundingBox())!, (await note.boundingBox())!];
  expect(noteBox.y).toBeGreaterThanOrEqual(box.y + box.height - 1);
  // The player answers after all: the note goes at once, and the player still isn't reloaded.
  await frame.evaluate(() => (window as unknown as { fake: Fake }).fake.answer());
  await expect(note).toHaveCount(0);
  expect(await (await player(page)).title()).toBe("same document");
  await page.clock.runFor(60_000);
  await expect(note).toHaveCount(0);
  expect(await renewCalls(page)).toHaveLength(1);
  expect(errors).toEqual([]);
});

test("client navigation to a page from the router cache: renews at once when the link may be old", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.install({ time: START });
  await page.goto("/video?ttl=3600&age=25200&noready&defer");
  // Browsing elsewhere in the app for a while, then Back to the lesson.
  await page.clock.runFor(2 * 60_000);
  await page.getByRole("button", { name: "Open lesson" }).click();
  await expect.poll(() => renewCalls(page)).toHaveLength(1);
  await playerWith(page, "t2");
  expect(errors).toEqual([]);
});

test("client navigation with a fresh link: no renewal", async ({ page }) => {
  await page.clock.install({ time: START });
  await page.goto("/video?ttl=3600&defer");
  await page.clock.runFor(2 * 60_000);
  await page.getByRole("button", { name: "Open lesson" }).click();
  await playerWith(page, "t1");
  await page.clock.runFor(20_000);
  expect(await renewCalls(page)).toEqual([]);
});

test("no answer: retries after 30 s and 60 s whatever the trigger, then asks to reload", async ({ page }) => {
  const { errors, first } = await open(page);
  await page.evaluate(() => {
    (window as unknown as { __renewFail?: boolean }).__renewFail = true;
  });
  await page.clock.runFor(49 * 60_000);
  await page.clock.runFor(61_000);
  expect(await renewCalls(page)).toHaveLength(1);
  // Waking up, focus, play and pause during the backoff don't ask again.
  await page.evaluate(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  await first.evaluate(() => {
    const f = (window as unknown as { fake: Fake }).fake;
    f.play();
    f.pause();
  });
  await playerMessagesHandled(first);
  expect(await renewCalls(page)).toHaveLength(1);
  await page.clock.runFor(30_000);
  expect(await renewCalls(page)).toHaveLength(2);
  await page.clock.runFor(60_000);
  expect(await renewCalls(page)).toHaveLength(3);
  await expect(page.getByTestId("player").getByRole("status")).toHaveText("The video link could not be renewed. Reload the page to keep watching.");
  // The player stays (its link still works for a few minutes), and nothing more is asked.
  await expect(page.locator("[data-testid=player] iframe")).toHaveCount(1);
  await page.clock.runFor(30 * 60_000);
  expect(await renewCalls(page)).toHaveLength(3);
  expect(errors).toEqual([]);
});
