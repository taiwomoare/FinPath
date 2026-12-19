import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import request from "supertest";
import { createApp } from "../server.js";
import { addMonths, amortize, comparePayoff, projectPayoff } from "../public/payoff.js";

const folders = [];
const apps = [];
afterEach(() => {
  while (apps.length) {
    const app = apps.pop();
    app.locals.newsTimer?.stop?.();
    app.locals.store.close();
  }
  while (folders.length) rmSync(folders.pop(), { recursive: true, force: true });
});

function newApp() {
  const folder = mkdtempSync(join(tmpdir(), "finpath-charts-"));
  folders.push(folder);
  const app = createApp({
    dbPath: join(folder, "test.sqlite"),
    authentication: false,
    newsProvider: false,
    currentDate: () => new Date("2026-12-19T12:00:00"),
  });
  apps.push(app);
  return app;
}

function chartData(html) {
  const match = html.match(/<script type="application\/json" id="financeCharts">([\s\S]*?)<\/script>/);
  assert.ok(match, "page embeds chart data");
  return JSON.parse(match[1]);
}

const accounts = [
  { name: "High APR", balance_cents: 200000, apr: 29.99, minimum_payment_cents: 6000 },
  { name: "Small", balance_cents: 30000, apr: 12, minimum_payment_cents: 2500 },
  { name: "Zero APR", balance_cents: 60000, apr: 0, minimum_payment_cents: 5000 },
];

describe("payoff projection", () => {
  it("pays every debt off and orders targets by strategy", () => {
    const avalanche = projectPayoff(accounts, { strategy: "avalanche", extraCents: 10000 });
    const snowball = projectPayoff(accounts, { strategy: "snowball", extraCents: 10000 });
    assert.equal(avalanche.stalled, false);
    assert.equal(avalanche.months.at(-1).totalCents, 0);
    assert.ok(avalanche.totalInterestCents <= snowball.totalInterestCents, "avalanche never costs more interest");
    const payoffOf = (plan, name) => plan.debts.find((debt) => debt.name === name).payoffMonth;
    assert.ok(payoffOf(snowball, "Small") <= payoffOf(avalanche, "Small"), "snowball clears the smallest balance first");
  });

  it("shows the value of extra payments and rollover against minimums only", () => {
    const none = comparePayoff(accounts, { extraCents: 0 });
    const extra = comparePayoff(accounts, { extraCents: 20000 });
    assert.ok(none.interestSavedCents > 0, "rolling freed minimums forward already saves interest");
    assert.ok(extra.interestSavedCents > none.interestSavedCents);
    assert.ok(extra.plan.debtFreeMonth < none.plan.debtFreeMonth);
    assert.ok(extra.monthsSooner > 0);
  });

  it("flags plans whose payments never cover the interest", () => {
    const plan = projectPayoff([{ name: "Underwater", balance_cents: 1000000, apr: 30, minimum_payment_cents: 1000 }], { strategy: "minimums" });
    assert.equal(plan.stalled, true);
    assert.equal(plan.debtFreeMonth, null);
    assert.equal(projectPayoff([], {}).debtFreeMonth, 0, "no debt is already debt-free");
  });

  it("amortizes an installment loan and steps months across years", () => {
    const rows = amortize({ balanceCents: 1685000, apr: 6.39, paymentCents: 46218 });
    assert.equal(rows.at(-1).balanceCents, 0);
    assert.ok(rows.length - 1 >= 38 && rows.length - 1 <= 42);
    assert.equal(addMonths("2026-12", 1), "2027-01");
    assert.equal(addMonths("2026-01", -1), "2025-12");
  });
});

