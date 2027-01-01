import { expect, test, type Page } from "@playwright/test";

// What the admin editor shows around its requests (the stubs: editor-failure-stubs.ts). Text typed
// while one is on its way is in editor-unsaved-text.pw.ts, and requests that throw in admin-editor-failure.pw.ts.
type Hooks = { finishSave?: () => void; finishReload?: () => void; finishDiscard?: () => void };
const editor = (page: Page) => page.getByLabel("MDX source editor");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const notice = (page: Page) => page.getByRole("status").filter({ hasText: /\S/ }); // the starter list has an empty one
const preview = (page: Page) => page.getByRole("region", { name: "Rendered preview" });
async function finish(page: Page, what: keyof Hooks) {
  await page.waitForFunction((what) => !!(window as unknown as Hooks)[what], what);
  await page.evaluate((what) => (window as unknown as Hooks)[what]!(), what);
}

test("a preview is of the text in the editor, until a refresh brings the server's", async ({ page }) => {
  await page.goto("/editor?draft&reload&previews");
  await editor(page).fill("Page 2");
  await button(page, "Preview").click();
  await expect(preview(page)).toContainText("Preview of Page 2");
  await button(page, "Save draft").click();
  await expect(notice(page)).toHaveText("Draft saved (not published).");
  await expect(preview(page)).toContainText("Preview of Page 2");
  await finish(page, "finishReload");
  await expect(preview(page)).toContainText("Old preview");
  await expect(preview(page)).not.toContainText("Preview of Page 2");
  // The next request takes the last one's notice away.
  await button(page, "Preview").click();
  await expect(preview(page)).toContainText("Preview of Page 2");
  await expect(notice(page)).toHaveCount(0);
});

test("the buttons are off while a save is on its way, and the text is not", async ({ page }) => {
  await page.goto("/editor?draft&reload&hold");
  await button(page, "Save draft").click();
  for (const name of ["Discard draft", "Publish", "Save draft", "Working…"]) await expect(button(page, name)).toBeDisabled();
  await expect(editor(page)).toBeEditable();
  await finish(page, "finishSave");
  await finish(page, "finishReload");
  for (const name of ["Discard draft", "Publish", "Save draft", "Preview"]) await expect(button(page, name)).toBeEnabled();
});

test("a save or a discard that is refused says why, and the text stays unsaved", async ({ page }) => {
  page.on("dialog", (dialog) => dialog.accept());
  await page.goto("/editor?draft&refuse");
  await editor(page).fill("# Page 2");
  for (const name of ["Save draft", "Discard draft"]) {
    await button(page, name).click();
    await expect(notice(page)).toHaveText("Your account can’t edit this page now.");
    await expect(editor(page)).toHaveValue("# Page 2");
    expect(await page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(true);
    await button(page, "Preview").click(); // takes the notice away
    await expect(notice(page)).toHaveCount(0);
  }
});

test("without a yes nothing is discarded", async ({ page }) => {
  const questions: string[] = [];
  page.on("dialog", (dialog) => {
    questions.push(dialog.message());
    return dialog.dismiss();
  });
  await page.goto("/editor?draft&reload&hold");
  await editor(page).fill("# Page 2");
  await button(page, "Discard draft").click();
  await expect.poll(() => questions).toEqual(["Discard your local draft for this page, and any text here that isn’t saved? Published content is unchanged."]);
  await expect(button(page, "Discard draft")).toBeEnabled();
  await expect(editor(page)).toHaveValue("# Page 2");
  expect(await page.evaluate(() => "finishDiscard" in window)).toBe(false);
});

test("the question before publishing tells of changes that aren't in the draft", async ({ page }) => {
  await page.goto("/editor?draft&summary");
  const dialog = page.getByRole("dialog", { name: "Publish this draft?" });
  const NOT_PUBLISHED = "The editor has changes that aren’t saved in the draft. They won’t be published";
  await button(page, "Publish").click();
  await expect(dialog).toContainText("1 line added, 0 removed.");
  await expect(dialog).not.toContainText(NOT_PUBLISHED);
  await page.keyboard.press("Escape");
  await editor(page).fill("# Page 2");
  await button(page, "Publish").click();
  await expect(dialog).toContainText(NOT_PUBLISHED);
});
