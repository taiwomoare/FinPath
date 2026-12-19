import { test, expect, pages, openPage, currentMonthKey } from "./fixtures.js";

test.describe("pages render cleanly", () => {
  for (const entry of pages) {
    test(`${entry.name} renders with navigation, header, and no horizontal overflow`, async ({ page }) => {
      await openPage(page, entry.path);
      await expect(page.locator(".site-header")).toBeVisible();
      await expect(page.locator("main")).toBeVisible();
      await expect(page.locator("h1").filter({ visible: true }).first()).toBeVisible();
      const navLinks = page.locator(".nav a");
      await expect(navLinks).toHaveCount(5);
      await expect(page.locator(".nav a.active")).toHaveCount(1);
      const monthInput = page.locator(".header-month input[type='month']");
      await expect(monthInput).toHaveValue(currentMonthKey());

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, "page does not scroll sideways").toBeLessThanOrEqual(1);

      const brokenImages = await page.evaluate(() => Array.from(document.images)
        .filter((image) => image.complete && image.naturalWidth === 0)
        .map((image) => image.src));
      expect(brokenImages).toEqual([]);
    });
  }

  test("primary navigation moves between every tab and keeps the month", async ({ page }) => {
    await openPage(page, "/?month=2026-03");
    for (const [label, path] of [["Debt", "/debts"], ["Cashflow", "/cashflow"], ["Vehicle", "/vehicle"], ["FAQ", "/faq"], ["Focus", "/"]]) {
      await page.locator(".nav a", { hasText: label }).click();
      await page.waitForURL((url) => url.pathname === path);
      expect(new URL(page.url()).searchParams.get("month")).toBe("2026-03");
      await expect(page.locator(".nav a.active")).toContainText(label);
      await page.keyboard.press("Escape");
    }
  });

  test("month selector changes the month in focus", async ({ page }) => {
    await openPage(page, "/debts");
    const field = page.locator(".header-month input[type='month']");
    await Promise.all([
      page.waitForURL(/month=2026-02/),
      field.evaluate((input) => {
        input.value = "2026-02";
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }),
    ]);
    await expect(field).toHaveValue("2026-02");
  });

  test("invalid month query falls back to the current month", async ({ page }) => {
    await openPage(page, "/cashflow?month=2026-13");
    await expect(page.locator(".header-month input[type='month']")).toHaveValue(currentMonthKey());
  });
});

test.describe("error pages", () => {
  test.use({ allowStatuses: [404] });

  test("unknown routes show the friendly 404 page", async ({ page }) => {
    const response = await page.goto("/definitely-not-a-page");
    expect(response.status()).toBe(404);
    await expect(page.locator("h1")).toBeVisible();
    await expect(page.locator("a[href^='/']").first()).toBeVisible();
    const brokenImages = await page.evaluate(() => Array.from(document.images)
      .filter((image) => image.complete && image.naturalWidth === 0).map((image) => image.src));
    expect(brokenImages).toEqual([]);
  });
});

test.describe("error pages for expired forms", () => {
  test.use({ allowStatuses: [403] });

  test("a POST without a CSRF token is refused with the expired-request page", async ({ page }) => {
    await openPage(page, "/");
    const status = await page.evaluate(async () => {
      const response = await fetch("/bills", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "name=x" });
      return response.status;
    });
    expect(status).toBe(403);
  });
});

test("health endpoint reports ok", async ({ request }) => {
  const response = await request.get("/health");
  expect(response.ok()).toBeTruthy();
  expect(await response.json()).toEqual({ status: "ok" });
});

test("security headers are present", async ({ request }) => {
  const response = await request.get("/login");
  const headers = response.headers();
  expect(headers["content-security-policy"]).toContain("script-src 'self'");
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["x-powered-by"]).toBeUndefined();
});
