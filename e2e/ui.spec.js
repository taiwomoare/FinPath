import { test, expect, openPage, closeAutoModals } from "./fixtures.js";

test("theme toggle switches day/night and survives a reload", async ({ page }) => {
  await openPage(page, "/");
  const html = page.locator("html");
  const initial = await html.getAttribute("data-theme");
  const toggle = page.locator("[data-theme-toggle]");
  await toggle.click();
  const flipped = initial === "light" ? "dark" : "light";
  await expect(html).toHaveAttribute("data-theme", flipped);
  await expect(toggle).toHaveAttribute("aria-label", flipped === "dark" ? "Switch to light mode" : "Switch to dark mode");
  await page.reload();
  await closeAutoModals(page);
  await expect(html).toHaveAttribute("data-theme", flipped);
  await toggle.click();
  await expect(html).toHaveAttribute("data-theme", initial || "light");
});

test("hash links open their target modal on load", async ({ page }) => {
  await page.goto("/debts#addDebtModal");
  await expect(page.locator("#addDebtModal")).toHaveClass(/modal-visible/);
  await page.keyboard.press("Escape");
  await expect(page.locator(".modal.show")).toHaveCount(0);
});

test("focus moves into an opened modal and returns to the trigger on close", async ({ page }) => {
  await openPage(page, "/cashflow");
  const trigger = page.locator("[data-bs-target='#addIncomeModal']").filter({ visible: true }).first();
  await trigger.click();
  const modal = page.locator("#addIncomeModal");
  await expect(modal).toHaveClass(/modal-visible/);
  expect(await modal.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(modal).not.toHaveClass(/\bshow\b/);
  await expect(trigger).toBeFocused();
});

test.describe("smart alerts", () => {
  test.use({ keepToasts: true });

  test("dismissing a smart alert archives it across reloads", async ({ page }) => {
    await openPage(page, "/debts");
    const alerts = page.locator("[data-smart-alert]:not([hidden])");
    const count = await alerts.count();
    test.skip(count === 0, "no smart alerts in the current data");
    const toast = page.locator(".smart-toast.show");
    await expect(toast).toBeVisible({ timeout: 5000 });
    const title = (await toast.locator("strong").textContent()).trim();
    const alertId = await page.locator("[data-smart-alert]").evaluateAll((elements, wanted) => (
      elements.find((element) => element.dataset.alertTitle === wanted)?.dataset.alertId || ""
    ), title);
    expect(alertId).toBeTruthy();
    const dismissed = page.waitForResponse((response) => response.url().includes(`/alerts/${encodeURIComponent(alertId)}/dismiss`));
    await toast.locator("button", { hasText: "Dismiss" }).click();
    expect((await dismissed).ok()).toBe(true);
    await expect(page.locator(`[data-alert-id="${alertId}"]:not([hidden])`)).toHaveCount(0);

    await page.evaluate(() => window.localStorage.removeItem("finpath-smart-alert-archive"));
    await page.reload();
    await closeAutoModals(page);
    await expect(page.locator(`[data-alert-id="${alertId}"]`)).toHaveCount(0);
  });
});
