import { test, expect, openPage, openModal, closeAutoModals } from "./fixtures.js";

async function saveTrackingPeriod(page, modal) {
  await Promise.all([
    page.waitForURL(/periodSaved=1/),
    modal.getByRole("button", { name: "Save" }).click(),
  ]);
  await closeAutoModals(page);
}

test.describe("Cashflow: tracking period", () => {
  test("switch to pay cycles, move one cycle, then back to calendar months", async ({ page }, testInfo) => {
    // Cycle adjustments are kept per month, so each project uses its own year.
    const y = testInfo.project.name === "mobile" ? 2041 : 2031;
    const p = y - 1;
    const chip = page.locator(".period-chip");

    await openPage(page, `/cashflow?month=${y}-01`);
    await expect(chip).toHaveCount(0);

    let modal = await openModal(page, "#periodModal");
    await expect(modal.locator("[name=cycleDay]")).toBeHidden();
    await modal.locator("input[name=mode][value=cycle]").check({ force: true });
    await expect(modal.locator("[name=cycleDay]")).toBeVisible();
    await modal.locator("[name=cycleDay]").fill("23");
    await saveTrackingPeriod(page, modal);

    await expect(page.locator(".notice")).toContainText("Tracking period saved");
    await expect(chip).toHaveText(`Pay cycle: Dec 23 – Jan 22, ${y}`);

    // Paid two days early this time: move only this cycle's start.
    modal = await openModal(page, "#periodModal");
    await expect(modal.locator("[name=cycleStart]")).toHaveValue(`${p}-12-23`);
    await expect(modal.locator("[name=cycleEnd]")).toHaveValue(`${y}-01-22`);
    await modal.locator("[name=cycleStart]").fill(`${p}-12-21`);
    await saveTrackingPeriod(page, modal);
    await expect(chip).toHaveText(`Pay cycle: Dec 21 – Jan 22, ${y}`);

    // The cycle before it now ends the day before.
    await openPage(page, `/cashflow?month=${p}-12`);
    await expect(chip).toHaveText(`Pay cycle: Nov 23 – Dec 20, ${p}`);

    // A cycle that is too short is refused and nothing changes.
    modal = await openModal(page, "#periodModal");
    await modal.locator("[name=cycleEnd]").fill(`${p}-11-25`);
    await Promise.all([page.waitForURL(/error=period/), modal.getByRole("button", { name: "Save" }).click()]);
    await closeAutoModals(page);
    await expect(chip).toHaveText(`Pay cycle: Nov 23 – Dec 20, ${p}`);

    // Back to calendar months so other tests see the default.
    modal = await openModal(page, "#periodModal");
    await modal.locator("input[name=mode][value=calendar]").check({ force: true });
    await saveTrackingPeriod(page, modal);
    await expect(chip).toHaveCount(0);
  });
});
