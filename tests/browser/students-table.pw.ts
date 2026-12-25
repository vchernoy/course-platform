import { test, expect } from "@playwright/test";

const count = (page: import("@playwright/test").Page) => page.locator("[data-students-count]");
const emails = (page: import("@playwright/test").Page) => page.locator("[data-student-row] td:first-child > div:first-child").allTextContents();

test("starts with this course's active students; chips combine, the URL keeps them", async ({ page }) => {
  await page.goto("/students");
  // Default: this course, active only (the refunded and the other course's students are hidden).
  await expect(count(page)).toHaveText("5 of 11");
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
  await expect(count(page)).toHaveText("2 of 11");
  await page.getByRole("button", { name: "Reset" }).click();
  await expect(count(page)).toHaveText("5 of 11");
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
  await expect(page.getByText("member of Ann Lee · ann@example.com (spouse)")).toBeVisible();
  await expect(page.getByText("+ bob@example.com (spouse)").first()).toBeVisible();
  await expect(page.getByText("+ bob@example.com (spouse)")).toBeVisible();

  await page.goto("/students?has=twice");
  expect(await emails(page)).toEqual(["fay@example.com"]);
  await expect(page.getByText("paid 2×")).toBeVisible();
});

test("someone only the status chips hide: the table says so and shows them", async ({ page }) => {
  const hidden = page.locator("[data-hidden-by-status]");
  await page.goto("/students");
  const search = page.getByRole("searchbox", { name: "Search by email or name" });
  await search.fill("nobody");
  await expect(page.getByText("No one matches these filters.")).toBeVisible();
  await expect(hidden).toHaveCount(0);
  await search.fill("eve@");
  await expect(hidden).toContainText("1 person matches with another status.");
  await hidden.getByRole("button", { name: "Show all statuses" }).click();
  expect(await emails(page)).toEqual(["eve@example.com"]);
  await expect(hidden).toHaveCount(0);
  await expect(page).toHaveURL(/\?status=&q=eve%40$/);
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

test("past students: their course chip shows them with the Past status; who isn't in a new course yet", async ({ page }) => {
  await page.goto("/students");
  await page.getByRole("group", { name: "Course" }).getByRole("button", { name: "Past (XL)" }).click();
  // Choosing their course turns on the Past status too.
  await expect(page).toHaveURL(/course=spring%2Cpast-xl&status=active%2Cpast/);
  expect(await emails(page)).toEqual(["ann@example.com", "bob@example.com", "cat@example.com", "dan@example.com", "fay@example.com", "ann@example.com", "gus@example.com", "hal@example.com"]);
  await page.getByRole("button", { name: "Not in any new course" }).click();
  expect(await emails(page)).toEqual(["gus@example.com"]);
  await page.getByText("1 purchase").click();
  await expect(page.getByText("2022-03-23 · Course, Mar · $370")).toBeVisible();
  await expect(page.getByText("unsubscribed")).toBeVisible();
});

test.describe("row actions", () => {
  const sent = (page: import("@playwright/test").Page) => page.evaluate(() => (window as unknown as { __sent?: { action: string; fields: Record<string, string> }[] }).__sent ?? []);

  test("one person: the forms are filled in for them and come back to the same view", async ({ page }) => {
    await page.goto("/students?via=paid#actions");
    await expect(page.locator("[data-student-actions]")).toHaveCount(0);
    await page.getByRole("checkbox", { name: "Select ann@example.com" }).check();
    const panel = page.locator("[data-student-actions]");
    await expect(panel).toContainText("ann@example.com · Spring class: active");

    await panel.getByText("Extend access").click();
    await panel.locator("[data-action-access] input[name=until]").fill("2027-12-31");
    await panel.locator("[data-action-access]").getByRole("button", { name: "Extend" }).click();
    await expect.poll(() => sent(page)).toHaveLength(1);
    const [access] = await sent(page);
    expect(access!.action).toBe("access");
    expect(access!.fields).toMatchObject({ offering: "spring", return: "students", view: "?via=paid", email: "ann@example.com", change: "grant", until: "2027-12-31" });
    expect(access!.fields.welcome).toBeUndefined(); // extending an active student: no welcome email by default

    await panel.getByText("Add a household member").click();
    await panel.locator("[data-action-household] select").selectOption("spouse");
    await panel.locator("[data-action-household] input[name=email]").fill("kid@example.com");
    await panel.locator("[data-action-household]").getByRole("button", { name: "Add" }).click();
    await expect.poll(() => sent(page)).toHaveLength(2);
    expect((await sent(page))[1]!.fields).toMatchObject({ kind: "add-host", host: "ann@example.com", email: "kid@example.com", relation: "spouse" });

    await panel.getByText("Course record", { exact: true }).click();
    await expect(panel.locator("[data-course-record-link]")).toHaveAttribute("href", `/admin/offerings/spring/students/${"a".repeat(64)}`);

    await panel.getByText("Refund", { exact: true }).click();
    await expect(panel.locator("[data-stripe-link]")).toHaveAttribute("href", "https://dashboard.stripe.com/test/search?query=cs_test_ann1");
  });

  test("several people: one personal discount for all; a household member can't host", async ({ page }) => {
    await page.goto("/students#actions");
    await page.getByRole("checkbox", { name: "Select all shown" }).check();
    const panel = page.locator("[data-student-actions]");
    await expect(panel).toContainText("5 people selected");
    await expect(panel.getByText("Give access")).toHaveCount(0);
    await panel.getByText("Personal discount for these 5").click();
    await panel.locator("[data-action-discount] input[name=value]").fill("20");
    await panel.locator("[data-action-discount]").getByRole("button", { name: "Save discount for 5" }).click();
    await expect.poll(() => sent(page)).toHaveLength(1);
    expect((await sent(page))[0]!.fields).toMatchObject({
      who: "emails",
      emails: "ann@example.com, bob@example.com, cat@example.com, dan@example.com, fay@example.com",
      kind: "percent",
      value: "20",
      for: "this",
      maxUsesPerUser: "1",
    });

    // A filter that hides people also drops them from the selection.
    await page.getByRole("group", { name: "How" }).getByRole("button", { name: "Household" }).click();
    await expect(panel).toContainText("bob@example.com · Spring class: active");
    await expect(panel.getByText("Add a household member")).toHaveCount(0);
    // Widening the filter again doesn't bring back the people it hid.
    await page.getByRole("group", { name: "How" }).getByRole("button", { name: "Household" }).click();
    await expect(count(page)).toHaveText("5 of 11");
    await expect(panel).toContainText("bob@example.com · Spring class: active");
    await panel.getByRole("button", { name: "Clear selection" }).click();
    await expect(panel).toHaveCount(0);
  });

  test("ticking someone's other row still knows their access to this course", async ({ page }) => {
    await page.goto("/students?course=past-xl&status=past#actions");
    await page.getByRole("checkbox", { name: "Select ann@example.com" }).check();
    const panel = page.locator("[data-student-actions]");
    await expect(panel).toContainText("ann@example.com · Spring class: active");
    await expect(panel.getByText("Send the welcome email again")).toBeVisible();
    await panel.getByText("Refund", { exact: true }).click();
    await expect(panel.locator("[data-stripe-link]")).toHaveCount(1);
  });

  test("mailing-list CSV: unsubscribed on another row counts too", async ({ page }) => {
    await page.goto("/students?course=fall&status=closed#actions");
    await page.getByRole("checkbox", { name: "Select hal@example.com" }).check();
    const panel = page.locator("[data-student-actions]");
    await expect(panel.getByText("Emails for a mailing list (0)")).toBeVisible();
  });

  test("mailing-list CSV leaves out who unsubscribed", async ({ page }) => {
    await page.goto("/students?course=past-xl&status=past#actions");
    await page.getByRole("checkbox", { name: "Select all shown" }).check();
    const panel = page.locator("[data-student-actions]");
    await panel.getByText("Emails for a mailing list (1)").click();
    await expect(panel).toContainText("2 who unsubscribed from the old list are left out");
    const [download] = await Promise.all([page.waitForEvent("download"), panel.locator("[data-action-mailing]").click()]);
    const text = await (await import("node:fs")).promises.readFile((await download.path())!, "utf8");
    expect(text).toBe('email,first_name\n"ann@example.com","Ann"\n');
  });
});
