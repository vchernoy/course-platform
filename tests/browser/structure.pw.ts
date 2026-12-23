import { test, expect, type Page } from "@playwright/test";

type Result = { ok: true; message?: string } | { ok: false; error: string };
type W = { __calls: { action: string; args: unknown[] }[]; __refreshed: number; finish: (r: Result | "throw") => void };
const calls = (page: Page) => page.evaluate(() => (window as unknown as W).__calls);
const finish = (page: Page, r: Result | "throw") => page.evaluate((v) => (window as unknown as W).finish(v), r);
const refreshed = (page: Page) => page.evaluate(() => (window as unknown as W).__refreshed);

test("creating a page: a double click sends one request, and the answer stays on screen", async ({ page }) => {
  await page.goto("/structure");
  await page.getByLabel("Title", { exact: true }).fill("New page");
  await page.getByLabel("Slug").fill("new-page");
  await page.getByRole("button", { name: "Create hidden page" }).dblclick();
  await expect(page.getByRole("button", { name: "Creating…" })).toBeDisabled();
  expect(await calls(page)).toEqual([{ action: "create", args: ["promo", { title: "New page", slug: "new-page", addToNavigation: true }] }]);

  // A refusal keeps what was typed.
  await finish(page, { ok: false, error: "A page with slug “new-page” already exists." });
  await expect(page.getByRole("alert")).toContainText("already exists");
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue("New page");
  expect(await refreshed(page)).toBe(0);

  await page.getByRole("button", { name: "Create hidden page" }).click();
  await finish(page, { ok: true, message: "Created, hidden." });
  await expect(page.getByRole("status")).toHaveText("Created, hidden.");
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue("");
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

test("the outline: many changes, one save that lists them, then no more until the page is new", async ({ page }) => {
  await page.goto("/structure");
  const save = page.getByRole("button", { name: "Save outline" });
  await expect(save).toBeDisabled();

  await page.locator('[data-outline-page="one-a"]').getByRole("textbox").fill("Start");
  await page.getByLabel("Hide page one-b from students").uncheck();
  await page.getByRole("button", { name: "Move lesson two up" }).click();
  await expect(page.getByRole("button", { name: "Move lesson two up" })).toBeDisabled();

  // An address that is taken is refused at once.
  await page.getByRole("button", { name: "Add a page to Lesson one" }).click();
  const form = page.getByRole("group", { name: "New page" });
  await form.getByLabel("Title").fill("More");
  await form.getByLabel("Address").fill("two-a");
  await form.getByRole("button", { name: "Add page" }).click();
  await expect(form.getByRole("alert")).toContainText("already used");
  await form.getByLabel("Address").fill("one-more");
  await form.getByRole("button", { name: "Add page" }).click();
  await expect(page.locator('[data-outline-page="one-more"]')).toContainText("New, hidden");

  let asked = "";
  page.once("dialog", (d) => {
    asked = d.message();
    void d.accept();
  });
  await save.click();
  for (const line of ['Page "Intro" is renamed to "Start".', 'Page "Numbers" is no longer hidden.', 'Page "More" (one-more) is added to lesson "Lesson one", hidden.', "The lessons get a new order."]) expect(asked).toContain(line);
  await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
  expect(await calls(page)).toEqual([
    {
      action: "outline",
      args: [
        "course",
        [
          { slug: "two", title: "Lesson two", hidden: false, pages: [{ slug: "two-a", title: "Overview", hidden: false }] },
          {
            slug: "one",
            title: "Lesson one",
            hidden: false,
            live: true,
            pages: [
              { slug: "one-a", title: "Start", hidden: false },
              { slug: "one-b", title: "Numbers", hidden: false },
              { slug: "one-more", title: "More", hidden: true, isNew: true },
            ],
          },
        ],
        "h1",
      ],
    },
  ]);

  // A refusal keeps the changes; after a save, the old outline can't be changed again.
  await finish(page, { ok: false, error: "Reload after the next deploy." });
  await expect(page.getByRole("alert")).toContainText("next deploy");
  await expect(page.locator('[data-outline-page="one-a"]').getByRole("textbox")).toHaveValue("Start");
  page.once("dialog", (d) => void d.accept());
  await save.click();
  await finish(page, { ok: true, message: "The outline was saved." });
  await expect(page.getByRole("status")).toHaveText("The outline was saved.");
  await expect(save).toBeDisabled();
  await expect(page.getByLabel("Hide page one-b from students")).toBeDisabled();
});
