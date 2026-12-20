import { expect, test } from "@playwright/test";

const deposit = { name: "Deposit (starts at 10,000.00)", exact: true } as const;
test("copy one reviewed block without tracking parameters, receive it without touching local settings", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: {
      async writeText(link: string) { document.body.dataset.copied = link; },
    } });
  });
  await page.goto("/persist-share?ref=someone&coupon=discount#ordinary-heading");
  const a = page.getByTestId("a"), b = page.getByTestId("b");
  const field = b.getByRole("spinbutton", deposit);
  await field.fill("20000");
  await b.getByText("Share this calculation").click();
  await expect(b.locator("pre")).toContainText("principal = 20000");
  await b.getByRole("button", { name: "Copy link with values" }).click();
  await expect(b.getByText("Link copied")).toBeVisible();
  const link = (await page.locator("body").getAttribute("data-copied"))!;
  expect(link).toMatch(/^http:\/\/127.0.0.1:4317\/persist-share#state=1\.[A-Za-z0-9_-]+$/);
  await field.fill("30000");
  const saved = () => page.evaluate(() => localStorage.getItem("active-inputs:v1:/persist-share:1"));
  await expect.poll(saved).toContain("30000");
  await page.goto(link);
  await expect(field).toHaveValue("20000");
  await expect(a.getByRole("spinbutton", deposit)).toHaveValue("10000");
  await expect(a.getByText(/Shared calculation/)).toHaveCount(0);
  await field.fill("50000");
  await page.reload();
  await expect(field).toHaveValue("20000");
  await b.getByRole("button", { name: "Reset values" }).click();
  await expect(field).toHaveValue("10000");
  await b.getByText("Return to my values").click();
  await expect(field).toHaveValue("30000");
  expect(await saved()).toContain("30000");
  await page.goBack();
  await expect(field).toHaveValue("20000");
});

test("stale and invalid fragments fail closed, pages without opt-in stay inert", async ({ page }) => {
  await page.goto("/persist#state=1.invalid");
  await expect(page.getByRole("spinbutton", deposit).first()).toHaveValue("10000");
  await expect(page.getByText("Share this calculation")).toHaveCount(0);
  await page.goto("/persist-share#state=1.invalid");
  const error = page.getByText(/Shared values were not applied/);
  await expect(error).toBeVisible();
  for (const [id, value] of [["c", 12345], ["b", -5]] as const) {
    const payload = ["/persist-share", id.repeat(32), [["principal", value], ["rate", 15], ["years", 20]]];
    await page.goto("/persist-share#state=1." + Buffer.from(JSON.stringify(payload)).toString("base64url"));
    await expect(error).toBeVisible();
    await expect(page.getByTestId("b").getByRole("spinbutton", deposit)).toHaveValue("10000");
    await expect(page.getByText("Return to my values")).toHaveCount(0);
  }
});
