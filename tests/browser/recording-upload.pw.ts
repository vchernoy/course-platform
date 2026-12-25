import { expect, test, type Page } from "@playwright/test";

/**
 * Uploading a recording from the course's admin page (components/admin/RecordingUploads.tsx) with the
 * real TUS client, against a fake server and a fake Bunny.
 */
const SLOT = "lesson-01-recording";
const VIDEO = "0f1e2d3c-4b5a-6978-8a9b-acbdcedf0123";
const FILE = { name: "zoom.mp4", mimeType: "video/mp4", buffer: Buffer.alloc(2_000_000, 1) };

type World = {
  /** What the site was asked. */
  ops: string[];
  /** How often it was asked for the list. */
  lists: number;
  list?: () => object | Promise<object>;
  finishTickets: string[];
  start: () => object;
  finish: () => object;
  recordings: object[];
  emptySlots?: { slot: string; title: string }[];
  /** Requests to Bunny. */
  tus: { method: string; headers: Record<string, string> }[];
  /** Holds the upload's bytes back, drops the connection, or answers with an HTTP error. */
  patch: "ok" | "hold" | "drop" | number;
  /** HTTP errors for the next questions where to go on, one each. */
  headErrors: number[];
  /** Bytes Bunny has when asked where to go on. */
  offset: number;
};

async function open(page: Page, configure?: (world: World) => void): Promise<World> {
  const w: World = { ops: [], lists: 0, finishTickets: [], start: () => ({ ok: true, libraryId: "111", videoId: VIDEO, expires: 1_900_000_000, signature: "sig", title: "Lesson 1", ticket: "ticket-1" }), finish: () => ({ ok: true, videoId: VIDEO }), recordings: [], tus: [], patch: "ok", headErrors: [], offset: 0 };
  configure?.(w);
  // navigator.onLine is the test's to switch; the TUS client doesn't retry on its own while it's false.
  await page.addInitScript(() => {
    const flags = window as unknown as { __offline?: boolean };
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => !flags.__offline });
  });
  await page.route("**/api/recording-upload", async (route) => {
    const body = route.request().postDataJSON() as { op: string; ticket?: string };
    if (body.op !== "list") w.ops.push(body.op);
    else w.lists++;
    if (body.op === "finish") w.finishTickets.push(body.ticket!);
    const json =
      body.op === "start" ? w.start()
      : body.op === "finish" ? w.finish()
      : w.list ? await w.list() : { ok: true, recordings: w.recordings, emptySlots: w.emptySlots };
    await route.fulfill({ json });
  });
  await page.route("**/fake-tus**", async (route) => {
    const request = route.request();
    const method = request.method();
    w.tus.push({ method, headers: request.headers() });
    if (method === "POST") return route.fulfill({ status: 201, headers: { Location: "/fake-tus/1" }, body: "" });
    const headError = method === "HEAD" ? w.headErrors.shift() : undefined;
    if (headError) return route.fulfill({ status: headError, body: "" });
    if (method === "HEAD") return route.fulfill({ status: 200, headers: { "Upload-Offset": String(w.offset), "Upload-Length": String(FILE.buffer.length) }, body: "" });
    if (w.patch === "hold") return; // never answered; pausing aborts it
    if (w.patch === "drop") return route.abort("connectionreset");
    if (typeof w.patch === "number") return route.fulfill({ status: w.patch, body: "" });
    return route.fulfill({ status: 200, headers: { "Upload-Offset": String(FILE.buffer.length) }, body: "" });
  });
  await page.goto("/recordings");
  return w;
}

const slot = (page: Page) => page.locator(`[data-recording-slot="${SLOT}"]`);

async function startUpload(page: Page) {
  const row = slot(page);
  await row.getByRole("button", { name: "Upload recording for Lesson 1 · Intro" }).click();
  // The lesson is named before anything is sent.
  await expect(row).toContainText("Students will see this recording in Lesson 1 · Intro.");
  await expect(row.getByRole("button", { name: "Upload and publish" })).toBeDisabled();
  await row.getByLabel("Video file").setInputFiles(FILE);
  await row.getByRole("button", { name: "Upload and publish" }).click();
}

const leavingAsks = (page: Page) =>
  page.evaluate(() => {
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  });

