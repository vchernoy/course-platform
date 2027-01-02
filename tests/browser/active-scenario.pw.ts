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
  expect(link).toMatch(/^http:\/\/127.0.0.1:4317\/persist-share#state=2\.[A-Za-z0-9_-]+$/);
  await field.fill("30000");
  const saved = () => page.evaluate(() => localStorage.getItem("active-inputs:v1:/persist-share:scenario:retire"));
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
  await page.goto("/persist-share#state=2.invalid");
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

const revision = "b".repeat(32);
const fields = [["years", 10], ["principal", 20000], ["rate", 0]];
const fragment = (entries = fields, name = "retire") => "#state=2." + Buffer.from(JSON.stringify(
  ["/persist-share", revision, entries, name, "d".repeat(32)])).toString("base64url");

test("a named scenario follows a moved block, applies by input name and reports a changed result model", async ({ page }) => {
  await page.goto("/persist-share?updated" + fragment());
  const b = page.getByTestId("b");
  await expect(page.locator("[data-testid]").first()).toHaveAttribute("data-testid", "b");
  await expect(b.locator(".active-scenario")).toContainText("Recalculated results may differ");
  await expect(b.locator('[data-active-input="principal"]')).toHaveValue("20000");
  await expect(b.locator('output[data-active-value="final"]')).toHaveText("40,000.00");
  await expect(page.getByTestId("a").locator('[data-active-input="principal"]')).toHaveValue("6000");
  await page.goto("/persist-share?edited" + fragment());
  await expect(b.locator(".active-scenario")).toContainText("article changed");
  await expect(b.locator('output[data-active-value="final"]')).toHaveText("20,000.00");
  page.once("dialog", d => d.accept());
  await b.getByText("Save as my values").click();
  await expect(b.locator(".active-scenario")).toHaveCount(0);
  await page.reload();
  await expect(b.getByRole("spinbutton", deposit)).toHaveValue("20000");
});

test("saving a scenario follows its name on later visits after reordering", async ({ page }) => {
  await page.goto("/persist-share" + fragment());
  const principal = (id: string) => page.getByTestId(id).locator('[data-active-input="principal"]');
  page.once("dialog", d => d.accept());
  await page.getByTestId("b").getByText("Save as my values").click();
  await expect(page.locator(".active-scenario")).toHaveCount(0);
  await page.evaluate(() => localStorage.setItem("active-inputs:v1:/persist-share:1",
    JSON.stringify({ version: 1, values: [["principal", 99000]] })));
  await page.goto("/persist-share?updated");
  await expect(principal("b")).toHaveValue("20000");
  await expect(principal("a")).toHaveValue("6000");
  await principal("a").fill("40000");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("active-inputs:v1:/persist-share:scenario:savings"))).toContain("40000");
  await page.goto("/persist-share");
  await expect(principal("a")).toHaveValue("40000");
  await expect(principal("b")).toHaveValue("20000");
  await page.goto("/persist-share?duplicate");
  for (const id of ["a", "b"]) await expect(principal(id)).toHaveValue("10000");
});

test("no fallback to a position or digest when a name or input is incompatible", async ({ page }) => {
  for (const url of ["?duplicate" + fragment(fields, "savings"), fragment(fields, "unknown"),
    fragment(fields.slice(1)), fragment([...fields, ["other", 2]]),
    ...[["renamed", 10], ["years", 0], ["years", "5"]].map(pair => fragment([pair, ...fields.slice(1)]))]) {
    await page.goto("/persist-share" + url);
    await expect(page.getByText(/Shared values were not applied/)).toBeVisible();
    await expect(page.locator(".active-scenario")).toHaveCount(0);
    for (const id of ["a", "b"]) await expect(page.getByTestId(id).getByRole("spinbutton", deposit)).toHaveValue("10000");
  }
  const legacy = "#state=1." + Buffer.from(JSON.stringify(["/persist-share", revision, fields])).toString("base64url");
  await page.goto("/persist-share" + legacy);
  await expect(page.getByTestId("b").getByRole("spinbutton", deposit)).toHaveValue("20000");
  await page.goto("/persist-share?updated" + legacy);
  await expect(page.getByText(/Shared values were not applied/)).toBeVisible();
});

