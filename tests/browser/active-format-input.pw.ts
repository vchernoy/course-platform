import { expect, test } from "@playwright/test";

// A formatted box (format=int, rendered as a text spinbutton showing "10,000") looks like a plain
// number box: same border, radius, padding and width (app/globals.css).
test("formatted number boxes get the same frame as plain number boxes", async ({ page }) => {
  await page.goto("/formatted-inputs");
  const formatted = page.getByRole("spinbutton", { name: "Amount" });
  const plain = page.getByRole("spinbutton", { name: "Years" });
  await expect(formatted).toHaveValue("10,000");
  const frame = (el: Element) => { const s = getComputedStyle(el); return { border: s.borderTopWidth + " " + s.borderTopStyle + " " + s.borderTopColor, radius: s.borderTopLeftRadius, padding: s.paddingLeft, width: s.width }; };
  expect(await formatted.evaluate(frame)).toEqual(await plain.evaluate(frame));
  expect(await formatted.evaluate(el => getComputedStyle(el).borderTopStyle)).toBe("solid");
});
