import { test, expect, type Page } from "@playwright/test";

type Result = { ok: true; message?: string } | { ok: false; error: string };
type W = { __calls: { action: string; args: unknown[] }[]; __refreshed: number; finish: (r: Result | "throw") => void };
const calls = (page: Page) => page.evaluate(() => (window as unknown as W).__calls);
const finish = (page: Page, r: Result | "throw") => page.evaluate((v) => (window as unknown as W).finish(v), r);
const refreshed = (page: Page) => page.evaluate(() => (window as unknown as W).__refreshed);

test("creating a page: a double click sends one request, and the answer stays on screen", async ({ page }) => {
  await page.goto("/structure");
  await page.getByLabel("Title").fill("New page");
  await page.getByLabel("Slug").fill("new-page");
  await page.getByRole("button", { name: "Create hidden page" }).dblclick();
  await expect(page.getByRole("button", { name: "Creating…" })).toBeDisabled();
  expect(await calls(page)).toEqual([{ action: "create", args: ["promo", { title: "New page", slug: "new-page", addToNavigation: true }] }]);

  // A refusal keeps what was typed.
  await finish(page, { ok: false, error: "A page with slug “new-page” already exists." });
  await expect(page.getByRole("alert")).toContainText("already exists");
  await expect(page.getByLabel("Title")).toHaveValue("New page");
  expect(await refreshed(page)).toBe(0);

  await page.getByRole("button", { name: "Create hidden page" }).click();
  await finish(page, { ok: true, message: "Created, hidden." });
  await expect(page.getByRole("status")).toHaveText("Created, hidden.");
  await expect(page.getByLabel("Title")).toHaveValue("");
  expect(await refreshed(page)).toBe(1);
});

test("deleting a page asks first, says what happens, and shows a lost connection", async ({ page }) => {
  await page.goto("/structure");
  const button = page.getByRole("button", { name: "Delete page" });
  let asked = "";
  page.once("dialog", (d) => {
    asked = d.message();
    void d.dismiss();
  });
  await button.click();
  expect(asked).toContain("Its text is removed");
  expect(await calls(page)).toEqual([]);

  page.once("dialog", (d) => void d.accept());
  await button.click();
  await expect(page.getByRole("button", { name: "Deleting…" })).toBeDisabled();
  expect(await calls(page)).toEqual([{ action: "delete", args: ["promo", "old"] }]);
  await finish(page, "throw");
  await expect(page.getByRole("alert")).toContainText("The connection was lost");
  await expect(button).toBeEnabled();
});