test("review includes labels, native sharing sends values and the article button omits them", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", { value: async ({ url }: { url: string }) => { document.body.dataset.sent = url; } });
    Object.defineProperty(navigator, "clipboard", { value: {
      async writeText(link: string) { document.body.dataset.copied = link; },
    } });
  });
  await page.goto("/persist-share?ref=someone#heading");
  const b = page.getByTestId("b");
  await b.getByText("Share this calculation").click();
  await expect(b.locator("pre")).toContainText("Deposit");
  await b.getByText("Send calculation").click();
  await expect(page.locator("body")).toHaveAttribute("data-sent", /\/persist-share#state=2\./);
  await b.getByText("Copy article link without values").click();
  await expect(page.locator("body")).toHaveAttribute("data-copied", "http://127.0.0.1:4317/persist-share");
});


test("one group's temporary scenario Reset stays inside without changing saved values", async ({ page }) => {
  await page.goto("/persist-share?grouped");
  const b = page.getByTestId("b");
  const principal = b.getByRole("spinbutton", { name: "Principal" });
  const key = "active-inputs:v1:/persist-share:scenario:retire";
  await principal.fill("30000");
  await expect.poll(() => page.evaluate(k => localStorage.getItem(k), key)).toContain("30000");
  await page.goto("/persist-share?grouped" + fragment());
  const group = b.getByRole("group", { name: "Calculator" });
  await expect(principal).toHaveValue("20000");
  await group.getByRole("button", { name: "Reset values" }).click();
  await expect(principal).toHaveValue("10000");
  await b.getByText("Return to my values").click();
  await expect(principal).toHaveValue("30000");
  await expect(group.getByRole("button", { name: "Reset values" })).toBeVisible();
  expect(await page.evaluate(k => localStorage.getItem(k), key)).toContain("30000");
});

test("on a Russian page everything that calculators add to their documents is in Russian", async ({ page }) => {
  // With the texts that are still hidden, and those for screen readers and empty boxes.
  const added = () => page.locator("[data-active-shell]").evaluateAll(shells => shells.flatMap(shell => {
    const copy = shell.cloneNode(true) as HTMLElement;
    copy.querySelector(".active-doc")!.remove();
    const attributes = [...copy.querySelectorAll("*")].flatMap(el => ["aria-label", "title", "placeholder"].map(name => el.getAttribute(name)));
    return [copy.textContent, ...attributes];
  }).join(" "));
  await page.goto("/persist-share?ru" + fragment());
  const b = page.getByTestId("b");
  await expect(b.locator(".active-scenario")).toContainText("Присланный расчёт.");
  await expect(page.getByTestId("a").getByText("Мои сценарии")).toBeVisible();
  expect(await added()).not.toMatch(/[a-z]/i);
  const reset = b.locator("button[data-active-reset]");
  await expect(reset).toHaveText("Сбросить значения");
  await reset.click();
  await expect(b.getByRole("spinbutton", deposit)).toHaveValue("10000");
  await expect(reset).toBeHidden();

  await page.goto("/persist-share?ru#state=2.invalid");
  await expect(page.getByText("Ссылка устарела или содержит ошибку. Присланные значения не применены.")).toBeVisible();
  expect(await added()).not.toMatch(/[a-z]/i);
});

// Hold the client script while the actual server-rendered calculator is visible.
// A reader on a slow connection must not type into controls before the startup redraw.
test("restorable controls cannot accept input before their session is ready", async ({ page }) => {
  let release!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/persist.js", async route => { await paused; await route.continue(); });
  try {
    await page.goto("/persist-share?grouped&ssr", { waitUntil: "commit" });
    const principal = page.getByTestId("b").getByRole("spinbutton", { name: "Principal" });
    await expect(principal).toBeVisible();
    await expect(principal).toHaveValue("10000");
    await expect(principal).toBeDisabled();
    await expect(page.getByTestId("b").locator('output[data-active-value="final"]')).toBeVisible();
    release();
    await expect(principal).toBeEnabled();
    await principal.fill("30000");
    await expect.poll(() => page.evaluate(() => localStorage.getItem("active-inputs:v1:/persist-share:scenario:retire"))).toContain("30000");
    await page.reload();
    await expect(principal).toHaveValue("30000");
  } finally { release(); }
});
