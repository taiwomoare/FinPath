import {
  test, expect, openPage, openModal, submitWithConfirm, submitDirect, monthOf, todayKey, closeAutoModals,
} from "./fixtures.js";

const uid = (testInfo) => `${testInfo.project.name}-${Date.now().toString(36)}`;

test.describe("Focus: bills and monthly statement", () => {
  test("add, edit, mark paid, undo, and delete a recurring bill", async ({ page }, testInfo) => {
    const name = `Gym ${uid(testInfo)}`;
    await openPage(page, "/");

    const add = await openModal(page, "#addBillModal");
    await add.locator("[name=name]").fill(name);
    await add.locator("[name=category]").fill("Health");
    await add.locator("[name=amount]").fill("39.99");
    await add.locator("[name=dueDay]").fill("28");
    await add.locator("[name=frequency]").selectOption("monthly");
    await submitWithConfirm(page, add.locator("form"));
    await expect(page.locator(".notice").filter({ hasText: "Monthly bill saved." })).toBeVisible();

    const card = page.locator(".bill-card").filter({ has: page.locator("h3", { hasText: name }) });
    await expect(card).toHaveCount(1);
    await expect(card.locator("> strong")).toHaveText("$39.99");

    await card.locator("button", { hasText: "Edit" }).click();
    const edit = page.locator(".modal.show");
    await expect(edit).toHaveClass(/modal-visible/);
    await edit.locator("[name=amount]").fill("42.50");
    await submitWithConfirm(page, edit.locator("form"));
    await expect(card.locator("> strong")).toHaveText("$42.50");

    const upcoming = page.locator(".upcoming-row").filter({ hasText: name });
    await submitDirect(page, upcoming.locator("form").filter({ has: page.locator("button", { hasText: "Mark paid" }) }));
    await expect(card.locator(".bill-chip.paid")).toBeVisible();
    await submitDirect(page, card.locator("form").filter({ has: page.locator("button", { hasText: "Undo paid" }) }));
    await expect(card.locator(".bill-chip.paid")).toHaveCount(0);

    await submitWithConfirm(page, card.locator("form").filter({ has: page.locator("button", { hasText: "Delete" }) }));
    await expect(page.locator(".notice").filter({ hasText: "Monthly bill deleted." })).toBeVisible();
    await expect(card).toHaveCount(0);
  });

  test("cancelling the confirmation keeps the data unchanged", async ({ page }, testInfo) => {
    const name = `Cancelled ${uid(testInfo)}`;
    await openPage(page, "/");
    const add = await openModal(page, "#addBillModal");
    await add.locator("[name=name]").fill(name);
    await add.locator("[name=category]").fill("Test");
    await add.locator("[name=amount]").fill("5");
    await add.locator("[name=dueDay]").fill("5");
    await add.locator("button[type=submit]").click();
    const confirm = page.locator("#confirmModal");
    await expect(confirm).toHaveClass(/modal-visible/);
    await confirm.locator("button", { hasText: "Cancel" }).click();
    await expect(confirm).not.toHaveClass(/\bshow\b/);
    await page.reload();
    await closeAutoModals(page);
    await expect(page.locator(".bill-card h3", { hasText: name })).toHaveCount(0);
  });

  test("server-side validation errors keep the month in focus", async ({ page }) => {
    await openPage(page, "/?month=2026-03");
    const add = await openModal(page, "#addBillModal");
    await add.locator("[name=name]").fill("Invalid bill");
    await add.locator("[name=category]").fill("Test");
    await add.locator("[name=amount]").fill("10");
    // Bypass the browser constraint so the server validator is exercised.
    await add.locator("[name=dueDay]").evaluate((input) => { input.removeAttribute("max"); input.value = "45"; });
    await submitWithConfirm(page, add.locator("form"));
    expect(monthOf(page.url())).toBe("2026-03");
    await expect(page.locator(".notice.error")).toContainText("Review the bill");
  });

  test("save a monthly statement for a past month", async ({ page }) => {
    await openPage(page, "/?month=2026-04");
    const modal = await openModal(page, "#statementModal");
    await modal.locator("[name=previousBalance]").fill("1250.00");
    await modal.locator("[name=income]").fill("5850.00");
    // The statement form is pre-confirmed (confirmed=yes), so it saves without the extra dialog.
    await Promise.all([page.waitForURL(/saved=statement/), modal.locator("button[type=submit]").click()]);
    expect(monthOf(page.url())).toBe("2026-04");
    await expect(page.locator(".notice").filter({ hasText: "Monthly statement saved." })).toBeVisible();
  });
});

