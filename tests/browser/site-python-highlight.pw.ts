import { expect, test } from "@playwright/test";

const text = 'def greet(name):\n    # <script>alert(1)</script> {{x}} 😀\n    # [literal](../assets/example.png)\n    return name\n';
const marker = 'pre > code[data-active-highlight="python"]';
const token = marker + ' span[class^="active-code-"]';
const asset = /\/active-md-highlight\//;

test("unapproved/unmarked reader does not fetch Python assets", async ({ page }) => {
  const requests: string[] = [];
  page.context().on("request", req => { if (asset.test(req.url())) requests.push(req.url()); });
  await page.goto("/python-highlight?plain");
  await expect(page.locator("pre code").first()).toHaveText(text);
  await expect(page.locator(marker)).toHaveCount(0);
  await page.getByRole("button", { name: "Leave article" }).click();
  await expect(page.locator("article")).toHaveCount(0);
  expect(requests).toEqual([]);
});

test("a long line of code scrolls inside its block on the screen and wraps on paper", async ({ page }) => {
  // The last one has a line of 193 characters without a space.
  for (const path of ["/python-highlight", "/python-highlight?plain", "/python-highlight?chapter=4"]) {
    await page.emulateMedia({ media: "screen" });
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(path);
    const blocks = page.locator("article pre");
    await expect(blocks.first()).toBeVisible();
    const source = await blocks.allTextContents();
    const cut = () => blocks.evaluateAll(all => all.filter(el => el.scrollWidth > el.clientWidth).length);
    expect(await cut(), path).toBeGreaterThan(0);
    for (const block of await blocks.all()) await expect(block).toHaveCSS("overflow-x", "auto");
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(320);
    await page.emulateMedia({ media: "print" });
    expect(await cut(), path).toBe(0);
    for (const block of await blocks.all()) await expect(block).toHaveCSS("overflow-x", "visible");
    expect(await blocks.allTextContents()).toEqual(source);
  }
});

test("reader hydrates plain exact source, shares one worker, changes palette and cancels old page", async ({ page, browserName }) => {
  const workers: string[] = [];
  page.on("worker", worker => workers.push(worker.url()));
  await page.setViewportSize({ width: 390, height: 844 });
  // Native range/clipboard serialization can trim the final display newline in
  // Chromium. Compare each engine with its own *plain* source baseline, while
  // textContent must retain every byte including the trailing newline.
  const selectCode = (locator: ReturnType<typeof page.locator>) => locator.evaluate(el => {
    const selection = window.getSelection()!; const range = document.createRange();
    range.selectNodeContents(el); selection.removeAllRanges(); selection.addRange(range);
    return selection.toString();
  });
  await page.goto("/python-highlight?plain");
  expect(await page.locator("pre code").first().textContent()).toBe(text);
  const plainSelected = await selectCode(page.locator("pre code").first());
  expect([text, text.slice(0, -1)]).toContain(plainSelected);
  let plainClipboard: string | undefined;
  if (browserName === "chromium") {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.keyboard.press("ControlOrMeta+C");
    plainClipboard = await page.evaluate(() => navigator.clipboard.readText());
    expect([text, text.slice(0, -1)]).toContain(plainClipboard);
  }
  await page.goto("/python-highlight");
  await expect(page.locator(marker)).toHaveCount(2);
  await expect(page.locator(token).first()).toBeVisible();
  expect(await page.locator(marker).first().textContent()).toBe(text);
  await expect(page.getByRole("link", { name: "asset", exact: true })).toHaveAttribute("href", "/api/site-assets/example-site/example.png");
  expect(await page.locator("article script, article img").count()).toBe(0);
  expect(workers.filter(url => asset.test(url))).toHaveLength(1);
  const keyword = page.locator(marker + " .active-code-keyword").first();
  await expect(keyword).toHaveCSS("color", "rgb(153, 65, 26)");
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  await expect(keyword).toHaveCSS("color", "rgb(255, 169, 122)");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
  await expect(keyword).toHaveCSS("color", "rgb(153, 65, 26)");
  await page.evaluate(() => { delete document.documentElement.dataset.theme; });
  await expect(keyword).toHaveCSS("color", "rgb(255, 169, 122)");
  await page.evaluate(() => { document.documentElement.dataset.activeStyle = "notebook"; });
  await expect(keyword).toHaveCSS("color", "rgb(153, 65, 26)");
  await page.emulateMedia({ colorScheme: "light" });
  await page.evaluate(() => document.documentElement.setAttribute("data-active-style", "chalkboard"));
  await expect(keyword).toHaveCSS("color", "rgb(255, 169, 122)");
  expect(await selectCode(page.locator(marker).first())).toBe(plainSelected);
  if (browserName === "chromium") {
    await page.keyboard.press("ControlOrMeta+C");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(plainClipboard);
  }
  await page.getByRole("button", { name: "Next article" }).click();
  await expect(page.locator(token).first()).toBeVisible();
  expect(await page.locator(marker).first().textContent()).toBe("def next_page():\n    return 7\n");
  expect(workers.filter(url => asset.test(url))).toHaveLength(2);
});

