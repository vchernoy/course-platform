import { expect, test, type Page, type Route } from "@playwright/test";
import { ACTIVE_SAMPLES } from "../active-samples";

// The admin editor's preview of the calculator at the cursor (components/admin/LiveActivePreview.tsx).
const BLOCK = "````active-md\n```calc\ninput years = 3 in 1..30\ntotal = years * 100\n```\n\n:edit[Years]{input=years} Total :value[total]{format=int}\n````";
const PAGE = `# Page\n\n${BLOCK}\n\nAfter\n`;
const SERVER_PAGE = `# Page\n\n${BLOCK.replace("active-md", 'active-md data="market"').replace("years * 100", "years * market.price")}\n\nAfter\n`;
const editor = (page: Page) => page.getByLabel("MDX source editor");
const region = (page: Page) => page.getByRole("region", { name: "Calculator at the cursor" });
/** Puts the cursor right after the first `text` in the editor, as a click there does. */
async function cursorAfter(page: Page, text: string) {
  await editor(page).evaluate((el: HTMLTextAreaElement, text) => {
    el.focus();
    const at = el.value.indexOf(text) + text.length;
    el.setSelectionRange(at, at);
  }, text);
}

test("the browser draws calculators as the server does", async ({ page }) => {
  await page.goto("/live-parity");
  const limit = "ActiveDocument must contain at most 128 KiB of Markdown.";
  await expect(page.locator("#result")).toHaveText(Object.keys(ACTIVE_SAMPLES).map((name) => `${name}: ${name === "tooLong" ? limit : "same"}`).join("\n"));
});

test("shows only the calculator the cursor is in, and follows typing", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/editor");
  await editor(page).fill(PAGE);
  await cursorAfter(page, "# Page");
  await expect(region(page)).toHaveCount(0);
  await cursorAfter(page, "total = years * 100");
  const total = region(page).locator('[data-active-value="total"]');
  await expect(total).toHaveText("300");
  await page.keyboard.type("0");
  await expect(total).toHaveText("3,000");
  await cursorAfter(page, "After");
  await expect(region(page)).toHaveCount(0);
  // The full page preview is still the button's.
  await expect(page.getByText("Old preview")).toBeVisible();
  expect(errors).toEqual([]);
});

