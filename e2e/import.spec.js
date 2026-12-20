import { test, expect, openPage, openModal, closeAutoModals } from "./fixtures.js";

async function confirmAndWait(page, urlPattern) {
  const confirm = page.locator("#confirmModal");
  await expect(confirm).toHaveClass(/modal-visible/);
  await Promise.all([page.waitForURL(urlPattern), confirm.locator("[data-confirm-submit]").click()]);
  await closeAutoModals(page);
}

async function chooseFile(page, name, content) {
  const modal = await openModal(page, "#importSpendingModal");
  await modal.locator("input[type=file]").setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from(content) });
  await expect(modal.locator("[data-file-name]")).toHaveText(name);
  return modal;
}

test.describe("Cashflow: spreadsheet import", () => {
  test("upload a CSV, review it, import with a fallback category, then undo", async ({ page }, testInfo) => {
    const tag = `${testInfo.project.name}-${Date.now().toString(36)}`;
    const csv = [
      "Date,Description,Amount",
      `03/02/2030,Kroger ${tag},84.12`,
      `03/03/2030,Pottery ${tag},40.00`,
      "later,Mystery,3.00",
      "",
    ].join("\n");
    await openPage(page, "/cashflow?month=2030-03");
    const modal = await chooseFile(page, "my-spending.csv", csv);
    await expect(modal.getByText("Your sheet only needs these three columns")).toBeVisible();
    await Promise.all([
      page.waitForURL(/\/cashflow\/import\/\d+/),
      modal.getByRole("button", { name: "Review import" }).click(),
    ]);

    await expect(page.getByRole("heading", { level: 1, name: "Review your import" })).toBeVisible();
    await expect(page.locator(".import-confirm .cashflow-table-row")).toHaveCount(2);
    await expect(page.locator(".import-skipped li")).toHaveCount(1);
    await expect(page.locator(".import-skipped li")).toContainText("Row 4");
    await expect(page.locator("[data-import-label]")).toHaveText("Import 2 expenses");
    // Every cell is editable in place: categories (existing or new), dates, descriptions and amounts.
    await page.locator("input[name='cat.f.1']").fill("Hobbies");
    await page.locator("input[name='cat.f.0']").fill("Food at home");
    // Dates, descriptions and amounts are editable too; changed cells are highlighted.
    const amountCell = page.locator("input[name='amt.f.1']");
    await amountCell.fill("42.25");
    await expect(amountCell).toHaveClass(/is-edited/);
    await expect(page.locator("[data-ready-total]")).toHaveText("$126.37");
    await page.locator("input[name='desc.f.1']").fill(`Pottery wheel ${tag}`);
    await page.locator("input[name='date.f.1']").fill("2030-03-09");
    await page.locator("[data-import-submit]").click();
    await confirmAndWait(page, /imported=\d+/);

    await expect(page.locator(".import-notice")).toContainText("Imported 2 expenses");
    const rows = page.locator(".spending-table .cashflow-table-row");
    const pottery = rows.filter({ hasText: `Pottery wheel ${tag}` });
    await expect(pottery).toContainText("Hobbies");
    await expect(pottery).toContainText("$42.25");
    await expect(pottery).toContainText("Mar 9, 2030");
    await expect(rows.filter({ hasText: `Kroger ${tag}` })).toContainText("Food at home");

    await page.locator(".import-notice button", { hasText: "Undo import" }).click();
    await confirmAndWait(page, /undone=2/);
    await expect(page.locator(".notice.success")).toContainText("Removed 2 expenses");
    await expect(rows.filter({ hasText: tag })).toHaveCount(0);
  });

  test("clear a month imported by mistake, then it is empty and ready to redo", async ({ page }, testInfo) => {
    // Each project gets its own month so the clear never touches another test's rows.
    const month = testInfo.project.name === "mobile" ? "2033-08" : "2033-07";
    const [year, mm] = month.split("-");
    const tag = `${testInfo.project.name}-clear-${Date.now().toString(36)}`;
    await openPage(page, `/cashflow?month=${month}`);
    const modal = await chooseFile(page, "wrong-month.csv", `Date,Description,Amount\n${mm}/03/${year},Rent ${tag},1500\n${mm}/04/${year},Food ${tag},25.50\n`);
    await Promise.all([page.waitForURL(/\/cashflow\/import\/\d+/), modal.getByRole("button", { name: "Review import" }).click()]);
    await page.locator("[data-import-submit]").click();
    await confirmAndWait(page, /imported=\d+/);
    const rows = page.locator(".spending-table .cashflow-table-row");
    await expect(rows.filter({ hasText: tag })).toHaveCount(2);

    await page.locator("[data-clear-month]").click();
    await expect(page.locator("[data-confirm-copy]")).toContainText("Delete all 2 expenses");
    await expect(page.locator("[data-confirm-copy]")).toContainText("$1,525.50");
    await confirmAndWait(page, /cleared=2/);
    await expect(page.locator(".notice.success")).toContainText("Cleared 2 expenses");
    await expect(rows).toHaveCount(0);
    await expect(page.locator("[data-clear-month]")).toHaveCount(0);
  });

  test("a sheet without the needed columns explains what to fix", async ({ page }) => {
    await openPage(page, "/cashflow?month=2030-03");
    const modal = await chooseFile(page, "colors.csv", "Name,Color\nA,blue\n");
    await Promise.all([
      page.waitForURL(/importError=columns/),
      modal.getByRole("button", { name: "Review import" }).click(),
    ]);
    await expect(page.locator(".notice.error")).toContainText("Date, Description and Amount");
  });

  test("cancelling a review saves nothing", async ({ page }, testInfo) => {
    const tag = `${testInfo.project.name}-cancel-${Date.now().toString(36)}`;
    await openPage(page, "/cashflow?month=2030-04");
    const modal = await chooseFile(page, "april.csv", `Date,Description,Amount\n04/02/2030,Lunch ${tag},12.00\n`);
    await Promise.all([page.waitForURL(/\/cashflow\/import\/\d+/), modal.getByRole("button", { name: "Review import" }).click()]);
    await Promise.all([page.waitForURL(/importCancelled=1/), page.getByRole("button", { name: "Cancel import" }).click()]);
    await expect(page.locator(".notice.success")).toContainText("Nothing was saved");
    await expect(page.locator(".spending-table .cashflow-table-row").filter({ hasText: tag })).toHaveCount(0);
  });

  test("the FAQ explains how to import", async ({ page }) => {
    await openPage(page, "/faq#faq-cashflow");
    await expect(page.locator("#faq-cashflow")).toBeVisible();
    await page.getByText("How should my spreadsheet be laid out?").click();
    await expect(page.locator("#faq-cashflow .faq-example")).toBeVisible();
  });
});
