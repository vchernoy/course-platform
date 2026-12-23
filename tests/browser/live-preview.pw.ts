import { expect, test, type Page } from "@playwright/test";
import { ACTIVE_SAMPLES } from "../active-samples";

// The admin editor's preview of the calculator at the cursor (components/admin/LiveActivePreview.tsx).
const BLOCK = "````active-md\n```calc\ninput years = 3 in 1..30\ntotal = years * 100\n```\n\n:edit[Years]{input=years} Total :value[total]{format=int}\n````";
const PAGE = `# Page\n\n${BLOCK}\n\nAfter\n`;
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

test("an unclosed block, and what needs the server, get one line", async ({ page }) => {
  await page.goto("/editor");
  await editor(page).fill("Text\n````active-md\nHello");
  await cursorAfter(page, "Hello");
  await expect(region(page)).toContainText("The block that starts on page line 2 isn’t closed. Add a line with ```` after it.");
  await page.keyboard.type("\n````");
  await expect(region(page).locator(".active-doc")).toHaveText("Hello");
  await editor(page).fill('```active-md data="market"\n:value[market.price]\n```\n\n<ActiveDocument source="../assets/a.md" />\n');
  await cursorAfter(page, ":value[");
  await expect(region(page)).toContainText('This calculator uses data="market", which is on the server. Press Preview to see it.');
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