describe("chart pages", () => {
  it("embeds six months of cash flow and the payoff plan on Focus", async () => {
    const response = await request(newApp()).get("/?month=2026-12").expect(200);
    const data = chartData(response.text);
    assert.deepEqual(data.cashflow.months, ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
    assert.equal(data.cashflow.labels.at(-1), "Dec '26");
    assert.ok(data.cashflow.incomeCents.every((cents) => cents > 0), "the sample household has income every month");
    assert.equal(data.payoff.startMonth, "2026-12");
    assert.equal(data.payoff.accounts.length, 6);
    assert.match(response.text, /data-chart="trail"/);
    assert.match(response.text, /data-chart="cashflow"/);
    assert.match(response.text, /<script defer src="\/vendor\/apexcharts\.min\.js\?v=[a-f0-9]+"><\/script>/);
    assert.match(response.text, /<script type="module" src="\/charts\.js\?v=[a-f0-9]+"><\/script>/);
    assert.ok(response.text.indexOf("Debt-free trail") < response.text.indexOf("Income and bill breakdown"));
  });

  it("never lets embedded data close its script tag", async () => {
    const app = newApp();
    app.locals.store.addSpending({ label: "</script><script>alert(1)</script>", amountCents: 1200, date: "2026-12-05", note: "" });
    const response = await request(app).get("/cashflow?month=2026-12").expect(200);
    const block = response.text.match(/id="financeCharts">([\s\S]*?)<\/script>/)[1];
    assert.doesNotMatch(block, /<\/?script/i);
    assert.ok(chartData(response.text).breakdown.slices.length <= 6, "breakdown folds extra categories into Other");
  });

  it("renders the payoff planner and saves strategy and extra payment", async () => {
    const app = newApp();
    const page = await request(app).get("/debts").expect(200);
    const cookie = page.headers["set-cookie"][0].split(";")[0];
    const token = page.text.match(/name="csrf-token" content="([a-f0-9]{64})"/)[1];
    assert.match(page.text, /Saved vs\. minimums only/);
    assert.match(page.text, /data-payoff-extra/);

    await request(app).post("/settings/payoff").set("Cookie", cookie).type("form").send({ strategy: "snowball", extra: "250" }).expect(403);
    const saved = await request(app).post("/settings/payoff").set("Cookie", cookie).type("form")
      .send({ _csrf: token, strategy: "snowball", extra: "250.00" }).expect(200);
    assert.deepEqual(saved.body, { ok: true, strategy: "snowball", extraCents: 25000 });
    await request(app).post("/settings/payoff").set("Cookie", cookie).type("form").send({ _csrf: token, strategy: "snowball", extra: "-5" }).expect(400);

    const data = chartData((await request(app).get("/debts")).text);
    assert.equal(data.payoff.strategy, "snowball");
    assert.equal(data.payoff.extraCents, 25000);
    assert.ok(data.payoff.summary.monthsSooner > 0);
  });

  it("projects the vehicle loan to payoff", async () => {
    const response = await request(newApp()).get("/vehicle").expect(200);
    const data = chartData(response.text);
    assert.equal(data.vehicle.projected[0].balanceCents, 1685000);
    assert.equal(data.vehicle.projected.at(-1).balanceCents, 0);
    assert.match(data.vehicle.payoffMonth, /^20\d\d-\d\d$/);
    assert.match(response.text, /Road to ownership/);
  });

  it("keeps new chart sections visible for dashboards saved before they existed", async () => {
    const app = newApp();
    app.locals.store.saveSetting("components.dashboard", "hero,allocation,debt");
    const response = await request(app).get("/").expect(200);
    assert.match(response.text, /data-chart="trail"/);
    assert.doesNotMatch(response.text, /Recent activity<\/h2>/);
  });

  it("serves ApexCharts and its styles from this server", async () => {
    const app = newApp();
    const script = await request(app).get("/vendor/apexcharts.min.js").expect(200);
    assert.match(script.headers["content-type"], /javascript/);
    const styles = await request(app).get("/vendor/apexcharts.css").expect(200);
    assert.match(styles.text, /\.apexcharts-legend/);
    assert.match(styles.headers["content-security-policy"], /script-src 'self'/);
  });
});

describe("FAQ", () => {
  it("renders tabbed help topics linked from the sidebar", async () => {
    const response = await request(newApp()).get("/faq?month=2026-12").expect(200);
    assert.match(response.text, /role="tablist" aria-label="Help topics"/);
    const tabs = response.text.match(/role="tab"/g) || [];
    const panels = response.text.match(/role="tabpanel"/g) || [];
    assert.equal(tabs.length, 8);
    assert.equal(panels.length, tabs.length);
    for (const [, controls] of response.text.matchAll(/aria-controls="([^"]+)"/g)) {
      assert.match(response.text, new RegExp(`id="${controls}" aria-labelledby=`), `${controls} panel exists`);
    }
    assert.match(response.text, /class="active" href="\/faq\?month=2026-12"/);
    assert.match(response.text, /Payoff planner chart/, "the customize tab lists real component names");
    assert.doesNotMatch(response.text, /data-chart=/, "the FAQ page loads no chart library");
  });
});
