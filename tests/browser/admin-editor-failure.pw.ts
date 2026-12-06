import { test, expect } from "@playwright/test";

// A server action that throws (timeout, crashed function, new deploy) must show an error, not nothing.
test("preview shows the failure instead of the old preview", async ({ page }) => {
  await page.goto("/editor");
  await expect(page.getByText("Old preview")).toBeVisible();
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByRole("alert")).toContainText("Preview failed (An unexpected response was received from the server.)");
  await expect(page.getByText("Old preview")).toBeHidden();
  await expect(page.getByRole("button", { name: "Preview" })).toBeEnabled();
});

test("save draft shows the failure", async ({ page }) => {
  await page.goto("/editor");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("status")).toContainText("The server request failed (An unexpected response was received from the server.)");
  await expect(page.getByRole("button", { name: "Save draft" })).toBeEnabled();
});