test("explicit site preview colors ordinary fences and the existing calculator remains live", async ({ page }) => {
  await page.goto("/python-highlight?preview");
  await expect(page.locator(token).first()).toBeVisible();
  expect(await page.locator(marker).first().textContent()).toBe(text);
  const input = page.getByRole("spinbutton", { name: "Amount" });
  await input.fill("20000");
  await input.press("Tab");
  await expect(input).toHaveValue("20,000");
  await page.getByRole("button", { name: "Leave article" }).click();
  await expect(page.locator(marker)).toHaveCount(0);
});

test("unresponsive worker is terminated, leaves literal text, and cannot color a later revision", async ({ page }) => {
  await page.addInitScript(() => {
    const Original = Worker;
    let first = true;
    Object.assign(window, { pythonTerminated: 0 });
    window.Worker = class extends Original {
      private stall = first;
      constructor(url: string | URL, options?: WorkerOptions) { super(url, options); first = false; }
      override postMessage(message: unknown, transfers?: Transferable[] | StructuredSerializeOptions) {
        if (!this.stall) super.postMessage(message, (transfers ?? []) as Transferable[]);
      }
      override terminate() {
        const trace = window as unknown as { pythonTerminated: number }; trace.pythonTerminated++; super.terminate();
      }
    };
  });
  await page.goto("/python-highlight");
  await expect.poll(() => page.evaluate(() => (window as unknown as { pythonTerminated: number }).pythonTerminated)).toBe(1);
  expect(await page.locator(token).count()).toBe(0);
  expect(await page.locator(marker).first().textContent()).toBe(text);
  await page.getByRole("button", { name: "Next article" }).click();
  await expect(page.locator(token).first()).toBeVisible();
  expect(await page.locator(marker).first().textContent()).toBe("def next_page():\n    return 7\n");
});

test("SSR/offline-print baseline needs no worker, and malformed replies cannot inject markup", async ({ browser, page }) => {
  const noScript = await browser.newContext({ javaScriptEnabled: false });
  try {
    const staticPage = await noScript.newPage();
    const requests: string[] = [];
    noScript.on("request", request => { if (asset.test(request.url())) requests.push(request.url()); });
    await staticPage.goto(new URL("/python-highlight", "http://127.0.0.1:4317").href);
    expect(await staticPage.locator(marker).first().textContent()).toBe(text);
    await staticPage.emulateMedia({ media: "print" });
    expect(await staticPage.locator(marker).first().textContent()).toBe(text);
    expect(requests).toEqual([]);
  } finally { await noScript.close(); }
  await page.addInitScript(() => {
    const Original = Worker;
    window.Worker = class extends Original {
      override postMessage(message: unknown) {
        const request = message as { id: number; source: string };
        // A synthetic corrupt reply exercises the actual worker result validator in the host.
        queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", {
          data: { id: request.id, segments: [["<img src=x onerror=alert(1)>", request.source]] },
        })));
      }
      override terminate() {
        Object.assign(window, { badPythonReplyFinished: true }); super.terminate();
      }
    };
  });
  await page.goto("/python-highlight");
  await expect.poll(() => page.evaluate(() => (window as unknown as { badPythonReplyFinished?: boolean }).badPythonReplyFinished)).toBe(true);
  expect(await page.locator(token).count()).toBe(0);
  expect(await page.locator(marker).first().textContent()).toBe(text);
  expect(await page.locator("article img, article script").count()).toBe(0);
});

async function traceViewport(page: import("@playwright/test").Page) {
  await page.addInitScript(() => {
    const Original = Worker;
    const stats = { created: 0, stopped: 0, sent: 0, maxActive: 0, ready: 0, premature: 0 };
    Object.assign(window, { viewportStats: stats });
    window.Worker = class extends Original {
      private isHighlight: boolean;
      private waiting = false;
      private stopped = false;
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.isHighlight = String(url).includes("/active-md-highlight/");
        if (!this.isHighlight) return;
        stats.created++;
        stats.maxActive = Math.max(stats.maxActive, stats.created - stats.stopped);
        this.addEventListener("message", event => {
          if (event.data?.id === 0 && event.data?.ready === true) this.waiting = false;
        });
      }
      override postMessage(message: unknown, transfers?: Transferable[] | StructuredSerializeOptions) {
        if (this.isHighlight) {
          const packet = message as { id?: unknown; ready?: unknown } | null;
          if (packet?.id === 0 && packet.ready === true) { stats.ready++; this.waiting = true; }
          else { stats.sent++; if (this.waiting) stats.premature++; }
        }
        if (transfers === undefined) super.postMessage(message);
        else super.postMessage(message, transfers as Transferable[]);
      }
      override terminate() {
        if (this.isHighlight && !this.stopped) { stats.stopped++; this.stopped = true; }
        super.terminate();
      }
    };
  });
}
const viewportStats = (page: import("@playwright/test").Page) => page.evaluate(() => (window as unknown as {
  viewportStats: { created: number; stopped: number; sent: number; maxActive: number; ready: number; premature: number };
}).viewportStats);

