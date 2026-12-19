import { test, expect, openPage } from "./fixtures.js";

// The fixture already fails any test that logs a CSP violation, so these also prove
// ApexCharts runs under style-src 'self' and script-src 'self'.

test("Focus draws the debt-free trail and cash flow charts", async ({ page }) => {
  await openPage(page, "/");
  await expect(page.locator("[data-chart='trail'] svg.apexcharts-svg")).toBeVisible();
  await expect(page.locator("[data-chart='cashflow'] .apexcharts-bar-area")).toHaveCount(12);
  await expect(page.locator(".milestone-strip [data-milestone]")).toHaveCount(4);
});

test("payoff planner recomputes when the strategy or extra payment changes", async ({ page }) => {
  await openPage(page, "/debts");
  const debtFree = page.locator(".planner-stats [data-payoff-stat='debtFree']");
  await expect(page.locator("[data-chart='payoff'] svg.apexcharts-svg")).toBeVisible();
  const extra = page.locator("[data-payoff-extra]");
  const savedResponse = () => page.waitForResponse((response) => response.url().endsWith("/settings/payoff") && response.ok());

  // The e2e server is shared, so start from a known plan: avalanche with no extra payment.
  if ((await page.locator("[data-payoff-strategy='avalanche']").getAttribute("aria-pressed")) !== "true" || (await extra.inputValue()) !== "0") {
    const reset = savedResponse();
    await page.locator("[data-payoff-strategy='avalanche']").click();
    await extra.fill("0");
    await reset;
  }
  const before = await debtFree.textContent();

  let saved = savedResponse();
  await extra.fill("400");
  await expect(debtFree).not.toHaveText(before);
  await saved;

  const snowball = page.locator("[data-payoff-strategy='snowball']");
  saved = savedResponse();
  await snowball.click();
  await expect(snowball).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-payoff-strategy='avalanche']")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".milestone-table tbody tr").first()).toContainText("Discover it Cash Back");
  await saved;

  await openPage(page, "/debts");
  await expect(page.locator("[data-payoff-strategy='snowball']")).toHaveAttribute("aria-pressed", "true");
  await expect(extra).toHaveValue("400");

  saved = savedResponse();
  await page.locator("[data-payoff-strategy='avalanche']").click();
  await extra.fill("0");
  await saved;
});

test("Cashflow and Vehicle charts render and follow the theme", async ({ page }) => {
  await openPage(page, "/cashflow");
  await expect(page.locator("[data-chart='breakdown'] .apexcharts-pie")).toBeVisible();
  await page.locator(".chart-table > summary").first().click();
  await expect(page.locator(".chart-table table").first()).toBeVisible();
  const fill = () => page.locator("[data-chart='cashflow'] .apexcharts-bar-area").first().getAttribute("fill");
  const lightFill = await fill();
  await page.locator("[data-theme-toggle]").click();
  await expect.poll(fill).not.toBe(lightFill);

  await openPage(page, "/vehicle");
  await expect(page.locator("[data-chart='vehicle'] svg.apexcharts-svg")).toBeVisible();
});

test("FAQ tabs switch with the mouse, the keyboard, and a hash link", async ({ page }) => {
  await openPage(page, "/faq");
  const panel = (id) => page.locator(`#${id}`);
  await expect(panel("faq-start")).toBeVisible();
  await expect(panel("faq-debt")).toBeHidden();

  await page.getByRole("tab", { name: "Debt" }).click();
  await expect(panel("faq-debt")).toBeVisible();
  await expect(panel("faq-start")).toBeHidden();
  expect(new URL(page.url()).hash).toBe("#faq-debt");

  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "Cashflow" })).toBeFocused();
  await expect(page.getByRole("tab", { name: "Cashflow" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("End");
  await expect(panel("faq-privacy")).toBeVisible();

  // A fresh document load (not a same-page hash change) with the hash already set.
  await openPage(page, "/faq?from=link#faq-vehicle");
  await expect(panel("faq-vehicle")).toBeVisible();
  await expect(panel("faq-start")).toBeHidden();
});