test.describe("Debt: payments, snapshots, profiles, cards", () => {
  test("log a payment from the payment form and delete it from the ledger", async ({ page }, testInfo) => {
    const note = `E2E payment ${uid(testInfo)}`;
    await openPage(page, "/debts");
    const form = page.locator("form.form-grid[action='/debts/payments']").filter({ visible: true }).first();
    await form.locator("[name=accountId]").selectOption({ index: 1 });
    await form.locator("[name=amount]").fill("25.00");
    await form.locator("[name=paymentDate]").fill(todayKey());
    await form.locator("[name=note]").fill(note);
    await submitWithConfirm(page, form);
    await expect(page.locator(".notice").filter({ hasText: "Debt update saved." })).toBeVisible();

    const row = page.locator(".debt-ledger-row").filter({ hasText: "Payment" }).first();
    await expect(row).toContainText("$25.00");
    await submitWithConfirm(page, row.locator("form"));
    await expect(page.locator(".notice").filter({ hasText: "Debt update saved." })).toBeVisible();
  });

  test("update one card balance, then snapshot every card", async ({ page }) => {
    await openPage(page, "/debts");
    const first = page.locator(".snowball li").first();
    await first.locator("button", { hasText: "Update" }).click();
    const modal = page.locator(".modal.show");
    await expect(modal).toHaveClass(/modal-visible/);
    const single = `1234.${String((Date.now() + 37) % 100).padStart(2, "0")}`;
    await modal.locator("[name=balance]").fill(single);
    await submitWithConfirm(page, modal.locator("form"));
    await expect(page.locator(".snowball li .snowball-main strong", { hasText: `${Number(single).toLocaleString("en-US", { minimumFractionDigits: 2 })}` })).toHaveCount(1);

    const snapshot = await openModal(page, "#balanceSnapshotModal");
    const fields = snapshot.locator("input[name^='debt_']");
    expect(await fields.count()).toBeGreaterThan(0);
    const cents = String(Date.now() % 100).padStart(2, "0");
    await fields.first().fill(`1300.${cents}`);
    await submitWithConfirm(page, snapshot.locator("form"));
    await expect(page.locator(".snowball li .snowball-main strong", { hasText: `$1,300.${cents}` })).toHaveCount(1);
  });

  test("edit card details and note", async ({ page }, testInfo) => {
    const note = `Promo APR ends soon ${uid(testInfo)}`;
    await openPage(page, "/debts");
    const card = page.locator(".snowball li").first();
    await card.locator("button", { hasText: "Details" }).click();
    const modal = page.locator(".modal.show");
    await expect(modal).toHaveClass(/modal-visible/);
    await modal.locator("[name=note]").fill(note);
    await modal.locator("[name=paymentDueDay]").fill("15");
    await submitWithConfirm(page, modal.locator("form"));
    await expect(page.locator(".debt-note p", { hasText: note })).toBeVisible();
  });

  test("add a new card and delete it", async ({ page }, testInfo) => {
    const name = `Store Card ${uid(testInfo)}`;
    await openPage(page, "/debts");
    const modal = await openModal(page, "#addDebtModal");
    await modal.locator("[name=name]").fill(name);
    await modal.locator("[name=balance]").fill("310.00");
    await modal.locator("[name=creditLimit]").fill("1000.00");
    await modal.locator("[name=apr]").fill("27.99");
    await modal.locator("[name=minimumPayment]").fill("35.00");
    await modal.locator("[name=paymentDueDay]").fill("9");
    await modal.locator("[name=statementCloseDay]").fill("13");
    await submitWithConfirm(page, modal.locator("form"));
    const item = page.locator(".snowball li").filter({ hasText: name });
    await expect(item).toHaveCount(1);
    await submitWithConfirm(page, item.locator("form"));
    await expect(page.locator(".snowball li").filter({ hasText: name })).toHaveCount(0);
  });
});