test("uploads the file to Bunny with the server's signature, then publishes it", async ({ page }) => {
  const w = await open(page);
  expect(await leavingAsks(page)).toBe(false);
  await startUpload(page);
  await expect(slot(page)).toContainText("Published.");
  expect(w.ops).toEqual(["start", "finish"]);
  expect(w.finishTickets).toEqual(["ticket-1"]);
  expect(w.tus.map((r) => r.method)).toEqual(["POST", "PATCH"]);
  for (const r of w.tus) expect(r.headers).toMatchObject({ authorizationsignature: "sig", authorizationexpire: "1900000000", videoid: VIDEO, libraryid: "111" });
  expect(await leavingAsks(page)).toBe(false);
  // Nothing of the upload stays in the browser.
  expect(await page.evaluate(() => localStorage.length)).toBe(0);
});

test("a file that isn't a video is refused before anything starts", async ({ page }) => {
  const w = await open(page);
  await slot(page).getByRole("button", { name: /Upload recording/ }).click();
  await slot(page).getByLabel("Video file").setInputFiles({ name: "notes.pdf", mimeType: "application/pdf", buffer: Buffer.from("x") });
  await expect(slot(page).getByRole("alert")).toHaveText("notes.pdf isn't a video file.");
  await expect(slot(page).getByRole("button", { name: "Upload and publish" })).toBeDisabled();
  expect(w.ops).toEqual([]);
});

test("pause and resume continue the same upload; leaving meanwhile asks first", async ({ page }) => {
  const w = await open(page);
  w.patch = "hold";
  await startUpload(page);
  await expect.poll(() => w.tus.map((r) => r.method)).toEqual(["POST", "PATCH"]);
  expect(await leavingAsks(page)).toBe(true);
  const asked: string[] = [];
  page.on("dialog", (d) => {
    asked.push(d.message());
    void d.dismiss();
  });
  await page.getByRole("link", { name: "Students" }).click();
  expect(asked).toEqual(["A recording is still uploading. Leave this page and stop the upload?"]);
  await expect(page).toHaveURL(/\/recordings$/);

  await slot(page).getByRole("button", { name: "Pause" }).click();
  await expect(slot(page)).toContainText("Paused at");
  w.patch = "ok";
  w.offset = 1_000_000;
  await slot(page).getByRole("button", { name: "Resume" }).click();
  await expect(slot(page)).toContainText("Published.");
  // Asked Bunny where to go on, and sent the rest: one video, one upload.
  expect(w.tus.map((r) => r.method)).toEqual(["POST", "PATCH", "HEAD", "PATCH"]);
  expect(w.tus[3]!.headers["upload-offset"]).toBe("1000000");
  expect(w.ops).toEqual(["start", "finish"]);
});

test("a paused upload can be cancelled; what it shows is what was sent, and never the whole file", async ({ page }) => {
  const w = await open(page);
  w.patch = "hold";
  await startUpload(page);
  await expect.poll(() => w.tus.map((r) => r.method)).toEqual(["POST", "PATCH"]);
  await expect(slot(page).getByRole("button", { name: /Cancel/ })).toHaveCount(0);
  await slot(page).getByRole("button", { name: "Pause" }).click();
  await expect(slot(page)).toContainText(/Paused at \d\d?% \([\d.]+ MB of 2\.0 MB sent\)\. Bunny may have received a little less/);
  // Bunny never answered, so however much was sent, this isn't the end.
  expect(Number(await slot(page).getByRole("progressbar").getAttribute("value"))).toBeLessThan(100);

  const cancel = slot(page).getByRole("button", { name: "Cancel the upload for Lesson 1 · Intro" });
  page.once("dialog", (d) => void d.dismiss());
  await cancel.click();
  await expect(slot(page)).toContainText("Paused at");
  // From then on it is one of the unfinished uploads, and the page can be left.
  w.recordings = [{ videoId: VIDEO, slot: SLOT, title: "Lesson 1 · Intro", createdAt: "2027-01-10T12:00:00Z", progress: 0, published: false, live: false, state: "empty" }];
  page.once("dialog", (d) => void d.accept());
  await cancel.click();
  await expect(slot(page).getByRole("button", { name: /Upload recording/ })).toBeVisible();
  await expect(slot(page)).toContainText("hasn't finished");
  expect(await leavingAsks(page)).toBe(false);
  // Coming back online doesn't bring it back, and another one can start.
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  w.patch = "ok";
  await startUpload(page);
  await expect(slot(page)).toContainText("Published.");
  expect(w.tus.map((r) => r.method)).toEqual(["POST", "PATCH", "POST", "PATCH"]);
  expect(w.ops).toEqual(["start", "start", "finish"]);
});

