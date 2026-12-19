import { test, expect, pages, openPage } from "./fixtures.js";

for (const entry of pages.filter((candidate) => candidate.path !== "/faq")) {
  test(`${entry.name}: every modal trigger opens a working dialog`, async ({ page }) => {
    await openPage(page, entry.path);
    // Expand collapsed panels so triggers inside them are exercised too.
    await page.evaluate(() => document.querySelectorAll("details").forEach((details) => { details.open = true; }));
    const targets = await page.locator("[data-bs-toggle='modal']").evaluateAll((elements) => Array.from(new Set(
      elements
        .filter((element) => element.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }))
        .map((element) => element.dataset.bsTarget),
    )));
    expect(targets.length, "page has modal triggers").toBeGreaterThan(0);

    for (const [index, target] of targets.entries()) {
      const modal = page.locator(target);
      await expect(modal, `${target} exists`).toHaveCount(1);
      const trigger = page.locator(`[data-bs-toggle='modal'][data-bs-target='${target}']`).filter({ visible: true }).first();
      await trigger.scrollIntoViewIfNeeded();
      await trigger.click();
      await expect(modal, `${target} opens`).toHaveClass(/modal-visible/);
      await expect(modal).toBeVisible();
      await expect(modal).toHaveAttribute("aria-modal", "true");
      await expect(page.locator(".modal-backdrop")).toHaveCount(1);

      const box = await modal.locator(".modal-dialog, .modal-content").first().boundingBox();
      const viewport = page.viewportSize();
      expect(box, `${target} dialog is laid out`).not.toBeNull();
      expect(box.x, `${target} fits horizontally`).toBeGreaterThanOrEqual(-1);
      expect(box.x + box.width, `${target} fits horizontally`).toBeLessThanOrEqual(viewport.width + 1);

      // Alternate the ways of closing so all three paths are covered.
      const way = index % 3;
      const closeButton = modal.locator("[data-bs-dismiss='modal']").filter({ visible: true }).first();
      if (way === 0 || !(await closeButton.count())) {
        await page.keyboard.press("Escape");
      } else if (way === 1) {
        await closeButton.click();
      } else {
        await page.mouse.click(4, viewport.height - 4);
      }
      await expect(modal, `${target} closes`).not.toHaveClass(/\bshow\b/);
      await expect(page.locator(".modal-backdrop")).toHaveCount(0);
      await expect(page.locator("body")).not.toHaveClass(/modal-open/);
    }
  });
}
