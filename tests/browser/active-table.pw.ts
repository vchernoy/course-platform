import { expect, test } from "@playwright/test";

// A wide ActiveMD table keeps every number whole and scrolls inside the column; the page never
// scrolls sideways (app/globals.css `.active-document table` rules).
for (const width of [390, 900]) {
  test(`wide ActiveMD table keeps numbers whole at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    await page.goto("/wide-table");
    const table = page.locator(".active-document table");
    await expect(table).toBeVisible();
    const cells = await table.locator("tbody td").evaluateAll(list => list.map(cell => {
      const range = document.createRange(); range.selectNodeContents(cell);
      return { text: cell.textContent, lines: new Set(Array.from(range.getClientRects(), r => Math.round(r.top))).size };
    }));
    expect(cells.length).toBe(27);
    for (const cell of cells) expect(cell, cell.text ?? "").toMatchObject({ lines: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    if (width === 390) expect(await table.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  });
}
