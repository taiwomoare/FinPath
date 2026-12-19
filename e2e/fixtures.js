import { test as base, expect } from "@playwright/test";

export const pages = [
  { name: "Focus", path: "/", heading: /./ },
  { name: "Debt", path: "/debts" },
  { name: "Cashflow", path: "/cashflow" },
  { name: "Vehicle", path: "/vehicle" },
  { name: "FAQ", path: "/faq" },
];

/**
 * Every test gets a page that:
 *  - records console errors, uncaught exceptions, CSP violations, and failed same-origin requests,
 *    and fails the test if any occurred (opt out per status with `allowStatuses`);
 *  - marks today's evening expense reminder as already shown, so it can't pop up mid-test;
 *  - removes smart-alert toasts unless `keepToasts` is set, so timed toasts can't cover controls.
 */
export const test = base.extend({
  allowStatuses: [[], { option: true }],
  keepToasts: [false, { option: true }],
  problems: async ({}, use) => {
    await use([]);
  },
  page: async ({ page, allowStatuses, keepToasts, problems }, use, testInfo) => {
    await page.addInitScript(({ keep }) => {
      const now = new Date();
      const key = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      try { window.localStorage.setItem("finpath-expense-reminder-date", key); } catch {}
      document.addEventListener("securitypolicyviolation", (event) => {
        console.error(`CSP violation: ${event.violatedDirective} ${event.blockedURI}`);
      });
      if (!keep) {
        new MutationObserver(() => {
          document.querySelectorAll(".smart-toast").forEach((toast) => toast.remove());
        }).observe(document, { childList: true, subtree: true });
      }
    }, { keep: keepToasts });

    page.on("console", (message) => {
      if (message.type() !== "error") return;
      const text = message.text();
      const status = Number(text.match(/status of (\d{3})/)?.[1]);
      if (status && allowStatuses.includes(status)) return;
      problems.push(`console: ${text}`);
    });
    page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
    page.on("requestfailed", (request) => {
      const failure = request.failure()?.errorText || "";
      // Navigations that are superseded by a redirect/submit are reported as aborted; not a defect.
      if (/ERR_ABORTED|NS_BINDING_ABORTED/.test(failure)) return;
      problems.push(`requestfailed: ${request.method()} ${request.url()} ${failure}`);
    });
    page.on("response", (response) => {
      const url = new URL(response.url());
      if (url.origin !== new URL(testInfo.project.use.baseURL).origin) return;
      if (response.status() >= 400 && !allowStatuses.includes(response.status())) {
        problems.push(`http ${response.status()}: ${response.request().method()} ${url.pathname}${url.search}`);
      }
    });

    await use(page);
    expect(problems, "no console errors, CSP violations, or failed requests").toEqual([]);
  },
});

export { expect };

/** Waits for scripts to settle, then closes any modal the page opened on its own. */
export async function closeAutoModals(page) {
  await page.waitForLoadState("load");
  await page.waitForTimeout(350);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const open = page.locator(".modal.show");
    if (!(await open.count())) return;
    await page.keyboard.press("Escape");
    await expect(page.locator(".modal.show")).toHaveCount(0);
  }
}

export async function openPage(page, path) {
  const response = await page.goto(path);
  expect(response?.status(), `${path} responds`).toBeLessThan(400);
  await closeAutoModals(page);
  return response;
}

/** Opens a modal through its trigger and returns the modal locator. */
export async function openModal(page, target) {
  const trigger = page.locator(`[data-bs-toggle="modal"][data-bs-target="${target}"]`).filter({ visible: true }).first();
  await trigger.scrollIntoViewIfNeeded();
  await trigger.click();
  const modal = page.locator(target);
  await expect(modal).toHaveClass(/modal-visible/);
  await expect(modal).toBeVisible();
  return modal;
}

/** Submits a form guarded by data-confirm-message and approves the confirmation dialog. */
export async function submitWithConfirm(page, form, { button } = {}) {
  const submit = button || form.locator("button[type='submit'], button:not([type])").last();
  await submit.click();
  const confirm = page.locator("#confirmModal");
  await expect(confirm).toHaveClass(/modal-visible/);
  await Promise.all([
    page.waitForURL((url) => url.searchParams.has("saved") || url.searchParams.has("deleted") || url.searchParams.has("error")),
    confirm.locator("[data-confirm-submit]").click(),
  ]);
  await closeAutoModals(page);
}

/** Submits a form that saves without a confirmation dialog. */
export async function submitDirect(page, form) {
  await Promise.all([
    page.waitForURL((url) => url.searchParams.has("saved") || url.searchParams.has("error")),
    form.locator("button[type='submit'], button:not([type])").last().click(),
  ]);
  await closeAutoModals(page);
}

export function monthOf(url) {
  return new URL(url).searchParams.get("month");
}

export function currentMonthKey() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

export function todayKey() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}
