import { test, expect, closeAutoModals } from "./fixtures.js";

test.describe("sign-in flow (localhost pass dev mode)", () => {
  test("login page offers the localhost pass and returns to the requested page", async ({ page }) => {
    await page.goto("/login?next=%2Fcashflow");
    await expect(page.locator("h1")).toHaveText(/sign in/i);
    const pass = page.locator("a", { hasText: "Use localhost pass" });
    await expect(pass).toBeVisible();
    await Promise.all([page.waitForURL((url) => url.pathname === "/cashflow"), pass.click()]);
    await closeAutoModals(page);
    await expect(page.locator(".nav a.active")).toContainText("Cashflow");
  });

  test("open redirects are refused", async ({ page }) => {
    await page.goto("/auth/local?next=%2F%2Fevil.example.com");
    expect(new URL(page.url()).origin).toBe(new URL(page.url()).origin);
    expect(new URL(page.url()).pathname).toBe("/");
    expect(new URL(page.url()).host).toMatch(/^localhost:/);
  });

  test("sign out returns to the login page", async ({ page }) => {
    await page.goto("/auth/local?next=%2F");
    await closeAutoModals(page);
    await Promise.all([
      page.waitForURL((url) => url.pathname === "/login"),
      page.locator(".logout-form button").click(),
    ]);
    await expect(page.locator("h1")).toHaveText(/sign in/i);
  });

  test("setup error message is explained", async ({ page }) => {
    await page.goto("/login?error=setup");
    await expect(page.locator(".notice.error").first()).toContainText(/not configured/i);
  });
});