test("values entered in the preview change neither the text nor the browser's storage", async ({ page }) => {
  await page.goto("/editor");
  await editor(page).fill(PAGE);
  await cursorAfter(page, "total = years");
  await region(page).getByRole("spinbutton", { name: "Years" }).fill("7");
  await expect(region(page).locator('[data-active-value="total"]')).toHaveText("700");
  // The preview stays while the author is in it.
  await page.waitForTimeout(700);
  await expect(region(page).locator('[data-active-value="total"]')).toHaveText("700");
  await expect(editor(page)).toHaveValue(PAGE);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test("a mistake keeps the last version, dimmed, and names the page's line", async ({ page }) => {
  await page.goto("/editor");
  await editor(page).fill(PAGE);
  await cursorAfter(page, "total = years * 100");
  const total = region(page).locator('[data-active-value="total"]');
  await expect(total).toHaveText("300");
  await expect(region(page).locator("[data-stale]")).toHaveCount(0);
  await page.keyboard.type(" +");
  await expect(region(page)).toContainText("Page line 6: the expression is incomplete");
  await expect(region(page)).toContainText("The last version that worked:");
  await expect(region(page).locator("[data-stale]")).toHaveCount(1);
  await expect(total).toHaveText("300");
  // Said in the region, never read out over the author's typing.
  await expect(region(page).locator("[role=alert]")).toHaveCount(0);
  await page.keyboard.type(" 1");
  await expect(total).toHaveText("301");
  await expect(region(page).locator("[data-stale]")).toHaveCount(0);
  await expect(region(page)).not.toContainText("Page line");
});

test("another broken block doesn't show the first one's result", async ({ page }) => {
  await page.goto("/editor");
  await editor(page).fill(`${PAGE}\n\`\`\`active-md\n:value[absent]\n\`\`\`\n`);
  await cursorAfter(page, "total = years");
  await expect(region(page).locator('[data-active-value="total"]')).toHaveText("300");
  await cursorAfter(page, ":value[absent]");
  await expect(region(page)).toContainText('Page line 15: unknown name "absent"');
  await expect(region(page)).toContainText("It can’t be shown yet.");
  await expect(region(page).locator("[data-active-value]")).toHaveCount(0);
});

test("a calculator that takes too long to draw is given up, and typing never waits", async ({ page }) => {
  await page.goto("/editor");
  // 32 KB that keep the Markdown parser busy for about a minute.
  await editor(page).fill(PAGE.replace(":edit[Years]", `${"![".repeat(5461)}x${"](b)".repeat(5461)}\n\n:edit[Years]`));
  await cursorAfter(page, "total = years");
  await expect(region(page)).toContainText("Loading…");
  await page.waitForTimeout(600); // the Worker is busy
  const startedAt = Date.now();
  await page.keyboard.type("0");
  expect(Date.now() - startedAt).toBeLessThan(1000);
  await expect(region(page)).toContainText("This calculator takes too long to draw. Shorten or simplify it.", { timeout: 20_000 });
  await editor(page).fill(PAGE);
  await cursorAfter(page, "total = years * 100");
  await expect(region(page).locator('[data-active-value="total"]')).toHaveText("300");
});

test("an unclosed block and a calculator in a file get one line", async ({ page }) => {
  await page.goto("/editor");
  await editor(page).fill("Text\n````active-md\nHello");
  await cursorAfter(page, "Hello");
  await expect(region(page)).toContainText("The block that starts on page line 2 isn’t closed. Add a line with ```` after it.");
  await page.keyboard.type("\n````");
  await expect(region(page).locator(".active-doc")).toHaveText("Hello");
  await editor(page).fill('Text\n\n<ActiveDocument source="../assets/a.md" />\n');
  await cursorAfter(page, "<ActiveDocument");
  await expect(region(page)).toContainText("This calculator is in a file of its own. Press Preview to see it.");
});

test("the editor is unchanged until the author is in a block, and fits a phone", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/editor?styled");
  await expect(region(page)).toHaveCount(0);
  const wide = `| ${"a long heading | ".repeat(9)}\n|${"---|".repeat(9)}\n| ${"1,000,000 | ".repeat(9)}`;
  await editor(page).fill(PAGE.replace(":edit[Years]", `${wide}\n\n:edit[Years]`));
  await cursorAfter(page, "total = years");
  await expect(region(page).locator("table")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  const box = (await region(page).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(360);
});

test("a calculator that is slow to draw waits for a longer pause", async ({ page }) => {
  await page.goto("/editor");
  await editor(page).fill(PAGE);
  // Each new calculator holds up the page for 0.7 seconds, as a very heavy one does.
  await page.evaluate(() => {
    new MutationObserver((changes) => {
      if (!changes.some((c) => [...c.addedNodes].some((n) => n instanceof Element && (n.matches(".active-doc") || n.querySelector(".active-doc"))))) return;
      const until = performance.now() + 700;
      while (performance.now() < until);
    }).observe(document.body, { childList: true, subtree: true });
  });
  await cursorAfter(page, "total = years * 100");
  const total = region(page).locator('[data-active-value="total"]');
  await expect(total).toHaveText("300");
  await page.waitForTimeout(700); // drawn and measured
  await page.keyboard.type("0");
  await page.waitForTimeout(900); // three times a usual wait
  expect(await total.innerText()).toBe("300");
  await expect(total).toHaveText("3,000", { timeout: 10_000 });
});

test("an unexpected error in the preview leaves the editor and its text, and the preview can come back", async ({ page }) => {
  await page.goto("/editor");
  await editor(page).fill(PAGE);
  await page.evaluate(() => {
    const real = Element.prototype.querySelectorAll;
    Element.prototype.querySelectorAll = function (this: Element, selector: string) {
      if (selector === ".active-doc") throw new Error("unexpected");
      return real.call(this, selector);
    } as typeof real;
    Object.assign(window, { mend: () => void (Element.prototype.querySelectorAll = real) });
  });
  await cursorAfter(page, "total = years * 100");
  await expect(page.getByText("stopped because of an unexpected error")).toBeVisible();
  await expect(region(page)).toHaveCount(0);
  await page.keyboard.type("0");
  await expect(editor(page)).toHaveValue(PAGE.replace("* 100", "* 1000"));
  await expect(editor(page)).toBeFocused();
  await page.evaluate(() => (window as unknown as { mend: () => void }).mend());
  await page.getByRole("button", { name: "Show the preview again" }).click();
  await expect(region(page).locator('[data-active-value="total"]')).toHaveText("3,000");
});

test("follows an author who was in the text before the preview started", async ({ page }) => {
  await page.addInitScript(() => {
    new MutationObserver(() => {
      if (document.activeElement === document.body) document.querySelector("textarea")?.focus();
    }).observe(document, { childList: true, subtree: true });
  });
  await page.goto("/editor");
  await expect(editor(page)).toBeFocused();
  await editor(page).fill("Text\n````active-md\nHello\n````");
  await cursorAfter(page, "Hello");
  await expect(region(page).locator(".active-doc")).toHaveText("Hello");
});

test("a calculator with a dataset or shared modules is drawn by the server when typing pauses", async ({ page }) => {
  const asked: { source: string; selection: unknown }[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/admin-active-preview")) asked.push(request.postDataJSON());
  });
  await page.goto("/editor");
  await editor(page).fill(`${SERVER_PAGE}\n\`\`\`active-md shared="tax"\n:value[rules.cost(3)]\n\`\`\`\n`);
  await cursorAfter(page, "total = years * market.price");
  const total = region(page).locator('[data-active-value="total"]');
  await expect(total).toHaveText("51");
  await page.keyboard.type(" * 1000", { delay: 30 });
  await expect(total).toHaveText("51,000");
  // One request for the first drawing, and not one for each key after it.
  expect(asked.length).toBeLessThan(7);
  expect(asked.at(-1)).toEqual({ page: { collection: "sites", slug: "s", page: "p" }, source: expect.stringContaining("market.price * 1000\n"), selection: { kind: "data", name: "market" } });
  // Its controls work without the server.
  const before = asked.length;
  await region(page).getByRole("spinbutton", { name: "Years" }).fill("7");
  await expect(total).toHaveText("119,000");
  expect(asked).toHaveLength(before);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
  await cursorAfter(page, "rules.cost(3");
  await expect(region(page).locator(".active-doc")).toHaveText("15");
  expect(asked.at(-1)!.selection).toEqual({ kind: "shared", name: "tax" });
});

test("only one request is out at a time, and a late answer isn't shown", async ({ page }) => {
  const held: Route[] = [];
  await page.route("**/api/admin-active-preview", (route) => void held.push(route));
  await page.goto("/editor");
  await editor(page).fill(SERVER_PAGE);
  await cursorAfter(page, "total = years * market.price");
  await expect.poll(() => held.length).toBe(1);
  await page.keyboard.type(" * 10");
  await page.waitForTimeout(1200);
  await page.keyboard.type("0");
  await page.waitForTimeout(1200);
  expect(held).toHaveLength(1);
  await held[0]!.continue();
  // The next request goes out once the first is answered; that answer was for an older text.
  await expect.poll(() => held.length).toBe(2);
  expect(held[1]!.request().postDataJSON().source).toContain("market.price * 100\n");
  await expect(region(page)).toContainText("Loading…");
  await expect(region(page).locator("[data-active-value]")).toHaveCount(0);
  await held[1]!.continue();
  await expect(region(page).locator('[data-active-value="total"]')).toHaveText("5,100");
  await page.waitForTimeout(1000);
  expect(held).toHaveLength(2);
});

test("a mistake in a block with data keeps the last version, dimmed, and names the page's line", async ({ page }) => {
  await page.goto("/editor");
  await editor(page).fill(SERVER_PAGE);
  await cursorAfter(page, "total = years * market.price");
  const total = region(page).locator('[data-active-value="total"]');
  await expect(total).toHaveText("51");
  await page.keyboard.type(" +");
  await expect(region(page)).toContainText("Page line 6: the expression is incomplete");
  await expect(region(page).locator("[data-stale]")).toHaveCount(1);
  await expect(total).toHaveText("51");
  await page.keyboard.type(" 1");
  await expect(total).toHaveText("52");
  await expect(region(page).locator("[data-stale]")).toHaveCount(0);
  await cursorAfter(page, 'data="market');
  await page.keyboard.type("s");
  await expect(region(page)).toContainText("Page line 3: Cannot load markets.");
  await expect(region(page).locator("[data-stale]")).toHaveCount(1);
  await expect(total).toHaveText("52");
});

test("without the server the preview says so, and the editor keeps its text", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/editor");
  await editor(page).fill(SERVER_PAGE);
  await cursorAfter(page, "total = years * market.price");
  const total = region(page).locator('[data-active-value="total"]');
  await expect(total).toHaveText("51");
  await page.route("**/api/admin-active-preview", (route) => route.abort());
  await page.keyboard.type(" * 2");
  await expect(region(page)).toContainText("The server can’t be reached, or you were signed out (check in another tab). Your text is still in the editor;");
  await expect(region(page).locator("[data-stale]")).toHaveCount(1);
  await expect(total).toHaveText("51");
  await expect(region(page).locator("[role=alert]")).toHaveCount(0);
  await expect(editor(page)).toHaveValue(SERVER_PAGE.replace("market.price", "market.price * 2"));
  await expect(editor(page)).toBeFocused();
  // Signed out meanwhile, for example.
  await page.unroute("**/api/admin-active-preview");
  await page.route("**/api/admin-active-preview", (route) => route.fulfill({ json: { ok: false, refused: "Your account can’t preview this page now." } }));
  await page.keyboard.type("0");
  await expect(region(page)).toContainText("Your account can’t preview this page now. Your text is still in the editor.");
  await page.unroute("**/api/admin-active-preview");
  await page.keyboard.type("0");
  await expect(total).toHaveText("10,200");
  await expect(region(page).locator("[data-stale]")).toHaveCount(0);
  await expect(editor(page)).toBeFocused();
  expect(errors).toEqual([]);
});

test("a request without an answer is given up, and the next change of the text asks again", async ({ page }) => {
  // The real limit is half a minute.
  await page.addInitScript(() => {
    const real = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = () => real(1500);
  });
  let asked = 0;
  await page.route("**/api/admin-active-preview", async (route) => {
    if (++asked > 1) await route.continue(); // the first one is never answered
  });
  await page.goto("/editor");
  await editor(page).fill(SERVER_PAGE);
  await cursorAfter(page, "total = years * market.price");
  await expect(region(page)).toContainText("The server can’t be reached, or you were signed out");
  await expect(editor(page)).toHaveValue(SERVER_PAGE);
  await page.keyboard.type(" * 2");
  await expect(region(page).locator('[data-active-value="total"]')).toHaveText("102");
});
