import { expect, test } from "@playwright/test";

test("catalog topics span both columns; calculators fit at desktop and phone widths", async ({ page }) => {
  await page.goto("/calculator-catalog");
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    const geometry = await page.evaluate(() => {
      const box = (e: Element) => {
        const r = e.getBoundingClientRect();
        return { x: r.x, y: r.y, right: r.right, width: r.width, bottom: r.bottom };
      };
      const items = [...document.querySelectorAll("[data-active-document-block]")];
      return {
        boxes: items.map(box), headings: [...document.querySelectorAll("article > h2")].map(box),
        article: box(document.querySelector("article")!), scrollWidth: document.documentElement.scrollWidth,
        overflowing: items.some(el => el.scrollWidth > el.clientWidth + 1),
      };
    });
    const [one, two, three, four] = geometry.boxes;
    expect(geometry.scrollWidth, String(width)).toBeLessThanOrEqual(width);
    expect(geometry.overflowing, String(width)).toBe(false);
    expect(geometry.headings[1].y, String(width)).toBeGreaterThanOrEqual(three.bottom);
    if (width < 1024) {
      expect(two.x, String(width)).toBeCloseTo(one.x, 0);
      expect(two.y, String(width)).toBeGreaterThanOrEqual(one.bottom);
    } else {
      expect(two.x, String(width)).toBeGreaterThan(one.right);
      expect(two.y, String(width)).toBeCloseTo(one.y, 0);
      expect(three.x, String(width)).toBeCloseTo(one.x, 0);
      expect(four.x, String(width)).toBeCloseTo(one.x, 0);
      expect(geometry.headings[1].width, String(width)).toBeCloseTo(geometry.article.width, 0);
    }
  }
  // The editor preview can be narrow even on a wide screen.
  await page.locator("article").evaluate(el => { el.style.maxWidth = "480px"; });
  const compact = await page.locator("[data-active-document-block]").evaluateAll(items =>
    items.map(e => ({ x: e.getBoundingClientRect().x, y: e.getBoundingClientRect().y })));
  expect(compact[1].x).toBeCloseTo(compact[0].x, 0);
  expect(compact[1].y).toBeGreaterThan(compact[0].y);
  await page.locator("article").evaluate(el => { el.style.maxWidth = ""; });
  // The exact same markup without the opt-in stays a regular, one-column article.
  await page.locator("[data-calculator-catalog]").evaluate(el => el.remove());
  expect(await page.locator("article").evaluate(el => getComputedStyle(el).display)).toBe("block");
});