test.describe("Cashflow: income, spending, payday", () => {
  test("add, edit, and delete income", async ({ page }, testInfo) => {
    const label = `Side gig ${uid(testInfo)}`;
    await openPage(page, "/cashflow");
    const add = await openModal(page, "#addIncomeModal");
    await add.locator("[name=label]").fill(label);
    await add.locator("[name=amount]").fill("320.00");
    await add.locator("[name=entryDate]").fill(todayKey());
    await submitWithConfirm(page, add.locator("form"));
    await expect(page.locator(".notice").filter({ hasText: "Cashflow entry saved." })).toBeVisible();

    const row = page.locator(".ledger > div").filter({ hasText: label });
    await expect(row).toContainText("$320.00");
    await row.locator("button", { hasText: "Edit" }).click();
    const edit = page.locator(".modal.show");
    await expect(edit).toHaveClass(/modal-visible/);
    await edit.locator("form[action$='/update'] [name=amount]").fill("350.00");
    await submitWithConfirm(page, edit.locator("form[action$='/update']"));
    await expect(row).toContainText("$350.00");

    await row.locator("button", { hasText: "Edit" }).click();
    const again = page.locator(".modal.show");
    await expect(again).toHaveClass(/modal-visible/);
    await submitWithConfirm(page, again.locator("form[action$='/delete']"));
    await expect(page.locator(".ledger > div").filter({ hasText: label })).toHaveCount(0);
  });

  test("add, edit, and delete spending", async ({ page }, testInfo) => {
    const label = `Concert ${uid(testInfo)}`;
    await openPage(page, "/cashflow");
    const add = await openModal(page, "#addSpendingInline");
    await add.locator("[name=label]").fill(label);
    await add.locator("[name=amount]").fill("85.00");
    await add.locator("[name=entryDate]").fill(todayKey());
    await submitWithConfirm(page, add.locator("form"));

    const row = page.locator(".cashflow-table-row").filter({ hasText: label });
    await expect(row).toContainText("$85.00");
    await row.locator("button", { hasText: "Edit" }).click();
    const edit = page.locator(".modal.show");
    await expect(edit).toHaveClass(/modal-visible/);
    await edit.locator("form[action$='/update'] [name=amount]").fill("90.00");
    await submitWithConfirm(page, edit.locator("form[action$='/update']"));
    await expect(row).toContainText("$90.00");

    await row.locator("button", { hasText: "Edit" }).click();
    const again = page.locator(".modal.show");
    await expect(again).toHaveClass(/modal-visible/);
    await submitWithConfirm(page, again.locator("form[action$='/delete']"));
    await expect(page.locator(".cashflow-table-row").filter({ hasText: label })).toHaveCount(0);
  });

  test("save the payday rhythm", async ({ page }) => {
    await openPage(page, "/cashflow?month=2026-02");
    const modal = await openModal(page, "#incomeSetupModal");
    await modal.locator("[name=frequency]").selectOption("monthly");
    await modal.locator("[name=payDay]").fill("15");
    await submitDirect(page, modal.locator("form"));
    expect(monthOf(page.url())).toBe("2026-02");
    await expect(page.locator(".notice").filter({ hasText: "Cashflow entry saved." })).toBeVisible();
  });
});

