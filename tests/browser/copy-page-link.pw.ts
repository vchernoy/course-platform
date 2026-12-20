import { expect, test } from "@playwright/test";

for (const denied of [false, true]) {
  test(`copy clean article URL with clipboard ${denied ? "denied" : "allowed"}`, async ({ page }) => {
    await page.addInitScript(blocked => {
      Object.defineProperty(navigator, "clipboard", { value: {
        async writeText(value: string) {
          if (blocked) throw new Error("denied");
          document.body.dataset.copied = value;
        },
      } });
    }, denied);
    await page.goto("/persist-copy?ref=someone&code=secret#state=example");
    await page.getByRole("button", { name: "Copy link" }).click();
    const clean = new URL("/s/example/article", page.url()).href;
    if (denied) {
      const field = page.getByLabel("Copy the link manually");
      await expect(field).toHaveValue(clean);
      await expect(field).toBeFocused();
    } else {
      await expect(page.locator("body")).toHaveAttribute("data-copied", clean);
      await expect(page.getByRole("button", { name: "Copy link" })).toHaveText("Copied");
    }
  });
}