test("a dropped connection pauses the upload, and it goes on when the browser is back online", async ({ page }) => {
  const w = await open(page);
  w.patch = "drop";
  await page.evaluate(() => {
    (window as unknown as { __offline?: boolean }).__offline = true;
  });
  await startUpload(page);
  await expect(slot(page).getByRole("alert")).toContainText("The connection was lost.");
  await expect(slot(page).getByRole("button", { name: "Resume" })).toBeVisible();
  w.patch = "ok";
  await page.evaluate(() => {
    (window as unknown as { __offline?: boolean }).__offline = false;
    window.dispatchEvent(new Event("online"));
  });
  await expect(slot(page)).toContainText("Published.");
  expect(w.ops).toEqual(["start", "finish"]);
});

test("too many requests: paused, and Resume goes on from the same place", async ({ page }) => {
  const w = await open(page);
  w.patch = 429;
  await startUpload(page);
  await expect(slot(page).getByRole("alert")).toContainText("Bunny can't take more of the file right now (HTTP 429).");
  w.patch = "ok";
  w.offset = 1_000_000;
  // Asked too early where to go on: asks again, and doesn't start the file over.
  w.headErrors = [429];
  await slot(page).getByRole("button", { name: "Resume" }).click();
  await expect(slot(page)).toContainText("Published.");
  expect(w.tus.map((r) => r.method)).toEqual(["POST", "PATCH", "HEAD", "HEAD", "PATCH"]);
  expect(w.tus[4]!.headers["upload-offset"]).toBe("1000000");
  expect(w.ops).toEqual(["start", "finish"]);
});

test("an upload that stays locked is retried, then paused, not given up", async ({ page }) => {
  await page.clock.install();
  const w = await open(page);
  w.patch = 423;
  await startUpload(page);
  const resume = slot(page).getByRole("button", { name: "Resume" });
  await expect.poll(async () => {
    await page.clock.runFor(30_000);
    return resume.count();
  }, { intervals: [100], timeout: 20_000 }).toBe(1);
  await expect(slot(page).getByRole("alert")).toContainText("HTTP 423");
  w.patch = "ok";
  await resume.click();
  await expect(slot(page)).toContainText("Published.");
  expect(w.tus.filter((r) => r.method === "POST")).toHaveLength(1);
  expect(w.ops).toEqual(["start", "finish"]);
});

test("an upload that Bunny no longer accepts ends, and can be started again", async ({ page }) => {
  const w = await open(page);
  w.patch = 403;
  await startUpload(page);
  await expect(slot(page).getByRole("alert")).toHaveText("Bunny refused the upload (HTTP 403). Start it again.");
  await expect(slot(page).getByRole("button", { name: "Resume" })).toHaveCount(0);
  await expect(slot(page).getByRole("button", { name: /Upload recording/ })).toBeVisible();
  expect(w.ops).toEqual(["start"]);
});

test("a commit that fails keeps the ticket: trying again uploads nothing twice", async ({ page }) => {
  const w = await open(page);
  w.finish = () => ({ ok: false, error: "The file is uploaded, but it couldn't be added to the course. GitHub didn't answer.", retry: true });
  await startUpload(page);
  await expect(slot(page).getByRole("alert")).toContainText("couldn't be added to the course");
  w.finish = () => ({ ok: true, videoId: VIDEO });
  await slot(page).getByRole("button", { name: "Try again" }).click();
  await expect(slot(page)).toContainText("Published.");
  expect(w.finishTickets).toEqual(["ticket-1", "ticket-1"]);
  expect(w.tus.map((r) => r.method)).toEqual(["POST", "PATCH"]);
});

test("waits by itself while Bunny hasn't noticed that the file is complete", async ({ page }) => {
  await page.clock.install();
  const w = await open(page);
  let left = 2;
  w.finish = () => (left-- > 0 ? { ok: false, error: "Bunny hasn't confirmed the whole file yet.", retry: true, pending: true } : { ok: true, videoId: VIDEO });
  await startUpload(page);
  await expect(slot(page)).toContainText("Adding it to the course");
  await expect.poll(async () => {
    await page.clock.runFor(5_000);
    return w.finishTickets.length;
  }).toBe(3);
  await expect(slot(page)).toContainText("Published.");
});

test("lists what became of earlier uploads", async ({ page }) => {
  const w = await open(page);
  const base = { videoId: VIDEO, slot: SLOT, title: "Lesson 1 · Intro", createdAt: "2027-01-10T12:00:00Z", progress: 0, published: false, live: false };
  w.recordings = [{ ...base, state: "empty" }];
  await page.reload();
  await expect(slot(page)).toContainText("hasn't finished");
  await expect(slot(page).getByRole("button", { name: /Upload recording/ })).toBeVisible();

  // Complete, but the page was closed before it was added.
  w.recordings = [{ ...base, state: "encoding", ticket: "ticket-2" }];
  await page.reload();
  w.finish = () => {
    w.recordings = [{ ...base, state: "encoding", progress: 40, published: true }];
    return { ok: true, videoId: VIDEO };
  };
  await slot(page).getByRole("button", { name: "Publish this upload" }).click();
  await expect(slot(page)).toContainText("Bunny is encoding it (40%)");
  expect(w.finishTickets).toEqual(["ticket-2"]);
  await expect(slot(page).getByRole("button")).toHaveCount(0);

  // Filled in this deployment, and still encoding: listed though its slot isn't empty any more.
  w.recordings = [{ ...base, slot: "lesson-09-recording", title: "Lesson 9", state: "failed", published: true, live: true }];
  await page.reload();
  await expect(page.locator('[data-recording-slot="lesson-09-recording"]')).toContainText("couldn't encode this file");
});

