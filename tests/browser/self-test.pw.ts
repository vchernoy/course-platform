import { expect, test } from "@playwright/test";

test("self-test: answer, check, score, feedback and reset", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto("/selftest");
  const t = page.getByTestId("test");

  await expect(t.getByRole("heading", { name: "Check yourself" })).toBeVisible();
  const check = t.getByRole("button", { name: "Check answers" });
  await expect(check).toBeDisabled();

  // 1 right, 2 wrong (missing HSA), 3 right, 4 right via a formatted number.
  await t.getByRole("radio", { name: "Returns earn further returns" }).check();
  await t.getByRole("checkbox", { name: "Roth IRA" }).check();
  await t.getByRole("radio", { name: "False" }).check();
  await t.getByRole("textbox", { name: "Answer to question 4" }).fill("$1,210.20");
  await expect(t.getByText("4 of 4 answered")).toBeVisible();
  await check.click();

  await expect(t.getByRole("status")).toHaveText("Score: 3 / 4");
  await expect(t.getByText("Not quite. Answer: Roth IRA, HSA")).toBeVisible();
  await expect(t.getByText("Reinvested returns grow too.")).toBeVisible();
  await expect(t.getByRole("checkbox", { name: "HSA" })).toBeDisabled();

  await t.getByRole("button", { name: "Try again" }).click();
  await expect(t.getByRole("radio", { name: "Returns earn further returns" })).not.toBeChecked();
  await expect(t.getByRole("textbox", { name: "Answer to question 4" })).toHaveValue("");
  await expect(check).toBeDisabled();

  // Partly answered: unanswered questions count as wrong and show the answer.
  await t.getByRole("radio", { name: "True" }).check();
  await check.click();
  await expect(t.getByRole("status")).toHaveText("Score: 0 / 4");
  await expect(t.getByText("Not answered. Answer: 1210 dollars (± 0.5)")).toBeVisible();

  await expect(page.getByTestId("broken")).toContainText("Self-test could not load: question 2: answer must be true or false");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  expect(errors).toEqual([]);
});
