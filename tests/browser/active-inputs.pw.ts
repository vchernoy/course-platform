import { expect, test } from "@playwright/test";

const DEPOSIT = { name: "Deposit (starts at 10,000.00)", exact: true } as const;

test("remembers reader inputs per block across reloads, and Reset brings the author's values back", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto("/persist");
  const a = page.getByTestId("a"), b = page.getByTestId("b");
  const depositA = a.getByRole("spinbutton", DEPOSIT);
  await expect(depositA).toHaveValue("10000");
  await expect(a.getByRole("button", { name: "Reset values" })).toBeHidden();

  await depositA.fill("20000");
  await expect(a.locator("output").last()).toHaveText("43,178.50");
  await expect(a.getByRole("button", { name: "Reset values" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("active-inputs:v1:/persist:0"))).toContain("20000");

  await page.reload();
  await expect(depositA).toHaveValue("20000");
  await expect(a.locator("output").last()).toHaveText("43,178.50");
  // The other block on the page keeps its own values.
  await expect(b.getByRole("spinbutton", DEPOSIT)).toHaveValue("10000");

  await a.getByRole("button", { name: "Reset values" }).click();
  await expect(depositA).toHaveValue("10000");
  await expect(a.getByRole("button", { name: "Reset values" })).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem("active-inputs:v1:/persist:0"))).toBeNull();
  await page.reload();
  await expect(depositA).toHaveValue("10000");
  expect(errors).toEqual([]);
});

test("ignores saved values that no longer fit and works without storage", async ({ page }) => {
  await page.goto("/persist");
  await page.evaluate(() => {
    localStorage.setItem("active-inputs:v1:/persist:0", JSON.stringify({ version: 1, values: [["principal", -5], ["nosuch", 1]] }));
    localStorage.setItem("active-inputs:v1:/persist:1", "not json");
  });
  await page.reload();
  await expect(page.getByTestId("a").getByRole("spinbutton", DEPOSIT)).toHaveValue("10000");
  await expect(page.getByTestId("b").getByRole("spinbutton", DEPOSIT)).toHaveValue("10000");

  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", { get() { throw new Error("blocked"); } });
  });
  await page.reload();
  const deposit = page.getByTestId("a").getByRole("spinbutton", DEPOSIT);
  await deposit.fill("15000");
  await expect(page.getByTestId("a").getByRole("button", { name: "Reset values" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("another tab of the same page follows the saved values", async ({ context }) => {
  const one = await context.newPage(), two = await context.newPage();
  await one.goto("/persist");
  await two.goto("/persist");
  await one.getByTestId("a").getByRole("spinbutton", DEPOSIT).fill("30000");
  await expect(two.getByTestId("a").getByRole("spinbutton", DEPOSIT)).toHaveValue("30000");
  await expect(two.getByTestId("b").getByRole("spinbutton", DEPOSIT)).toHaveValue("10000");
});