test("an earlier unfinished upload isn't asked for again once another one runs or is published", async ({ page }) => {
  const w = await open(page);
  const earlier = { videoId: "earlier-video", slot: SLOT, title: "Lesson 1 · Intro", createdAt: "2027-01-10T12:00:00Z", progress: 0, state: "empty", published: false, live: false };
  w.recordings = [earlier];
  w.patch = "hold";
  await page.reload();
  await expect(slot(page)).toContainText("upload the file again");

  await startUpload(page);
  await expect(slot(page)).toContainText("An earlier upload, started");
  await expect(slot(page)).not.toContainText("upload the file again");

  w.recordings = [earlier, { ...earlier, videoId: VIDEO, state: "encoding", published: true }];
  page.on("dialog", (d) => void d.accept());
  await page.reload();
  await expect(slot(page)).toContainText("Bunny is encoding it");
  await expect(slot(page)).toContainText("delete its empty video in Bunny");
  await expect(slot(page)).not.toContainText("upload the file again");

  // Live and ready: the list no longer has the recording, and its slot isn't empty any more.
  w.recordings = [{ ...earlier, slot: "lesson-09-recording", title: "Lesson 9" }];
  await page.reload();
  await expect(page.locator('[data-recording-slot="lesson-09-recording"]')).toContainText("delete its empty video in Bunny");

  w.recordings = [{ ...earlier, state: "failed" }, { ...earlier, videoId: VIDEO, state: "encoding", published: true }];
  await page.reload();
  await expect(slot(page)).toContainText("Bunny couldn't use the file.");
  await expect(slot(page)).not.toContainText("Upload it again");

  // A failed published recording still occupies the slot until removed.
  w.recordings = [earlier, { ...earlier, videoId: VIDEO, state: "failed", published: true }];
  await page.reload();
  await expect(slot(page)).toContainText("didn't finish");
  await expect(slot(page)).not.toContainText("upload the file again");
  await expect(slot(page).getByRole("button", { name: /Upload recording/ })).toHaveCount(0);
});

test("the video just published is never called unfinished, even by a list from before", async ({ page }) => {
  const w = await open(page);
  const own = { videoId: VIDEO, slot: SLOT, title: "Lesson 1 · Intro", createdAt: "2027-01-10T12:00:00Z", progress: 0, state: "empty", published: false, live: false };
  w.finish = () => {
    // Bunny's list still has it as empty, and the course file isn't read again yet.
    w.recordings = [own];
    return { ok: true, videoId: VIDEO };
  };
  await startUpload(page);
  await expect(slot(page)).toContainText("Published.");
  await expect.poll(() => w.lists).toBe(2);
  await expect(slot(page)).not.toContainText("finish");
  await expect(slot(page)).not.toContainText("delete");
});


