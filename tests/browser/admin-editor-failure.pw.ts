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
  await expect(page.getByRole("status").filter({ hasText: "failed" })).toContainText("The server request failed (An unexpected response was received from the server.)");
  await expect(page.getByRole("button", { name: "Save draft" })).toBeEnabled();
});

test("a starter goes in after the cursor's line, and undo takes it out", async ({ page }) => {
  await page.goto("/editor");
  const editor = page.getByLabel("MDX source editor");
  await editor.fill("One\n\nTwo\n");
  await editor.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(1, 2));
  await page.getByLabel("Insert starter").selectOption("english-russian");
  await page.getByRole("button", { name: "Insert at the cursor" }).click();
  await expect(editor).toHaveValue(/^One\n\n## A topic in English\n[^]*\n:::\n\nTwo\n$/);
  await expect(editor).toBeFocused();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor).toHaveValue("One\n\nTwo\n");
});

test("publishing shows what changes, again when the draft changed, and Escape gives the focus back", async ({ page }) => {
  await page.goto("/editor?draft&summary");
  const open = page.getByRole("button", { name: "Publish", exact: true });
  const dialog = page.getByRole("dialog", { name: "Publish this draft?" });
  await open.click();
  await expect(dialog).toContainText("1 line added, 0 removed.");
  await expect(dialog).not.toContainText("Another text");
  await dialog.getByRole("button", { name: "Publish" }).click();
  await expect(dialog.getByRole("alert")).toContainText("The draft was saved again. This is a new summary.");
  await expect(dialog).toContainText("2 lines added, 0 removed.");
  await dialog.getByRole("button", { name: "Publish" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("status").filter({ hasText: "Published." })).toBeVisible();
  await open.focus();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
});

test("without a summary, publishing is still offered, and its failure is shown", async ({ page }) => {
  await page.goto("/editor?draft");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Publish this draft?" });
  await expect(dialog).toContainText("could not be prepared");
  await dialog.getByRole("button", { name: "Publish without a summary" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Publishing failed (An unexpected response was received from the server.)");
});

test("Escape doesn't close the dialog while it is publishing, so a failure is seen", async ({ page }) => {
  await page.goto("/editor?draft&summary&slow");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Publish this draft?" });
  await expect(dialog).toContainText("1 line added, 0 removed.");
  await dialog.getByRole("button", { name: "Publish" }).click();
  await dialog.getByText("1 line added, 0 removed.").click(); // the focus leaves the button
  for (let i = 0; i < 3; i++) await page.keyboard.press("Escape");
  await expect(dialog.getByRole("alert")).toContainText("The repository refused the commit.");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("Publish stays off after a save until the editor has reloaded, and the notices outlive the reload", async ({ page }) => {
  await page.goto("/editor?draft&summary&reload");
  const finishReload = () => page.evaluate(() => (window as unknown as { finishReload: () => void }).finishReload());
  const publish = page.getByRole("button", { name: "Publish", exact: true });
  const updated = page.getByRole("region", { name: "Draft status" });
  const notice = page.getByRole("status").filter({ hasText: /\S/ }); // the starter list has an empty one
  await expect(publish).toBeEnabled();
  await page.getByLabel("MDX source editor").fill("# Page 2");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(notice).toHaveText("Draft saved (not published).");
  await expect(publish).toBeDisabled();
  await expect(updated).toContainText("2027-01-01");
  await finishReload();
  await expect(updated).toContainText("2027-01-02");
  await expect(publish).toBeEnabled();
  await expect(page.getByLabel("MDX source editor")).toHaveValue("# Page 2");
  await expect(notice).toHaveText("Draft saved (not published).");

  await publish.click();
  const dialog = page.getByRole("dialog", { name: "Publish this draft?" });
  await dialog.getByRole("button", { name: "Publish" }).click(); // the draft changed once: a new summary
  await expect(dialog).toContainText("2 lines added, 0 removed.");
  await dialog.getByRole("button", { name: "Publish" }).click();
  await expect(dialog).toBeHidden();
  await finishReload();
  await expect(updated).toContainText("Editing published file");
  await expect(notice).toHaveText("Published.");
  await expect(publish).toBeDisabled();
});