test.describe("Vehicle: payoff, mileage, payments, profile", () => {
  test("payment day setup saves when prompted", async ({ page }) => {
    await page.goto("/vehicle");
    await page.waitForTimeout(400);
    const setup = page.locator("#vehicleSetupModal");
    test.skip(!(await setup.count()) || !(await setup.evaluate((element) => element.classList.contains("show"))), "payment day already configured");
    await setup.locator("[name=paymentDay]").fill("16");
    await submitDirect(page, setup.locator("form"));
    await expect(page.locator(".notice").filter({ hasText: "Vehicle loan update saved." })).toBeVisible();
  });

  test("update payoff balance and mileage", async ({ page }) => {
    await openPage(page, "/vehicle?month=2026-01");
    const balance = page.locator("form[action='/vehicle/balance']");
    await balance.locator("[name=balance]").fill("15990.00");
    await balance.locator("[name=balanceDate]").fill(todayKey());
    await submitWithConfirm(page, balance);
    expect(monthOf(page.url())).toBe("2026-01");
    await expect(page.locator(".notice").filter({ hasText: "Vehicle loan update saved." })).toBeVisible();

    const mileage = await openModal(page, "#vehicleMileageModal");
    await mileage.locator("[name=currentMileage]").fill("40125");
    await submitWithConfirm(page, mileage.locator("form"));
    await expect(page.locator(".notice").filter({ hasText: "Vehicle loan update saved." })).toBeVisible();
  });

  test("add, edit, and delete a vehicle payment", async ({ page }, testInfo) => {
    const note = `Extra principal ${uid(testInfo)}`;
    await openPage(page, "/vehicle");
    const form = page.locator("form[action='/vehicle/payments']");
    await form.locator("[name=amount]").fill("150.00");
    await form.locator("[name=paymentDate]").fill(todayKey());
    await form.locator("[name=status]").selectOption("completed");
    await form.locator("[name=principal]").fill("150.00");
    await form.locator("[name=note]").fill(note);
    await submitWithConfirm(page, form);

    const row = page.locator(".timeline-row").filter({ hasText: note });
    await expect(row).toContainText("$150.00");
    await row.locator("button", { hasText: "Edit" }).click();
    const edit = page.locator(".modal.show");
    await expect(edit).toHaveClass(/modal-visible/);
    await edit.locator("form[action$='/update'] [name=amount]").fill("175.00");
    await submitWithConfirm(page, edit.locator("form[action$='/update']"));
    await expect(row).toContainText("$175.00");

    await row.locator("button", { hasText: "Edit" }).click();
    const again = page.locator(".modal.show");
    await expect(again).toHaveClass(/modal-visible/);
    await submitWithConfirm(page, again.locator("form[action$='/delete']"));
    await expect(page.locator(".timeline-row").filter({ hasText: note })).toHaveCount(0);
  });

  test("update vehicle ownership details", async ({ page }) => {
    await openPage(page, "/vehicle");
    const modal = await openModal(page, "#vehicleProfileModal");
    await modal.locator("[name=nextServiceMileage]").fill("45000");
    await modal.locator("[name=coveredUntilNote]").fill("Powertrain coverage through 60,000 miles.");
    await submitWithConfirm(page, modal.locator("form"));
    await expect(page.locator(".notice").filter({ hasText: "Vehicle loan update saved." })).toBeVisible();
  });
});

test.describe("component settings", () => {
  test("hiding and restoring a dashboard section persists", async ({ page }) => {
    await openPage(page, "/debts");
    const modal = await openModal(page, "#componentSettingsModal");
    const ledger = modal.locator("input[value=ledger]");
    await ledger.uncheck();
    await Promise.all([page.waitForURL(/\/debts\?month=/), modal.locator("button[type=submit]").click()]);
    await closeAutoModals(page);
    await expect(page.locator(".debt-ledger-row")).toHaveCount(0);
    const reopened = await openModal(page, "#componentSettingsModal");
    await expect(reopened.locator("input[value=ledger]")).not.toBeChecked();
    await reopened.locator("input[value=ledger]").check();
    await Promise.all([page.waitForURL(/\/debts\?month=/), reopened.locator("button[type=submit]").click()]);
    await closeAutoModals(page);
    const final = await openModal(page, "#componentSettingsModal");
    await expect(final.locator("input[value=ledger]")).toBeChecked();
  });
});
