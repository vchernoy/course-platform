import { expect, test, type Page } from "@playwright/test";

// Text typed in the admin editor while a save, or the refresh after a save or a publish, is on its
// way. The stubs (editor-failure-stubs.ts) end each only when the test says so.
type Hooks = { finishSave?: () => void; finishReload?: () => void; finishDiscard?: () => void; otherTab: (source: string) => void; savedDraft: () => string };
const editor = (page: Page) => page.getByLabel("MDX source editor");
const save = (page: Page) => page.getByRole("button", { name: "Save draft" });
const updated = (page: Page) => page.getByRole("region", { name: "Draft status" });
const notice = (page: Page) => page.getByRole("status").filter({ hasText: /\S/ }); // the starter list has an empty one
const savedDraft = (page: Page) => page.evaluate(() => (window as unknown as Hooks).savedDraft());
/** Waits until the save, the refresh or the discard is under way, then ends it. */
async function finish(page: Page, what: "finishSave" | "finishReload" | "finishDiscard") {
  await page.waitForFunction((what) => !!(window as unknown as Hooks)[what], what);
  await page.evaluate((what) => {
    const hooks = window as unknown as Hooks;
    const end = hooks[what]!;
    hooks[what] = undefined;
    end();
  }, what);
}
async function typeAtEnd(page: Page, text: string) {
  await editor(page).evaluate((el: HTMLTextAreaElement) => {
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  });
  await page.keyboard.type(text);
}
const NOT_SAVED = "The text below has newer changes that aren’t saved.";

test("text typed during a slow save and the refresh after it stays, with the cursor, and counts as unsaved", async ({ page }) => {
  await page.goto("/editor?draft&summary&reload&hold");
  await editor(page).fill("# Page 2");
  await save(page).click();
  await typeAtEnd(page, " one");
  await finish(page, "finishSave");
  await expect(notice(page)).toContainText("Draft saved (not published).");
  await expect(notice(page)).toContainText(NOT_SAVED);
  await page.keyboard.type(" two");
  await finish(page, "finishReload");
  await expect(updated(page)).toContainText("2027-01-02");
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type(" three");
  await expect(editor(page)).toHaveValue("# Page 2 one two three");
  await expect(notice(page)).toContainText(NOT_SAVED);
  expect(await savedDraft(page)).toBe("# Page 2");

  // The rest is saved like any other change, without a question.
  await save(page).click();
  await finish(page, "finishSave");
  await finish(page, "finishReload");
  await expect(updated(page)).toContainText("2027-01-03");
  await expect(notice(page)).toHaveText("Draft saved (not published).");
  await expect(editor(page)).toHaveValue("# Page 2 one two three");
  expect(await savedDraft(page)).toBe("# Page 2 one two three");
});

test("text typed after a publish stays, unsaved, and can be saved as a new draft", async ({ page }) => {
  await page.goto("/editor?draft&summary&reload");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Publish this draft?" });
  await dialog.getByRole("button", { name: "Publish" }).click(); // the draft changed once: a new summary
  await expect(dialog).toContainText("2 lines added, 0 removed.");
  await dialog.getByRole("button", { name: "Publish" }).click();
  await expect(dialog).toBeHidden();
  await typeAtEnd(page, " more");
  await finish(page, "finishReload");
  await expect(updated(page)).toContainText("Editing published file");
  await expect(editor(page)).toHaveValue("# Page more");
  await expect(notice(page)).toContainText("Published.");
  await expect(notice(page)).toContainText(NOT_SAVED);
  await save(page).click();
  await finish(page, "finishReload");
  await expect(updated(page)).toContainText("2027-01-02");
  await expect(notice(page)).toHaveText("Draft saved (not published).");
  expect(await savedDraft(page)).toBe("# Page more");
});

test("a draft saved in another tab is replaced only after a question", async ({ page }) => {
  await page.goto("/editor?draft&summary&reload&hold");
  await editor(page).fill("# Page 2");
  await save(page).click();
  await finish(page, "finishSave");
  await expect(notice(page)).toContainText("Draft saved");
  await typeAtEnd(page, " mine");
  await page.evaluate(() => (window as unknown as Hooks).otherTab("# Other tab"));
  // The refresh brings the other tab's draft; the text typed here stays.
  await finish(page, "finishReload");
  await expect(updated(page)).toContainText("2027-01-03");
  await expect(editor(page)).toHaveValue("# Page 2 mine");

  const questions: string[] = [];
  let answer = false;
  page.on("dialog", (dialog) => {
    questions.push(dialog.message());
    return answer ? dialog.accept() : dialog.dismiss();
  });
  await save(page).click();
  await finish(page, "finishSave");
  await expect(notice(page)).toContainText("Not saved. Saved in another tab. Your text is still here.");
  await expect(editor(page)).toHaveValue("# Page 2 mine");
  expect(await savedDraft(page)).toBe("# Other tab");

  answer = true;
  await save(page).click();
  await finish(page, "finishSave");
  await finish(page, "finishSave"); // after the yes it is sent again
  await finish(page, "finishReload");
  await expect(notice(page)).toHaveText("Draft saved (not published).");
  expect(await savedDraft(page)).toBe("# Page 2 mine");
  expect(questions).toHaveLength(2);
  expect(questions[0]).toContain("Save the text of this editor in its place?");
});

test("discarding asks first, then brings back the published text", async ({ page }) => {
  await page.goto("/editor?draft&reload");
  await editor(page).fill("# Not saved");
  page.on("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Discard draft" }).click();
  await finish(page, "finishReload");
  await expect(updated(page)).toContainText("Editing published file");
  await expect(editor(page)).toHaveValue("# Published");
  await expect(notice(page)).toHaveText("Draft discarded. Showing published source.");
  // Without a draft too, where the server sends nothing new.
  await editor(page).fill("# Not saved");
  await page.getByRole("button", { name: "Discard draft" }).click();
  await expect(editor(page)).toHaveValue("# Published");
});

test("nothing can be saved or published while a discard is on its way", async ({ page }) => {
  await page.goto("/editor?draft&reload&hold");
  page.on("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Discard draft" }).click();
  await expect(save(page)).toBeDisabled();
  await expect(page.getByRole("button", { name: "Publish", exact: true })).toBeDisabled();
  await finish(page, "finishDiscard");
  await finish(page, "finishReload");
  await expect(editor(page)).toHaveValue("# Published");
  await expect(save(page)).toBeEnabled();
});

test("leaving the page asks first, only while there is unsaved text", async ({ page }) => {
  const asks = () => page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  await page.goto("/editor?draft&reload");
  expect(await asks()).toBe(false);
  await editor(page).fill("# Page 2");
  expect(await asks()).toBe(true);
  await save(page).click();
  await finish(page, "finishReload");
  await expect(updated(page)).toContainText("2027-01-02");
  expect(await asks()).toBe(false);
});