test("approved ordinary MDX colors four eager and all eleven on demand without repeated work", async ({ page }) => {
  const assets: string[] = [];
  page.context().on("request", req => { if (asset.test(req.url())) assets.push(new URL(req.url()).pathname); });
  await traceViewport(page);
  await page.setViewportSize({ width: 390, height: 600 });
  await page.goto("/python-highlight?plain&chapter=11");
  const plain = await page.locator("pre code").allTextContents();
  const plainWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(plain).toHaveLength(13);
  expect(assets).toEqual([]);
  await page.goto("/python-highlight?chapter=4");
  await expect(page.locator(marker)).toHaveCount(4);
  await expect(page.locator(marker + ":has(.active-code-keyword)")).toHaveCount(4);
  await expect.poll(async () => { const s = await viewportStats(page); return s.created - s.stopped; }).toBe(0);
  expect(await viewportStats(page)).toMatchObject({ created: 1, stopped: 1, sent: 4, maxActive: 1, ready: 0, premature: 0 });
  await page.goto("/python-highlight?chapter=11");
  const blocks = page.locator(marker);
  await expect(blocks).toHaveCount(11);
  for (let i = 0; i < 11; i++) {
    const block = blocks.nth(i);
    await block.evaluate(el => el.scrollIntoView({ block: "center", behavior: "auto" }));
    await expect(block.locator(".active-code-keyword").first()).toBeVisible();
    await expect.poll(async () => { const s = await viewportStats(page); return s.created - s.stopped; }).toBe(0);
  }
  await expect(page.locator(marker + ":has(.active-code-keyword)")).toHaveCount(11);
  expect(await viewportStats(page)).toMatchObject({ sent: 11, maxActive: 1, premature: 0 });
  expect((await viewportStats(page)).ready).toBeGreaterThan(0);
  expect(await page.locator("pre code").allTextContents()).toEqual(plain);
  expect(await page.locator("pre code").nth(11).locator("span").count()).toBe(0);
  expect(await page.locator("pre code").nth(12).locator("span").count()).toBe(0);
  await blocks.first().evaluate(el => el.scrollIntoView({ block: "center", behavior: "auto" }));
  await page.waitForTimeout(500);
  expect((await viewportStats(page)).sent).toBe(11);
  // The deliberately oversized, unmarked plain fence keeps the existing plain-MDX
  // styling (it can overflow). Highlighting must not increase that baseline, and
  // each eligible marked pre is contained by the host's actual mobile CSS.
  const coloredWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(coloredWidth).toBeLessThanOrEqual(plainWidth);
  expect(await blocks.evaluateAll(code => code.every(el => {
    const pre = el.parentElement!;
    return pre.getBoundingClientRect().width <= innerWidth && getComputedStyle(pre).overflowX === "auto";
  }))).toBe(true);
  expect(assets.every(path => path.startsWith("/active-md-highlight/0.47.0/"))).toBe(true);
  console.log("11/11 ordinary fences colored once; plain page width " + plainWidth + ", enhanced " + coloredWidth);
});

test("direct late jump in 140 ordinary fences colors on demand, preserving plaintext selection and preview Calc", async ({ page }) => {
  await traceViewport(page);
  await page.setViewportSize({ width: 390, height: 600 });
  await page.goto("/python-highlight?plain&chapter=140");
  const plain = await page.locator("pre code").allTextContents();
  const select = (index: number) => page.locator("pre code").nth(index).evaluate(el => {
    const range = document.createRange(); range.selectNodeContents(el);
    const selection = getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    const value = selection.toString(); selection.removeAllRanges(); return value;
  });
  const plainSelection = await select(139);
  await page.goto("/python-highlight?chapter=140");
  const blocks = page.locator(marker);
  await expect(blocks).toHaveCount(140);
  await blocks.last().evaluate(el => el.scrollIntoView({ block: "center", behavior: "auto" }));
  await expect(blocks.last().locator(".active-code-keyword").first()).toBeVisible();
  await expect.poll(async () => { const s = await viewportStats(page); return s.created - s.stopped; }).toBe(0);
  const stats = await viewportStats(page);
  expect(stats.sent).toBeGreaterThanOrEqual(1);
  expect(stats.sent).toBeLessThan(12);
  expect(stats.maxActive).toBe(1);
  expect(stats.premature).toBe(0);
  expect(await select(139)).toBe(plainSelection);
  expect(await page.locator("pre code").allTextContents()).toEqual(plain);
  await page.getByRole("button", { name: "Leave article" }).click();
  await expect(page.locator(marker)).toHaveCount(0);
  await page.goto("/python-highlight?preview&chapter=11");
  const preview = page.locator(marker);
  await expect(preview).toHaveCount(11);
  await preview.last().evaluate(el => el.scrollIntoView({ block: "center", behavior: "auto" }));
  await expect(preview.last().locator(".active-code-keyword").first()).toBeVisible();
  const input = page.getByRole("spinbutton", { name: "Amount" });
  await input.fill("20000"); await input.press("Tab");
  await expect(input).toHaveValue("20,000");
  expect((await viewportStats(page)).maxActive).toBe(1);
});
