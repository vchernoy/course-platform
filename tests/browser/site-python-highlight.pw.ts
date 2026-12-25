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