test("an open page forgets the empty slot when its recording becomes live and ready", async ({ page }) => {
  await page.clock.install();
  const w = await open(page);
  const own = { videoId: VIDEO, slot: SLOT, title: "Lesson 1 · Intro", createdAt: "2027-01-10T12:00:00Z", progress: 40, published: true, live: false, state: "encoding" };
  w.finish = () => {
    w.recordings = [own];
    return { ok: true, videoId: VIDEO };
  };
  await startUpload(page);
  await expect(slot(page)).toContainText("Bunny is encoding it");
  // The next deployment has the now-ready recording; the list forgets it.
  w.recordings = [];
  w.emptySlots = [{ slot: "lesson-02-recording", title: "Lesson 2" }];
  const before = w.lists;
  await expect.poll(async () => {
    await page.clock.runFor(21_000);
    return w.lists;
  }).toBeGreaterThan(before);
  await expect(slot(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Upload recording for Lesson 2" })).toBeVisible();
});

test("an immediate encoding failure replaces the local success status and avoids retrying an occupied slot", async ({ page }) => {
  const w = await open(page);
  w.finish = () => {
    w.recordings = [{ videoId: VIDEO, slot: SLOT, title: "Lesson 1 · Intro", createdAt: "2027-01-10T12:00:00Z", progress: 0, published: true, live: false, state: "failed" }];
    return { ok: true, videoId: VIDEO };
  };
  await startUpload(page);
  await expect(slot(page)).toContainText("Bunny couldn't encode this file");
  await expect(slot(page)).toContainText(`still refers to Bunny video ${VIDEO}`);
  await expect(slot(page)).not.toContainText("Published. Students see it");
  await expect(slot(page).getByRole("button", { name: /Upload recording/ })).toHaveCount(0);
  expect(w.ops).toEqual(["start", "finish"]);
});


test("a stale page refreshes when the server refuses an upload into a filled slot", async ({ page }) => {
  const w = await open(page);
  w.start = () => {
    w.emptySlots = [{ slot: "lesson-02-recording", title: "Lesson 2" }];
    return { ok: false, error: "This lesson already has a recording, so nothing was changed." };
  };
  await startUpload(page);
  await expect(slot(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Upload recording for Lesson 2" })).toBeVisible();
  expect(w.ops).toEqual(["start"]);
  expect(w.tus).toEqual([]);
});

async function delayedList(page: Page, later: object) {
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => { release = resolve; });
  const w = await open(page, (world) => {
    world.start = () => ({ ok: false, error: "This lesson already has a recording, so nothing was changed." });
    world.list = async () => {
      if (world.lists !== 1) return later;
      await delayed;
      return { ok: true, recordings: [], emptySlots: [{ slot: SLOT, title: "Lesson 1 · Intro" }] };
    };
  });
  await expect.poll(() => w.lists).toBe(1);
  return { w, async releaseOldResponse() {
    const response = page.waitForResponse((r) => r.url().endsWith("/api/recording-upload") && r.request().postDataJSON().op === "list");
    release();
    await (await response).finished();
    // Let the browser process the JSON body and React's update before checking the UI.
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  } };
}

test("a late list cannot restore a slot removed by a newer refusal refresh", async ({ page }) => {
  const { w, releaseOldResponse } = await delayedList(page, { ok: true, recordings: [], emptySlots: [] });
  await startUpload(page);
  await expect(slot(page)).toHaveCount(0);
  await expect(page.getByText("Every module with a recording slot has its recording.")).toBeVisible();
  await releaseOldResponse();
  await expect(slot(page)).toHaveCount(0);
  expect(w.ops).toEqual(["start"]);
  expect(w.tus).toEqual([]);
});

test("a late list cannot clear a newer refresh failure or re-enable upload", async ({ page }) => {
  const { w, releaseOldResponse } = await delayedList(page, { ok: false, error: "Recording status unavailable." });
  await startUpload(page);
  await expect(page.getByText("Refresh recording status before starting another upload.", { exact: false })).toBeVisible();
  await expect(slot(page).getByRole("button", { name: "Upload and publish" })).toBeDisabled();
  await releaseOldResponse();
  await expect(page.getByText("Recording status unavailable.", { exact: false })).toBeVisible();
  await expect(slot(page).getByRole("button", { name: "Upload and publish" })).toBeDisabled();
  // Recovery requires a successful fresh list, which removes the occupied slot.
  w.list = () => ({ ok: true, recordings: [], emptySlots: [] });
  await page.getByRole("button", { name: "Refresh recording status" }).click();
  await expect(slot(page)).toHaveCount(0);
  expect(w.ops).toEqual(["start"]);
  expect(w.tus).toEqual([]);
});


test("slow successful polling is not superseded by the next interval", async ({ page }) => {
  await page.clock.install();
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => { release = resolve; });
  const w = await open(page, (world) => {
    world.list = async () => {
      if (world.lists === 1) return {
        ok: true, emptySlots: [],
        recordings: [{ videoId: VIDEO, slot: SLOT, title: "Lesson 1 · Intro", createdAt: "2027-01-10T12:00:00Z", progress: 40, published: true, live: true, state: "encoding" }],
      };
      await delayed;
      return { ok: true, recordings: [], emptySlots: [] };
    };
  });
  await expect(slot(page)).toContainText("Bunny is encoding it");
  await page.clock.runFor(21_000);
  await expect.poll(() => w.lists).toBe(2);
  // More than another polling interval elapses, but the list request is still
  // within its timeout. It should not be superseded by another periodic poll.
  await page.clock.runFor(21_000);
  release();
  await expect(slot(page)).toHaveCount(0);
  await expect(page.getByText("Every module with a recording slot has its recording.")).toBeVisible();
  expect(w.lists).toBe(2);
});
