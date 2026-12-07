import { test, expect } from "@playwright/test";

const count = (page: import("@playwright/test").Page) => page.locator("[data-students-count]");
const emails = (page: import("@playwright/test").Page) => page.locator("[data-student-row] td:first-child > div:first-child").allTextContents();

test("starts with this course's active students; chips combine, the URL keeps them", async ({ page }) => {
  await page.goto("/students");
  // Default: this course, active only (the refunded and the other course's students are hidden).
  await expect(count(page)).toHaveText("5 of 7");
  expect(await emails(page)).toEqual(["ann@example.com", "bob@example.com", "cat@example.com", "dan@example.com", "fay@example.com"]);

  // Within a group: OR. Paid or Credit.
  await page.getByRole("group", { name: "How" }).getByRole("button", { name: "Paid" }).click();
  await page.getByRole("group", { name: "How" }).getByRole("button", { name: "Credit" }).click();
  expect(await emails(page)).toEqual(["ann@example.com", "dan@example.com", "fay@example.com"]);
  await expect(page).toHaveURL(/\?via=paid%2Ccredit$/);

  // Across groups: AND. ...and with a discount or code.
  await page.getByRole("button", { name: "With a discount or code" }).click();
  expect(await emails(page)).toEqual(["ann@example.com", "dan@example.com"]);

  // Reload keeps the view.
  await page.reload();
  await expect(count(page)).toHaveText("2 of 7");
  await page.getByRole("button", { name: "Reset" }).click();
  await expect(count(page)).toHaveText("5 of 7");
  await expect(page).toHaveURL(/\/students$/);
});

test("statuses, all courses, search and household links", async ({ page }) => {
  await page.goto("/students?status=refunded");
  expect(await emails(page)).toEqual(["eve@example.com"]);
  await page.goto("/students?course=all&status=expired");
  expect(await emails(page)).toEqual(["old@example.com"]);
  await expect(page.getByRole("columnheader", { name: "Course" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "Fall class" })).toBeVisible();

  await page.goto("/students");
  await page.getByRole("searchbox", { name: "Search by email or name" }).fill("ann");
  // Ann by email, and Bob as a member of Ann's household.
  expect(await emails(page)).toEqual(["ann@example.com", "bob@example.com"]);
  await expect(page.getByText("member of ann@example.com (spouse)")).toBeVisible();
  await expect(page.getByText("+ bob@example.com (spouse)")).toBeVisible();

  await page.goto("/students?has=twice");
  expect(await emails(page)).toEqual(["fay@example.com"]);
  await expect(page.getByText("paid 2×")).toBeVisible();
});

test("CSV has exactly the rows shown", async ({ page }) => {
  await page.goto("/students?via=manual");
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download CSV (1)" }).click()]);
  expect(download.suggestedFilename()).toBe("spring-students.csv");
  const text = await (await import("node:fs/promises")).readFile((await download.path())!, "utf8");
  const lines = text.trim().split("\n");
  expect(lines).toHaveLength(2);
  expect(lines[1]).toContain('"cat@example.com"');
  expect(lines[1]).toContain('"owner@example.com"');
});
