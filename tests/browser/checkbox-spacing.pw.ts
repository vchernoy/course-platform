import { expect, test } from "@playwright/test";

test("standalone checkbox labels have the same gap as grouped checkboxes and radios in article CSS", async ({ page }) => {
  await page.goto("/checkbox-spacing");
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const gaps = await page.locator(".active-document label:has(> input:is([type=checkbox], [type=radio]))").evaluateAll(labels => labels.map(label => {
      const input = label.querySelector("input")!;
      const text = [...label.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())!;
      const range = document.createRange();
      range.selectNodeContents(text);
      const first = range.getClientRects()[0];
      return { label: label.textContent, gap: first.left - input.getBoundingClientRect().right, expected: parseFloat(getComputedStyle(label).fontSize) * 0.5 };
    }));
    expect(gaps).toHaveLength(7);
    for (const { label, gap, expected } of gaps) {
      expect(gap, `${width}px: ${label}`).toBeGreaterThanOrEqual(expected - 1);
      expect(gap, `${width}px: ${label}`).toBeLessThanOrEqual(expected + 1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  // The native wrapping label remains clickable and named, not replaced by a decorative control.
  const compact = page.getByRole("checkbox", { name: /Длинная подпись/ });
  await expect(compact).not.toBeChecked();
  await page.getByText(/Длинная подпись/).click();
  await expect(compact).toBeChecked();
});
