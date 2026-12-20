import express from "express";
import { rateLimit } from "express-rate-limit";
import multer from "multer";
import { renderFile } from "eta";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { openStore } from "./database.js";
import { createGoogleAuthentication } from "./auth.js";
import { issueCsrf, requireCsrf, securityHeaders } from "./security.js";
import { createNewsService } from "./news.js";
import { createPeriods, cycleOverrides, periodConfig, rangeLabel } from "./periods.js";
import { IMPORT_MAX_BYTES, IMPORT_MAX_ROWS, ImportError, UNCATEGORIZED, matchExisting, monthFromText, readSpendingFile, sampleCsv } from "./spending-import.js";
import { addMonths, amortize, comparePayoff } from "./public/payoff.js";

const here = dirname(fileURLToPath(import.meta.url));
const port = process.env.PORT ? Number(process.env.PORT) : 8000;
const dailyNewsRefreshHour = 4;

function currency(cents) {
  const value = Number.isFinite(cents) ? cents : 0;
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value / 100);
}

function icon(name, label = "") {
  const safeName = String(name).replace(/[^a-z0-9-]/gi, "");
  const safeLabel = String(label).replace(/"/g, "&quot;");
  return `<span class="ui-icon icon-${safeName}" ${safeLabel ? `role="img" aria-label="${safeLabel}"` : 'aria-hidden="true"'}></span>`;
}

function dateLabel(value) {
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`));
}

function monthLabel(value) {
  return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${value}-01T00:00:00Z`));
}

function monthKey(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

export function nextDailyNewsRefreshDelay(now = new Date(), hour = dailyNewsRefreshHour) {
  const runAt = new Date(now);
  runAt.setHours(hour, 0, 0, 0);
  if (runAt < now) runAt.setDate(runAt.getDate() + 1);
  return runAt.getTime() - now.getTime();
}

function scheduleDailyNewsRefresh(refresh, { now = () => new Date(), setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let timer = null;
  let startupTimer = null;
  let stopped = false;

  const scheduleNext = () => {
    if (stopped) return;
    timer = setTimer(async () => {
      try {
        await refresh();
      } finally {
        scheduleNext();
      }
    }, nextDailyNewsRefreshDelay(now()));
    if (timer && typeof timer.unref === "function") timer.unref();
  };

  startupTimer = setTimer(async () => {
    if (stopped) return;
    await refresh();
  }, 1500);
  if (startupTimer && typeof startupTimer.unref === "function") startupTimer.unref();

  scheduleNext();
  return {
    stop() {
      stopped = true;
      if (timer) clearTimer(timer);
      if (startupTimer) clearTimer(startupTimer);
    },
  };
}

function monthKeyInput(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}$/.test(value)) return null;
  const month = Number(value.slice(5, 7));
  return month >= 1 && month <= 12 ? value : null;
}

function percent(cents, total) {
  return total ? ((cents / total) * 100).toFixed(1) : "0.0";
}

function amount(bodyValue, { allowZero = false } = {}) {
  if (typeof bodyValue !== "string" || !/^\d{1,8}(\.\d{1,2})?$/.test(bodyValue.trim())) return null;
  const cents = Math.round(Number(bodyValue) * 100);
  if (!Number.isSafeInteger(cents) || cents > 10000000000 || (!allowZero && cents < 1)) return null;
  return cents;
}

function decimal(value, { maximum = 100 } = {}) {
  if (typeof value !== "string" || !/^\d{1,3}(\.\d{1,2})?$/.test(value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= maximum ? parsed : null;
}

function dayOfMonth(value) {
  const day = Number(value);
  return Number.isInteger(day) && day >= 1 && day <= 31 ? day : null;
}

function text(value, maximum = 80) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, maximum) : "";
}

function noteText(value, maximum = 1000) {
  if (value === undefined) return "";
  return typeof value === "string" && value.trim().length <= maximum ? value.trim() : null;
}

function date(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value ? null : value;
}

function identifier(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function alertIdentifier(value) {
  return typeof value === "string" && /^[a-z0-9][a-z0-9._:-]{0,119}$/i.test(value) ? value : "";
}

function mileage(value, { allowZero = true } = {}) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= (allowZero ? 0 : 1) && parsed <= 999999 ? parsed : null;
}

const importErrorMessages = {
  size: "That file is over 2 MB. Export a shorter date range or split it into two files.",
  type: "Choose a .csv or .xlsx file. Save older .xls files and Numbers sheets as .xlsx or CSV first.",
  empty: "That file has no rows to import.",
  rows: "That file has more than 2,000 rows. Split it into smaller files and import each one.",
  columns: "FinPath couldn't find Date, Description and Amount columns. Put those three headings in the first row and try again.",
  unreadable: "FinPath couldn't read that file. Open it in Excel, save it as .xlsx or CSV, and try again.",
  missing: "Choose a file to import first.",
  expired: "That import is no longer waiting for review. Upload the file again to start over.",
  nothing: "There was nothing new to import, so nothing changed.",
  gone: "That import was already undone.",
};

function returnMonth(value) {
  return monthKeyInput(value) || monthKey();
}

function frequency(value) {
  return ["weekly", "monthly", "quarterly", "annual"].includes(value) ? value : null;
}

function confirmation(req, res, next) {
  if (req.body.confirmed !== "yes") {
    const error = new Error("Please confirm this change before saving.");
    error.status = 400;
    error.title = "Confirmation needed";
    error.detail = "The app paused before saving because the confirmation step was not completed. Return to the dashboard and try again.";
    return next(error);
  }
  return next();
}

function dateKey(value) {
  const date = value instanceof Date ? value : new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function totals(store) {
  const debts = store.debts();
  const income = store.income();
  const spending = store.spending();
  const totalDebt = debts.reduce((sum, item) => sum + item.balance_cents, 0);
  const monthlyIncome = income.reduce((sum, item) => sum + item.amount_cents, 0);
  const monthlySpending = spending.reduce((sum, item) => sum + item.amount_cents, 0);
  const debtPayments = store.debtPaymentsTotal?.() ?? 0;
  return {
    debts,
    income,
    spending,
    totalDebt,
    monthlyIncome,
    monthlySpending,
    debtPayments,
    available: monthlyIncome - monthlySpending - debtPayments,
  };
}

function billMonthlyAmount(bill) {
  const multiplier = { weekly: 52 / 12, monthly: 1, quarterly: 1 / 3, annual: 1 / 12 }[bill.frequency];
  return Math.round(bill.amount_cents * multiplier);
}

function billTrendData({ bills, history, statements, focusMonth }) {
  const months = Array.from(new Set([
    ...statements.map((statement) => statement.month_key),
    focusMonth,
  ])).sort();
  const historyByBill = history.reduce((map, entry) => {
    if (!map.has(entry.bill_id)) map.set(entry.bill_id, new Map());
    map.get(entry.bill_id).set(entry.month_key, entry.amount_cents);
    return map;
  }, new Map());
  return bills.reduce((map, bill) => {
    const billHistory = historyByBill.get(bill.id) || new Map();
    const points = months.map((monthKey) => ({
      monthKey,
      amountCents: billHistory.get(monthKey) ?? bill.amount_cents,
    }));
    const amounts = points.map((point) => point.amountCents);
    const min = amounts.length ? Math.min(...amounts) : 0;
    const max = amounts.length ? Math.max(...amounts) : 0;
    const range = Math.max(max - min, 1);
    const chartPoints = points.map((point, index) => {
      const x = points.length === 1 ? 50 : (index / (points.length - 1)) * 100;
      const y = max === min ? 52 : 88 - ((point.amountCents - min) / range) * 72;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(" ");
    map[bill.id] = {
      points,
      chartPoints,
      minAmountCents: min,
      maxAmountCents: max,
      changedByCents: points.length > 1 ? points.at(-1).amountCents - points[0].amountCents : 0,
    };
    return map;
  }, {});
}

function shortMonth(monthKey) {
  return new Intl.DateTimeFormat("en-US", { month: "short", year: "2-digit", timeZone: "UTC" })
    .format(new Date(`${monthKey}-01T00:00:00Z`))
    .replace(" ", " '");
}

function sumByMonth(entries, dateField, keys, periodOf = (value) => value.slice(0, 7)) {
  const totalsByMonth = new Map(keys.map((key) => [key, 0]));
  for (const entry of entries) {
    const key = entry[dateField] ? periodOf(String(entry[dateField])) : "";
    if (totalsByMonth.has(key)) totalsByMonth.set(key, totalsByMonth.get(key) + entry.amount_cents);
  }
  return keys.map((key) => totalsByMonth.get(key));
}

// Income against spending for the months leading up to (and including) the focus month.
function cashflowChart(income, spending, focusMonth, count = 6, periodOf = undefined) {
  const keys = Array.from({ length: count }, (_, index) => addMonths(focusMonth, index - (count - 1)));
  const incomeCents = sumByMonth(income, "entry_date", keys, periodOf);
  const spendingCents = sumByMonth(spending, "entry_date", keys, periodOf);
  return {
    months: keys,
    labels: keys.map(shortMonth),
    incomeCents,
    spendingCents,
    netCents: keys.map((_, index) => incomeCents[index] - spendingCents[index]),
  };
}

// The focus month's spending by category: the five largest, then everything else as "Other".
function spendingBreakdown(spending) {
  const byCategory = spending.reduce((map, entry) => map.set(entry.category, (map.get(entry.category) || 0) + entry.amount_cents), new Map());
  const sorted = Array.from(byCategory, ([label, amountCents]) => ({ label, amountCents }))
    .filter((item) => item.amountCents > 0)
    .sort((left, right) => right.amountCents - left.amountCents || left.label.localeCompare(right.label));
  const top = sorted.slice(0, 5);
  const rest = sorted.slice(5).reduce((sum, item) => sum + item.amountCents, 0);
  const slices = rest > 0 ? top.concat([{ label: "Other", amountCents: rest, other: true }]) : top;
  const totalCents = sorted.reduce((sum, item) => sum + item.amountCents, 0);
  return {
    totalCents,
    slices: slices.map((slice) => ({ ...slice, percent: totalCents ? ((slice.amountCents / totalCents) * 100).toFixed(1) : "0.0" })),
  };
}

function payoffPreferences(settings) {
  const strategy = settings["payoff.strategy"] === "snowball" ? "snowball" : "avalanche";
  const extraCents = Number.parseInt(settings["payoff.extra_cents"] || "0", 10);
  return { strategy, extraCents: Number.isSafeInteger(extraCents) && extraCents > 0 ? extraCents : 0 };
}

// Everything the payoff charts need; the browser re-runs the same projection when inputs change.
function payoffChart(debts, startMonth, preferences) {
  const accounts = debts
    .filter((debt) => debt.balance_cents > 0)
    .map((debt) => ({ name: debt.name, balance_cents: debt.balance_cents, apr: debt.apr, minimum_payment_cents: debt.minimum_payment_cents }));
  const comparison = comparePayoff(accounts, preferences);
  const monthOf = (offset) => (offset === null ? null : addMonths(startMonth, offset));
  return {
    startMonth,
    accounts,
    ...preferences,
    summary: {
      totalCents: comparison.plan.startTotalCents,
      debtFreeMonth: monthOf(comparison.plan.debtFreeMonth),
      monthsToDebtFree: comparison.plan.debtFreeMonth,
      totalInterestCents: comparison.plan.totalInterestCents,
      interestSavedCents: comparison.interestSavedCents,
      monthsSooner: comparison.monthsSooner,
      stalled: comparison.plan.stalled,
      minimumsCents: accounts.reduce((sum, debt) => sum + debt.minimum_payment_cents, 0),
    },
    milestones: comparison.plan.debts
      .map((debt, index) => ({ ...debt, balanceCents: accounts[index].balance_cents, payoffMonthKey: monthOf(debt.payoffMonth) }))
      .sort((left, right) => (left.payoffMonth ?? Infinity) - (right.payoffMonth ?? Infinity) || left.name.localeCompare(right.name)),
  };
}

// Recorded balances, then the amortized path to payoff at the current payment.
function vehicleChart(vehicle, balanceTrend) {
  const startMonth = String(vehicle.balance_as_of || "").slice(0, 7);
  const recorded = balanceTrend.rows
    .filter((row) => row.monthKey < startMonth)
    .map((row) => ({ month: row.monthKey, balanceCents: row.amountCents }));
  const schedule = startMonth ? amortize({ balanceCents: vehicle.balance_cents, apr: vehicle.apr, paymentCents: vehicle.monthly_payment_cents }) : [];
  const paidOff = schedule.length > 1 && schedule.at(-1).balanceCents === 0;
  return {
    startMonth,
    recorded,
    projected: schedule.map((row) => ({ month: addMonths(startMonth, row.month), balanceCents: row.balanceCents })),
    payoffMonth: paidOff ? addMonths(startMonth, schedule.length - 1) : null,
    interestLeftCents: schedule.reduce((sum, row) => sum + row.interestCents, 0),
  };
}

// JSON for a <script type="application/json"> block: "<" is escaped so data can never close the tag.
function jsonForScript(value) {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

function monthChangeData(entries, { dateKey = "date", amountKey = "amount_cents", mode = "sum", reduction = false, periodOf = (value) => value.slice(0, 7) } = {}) {
  const byMonth = entries
    .filter((entry) => entry[dateKey] && Number.isFinite(entry[amountKey]))
    .reduce((map, entry) => {
      const month = periodOf(entry[dateKey]);
      const current = map.get(month) || { monthKey: month, amountCents: 0, count: 0, latestDate: "" };
      if (mode === "latest") {
        if (!current.latestDate || entry[dateKey] >= current.latestDate) {
          current.amountCents = entry[amountKey];
          current.latestDate = entry[dateKey];
        }
      } else {
        current.amountCents += entry[amountKey];
        current.latestDate = current.latestDate && current.latestDate > entry[dateKey] ? current.latestDate : entry[dateKey];
      }
      current.count += 1;
      map.set(month, current);
      return map;
    }, new Map());
  const points = Array.from(byMonth.values()).sort((left, right) => left.monthKey.localeCompare(right.monthKey));
  const rows = points.map((point, index) => {
    const previous = points[index - 1];
    const rawChange = previous ? point.amountCents - previous.amountCents : 0;
    return {
      ...point,
      previousAmountCents: previous?.amountCents || null,
      changeCents: reduction ? -rawChange : rawChange,
    };
  });
  return {
    rows,
    latest: rows.at(-1) || null,
    previous: rows.length > 1 ? rows.at(-2) : null,
  };
}

function billsForMonth(bills, history, monthKey) {
  const amountsByBillId = history
    .filter((entry) => entry.month_key === monthKey)
    .reduce((map, entry) => map.set(entry.bill_id, entry.amount_cents), new Map());
  return bills.map((bill) => {
    if (!amountsByBillId.has(bill.id)) return bill;
    return {
      ...bill,
      current_amount_cents: bill.amount_cents,
      amount_cents: amountsByBillId.get(bill.id),
    };
  });
}

function cashflowLabel(value) {
  return String(value || "").trim().toLowerCase();
}

function spendingOutsideMonthlyBills(spending, bills) {
  const billNames = new Set(bills.map((bill) => cashflowLabel(bill.name)).filter(Boolean));
  return spending.reduce((sum, entry) => (
    billNames.has(cashflowLabel(entry.category)) ? sum : sum + entry.amount_cents
  ), 0);
}

function monthlyAllocation(monthlyIncome, bills) {
  // Light-theme hexes of the validated chart palette; the CSS series-* classes swap in dark steps.
  const colors = ["#17784a", "#ee8a4a", "#3a6fc4", "#d9a21b", "#8459b8", "#d64545"];
  const otherColor = "#9aaba0";
  const availableColor = "#c5d8ca";
  const billSlices = bills
    .map((bill) => ({ id: bill.id, label: bill.name, amountCents: billMonthlyAmount(bill), type: "bill" }))
    .filter((item) => item.amountCents > 0)
    .sort((left, right) => right.amountCents - left.amountCents);
  const billsTotal = billSlices.reduce((sum, item) => sum + item.amountCents, 0);
  const available = monthlyIncome - billsTotal;
  const total = Math.max(monthlyIncome, billsTotal, 1);
  const slices = billSlices.concat([{ label: available >= 0 ? "Available" : "Shortfall", amountCents: Math.max(available, 0), type: "summary" }]);
  let offset = 0;
  return {
    total,
    billsTotal,
    available,
    slices: slices.map((slice, index) => {
      const percentValue = (slice.amountCents / total) * 100;
      const entry = {
        ...slice,
        color: slice.type === "summary" ? availableColor : colors[index] || otherColor,
        series: slice.type === "summary" ? "series-available" : index < colors.length ? `series-${index + 1}` : "series-other",
        percent: percentValue.toFixed(1),
        dash: `${percentValue} ${100 - percentValue}`,
        offset: String(-offset),
      };
      offset += percentValue;
      return entry;
    }),
  };
}

function billEntry(body) {
  const dueDay = Number(body.dueDay);
  const entry = {
    name: text(body.name, 60),
    category: text(body.category, 40),
    amountCents: amount(body.amount),
    dueDay: Number.isInteger(dueDay) && dueDay >= 1 && dueDay <= 31 ? dueDay : null,
    frequency: frequency(body.frequency),
    autopay: body.autopay === "1" ? 1 : 0,
    note: text(body.note, 100),
  };
  return entry.name && entry.category && entry.amountCents && entry.dueDay && entry.frequency ? entry : null;
}

function statementEntry(body) {
  const statementMonth = monthKeyInput(body.monthKey);
  const entry = {
    monthKey: statementMonth,
    previousBalanceCents: amount(body.previousBalance || "0", { allowZero: true }),
    previousBalanceAsOf: date(body.previousBalanceAsOf) || (statementMonth ? `${statementMonth}-01` : null),
    incomeCents: amount(body.income, { allowZero: true }),
    vehicleBalanceCents: amount(body.vehicleBalance, { allowZero: true }),
    vehicleBalanceAsOf: date(body.vehicleBalanceAsOf),
    vehiclePaymentCents: amount(body.vehiclePayment, { allowZero: true }),
    note: text(body.note, 160),
  };
  return entry.monthKey && entry.previousBalanceCents !== null && entry.previousBalanceAsOf
    && entry.incomeCents !== null && entry.vehicleBalanceCents !== null
    && entry.vehicleBalanceAsOf && entry.vehiclePaymentCents !== null
    ? entry
    : null;
}

function debtProfileEntry(body) {
  const entry = {
    name: text(body.name, 50),
    creditLimitCents: amount(body.creditLimit || "0", { allowZero: true }),
    apr: decimal(body.apr || "0", { maximum: 99.99 }),
    minimumPaymentCents: amount(body.minimumPayment || "0", { allowZero: true }),
    paymentDueDay: dayOfMonth(body.paymentDueDay),
    statementCloseDay: dayOfMonth(body.statementCloseDay),
    autopay: body.autopay === "1" ? 1 : 0,
    note: noteText(body.note),
  };
  return entry.name && entry.creditLimitCents !== null && entry.apr !== null && entry.minimumPaymentCents !== null
    && entry.paymentDueDay && entry.statementCloseDay && entry.note !== null
    ? entry
    : null;
}

function vehicleProfileEntry(body) {
  const currentMileage = mileage(body.currentMileage);
  const warrantyMiles = mileage(body.warrantyMiles);
  const powertrainMiles = mileage(body.powertrainMiles);
  const serviceContractMiles = mileage(body.serviceContractMiles);
  const nextServiceMileage = mileage(body.nextServiceMileage);
  const nextServiceCostCents = amount(body.nextServiceCost || "0", { allowZero: true });
  const amountBorrowedCents = amount(body.amountBorrowed || "0", { allowZero: true });
  const monthlyPaymentCents = amount(body.monthlyPayment || "0", { allowZero: true });
  const scheduledInterestCents = amount(body.scheduledInterest || "0", { allowZero: true });
  const serviceContractCents = amount(body.serviceContract || "0", { allowZero: true });
  const gapInsuranceCents = amount(body.gapInsurance || "0", { allowZero: true });
  const glasscoatCents = amount(body.glasscoat || "0", { allowZero: true });
  const keyReplacementCents = amount(body.keyReplacement || "0", { allowZero: true });
  const serviceContractDeductibleCents = amount(body.serviceContractDeductible || "0", { allowZero: true });
  const glasscoatApplicationMileage = mileage(body.glasscoatApplicationMileage);
  const loanTermMonths = Number.parseInt(body.loanTermMonths || "0", 10);
  const basicWarrantyYears = Number.parseInt(body.basicWarrantyYears || "0", 10);
  const powertrainWarrantyYears = Number.parseInt(body.powertrainWarrantyYears || "0", 10);
  const serviceContractYears = Number.parseInt(body.serviceContractYears || "0", 10);
  const apr = decimal(body.apr || "0", { maximum: 99.99 });
  const maturityDate = date(body.maturityDate);
  if (currentMileage === null || warrantyMiles === null || powertrainMiles === null || serviceContractMiles === null
    || nextServiceMileage === null || nextServiceCostCents === null || amountBorrowedCents === null
    || monthlyPaymentCents === null || scheduledInterestCents === null || serviceContractCents === null
    || gapInsuranceCents === null || glasscoatCents === null || keyReplacementCents === null
    || serviceContractDeductibleCents === null || glasscoatApplicationMileage === null
    || !Number.isInteger(loanTermMonths) || loanTermMonths < 0
    || !Number.isInteger(basicWarrantyYears) || basicWarrantyYears < 0
    || !Number.isInteger(powertrainWarrantyYears) || powertrainWarrantyYears < 0
    || !Number.isInteger(serviceContractYears) || serviceContractYears < 0
    || apr === null || !maturityDate) return null;
  return {
    currentMileage,
    mileageAsOf: date(body.mileageAsOf) || "",
    warrantyMiles,
    warrantyEndDate: date(body.warrantyEndDate) || "",
    powertrainMiles,
    powertrainEndDate: date(body.powertrainEndDate) || "",
    nextServiceDate: date(body.nextServiceDate) || "",
    nextServiceMileage,
    nextServiceCostCents,
    financedModel: text(body.financedModel, 80),
    amountBorrowedCents,
    loanTermMonths,
    apr,
    monthlyPaymentCents,
    maturityDate,
    scheduledInterestCents,
    serviceContractCents,
    gapInsuranceCents,
    glasscoatCents,
    keyReplacementCents,
    vin: text(body.vin, 24),
    serviceContractProvider: text(body.serviceContractProvider, 90),
    serviceContractObligor: text(body.serviceContractObligor, 90),
    serviceContractPlan: text(body.serviceContractPlan, 60),
    serviceContractDeductibleCents,
    serviceContractContractDate: date(body.serviceContractContractDate) || "",
    serviceContractPlainEnglish: text(body.serviceContractPlainEnglish, 700),
    gapProvider: text(body.gapProvider, 90),
    gapPlainEnglish: text(body.gapPlainEnglish, 500),
    keyProvider: text(body.keyProvider, 90),
    keyContractDate: date(body.keyContractDate) || "",
    keyPlan: text(body.keyPlan, 60),
    keyVehicleType: text(body.keyVehicleType, 50),
    keyRoadsidePhone: text(body.keyRoadsidePhone, 24),
    keyAdminPhone: text(body.keyAdminPhone, 24),
    keyPlainEnglish: text(body.keyPlainEnglish, 600),
    glasscoatProvider: text(body.glasscoatProvider, 90),
    glasscoatAppliedDate: date(body.glasscoatAppliedDate) || "",
    glasscoatApplicationMileage,
    glasscoatWarrantyNumber: text(body.glasscoatWarrantyNumber, 50),
    glasscoatPlainEnglish: text(body.glasscoatPlainEnglish, 700),
    basicWarrantyYears,
    powertrainWarrantyYears,
    serviceContractYears,
    serviceContractMiles,
    coveredUntilNote: text(body.coveredUntilNote, 260),
    contractPlainEnglish: text(body.contractPlainEnglish, 520),
  };
}

function monthBillDate(monthKey, dueDay) {
  const [year, month] = monthKey.split("-").map(Number);
  const day = Math.min(dueDay, new Date(year, month, 0).getDate());
  return `${monthKey}-${String(day).padStart(2, "0")}`;
}

function daysBetween(left, right) {
  return Math.round((new Date(`${right}T00:00:00Z`) - new Date(`${left}T00:00:00Z`)) / 86400000);
}

function datedDay(monthKey, day) {
  const [year, month] = monthKey.split("-").map(Number);
  const clamped = Math.min(day, new Date(year, month, 0).getDate());
  return `${monthKey}-${String(clamped).padStart(2, "0")}`;
}

function weekdayAdjustedMonthDate(monthKey, day) {
  const [year, month] = monthKey.split("-").map(Number);
  const clamped = Math.min(day, new Date(year, month, 0).getDate());
  const date = new Date(Date.UTC(year, month - 1, clamped));
  const weekday = date.getUTCDay();
  if (weekday === 6) date.setUTCDate(date.getUTCDate() - 1);
  if (weekday === 0) date.setUTCDate(date.getUTCDate() - 2);
  return date.toISOString().slice(0, 10);
}

function lastWorkday(monthKey) {
  return weekdayAdjustedMonthDate(monthKey, 31);
}

function monthDuePrompt({ dueDate, currentDate, paid }) {
  const current = dateKey(currentDate);
  const daysUntil = daysBetween(current, dueDate);
  return {
    dueDate,
    daysUntil,
    status: paid ? "paid" : daysUntil < 0 ? "passed" : daysUntil === 0 ? "today" : "upcoming",
    shouldPrompt: !paid && daysUntil <= 0,
  };
}

function daysUntilOptional(currentDate, targetDate) {
  return targetDate ? daysBetween(dateKey(currentDate), targetDate) : null;
}

function vehicleProfileInsights(profile, currentDate) {
  const warrantyMilesLeft = profile.warranty_miles > 0 && profile.current_mileage > 0
    ? profile.warranty_miles - profile.current_mileage
    : null;
  const powertrainMilesLeft = profile.powertrain_miles > 0 && profile.current_mileage > 0
    ? profile.powertrain_miles - profile.current_mileage
    : null;
  const serviceMilesLeft = profile.next_service_mileage > 0 && profile.current_mileage > 0
    ? profile.next_service_mileage - profile.current_mileage
    : null;
  const warrantyDaysLeft = daysUntilOptional(currentDate, profile.warranty_end_date);
  const powertrainDaysLeft = daysUntilOptional(currentDate, profile.powertrain_end_date);
  const serviceDaysLeft = daysUntilOptional(currentDate, profile.next_service_date);
  return {
    warrantyMilesLeft,
    powertrainMilesLeft,
    serviceMilesLeft,
    warrantyDaysLeft,
    powertrainDaysLeft,
    serviceDaysLeft,
    needsContractSetup: !profile.current_mileage || !profile.mileage_as_of || !profile.next_service_date
      || !profile.contract_plain_english || !profile.amount_borrowed_cents || !profile.loan_term_months
      || !profile.service_contract_miles,
  };
}

function utilization(debt) {
  return debt.credit_limit_cents > 0 ? debt.balance_cents / debt.credit_limit_cents : 0;
}

function utilizationPayment(debt, targetRatio) {
  if (!debt.credit_limit_cents || debt.balance_cents <= 0) return 0;
  const targetBalance = Math.floor(debt.credit_limit_cents * targetRatio);
  return Math.max(debt.balance_cents - targetBalance, 0);
}

function realisticPayment(targetCents, spareCents, minimumCents = 0) {
  const spare = Math.max(spareCents || 0, 0);
  if (targetCents <= 0) return 0;
  if (spare <= 0) return minimumCents > 0 ? Math.min(minimumCents, targetCents) : 0;
  return Math.min(targetCents, spare);
}

function debtBalanceInsights(debts, debtActivity, monthlyCapacityCents = 0) {
  const paidByAccount = debtActivity
    .filter((entry) => entry.activity_type === "payment")
    .reduce((map, entry) => map.set(entry.account_id, (map.get(entry.account_id) || 0) + entry.amount_cents), new Map());
  const highestApr = Math.max(...debts.map((debt) => debt.apr), 0);
  const highestBalance = Math.max(...debts.map((debt) => debt.balance_cents), 1);
  return debts.map((debt) => {
    const paidCents = paidByAccount.get(debt.id) || 0;
    const startingSignal = debt.balance_cents + paidCents;
    const progress = startingSignal > 0 ? Math.min((paidCents / startingSignal) * 100, 100) : 100;
    const monthlyPayment = Math.max(monthlyCapacityCents, debt.minimum_payment_cents || 0);
    const monthsUntilPayoff = debt.balance_cents > 0 && monthlyPayment > 0
      ? Math.ceil(debt.balance_cents / monthlyPayment)
      : 0;
    return {
      ...debt,
      paidCents,
      progressPercent: progress.toFixed(0),
      monthsUntilPayoff,
      daysUntilPayoff: monthsUntilPayoff * 30,
      isHighestApr: debt.apr === highestApr && highestApr > 0,
      isHighestBalance: debt.balance_cents === highestBalance && debt.balance_cents > 0,
      balancePercent: ((debt.balance_cents / highestBalance) * 100).toFixed(1),
    };
  }).sort((left, right) => right.apr - left.apr || right.balance_cents - left.balance_cents || left.name.localeCompare(right.name));
}

function spareCopy(spareCents) {
  return spareCents > 0 ? `${currency(spareCents)} spare after bills` : "no tracked spare cash after bills";
}

function focusedIncomeCents(statement, incomeEntries) {
  const capturedIncome = incomeEntries.reduce((sum, item) => sum + item.amount_cents, 0);
  return capturedIncome > 0 ? capturedIncome : statement?.income_cents || 0;
}

function previousCapturedIncome(focusMonth, incomeEntries, statements) {
  const entriesByMonth = new Map();
  for (const entry of incomeEntries) {
    const key = entry.entry_date.slice(0, 7);
    if (key >= focusMonth) continue;
    const entries = entriesByMonth.get(key) || [];
    entries.push(entry);
    entriesByMonth.set(key, entries);
  }
  const statementsByMonth = new Map(statements.map((statement) => [statement.month_key, statement]));
  const previousMonths = new Set([
    ...entriesByMonth.keys(),
    ...statements.filter((statement) => statement.month_key < focusMonth).map((statement) => statement.month_key),
  ]);
  for (const month of Array.from(previousMonths).sort((left, right) => right.localeCompare(left))) {
    const incomeCents = focusedIncomeCents(statementsByMonth.get(month), entriesByMonth.get(month) || []);
    if (incomeCents > 0) return { month, incomeCents };
  }
  return null;
}

const componentOptions = {
  dashboard: [
    ["mobileSummary", "Mobile summary"],
    ["alerts", "Alerts"],
    ["news", "Daily news"],
    ["hero", "Key numbers"],
    ["trail", "Debt-free trail chart"],
    ["cashflowChart", "Cash flow chart"],
    ["priorities", "Priority cards"],
    ["allocation", "Income allocation"],
    ["captures", "Month captures"],
    ["statement", "Statement archive"],
    ["stats", "Debt highlights"],
    ["debt", "Balances by account"],
    ["activity", "Recent activity"],
    ["vehicle", "Vehicle ownership track"],
  ],
  debts: [
    ["alerts", "Alerts"],
    ["news", "Daily news"],
    ["kpis", "Debt KPIs"],
    ["planner", "Payoff planner chart"],
    ["progress", "Progress charts"],
    ["payment", "Payment form"],
    ["priority", "Payoff priority"],
    ["ledger", "Recent ledger"],
  ],
  cashflow: [
    ["kpis", "Cashflow KPIs"],
    ["charts", "Cash flow charts"],
    ["spending", "Spending history"],
    ["income", "Income history"],
    ["alerts", "Alerts"],
    ["news", "Daily news"],
  ],
  vehicle: [
    ["alerts", "Alerts"],
    ["news", "Daily news"],
    ["ownership", "Ownership cards"],
    ["balancePath", "Loan balance chart"],
    ["stats", "Vehicle stats"],
    ["addons", "Add-on review"],
    ["controls", "Payoff and payment forms"],
    ["timeline", "Payment timeline"],
  ],
};

// Components added after the first settings release; a saved list that predates them still shows them.
const laterComponents = new Set(["trail", "cashflowChart", "planner", "charts", "balancePath"]);

function componentPreferences(settings, tab) {
  const options = componentOptions[tab] || [];
  const saved = settings[`components.${tab}`];
  const knownSetting = settings[`components.${tab}.known`];
  const known = knownSetting ? new Set(knownSetting.split(",")) : null;
  const isNew = (id) => (known ? !known.has(id) : laterComponents.has(id));
  const visible = saved
    ? new Set(options.map(([id]) => id).filter((id) => saved.split(",").includes(id) || isNew(id)))
    : new Set(options.map(([id]) => id));
  return {
    tab,
    options: options.map(([id, label]) => ({ id, label, visible: visible.has(id) })),
    show(id) {
      return visible.has(id);
    },
  };
}

function smartAlerts({ debts, bills = [], billStatuses = [], focusMonth, currentDate, debtActivity = [], statement, showStatementModal = false, spareAfterBillsCents = 0 }) {
  const todayKey = dateKey(currentDate);
  const currentMonth = monthKey(currentDate);
  const alerts = [];
  const paidByAccount = debtActivity
    .filter((entry) => entry.activity_type === "payment")
    .reduce((map, entry) => map.set(entry.account_id, (map.get(entry.account_id) || 0) + entry.amount_cents), new Map());

  if (showStatementModal || (focusMonth === currentMonth && !statement)) {
    alerts.push({
      id: `statement-${focusMonth}`,
      severity: "critical",
      title: "Capture this month's opening cash",
      body: "Start with the real account balance before judging what income can safely cover.",
      actionHref: `/?month=${focusMonth}`,
      actionLabel: "Open setup",
    });
  }

  const missingProfile = debts.filter((debt) => !debt.credit_limit_cents || !debt.minimum_payment_cents || !debt.payment_due_day || !debt.statement_close_day);
  if (missingProfile.length) {
    alerts.push({
      id: `profile-${missingProfile.map((debt) => debt.id).join("-")}`,
      severity: "warning",
      title: "Finish card intelligence setup",
      body: `${missingProfile.length} card${missingProfile.length === 1 ? "" : "s"} need limit, APR, minimum, due date, and statement close date for smarter credit timing.`,
      actionHref: `/debts?month=${focusMonth}`,
      actionLabel: "Update cards",
      actionTarget: `#debtProfile${missingProfile[0].id}`,
      actionType: "profile",
      debtId: missingProfile[0].id,
    });
  }

  debts.filter((debt) => debt.balance_cents > 0).forEach((debt) => {
    const dueDate = datedDay(focusMonth, debt.payment_due_day || 1);
    const closeDate = datedDay(focusMonth, debt.statement_close_day || 1);
    const dueIn = daysBetween(todayKey, dueDate);
    const closeIn = daysBetween(todayKey, closeDate);
    const paid = paidByAccount.get(debt.id) || 0;
    const use = utilization(debt);
    const minimumGap = Math.max(debt.minimum_payment_cents - paid, 0);
    const below50Payment = utilizationPayment(debt, 0.5);
    const below30Payment = utilizationPayment(debt, 0.3);
    const suggestedUtilizationPayment = below50Payment > 0 ? below50Payment : below30Payment;
    const realisticUtilizationPayment = realisticPayment(suggestedUtilizationPayment, spareAfterBillsCents, minimumGap);

    if (focusMonth === currentMonth && dueIn >= 0 && dueIn <= 5 && minimumGap > 0 && !debt.autopay) {
      alerts.push({
        id: `due-${debt.id}-${dueDate}`,
        severity: dueIn <= 1 ? "critical" : "warning",
        title: `${debt.name} minimum is due ${dueIn === 0 ? "today" : `in ${dueIn} days`}`,
        body: `${currency(minimumGap)} minimum gap remains before ${dateLabel(dueDate)}. Budget check: ${spareCopy(spareAfterBillsCents)}. Protect this minimum first.`,
        actionHref: `/debts?month=${focusMonth}`,
        actionLabel: "Log payment",
        actionTarget: "#debtPaymentModal",
        actionType: "payment",
        debtId: debt.id,
        suggestedAmountCents: minimumGap,
      });
    }

    if (focusMonth === currentMonth && closeIn >= 0 && closeIn <= 5 && use >= 0.3) {
      alerts.push({
        id: `close-${debt.id}-${closeDate}`,
        severity: use >= 0.5 ? "critical" : "info",
        title: `${debt.name} statement closes ${closeIn === 0 ? "today" : `in ${closeIn} days`}`,
        body: `Current utilization is ${(use * 100).toFixed(1)}%. Suggested before close: ${currency(realisticUtilizationPayment)} with ${spareCopy(spareAfterBillsCents)}. Full utilization target: ${currency(suggestedUtilizationPayment || debt.minimum_payment_cents)}${below30Payment > 0 ? ` (${currency(below30Payment)} gets near 30%)` : ""}.`,
        actionHref: `/debts?month=${focusMonth}`,
        actionLabel: "Review card",
        actionTarget: `#debtProfile${debt.id}`,
        actionType: "profile",
        debtId: debt.id,
        suggestedAmountCents: realisticUtilizationPayment,
      });
    }

  });

  const dueBill = upcomingBills(bills, focusMonth, currentDate, billStatuses).find((bill) => bill.paymentStatus !== "paid" && bill.paymentStatus !== "ignored" && bill.daysUntil >= 0 && bill.daysUntil <= 3);
  if (dueBill) {
    alerts.push({
      id: `bill-${dueBill.id}-${focusMonth}`,
      severity: dueBill.daysUntil <= 1 ? "critical" : "warning",
      title: `${dueBill.name} bill is close`,
      body: `${currency(dueBill.amount_cents)} is due ${dueBill.daysUntil === 0 ? "today" : `in ${dueBill.daysUntil} days`}.`,
      actionHref: `/?month=${focusMonth}`,
      actionLabel: "See bills",
      actionTarget: "#upcomingBills",
      actionType: "bills",
    });
  }

  const order = { critical: 0, warning: 1, info: 2 };
  return alerts
    .sort((left, right) => order[left.severity] - order[right.severity] || left.title.localeCompare(right.title));
}

function cashflowSmartAlerts({ focusMonth, currentDate, income, spending, monthlyIncome, monthlySpending, debtPayments, available, incomeSetupMissing, incomeDueDate }) {
  const current = dateKey(currentDate);
  const currentMonth = monthKey(currentDate);
  const isCurrentMonth = focusMonth === currentMonth;
  const daysToPayday = incomeDueDate ? daysBetween(current, incomeDueDate) : null;
  const alerts = [];

  if (incomeSetupMissing) {
    alerts.push({
      id: `cashflow-payday-setup-${focusMonth}`,
      severity: "critical",
      title: "Set your payday rhythm",
      body: "Choose the day you usually get paid so FinPath can time paycheck celebrations, capture prompts, and month-end cash checks.",
      actionHref: `/cashflow?month=${focusMonth}`,
      actionLabel: "Set payday",
      actionTarget: "#incomeSetupModal",
      actionType: "profile",
    });
  } else if (!income.length && daysToPayday !== null && daysToPayday >= 0 && daysToPayday <= 5) {
    alerts.push({
      id: `cashflow-payday-window-${focusMonth}`,
      severity: daysToPayday <= 1 ? "critical" : "warning",
      title: `Payday is ${daysToPayday === 0 ? "today" : `in ${daysToPayday} days`}`,
      body: `When the deposit lands, capture it before planning extra debt payments. Expected workday-adjusted pay date: ${dateLabel(incomeDueDate)}.`,
      actionHref: `/cashflow?month=${focusMonth}`,
      actionLabel: "Capture income",
      actionTarget: "#addIncomeModal",
      actionType: "income",
    });
  }

  if (isCurrentMonth && !spending.length) {
    alerts.push({
      id: `cashflow-spend-sweep-${focusMonth}`,
      severity: "warning",
      title: "Do a quick expense sweep",
      body: "No expenses are captured yet for this month. A small daily sweep keeps the available margin from looking better than reality.",
      actionHref: `/cashflow?month=${focusMonth}`,
      actionLabel: "Add expense",
      actionTarget: "#addSpendingInline",
      actionType: "spending",
    });
  }

  if (available < 0) {
    alerts.push({
      id: `cashflow-shortfall-${focusMonth}`,
      severity: "critical",
      title: "Cashflow is underwater",
      body: `${currency(Math.abs(available))} more is tracked going out than coming in after debt payments. Review spending before adding new payoff moves.`,
      actionHref: `/cashflow?month=${focusMonth}`,
      actionLabel: "Review spend",
      actionTarget: "#addSpendingInline",
      actionType: "spending",
    });
  }

  if (monthlyIncome > 0 && monthlySpending > monthlyIncome * 0.7) {
    alerts.push({
      id: `cashflow-runway-${focusMonth}`,
      severity: "warning",
      title: "Spending is using most income",
      body: `Tracked spending is ${((monthlySpending / monthlyIncome) * 100).toFixed(1)}% of captured income. Look for one recurring cost to trim before month-end.`,
      actionHref: `/cashflow?month=${focusMonth}`,
      actionLabel: "Review table",
    });
  }

  const order = { critical: 0, warning: 1, info: 2 };
  return alerts.sort((left, right) => order[left.severity] - order[right.severity] || left.title.localeCompare(right.title));
}

function vehicleSmartAlerts({ vehicle, payments, focusMonth, currentDate, vehicleSetupMissing, vehicleDueDate, profile, profileInsights }) {
  const current = dateKey(currentDate);
  const vehicleName = profile?.financed_model || vehicle.name || "Vehicle";
  const daysToPayment = vehicleDueDate ? daysBetween(current, vehicleDueDate) : null;
  const completed = payments.filter((payment) => payment.status === "completed");
  const totalPrincipal = completed.reduce((sum, payment) => sum + payment.principal_cents, 0);
  const alerts = [];

  if (profileInsights?.needsContractSetup) {
    alerts.push({
      id: `vehicle-profile-setup-${focusMonth}`,
      severity: "warning",
      title: `Add ${vehicleName} contract and warranty facts`,
      body: "Pull the exact mileage limits, coverage dates, service-plan terms, and late-fee/prepayment language from your documents so reminders can be precise.",
      actionHref: `/vehicle?month=${focusMonth}`,
      actionLabel: "Add details",
      actionTarget: "#vehicleProfileModal",
      actionType: "profile",
    });
  }

  if (vehicleSetupMissing) {
    alerts.push({
      id: `vehicle-setup-${focusMonth}`,
      severity: "critical",
      title: `Set the ${vehicleName} due date`,
      body: "Save the payment day once so FinPath can remind you on due dates, past-due windows, and payoff snapshot checks.",
      actionHref: `/vehicle?month=${focusMonth}`,
      actionLabel: "Set date",
      actionTarget: "#vehicleSetupModal",
      actionType: "profile",
    });
  } else if (daysToPayment !== null && daysToPayment <= 7 && !completed.some((payment) => payment.payment_date >= vehicleDueDate)) {
    alerts.push({
      id: `vehicle-due-${focusMonth}`,
      severity: daysToPayment <= 0 ? "critical" : "warning",
      title: daysToPayment < 0 ? `${vehicleName} payment is past due` : `${vehicleName} payment due ${daysToPayment === 0 ? "today" : `in ${daysToPayment} days`}`,
      body: `${currency(vehicle.monthly_payment_cents)} is the tracked monthly payment. Capture it as completed when it clears so the payoff timeline stays current.`,
      actionHref: `/vehicle?month=${focusMonth}`,
      actionLabel: "Log payment",
      actionTarget: "#vehicleDueModal",
      actionType: "payment",
    });
  }

  if (completed.length && totalPrincipal === 0) {
    alerts.push({
      id: `vehicle-principal-${focusMonth}`,
      severity: "info",
      title: "Add principal applied",
      body: "You logged a completed payment, but principal is still $0.00. Adding the principal portion makes the payoff balance and progress feel real.",
      actionHref: `/vehicle?month=${focusMonth}`,
      actionLabel: "Edit payment",
    });
  }

  if (profileInsights?.serviceDaysLeft !== null && profileInsights?.serviceDaysLeft <= 30) {
    alerts.push({
      id: `vehicle-service-date-${focusMonth}`,
      severity: profileInsights.serviceDaysLeft <= 7 ? "critical" : "warning",
      title: profileInsights.serviceDaysLeft < 0 ? `${vehicleName} service date passed` : `${vehicleName} service due ${profileInsights.serviceDaysLeft === 0 ? "today" : `in ${profileInsights.serviceDaysLeft} days`}`,
      body: `${profile.next_service_cost_cents > 0 ? `${currency(profile.next_service_cost_cents)} estimated out-of-pocket. ` : ""}Confirm what warranty or maintenance coverage pays before scheduling.`,
      actionHref: `/vehicle?month=${focusMonth}`,
      actionLabel: "Review service",
      actionTarget: "#vehicleServiceModal",
      actionType: "service",
    });
  }

  if (profileInsights?.serviceMilesLeft !== null && profileInsights.serviceMilesLeft <= 750) {
    alerts.push({
      id: `vehicle-service-miles-${focusMonth}`,
      severity: profileInsights.serviceMilesLeft <= 0 ? "warning" : "info",
      title: profileInsights.serviceMilesLeft <= 0 ? "Service mileage reached" : `${profileInsights.serviceMilesLeft.toLocaleString()} miles until service`,
      body: "Update mileage after longer drives so service reminders stay tied to how you actually use the car.",
      actionHref: `/vehicle?month=${focusMonth}`,
      actionLabel: "Update mileage",
      actionTarget: "#vehicleProfileModal",
      actionType: "profile",
    });
  }

  if (profileInsights?.warrantyMilesLeft !== null && profileInsights.warrantyMilesLeft <= 5000) {
    alerts.push({
      id: `vehicle-warranty-miles-${focusMonth}`,
      severity: profileInsights.warrantyMilesLeft <= 1000 ? "warning" : "info",
      title: `${Math.max(profileInsights.warrantyMilesLeft, 0).toLocaleString()} warranty miles left`,
      body: "Before coverage tightens, list any noises, warning lights, leaks, or electronic issues you want inspected.",
      actionHref: `/vehicle?month=${focusMonth}`,
      actionLabel: "Review coverage",
      actionTarget: "#vehicleWarrantyModal",
      actionType: "profile",
    });
  }

  if (profileInsights?.warrantyDaysLeft !== null && profileInsights.warrantyDaysLeft <= 90) {
    alerts.push({
      id: `vehicle-warranty-date-${focusMonth}`,
      severity: profileInsights.warrantyDaysLeft <= 30 ? "warning" : "info",
      title: profileInsights.warrantyDaysLeft < 0 ? "Basic warranty date passed" : `Basic warranty ends in ${profileInsights.warrantyDaysLeft} days`,
      body: "Schedule a pre-expiration inspection and confirm which items are excluded from coverage.",
      actionHref: `/vehicle?month=${focusMonth}`,
      actionLabel: "Review warranty",
      actionTarget: "#vehicleWarrantyModal",
      actionType: "profile",
    });
  }

  const order = { critical: 0, warning: 1, info: 2 };
  return alerts.sort((left, right) => order[left.severity] - order[right.severity] || left.title.localeCompare(right.title));
}

function activeSmartAlerts(store, alerts, limit = 4) {
  const dismissed = new Set(store.dismissedSmartAlertIds?.() || []);
  return alerts.filter((alert) => alert.id && !dismissed.has(alert.id)).slice(0, limit);
}

function upcomingBills(bills, focusMonth, currentDate, billStatuses = []) {
  const currentKey = monthKey(currentDate);
  const anchor = focusMonth <= currentKey ? dateKey(currentDate) : `${focusMonth}-01`;
  const nowTime = currentDate instanceof Date ? currentDate.getTime() : new Date(currentDate).getTime();
  const statusByBill = new Map(billStatuses.map((entry) => [entry.bill_id, entry]));
  const upcoming = bills.map((bill) => {
    const dueDate = monthBillDate(focusMonth, bill.due_day);
    const daysUntil = Math.round((new Date(`${dueDate}T00:00:00Z`) - new Date(`${anchor}T00:00:00Z`)) / 86400000);
    const billStatus = statusByBill.get(bill.id);
    const ignoredActive = billStatus?.status === "ignored"
      && billStatus.ignored_until
      && new Date(billStatus.ignored_until).getTime() > nowTime;
    const paymentStatus = billStatus?.status === "paid" ? "paid" : ignoredActive ? "ignored" : "unpaid";
    return {
      ...bill,
      dueDate,
      daysUntil,
      paymentStatus,
      paidAt: billStatus?.paid_at || "",
      ignoredUntil: ignoredActive ? billStatus.ignored_until : "",
      monthlyAmountCents: billMonthlyAmount(bill),
      status: paymentStatus === "paid" ? "paid" : daysUntil < 0 ? "passed" : daysUntil === 0 ? "today" : daysUntil <= 7 ? "soon" : "upcoming",
      shouldPrompt: paymentStatus === "unpaid" && daysUntil <= 0,
    };
  });
  return upcoming
    .sort((left, right) => {
      if (left.shouldPrompt !== right.shouldPrompt) return left.shouldPrompt ? -1 : 1;
      if (left.paymentStatus !== right.paymentStatus) return left.paymentStatus === "paid" ? 1 : -1;
      return Math.abs(left.daysUntil) - Math.abs(right.daysUntil) || left.due_day - right.due_day;
    })
}

function monthCaptures({ income, spending, debtActivity, vehiclePayments }) {
  return [
    ...income.map((entry) => ({
      type: "Income",
      title: entry.source,
      date: entry.entry_date,
      amount_cents: entry.amount_cents,
      detail: entry.note || "Income received",
    })),
    ...spending.map((entry) => ({
      type: "Spend",
      title: entry.category,
      date: entry.entry_date,
      amount_cents: entry.amount_cents,
      detail: entry.note || "Cashflow capture",
    })),
    ...debtActivity.map((entry) => ({
      type: entry.activity_type === "payment" ? "Debt" : "Snapshot",
      title: entry.account_name,
      date: entry.activity_date,
      amount_cents: entry.amount_cents,
      detail: entry.activity_type === "payment" ? entry.note || "Payment logged" : "Balance snapshot",
    })),
    ...vehiclePayments.map((entry) => ({
      type: "Vehicle",
      title: entry.status === "completed" ? "Vehicle payment" : "Scheduled vehicle payment",
      date: entry.payment_date,
      amount_cents: entry.amount_cents,
      detail: entry.note || "Vehicle loan activity",
    })),
  ].sort((left, right) => right.date.localeCompare(left.date));
}

export function createApp({ dbPath = join(here, "data", "finance.sqlite"), authentication, currentDate = () => new Date(), newsProvider, seedDate, requestsPerMinute = 600 } = {}) {
  // Sample data on a brand-new database is dated relative to first run so the demo looks current.
  const store = openStore(dbPath, { seedDate: seedDate ?? (typeof currentDate === "function" ? currentDate() : currentDate) });
  const news = newsProvider === false
    ? { forTab: async () => [], refreshAll: async () => {} }
    : newsProvider || createNewsService(store, currentDate);
  const app = express();
  const auth = authentication === false ? null : createGoogleAuthentication(authentication);
  app.locals.store = store;
  app.locals.news = news;
  // One content hash for the CSS/JS bundle, so every page busts the browser cache together.
  const assetHash = createHash("sha256");
  for (const file of ["styles.css", "app.js", "charts.js", "payoff.js", "theme-init.js", "assets/favicon.svg"]) assetHash.update(readFileSync(join(here, "public", file)));
  app.locals.assetVersion = assetHash.digest("hex").slice(0, 12);
  // ApexCharts is served from the installed package (its own license applies), never a CDN, so the CSP stays 'self'.
  const apexDist = join(here, "node_modules", "apexcharts", "dist");
  const apexStyles = ["apexcharts.css", "apexcharts-legend.css"]
    .map((file) => { try { return readFileSync(join(apexDist, file), "utf8"); } catch { return ""; } })
    .join("\n");
  app.locals.chartsVersion = createHash("sha256").update(apexStyles).digest("hex").slice(0, 8);
  app.locals.newsTimer = scheduleDailyNewsRefresh(() => {
    news.refreshAll({ vehicle: store.vehicle() }).catch(() => {});
  });
  app.disable("x-powered-by");
  app.engine("eta", renderFile);
  app.set("view engine", "eta");
  app.set("views", join(here, "views"));
  app.use(securityHeaders);
  app.use(express.static(join(here, "public"), { etag: true, maxAge: "1h", index: false }));
  // Every page, form, and sign-in step shares one budget per address. Static files above don't count.
  app.use(rateLimit({
    windowMs: 60_000,
    limit: requestsPerMinute,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    // Tailscale and other local proxies add X-Forwarded-For; limits key on the direct peer on purpose.
    validate: { xForwardedForHeader: false },
    handler: (req, res, next) => next(Object.assign(new Error("Too many requests"), {
      status: 429,
      title: "Slow down a moment",
      detail: "That was a lot of requests in a short time. Wait a minute, then try again.",
    })),
  }));
  app.get("/vendor/apexcharts.min.js", (req, res, next) => {
    res.set("Cache-Control", "public, max-age=86400");
    res.sendFile(join(apexDist, "apexcharts.min.js"), (error) => error && next());
  });
  app.get("/vendor/apexcharts.css", (req, res) => {
    res.type("text/css").set("Cache-Control", "public, max-age=86400").send(apexStyles);
  });
  const formBody = express.urlencoded({ extended: false, limit: "30kb", parameterLimit: 90 });
  // The import review posts one category per row, so that single form gets a larger allowance.
  const importReviewBody = express.urlencoded({ extended: false, limit: "1mb", parameterLimit: IMPORT_MAX_ROWS * 8 + 20 });
  const importConfirmPath = /^\/cashflow\/import\/\d+\/confirm$/;
  app.use((req, res, next) => (importConfirmPath.test(req.path) ? importReviewBody : formBody)(req, res, next));

  const focusContext = (req) => {
    const currentMonthKey = monthKey(typeof currentDate === "function" ? currentDate() : currentDate);
    const focusMonth = monthKeyInput(req.query.month) || currentMonthKey;
    return {
      focusMonth,
      focusMonthLabel: monthLabel(focusMonth),
      currentMonthKey,
      currentMonthLabel: monthLabel(currentMonthKey),
    };
  };
  const common = (active, req) => ({
    active,
    currency,
    dateLabel,
    monthLabel,
    percent,
    icon,
    jsonForScript,
    shortMonth,
    componentSettings: componentPreferences(store.settings(), active),
    ...focusContext(req),
  });
  const errorPage = (req, res, { status = 500, title, detail } = {}) => {
    const copy = {
      400: {
        title: "That change needs another look",
        detail: "Something about the request was incomplete. Return to the dashboard, refresh if needed, and try again.",
      },
      403: {
        title: "That request expired",
        detail: "Your secure form token no longer matches the browser session. Return to the dashboard, refresh, and try again.",
      },
      404: {
        title: "We wandered off",
        detail: "The page or action you opened is not available anymore. The dashboard is still right where you left it.",
      },
      500: {
        title: "We hit a bump",
        detail: "Something unexpected happened while handling that request. Head back to the dashboard and try once more.",
      },
    }[status] || {
      title: "We hit a bump",
      detail: "Something unexpected happened while handling that request. Head back to the dashboard and try once more.",
    };
    return res.status(status).render("not-found", {
      ...common("", req),
      csrf: issueCsrf(req, res),
      statusCode: status,
      errorTitle: title || copy.title,
      errorDetail: detail || copy.detail,
    });
  };
  const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

  app.get("/health", (req, res) => res.json({ status: "ok" }));
  if (auth) {
    app.get("/login", auth.loginPage);
    app.get("/auth/local", auth.beginLogin);
    app.get("/auth/google", auth.beginLogin);
    app.get("/auth/google/callback", auth.completeLogin);
    app.use(auth.requireSignIn);
    app.post("/logout", requireCsrf, auth.signOut);
  }

  app.post("/alerts/:id/dismiss", requireCsrf, (req, res) => {
    const id = alertIdentifier(req.params.id);
    if (!id || !store.dismissSmartAlert(id)) return res.status(400).json({ ok: false });
    return res.json({ ok: true });
  });

  app.post("/settings/components", requireCsrf, (req, res) => {
    const tab = Object.hasOwn(componentOptions, req.body.tab) ? req.body.tab : "dashboard";
    const allowed = new Set(componentOptions[tab].map(([id]) => id));
    const selected = []
      .concat(req.body.components || [])
      .filter((id) => typeof id === "string" && allowed.has(id));
    store.saveSetting(`components.${tab}`, selected.join(","));
    store.saveSetting(`components.${tab}.known`, Array.from(allowed).join(","));
    const focusMonth = returnMonth(req.body.focusMonth);
    const path = tab === "dashboard" ? "/" : `/${tab}`;
    return res.redirect(`${path}?month=${focusMonth}`);
  });

  app.post("/settings/payoff", requireCsrf, (req, res) => {
    const strategy = req.body.strategy === "snowball" ? "snowball" : "avalanche";
    const extraCents = req.body.extra === "" || req.body.extra === undefined ? 0 : amount(req.body.extra, { allowZero: true });
    if (extraCents === null || extraCents > 100000000) return res.status(400).json({ ok: false });
    store.saveSetting("payoff.strategy", strategy);
    store.saveSetting("payoff.extra_cents", String(extraCents));
    return res.json({ ok: true, strategy, extraCents });
  });

  app.get("/faq", (req, res) => {
    res.render("faq", {
      ...common("faq", req),
      csrf: issueCsrf(req, res),
      componentTabs: Object.entries(componentOptions).map(([tab, options]) => ({ tab, options: options.map(([, label]) => label) })),
    });
  });

  app.get("/", asyncRoute(async (req, res) => {
    const overview = totals(store);
    const vehicle = store.vehicle();
    const bills = store.bills();
    const now = typeof currentDate === "function" ? currentDate() : currentDate;
    const { focusMonth, currentMonthKey } = focusContext(req);
    const billHistory = store.billAmountHistory();
    const billsForFocusMonth = billsForMonth(bills, billHistory, focusMonth);
    const billStatuses = store.billStatusesForMonth(focusMonth);
    const billStatusById = new Map(billStatuses.map((entry) => [entry.bill_id, entry]));
    const billsWithStatus = billsForFocusMonth.map((bill) => ({ ...bill, monthStatus: billStatusById.get(bill.id)?.status || "unpaid" }));
    const statement = store.monthlyStatement(focusMonth);
    const statements = store.monthlyStatements();
    const billTrends = billTrendData({
      bills,
      history: billHistory,
      statements,
      focusMonth,
    });
    const allIncome = store.income();
    const monthIncome = allIncome.filter((item) => item.entry_date.slice(0, 7) === focusMonth);
    const monthSpending = store.spendingForMonth(focusMonth);
    const monthDebtActivity = store.debtActivityForMonth(focusMonth);
    const monthVehiclePayments = store.vehiclePaymentsForMonth(focusMonth);
    const captures = monthCaptures({ income: monthIncome, spending: monthSpending, debtActivity: monthDebtActivity, vehiclePayments: monthVehiclePayments });
    const allCaptures = monthCaptures({
      income: allIncome,
      spending: store.spending(),
      debtActivity: store.debtActivity(10000),
      vehiclePayments: store.vehiclePayments(),
    });
    const focusIncome = focusedIncomeCents(statement, monthIncome);
    const allocationIncomeFallback = focusIncome === 0 && monthIncome.length === 0
      ? previousCapturedIncome(focusMonth, allIncome, statements)
      : null;
    const allocationIncome = allocationIncomeFallback?.incomeCents || focusIncome;
    const previousBalance = statement ? statement.previous_balance_cents : 0;
    const focusSpendingTotal = monthSpending.reduce((sum, item) => sum + item.amount_cents, 0);
    const billsMonthlyTotal = billsForFocusMonth.reduce((sum, item) => sum + billMonthlyAmount(item), 0);
    const currentCashSignal = previousBalance + focusIncome - focusSpendingTotal;
    const cashAfterBills = currentCashSignal - billsMonthlyTotal;
    const focusDebtPayments = monthDebtActivity
      .filter((entry) => entry.activity_type === "payment")
      .reduce((sum, entry) => sum + entry.amount_cents, 0);
    const trackedSpareAfterBills = cashAfterBills - focusDebtPayments;
    const spareIncome = allocationIncomeFallback?.incomeCents || focusIncome;
    const spareAfterBills = previousBalance + spareIncome - focusSpendingTotal - billsMonthlyTotal - focusDebtPayments;
    const spareAfterBillsDescription = allocationIncomeFallback
      ? `Estimate using ${monthLabel(allocationIncomeFallback.month)} income; positive amount is available for extra debt payoff.`
      : "After bills, spending, and debt payments; positive amount is available for extra debt payoff.";
    const billsInFocus = upcomingBills(billsForFocusMonth, focusMonth, now, billStatuses);
    const billPrompt = billsInFocus.find((bill) => bill.shouldPrompt && bill.paymentStatus !== "ignored");
    const topThree = overview.debts.slice(0, 3).reduce((sum, item) => sum + item.balance_cents, 0);
    const payoffPriority = overview.debts.slice()
      .sort((left, right) => right.apr - left.apr || right.balance_cents - left.balance_cents || left.name.localeCompare(right.name));
    const showStatementModal = focusMonth === currentMonthKey && !store.monthlyStatement(currentMonthKey);
    const alerts = activeSmartAlerts(store, smartAlerts({
      debts: overview.debts,
      bills: billsWithStatus,
      billStatuses,
      focusMonth,
      currentDate: now,
      debtActivity: monthDebtActivity,
      statement,
      showStatementModal,
      spareAfterBillsCents: trackedSpareAfterBills,
    }));
    const dailyNews = await news.forTab("dashboard", { vehicle });
    const focusCharts = {
      cashflow: cashflowChart(allIncome, store.spending(), focusMonth),
      payoff: payoffChart(overview.debts, currentMonthKey, payoffPreferences(store.settings())),
    };
    res.render("index", {
      ...common("dashboard", req),
      charts: focusCharts,
      ...overview,
      monthlyIncome: focusIncome,
      previousBalance,
      monthlySpending: focusSpendingTotal,
      available: focusIncome - focusSpendingTotal,
      currentCashSignal,
      cashAfterBills,
      spareAfterBills,
      spareAfterBillsDescription,
      spareIncomeFallbackMonth: allocationIncomeFallback?.month || null,
      vehicle,
      vehicleProfile: store.vehicleProfile(),
      largest: overview.debts[0],
      smallest: overview.debts.at(-1),
      mostExpensiveDebt: payoffPriority.find((debt) => debt.balance_cents > 0) || payoffPriority[0] || overview.debts.at(-1),
      topThree,
      activity: store.debtActivity(5),
      bills: billsWithStatus,
      billTrends,
      allocation: monthlyAllocation(allocationIncome, billsForFocusMonth),
      allocationIncome,
      allocationIncomeMonth: allocationIncomeFallback?.month || focusMonth,
      allocationUsesPreviousIncome: Boolean(allocationIncomeFallback),
      billsMonthlyTotal,
      availableAfterBills: focusIncome - billsMonthlyTotal,
      upcomingBills: billsInFocus,
      nextBill: billsInFocus[0],
      billMonthlyAmount,
      billPrompt,
      statement,
      statements,
      smartAlerts: alerts,
      dailyNews,
      newsTitle: "Money headlines for your Focus tab",
      captures,
      captureTrend: monthChangeData(allCaptures),
      showStatementModal,
      today: dateKey(now),
      statementDefaults: {
        previousBalance: (previousBalance / 100).toFixed(2),
        previousBalanceAsOf: dateKey(now),
        income: (focusIncome / 100).toFixed(2),
        vehicleBalance: (vehicle.balance_cents / 100).toFixed(2),
        vehicleBalanceAsOf: dateKey(now),
        vehiclePayment: (vehicle.monthly_payment_cents / 100).toFixed(2),
      },
      csrf: issueCsrf(req, res),
      message: req.query.saved === "bill" ? "Monthly bill saved." : req.query.saved === "statement" ? "Monthly statement saved." : req.query.deleted === "bill" ? "Monthly bill deleted." : "",
      error: req.query.error === "bill" ? "Review the bill amount, category, due date, and frequency." : req.query.error === "statement" ? "Review the monthly income and vehicle snapshot details." : "",
    });
  }));

  app.post("/statements/month", requireCsrf, confirmation, (req, res) => {
    const entry = statementEntry(req.body);
    if (!entry) return res.redirect(`/?month=${returnMonth(req.body.monthKey || req.body.focusMonth)}&error=statement`);
    store.saveMonthlyStatement(entry);
    store.recordBillAmountsForMonth(entry.monthKey);
    return res.redirect(`/?month=${entry.monthKey}&saved=statement`);
  });

  app.post("/bills", requireCsrf, confirmation, (req, res) => {
    const entry = billEntry(req.body);
    if (!entry) return res.redirect(`/?month=${returnMonth(req.body.focusMonth)}&error=bill`);
    const id = store.addBill(entry);
    const focusMonth = returnMonth(req.body.focusMonth);
    store.recordBillAmount({ billId: id, monthKey: focusMonth, amountCents: entry.amountCents });
    return res.redirect(`/?month=${focusMonth}&saved=bill`);
  });

  app.post("/bills/:id/update", requireCsrf, confirmation, (req, res) => {
    const id = identifier(req.params.id);
    const entry = billEntry(req.body);
    if (!id || !entry || !store.updateBill(id, entry)) return res.redirect(`/?month=${returnMonth(req.body.focusMonth)}&error=bill`);
    const focusMonth = returnMonth(req.body.focusMonth);
    store.recordBillAmount({ billId: id, monthKey: focusMonth, amountCents: entry.amountCents });
    return res.redirect(`/?month=${focusMonth}&saved=bill`);
  });

  app.post("/bills/:id/delete", requireCsrf, confirmation, (req, res) => {
    const id = identifier(req.params.id);
    const focusMonth = returnMonth(req.body.focusMonth);
    if (!id || !store.deleteBill(id)) return res.redirect(`/?month=${focusMonth}&error=bill`);
    return res.redirect(`/?month=${focusMonth}&deleted=bill`);
  });

  app.post("/bills/:id/status", requireCsrf, (req, res) => {
    const id = identifier(req.params.id);
    const focusMonth = returnMonth(req.body.focusMonth);
    const action = req.body.status === "paid" ? "paid" : req.body.status === "ignored" ? "ignored" : req.body.status === "unpaid" ? "unpaid" : "";
    const bill = store.bills().find((item) => item.id === id);
    if (!id || !bill || !action) return res.redirect(`/?month=${focusMonth}&error=bill`);
    const dueDate = monthBillDate(focusMonth, bill.due_day);
    const now = typeof currentDate === "function" ? currentDate() : currentDate;
    const paidAt = action === "paid" ? (date(req.body.paidAt) || dateKey(now)) : "";
    const nowDate = now instanceof Date ? now : new Date(now);
    const ignoredUntil = action === "ignored" ? new Date(nowDate.getTime() + 24 * 60 * 60 * 1000).toISOString() : "";
    store.saveBillStatus({
      billId: id,
      monthKey: focusMonth,
      dueDate,
      status: action,
      paidAt,
      ignoredUntil,
      note: action === "paid" ? "Marked paid from Focus" : action === "ignored" ? "Ignored from Focus prompt" : "Cleared paid status",
    });
    return res.redirect(`/?month=${focusMonth}&saved=bill`);
  });

  app.get("/debts", asyncRoute(async (req, res) => {
    const overview = totals(store);
    const { focusMonth } = focusContext(req);
    const now = typeof currentDate === "function" ? currentDate() : currentDate;
    const bills = store.bills();
    const billsForFocusMonth = billsForMonth(bills, store.billAmountHistory(), focusMonth);
    const billStatuses = store.billStatusesForMonth(focusMonth);
    const statement = store.monthlyStatement(focusMonth);
    const monthIncome = store.incomeForMonth(focusMonth);
    const monthSpending = store.spendingForMonth(focusMonth);
    const monthDebtActivity = store.debtActivityForMonth(focusMonth);
    const monthDebtPayments = monthDebtActivity.filter((entry) => entry.activity_type === "payment");
    const monthDebtPaid = monthDebtPayments.reduce((sum, entry) => sum + entry.amount_cents, 0);
    const paidByAccount = monthDebtPayments.reduce((map, entry) => map.set(entry.account_id, (map.get(entry.account_id) || 0) + entry.amount_cents), new Map());
    const focusIncome = focusedIncomeCents(statement, monthIncome);
    const previousBalance = statement ? statement.previous_balance_cents : 0;
    const focusSpendingTotal = monthSpending.reduce((sum, item) => sum + item.amount_cents, 0);
    const billsMonthlyTotal = billsForFocusMonth.reduce((sum, item) => sum + billMonthlyAmount(item), 0);
    const spareAfterBills = previousBalance + focusIncome - focusSpendingTotal - billsMonthlyTotal - monthDebtPaid;
    const highestPaidDebt = monthDebtPayments.reduce((totalsByAccount, entry) => {
      const current = totalsByAccount.get(entry.account_name) || 0;
      totalsByAccount.set(entry.account_name, current + entry.amount_cents);
      return totalsByAccount;
    }, new Map());
    const highestPaid = Array.from(highestPaidDebt, ([name, amountCents]) => ({ name, amountCents }))
      .sort((left, right) => right.amountCents - left.amountCents || left.name.localeCompare(right.name))[0]
      || { name: "No payments yet", amountCents: 0 };
    const payoffPriority = overview.debts.slice()
      .sort((left, right) => right.apr - left.apr || right.balance_cents - left.balance_cents || left.name.localeCompare(right.name));
    const debtInsights = debtBalanceInsights(overview.debts, store.debtActivity(10000), monthDebtPaid);
    const nextTarget = payoffPriority.find((debt) => debt.balance_cents > 0) || payoffPriority[0] || overview.debts.at(-1);
    const largestDebtBalance = Math.max(...overview.debts.map((debt) => debt.balance_cents), 1);
    const targetProgressValue = nextTarget.balance_cents ? Math.min(monthDebtPaid / nextTarget.balance_cents, 1) : 0;
    const debtDuePrompt = overview.debts
      .map((debt) => {
        const due = monthDuePrompt({
          dueDate: datedDay(focusMonth, debt.payment_due_day || 1),
          currentDate: now,
          paid: (paidByAccount.get(debt.id) || 0) >= Math.max(debt.minimum_payment_cents, 1),
        });
        return { ...debt, ...due, minimumGapCents: Math.max(debt.minimum_payment_cents - (paidByAccount.get(debt.id) || 0), 0) };
      })
      .filter((debt) => debt.shouldPrompt)
      .sort((left, right) => left.daysUntil - right.daysUntil || left.payment_due_day - right.payment_due_day)[0];
    const dailyNews = await news.forTab("debts");
    res.render("debts", {
      ...common("debts", req),
      charts: { payoff: payoffChart(overview.debts, focusContext(req).currentMonthKey, payoffPreferences(store.settings())) },
      ...overview,
      snowball: payoffPriority,
      debtInsights,
      activity: store.debtActivity(12),
      monthDebtPaid,
      monthPaymentCount: monthDebtPayments.length,
      highestPaid,
      nextTarget,
      largestDebtBalance,
      targetProgress: (targetProgressValue * 100).toFixed(1),
      targetProgressCents: Math.min(monthDebtPaid, nextTarget.balance_cents),
      smartAlerts: activeSmartAlerts(store, smartAlerts({ debts: overview.debts, bills: billsForFocusMonth, billStatuses, focusMonth, currentDate: now, debtActivity: monthDebtActivity, statement, spareAfterBillsCents: spareAfterBills })),
      dailyNews,
      newsTitle: "Debt and credit updates worth watching",
      debtDuePrompt,
      spareAfterBills,
      csrf: issueCsrf(req, res),
      today: dateKey(now),
      message: req.query.saved === "1" ? "Debt update saved." : "",
      error: req.query.error === "1" ? "Please review the amounts and date." : "",
    });
  }));

  app.post("/debts/balances", requireCsrf, confirmation, (req, res) => {
    const debts = store.debts();
    const snapshotDate = date(req.body.snapshotDate);
    const focusMonth = returnMonth(req.body.focusMonth);
    const entries = debts.map((debt) => ({
      id: debt.id,
      balanceCents: amount(req.body[`debt_${debt.id}`], { allowZero: true }),
    }));
    if (!snapshotDate || entries.some((entry) => entry.balanceCents === null)) {
      return res.redirect(`/debts?month=${focusMonth}&error=1`);
    }
    store.updateDebtBalances(entries, snapshotDate);
    return res.redirect(`/debts?month=${focusMonth}&saved=1`);
  });

  app.post("/debts/accounts/:id/balance", requireCsrf, confirmation, (req, res) => {
    const id = identifier(req.params.id);
    const focusMonth = returnMonth(req.body.focusMonth);
    const balanceCents = amount(req.body.balance, { allowZero: true });
    const snapshotDate = date(req.body.snapshotDate);
    if (!id || balanceCents === null || !snapshotDate || !store.updateDebtBalance(id, balanceCents, snapshotDate)) {
      return res.redirect(`/debts?month=${focusMonth}&error=1`);
    }
    return res.redirect(`/debts?month=${focusMonth}&saved=1`);
  });

  app.post("/debts/accounts/:id/profile", requireCsrf, confirmation, (req, res) => {
    const id = identifier(req.params.id);
    const focusMonth = returnMonth(req.body.focusMonth);
    const entry = debtProfileEntry(req.body);
    if (!id || !entry || !store.updateDebtProfile(id, entry)) {
      return res.redirect(`/debts?month=${focusMonth}&error=1`);
    }
    return res.redirect(`/debts?month=${focusMonth}&saved=1`);
  });

  app.post("/debts/payments", requireCsrf, confirmation, (req, res) => {
    const accountId = Number(req.body.accountId);
    const focusMonth = returnMonth(req.body.focusMonth);
    const entry = {
      accountId: Number.isInteger(accountId) ? accountId : 0,
      amountCents: amount(req.body.amount),
      date: date(req.body.paymentDate),
      note: text(req.body.note),
    };
    if (!entry.amountCents || !entry.date || !store.makeDebtPayment(entry)) {
      return res.redirect(`/debts?month=${focusMonth}&error=1`);
    }
    return res.redirect(`/debts?month=${focusMonth}&saved=1`);
  });

  app.post("/debts/payments/:id/delete", requireCsrf, confirmation, (req, res) => {
    const id = identifier(req.params.id);
    const focusMonth = returnMonth(req.body.focusMonth);
    if (!id || !store.deleteDebtPayment(id)) return res.redirect(`/debts?month=${focusMonth}&error=1`);
    return res.redirect(`/debts?month=${focusMonth}&saved=1`);
  });

  app.post("/debts/accounts", requireCsrf, confirmation, (req, res) => {
    const profile = debtProfileEntry({ ...req.body, name: req.body.name });
    const balanceCents = amount(req.body.balance, { allowZero: true });
    const focusMonth = returnMonth(req.body.focusMonth);
    if (!profile || balanceCents === null) return res.redirect(`/debts?month=${focusMonth}&error=1`);
    store.addDebt({ slug: `custom-${randomUUID()}`, name: profile.name, balanceCents, color: "#39d9d4", ...profile });
    return res.redirect(`/debts?month=${focusMonth}&saved=1`);
  });

  app.post("/debts/accounts/:id/delete", requireCsrf, confirmation, (req, res) => {
    const id = identifier(req.params.id);
    const focusMonth = returnMonth(req.body.focusMonth);
    if (!id || !store.deleteDebt(id)) return res.redirect(`/debts?month=${focusMonth}&error=1`);
    return res.redirect(`/debts?month=${focusMonth}&saved=1`);
  });

  app.get("/cashflow", asyncRoute(async (req, res) => {
    const now = typeof currentDate === "function" ? currentDate() : currentDate;
    const settings = store.settings();
    const periods = cashflowPeriods(settings);
    // With pay-cycle tracking, opening Cashflow without a month shows the cycle you're in today.
    const focusMonth = monthKeyInput(req.query.month) || periods.keyOf(dateKey(now));
    const period = periods.rangeOf(focusMonth);
    const income = store.incomeBetween(period.start, period.end);
    const spending = store.spendingBetween(period.start, period.end);
    const allIncome = store.income();
    const allSpending = store.spending();
    const statement = store.monthlyStatement(focusMonth);
    const previousBalance = statement ? statement.previous_balance_cents : 0;
    const billHistory = store.billAmountHistory();
    const billsForFocusMonth = billsForMonth(store.bills(), billHistory, focusMonth);
    const billsMonthlyTotal = billsForFocusMonth.reduce((sum, item) => sum + billMonthlyAmount(item), 0);
    const debtPayments = store.debtActivityBetween(period.start, period.end)
      .filter((entry) => entry.activity_type === "payment")
      .reduce((sum, entry) => sum + entry.amount_cents, 0);
    const monthlyIncome = income.reduce((sum, item) => sum + item.amount_cents, 0);
    const monthlySpending = spending.reduce((sum, item) => sum + item.amount_cents, 0);
    const nonBillSpending = spendingOutsideMonthlyBills(spending, billsForFocusMonth);
    const actualCashAvailable = previousBalance + monthlyIncome - nonBillSpending - debtPayments - billsMonthlyTotal;
    const incomeSetupMissing = !settings["income.frequency"] || !settings["income.day"];
    const incomeDay = Number(settings["income.day"] || 31);
    const payDay = Number.isInteger(incomeDay) ? incomeDay : 31;
    // In a pay cycle the paycheck that belongs to it can land in the month before its name.
    const incomeDueDate = [addMonths(focusMonth, -1), focusMonth]
      .map((month) => weekdayAdjustedMonthDate(month, payDay))
      .find((due) => due >= period.start && due <= period.end) || weekdayAdjustedMonthDate(focusMonth, payDay);
    const incomeCapturedForMonth = income.length > 0;
    const paydayHurrayDismissed = settings["income.payday_hurray_dismissed_month"] === focusMonth;
    const incomePrompt = incomeSetupMissing ? null : monthDuePrompt({
      dueDate: incomeDueDate,
      currentDate: now,
      paid: incomeCapturedForMonth,
    });
    const smartAlerts = activeSmartAlerts(store, cashflowSmartAlerts({
      focusMonth,
      currentDate: now,
      income,
      spending,
      incomeTrend: monthChangeData(allIncome, { dateKey: "entry_date", amountKey: "amount_cents", periodOf: periods.keyOf }),
      spendingTrend: monthChangeData(allSpending, { dateKey: "entry_date", amountKey: "amount_cents", periodOf: periods.keyOf }),
      previousBalance,
      monthlyIncome,
      monthlySpending,
      nonBillSpending,
      debtPayments,
      available: actualCashAvailable,
      incomeSetupMissing,
      incomeDueDate,
    }));
    const dailyNews = await news.forTab("cashflow");
    res.render("cashflow", {
      ...common("cashflow", req),
      charts: { cashflow: cashflowChart(allIncome, allSpending, focusMonth, 6, periods.keyOf), breakdown: spendingBreakdown(spending) },
      focusMonth,
      focusMonthLabel: monthLabel(focusMonth),
      period,
      periodEnabled: periods.enabled,
      periodStartDay: periods.startDay,
      periodLabel: rangeLabel(period),
      cycleDaySuggestion: Number(settings["cashflow.cycle_day"]) || Math.max(2, Math.min(28, payDay - 1)),
      ...totals(store),
      income,
      spending,
      previousBalance,
      monthlyIncome,
      monthlySpending,
      debtPayments,
      billsMonthlyTotal,
      available: actualCashAvailable,
      incomeSetupMissing,
      incomeFrequency: settings["income.frequency"] || "monthly",
      incomeDay: String(incomeDay),
      incomePrompt,
      incomeCapturedForMonth,
      paydayHurrayDismissed,
      assumedPayDate: lastWorkday(focusMonth),
      smartAlerts,
      dailyNews,
      newsTitle: "Cashflow news and budget signals",
      csrf: issueCsrf(req, res),
      today: dateKey(now),
      message: cashflowMessage(req.query),
      error: req.query.error === "1" ? "Enter a valid amount, label, and date."
        : req.query.error === "period" ? "Check the cycle dates. The end must come after the start, a cycle can run 7 to 62 days, and the cycles before and after need at least a week."
        : importErrorMessages[req.query.importError] || "",
      importedBatch: importedBatchNotice(req.query.imported),
      recentImports: store.recentSpendingImports(),
    });
  }));

  function cashflowPeriods(settings = store.settings()) {
    return createPeriods(periodConfig(settings));
  }

  // The Cashflow month (calendar month or pay cycle) a date belongs to.
  function cashflowMonthOf(isoDate) {
    return cashflowPeriods().keyOf(isoDate);
  }

  function cashflowMessage(query) {
    if (query.saved === "1") return "Cashflow entry saved.";
    if (query.periodSaved === "1") return "Tracking period saved.";
    if (query.importCancelled === "1") return "Import cancelled. Nothing was saved.";
    const cleared = Number(query.cleared);
    if (Number.isSafeInteger(cleared) && cleared >= 0 && query.cleared !== "") {
      return `Cleared ${cleared} ${cleared === 1 ? "expense" : "expenses"}. Add them again or use Import file to bring in the right sheet.`;
    }
    const undone = Number(query.undone);
    if (Number.isSafeInteger(undone) && undone >= 0 && query.undone !== "") {
      return `Import undone. Removed ${undone} ${undone === 1 ? "expense" : "expenses"}.`;
    }
    return "";
  }

  function importedBatchNotice(value) {
    const id = identifier(value);
    const record = id ? store.spendingImport(id) : null;
    return record && record.status === "imported" ? record : null;
  }

  // Categories a row can be filed under: ones already used for spending, plus bill names.
  function knownSpendingCategories() {
    const names = new Map();
    for (const name of store.spending().map((entry) => entry.category).concat(store.bills().map((bill) => bill.name))) {
      const key = String(name || "").trim().toLowerCase();
      if (key && !names.has(key)) names.set(key, String(name).trim());
    }
    return Array.from(names.values()).sort((left, right) => left.localeCompare(right));
  }

  const spreadsheetUpload = multer({
    storage: multer.memoryStorage(),
    defParamCharset: "utf8",
    limits: { fileSize: IMPORT_MAX_BYTES, files: 1, fields: 6, parts: 8, fieldSize: 2048 },
  }).single("file");
  // Runs before requireCsrf so the token field is parsed; a too-large file is reported, not thrown.
  function receiveSpreadsheet(req, res, next) {
    spreadsheetUpload(req, res, (error) => {
      if (error) req.uploadError = error.code === "LIMIT_FILE_SIZE" ? "size" : "unreadable";
      if (!req.body) req.body = {};
      next();
    });
  }

  function pendingImport(req) {
    const id = identifier(req.params.id);
    const record = id ? store.spendingImport(id) : null;
    return record && record.status === "pending" ? record : null;
  }

  app.get("/cashflow/import/sample.csv", (req, res) => {
    res.set({
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="finpath-spending-sample.csv"',
      "Cache-Control": "no-store",
    }).send(sampleCsv(focusContext(req).focusMonth));
  });

  app.post("/cashflow/import", receiveSpreadsheet, requireCsrf, (req, res) => {
    const focusMonth = returnMonth(req.body.focusMonth);
    const back = (code) => res.redirect(`/cashflow?month=${focusMonth}&importError=${code}`);
    if (req.uploadError) return back(req.uploadError);
    if (!req.file) return back("missing");
    const fileName = text(req.file.originalname, 80) || "spreadsheet";
    let parsed;
    try {
      parsed = readSpendingFile(req.file.buffer, fileName, {
        knownCategories: knownSpendingCategories(),
        // Dates such as "1st Nov" or "27th" take their missing year and month from here.
        fallbackMonth: monthKeyInput(req.body.assumeMonth) || monthFromText(fileName) || focusMonth,
      });
    } catch (error) {
      if (error instanceof ImportError) return back(error.code);
      throw error;
    }
    const dates = parsed.rows.map((row) => row.date).sort();
    const existing = dates.length
      ? store.spending().filter((entry) => entry.entry_date >= dates[0] && entry.entry_date <= dates.at(-1))
      : [];
    const { fresh, possible, exact } = matchExisting(parsed.rows, existing);
    const id = store.createSpendingImport(fileName, {
      fresh,
      possible,
      exact,
      skipped: parsed.skipped,
      spendingSign: parsed.spendingSign,
      assumedMonth: parsed.assumedMonth,
      inferredCount: parsed.inferredCount,
      clampedCount: parsed.clampedCount,
    });
    return res.redirect(`/cashflow/import/${id}?month=${focusMonth}`);
  });

  app.get("/cashflow/import/:id", (req, res) => {
    const record = pendingImport(req);
    const { focusMonth } = focusContext(req);
    if (!record) return res.redirect(`/cashflow?month=${focusMonth}&importError=expired`);
    const { fresh = [], possible = [], exact = [], skipped = [], spendingSign = 1, assumedMonth = "", inferredCount = 0, clampedCount = 0 } = record.payload;
    const sum = (rows) => rows.reduce((total, row) => total + row.amountCents, 0);
    const dates = fresh.concat(possible).map((row) => row.date).filter(Boolean).sort();
    const invalidRows = String(req.query.invalid || "").split(",").map(Number).filter((value) => Number.isSafeInteger(value) && value > 0).slice(0, 50);
    // Suggestions for the category boxes: the user's own categories plus the ones in this file.
    const categoryOptions = Array.from(new Set(knownSpendingCategories().concat(fresh.concat(possible).map((row) => row.category))))
      .filter((name) => name && name !== UNCATEGORIZED)
      .sort((left, right) => left.localeCompare(right));
    res.render("cashflow-import", {
      ...common("cashflow", req),
      csrf: issueCsrf(req, res),
      importRecord: record,
      fresh,
      possible,
      exact,
      skipped,
      spendingSign,
      assumedMonth,
      inferredCount,
      clampedCount,
      freshTotal: sum(fresh),
      possibleTotal: sum(possible),
      firstDate: dates[0] || "",
      lastDate: dates.at(-1) || "",
      invalidRows,
      categoryOptions,
    });
  });

  app.post("/cashflow/import/:id/confirm", requireCsrf, confirmation, (req, res) => {
    const record = pendingImport(req);
    const focusMonth = returnMonth(req.body.focusMonth);
    if (!record) return res.redirect(`/cashflow?month=${focusMonth}&importError=expired`);
    const { fresh = [], possible = [] } = record.payload;
    // Each row's category comes from its box on the review screen. A name that matches an existing
    // category in any letter case uses that category's spelling; the first spelling of a new one wins.
    const spelling = new Map(knownSpendingCategories().map((name) => [name.toLowerCase(), name]));
    const chosen = (value, suggested) => {
      const name = text(value, 60) || text(suggested, 60) || UNCATEGORIZED;
      const key = name.toLowerCase();
      if (!spelling.has(key)) spelling.set(key, name);
      return spelling.get(key);
    };
    // Every cell on the review screen can be edited. A field that wasn't posted keeps the parsed value;
    // one that was posted but isn't valid marks the row so the review screen can point at it.
    const includePossible = req.body.includePossible === "yes";
    const invalidRows = [];
    const withEdits = (list, prefix, counts) => list.map((row, index) => {
      const field = (name) => req.body[`${name}.${prefix}.${index}`];
      const posted = (name) => typeof field(name) === "string";
      const editedDate = posted("date") ? date(field("date").trim()) : row.date;
      const editedAmount = posted("amt") ? amount(field("amt")) : row.amountCents;
      const editedDescription = posted("desc") ? text(field("desc"), 120) : row.description;
      if (counts && (!editedDate || !editedAmount || !editedDescription)) invalidRows.push(row.rowNumber);
      // Keep what was typed, even if invalid, so the review screen shows the field to fix.
      return {
        ...row,
        date: editedDate || "",
        amountCents: editedAmount || 0,
        description: editedDescription,
        category: chosen(field("cat"), row.category),
      };
    });
    const editedFresh = withEdits(fresh, "f", true);
    const editedPossible = withEdits(possible, "p", includePossible);
    if (invalidRows.length) {
      store.updateSpendingImportPayload(record.id, { ...record.payload, fresh: editedFresh, possible: editedPossible });
      return res.redirect(`/cashflow/import/${record.id}?month=${focusMonth}&invalid=${invalidRows.join(",")}`);
    }
    const rows = editedFresh.concat(includePossible ? editedPossible : [])
      .filter((row) => date(row.date) && Number.isSafeInteger(row.amountCents) && row.amountCents > 0)
      .map((row) => ({
        date: row.date,
        amountCents: row.amountCents,
        description: text(row.description, 120),
        category: row.category,
      }));
    if (!rows.length) {
      store.discardSpendingImport(record.id);
      return res.redirect(`/cashflow?month=${focusMonth}&importError=nothing`);
    }
    store.commitSpendingImport(record.id, rows);
    const lastMonth = cashflowMonthOf(rows.map((row) => row.date).sort().at(-1));
    return res.redirect(`/cashflow?month=${lastMonth}&imported=${record.id}`);
  });

  app.post("/cashflow/import/:id/cancel", requireCsrf, (req, res) => {
    const id = identifier(req.params.id);
    if (id) store.discardSpendingImport(id);
    return res.redirect(`/cashflow?month=${returnMonth(req.body.focusMonth)}&importCancelled=1`);
  });

  app.post("/cashflow/import/:id/undo", requireCsrf, confirmation, (req, res) => {
    const id = identifier(req.params.id);
    const focusMonth = returnMonth(req.body.focusMonth);
    const removed = id ? store.undoSpendingImport(id) : null;
    if (removed === null) return res.redirect(`/cashflow?month=${focusMonth}&importError=gone`);
    return res.redirect(`/cashflow?month=${focusMonth}&undone=${removed}`);
  });

  function addCashflow(kind, req, res) {
    const entry = {
      label: text(req.body.label, 60),
      amountCents: amount(req.body.amount),
      date: date(req.body.entryDate),
      note: text(req.body.note, 120),
    };
    if (!entry.label || !entry.amountCents || !entry.date) return res.redirect(`/cashflow?month=${returnMonth(req.body.focusMonth)}&error=1`);
    if (kind === "income") store.addIncome(entry);
    else store.addSpending(entry);
    return res.redirect(`/cashflow?month=${cashflowMonthOf(entry.date)}&saved=1`);
  }

  app.post("/cashflow/income", requireCsrf, confirmation, (req, res) => addCashflow("income", req, res));
  app.post("/cashflow/spending", requireCsrf, confirmation, (req, res) => addCashflow("spending", req, res));
  app.post("/cashflow/settings/income", requireCsrf, (req, res) => {
    const focusMonth = returnMonth(req.body.focusMonth);
    const frequencyValue = req.body.frequency === "weekly" ? "weekly" : "monthly";
    const payDay = dayOfMonth(req.body.payDay);
    if (!payDay) return res.redirect(`/cashflow?month=${focusMonth}&error=1`);
    store.saveSetting("income.frequency", frequencyValue);
    store.saveSetting("income.day", String(payDay));
    return res.redirect(`/cashflow?month=${focusMonth}&saved=1`);
  });
  app.post("/cashflow/settings/period", requireCsrf, (req, res) => {
    const focusMonth = returnMonth(req.body.focusMonth);
    if (req.body.mode !== "cycle") {
      store.saveSetting("cashflow.period", "calendar");
      return res.redirect(`/cashflow?month=${focusMonth}&periodSaved=1`);
    }
    const startDay = dayOfMonth(req.body.cycleDay);
    if (!startDay || startDay < 2) return res.redirect(`/cashflow?month=${focusMonth}&error=period`);
    store.saveSetting("cashflow.period", "cycle");
    store.saveSetting("cashflow.cycle_day", String(startDay));
    // Optional: move just this cycle's dates. The usual dates leave nothing to save.
    const start = date(req.body.cycleStart);
    const end = date(req.body.cycleEnd);
    if (start && end) {
      const config = periodConfig(store.settings());
      const current = createPeriods(config).rangeOf(focusMonth);
      if (start !== current.start || end !== current.end) {
        const changes = cycleOverrides(config, focusMonth, start, end);
        if (!changes) return res.redirect(`/cashflow?month=${focusMonth}&error=period`);
        for (const [monthKey, value] of Object.entries(changes)) store.saveSetting(`cashflow.cycle_start.${monthKey}`, value);
      }
    }
    return res.redirect(`/cashflow?month=${focusMonth}&periodSaved=1`);
  });

  app.post("/cashflow/income/payday/dismiss", requireCsrf, (req, res) => {
    const focusMonth = returnMonth(req.body.focusMonth);
    store.saveSetting("income.payday_hurray_dismissed_month", focusMonth);
    return res.json({ ok: true });
  });
  app.post("/cashflow/income/payday", requireCsrf, (req, res) => {
    const focusMonth = returnMonth(req.body.focusMonth);
    const entry = {
      label: text(req.body.label, 60) || "Payday income",
      amountCents: amount(req.body.amount),
      date: date(req.body.entryDate),
      note: text(req.body.note || "Payday capture", 120),
    };
    if (!entry.amountCents || !entry.date) return res.redirect(`/cashflow?month=${focusMonth}&error=1`);
    store.addIncome(entry);
    return res.redirect(`/cashflow?month=${cashflowMonthOf(entry.date)}&saved=1`);
  });
  app.post("/cashflow/income/:id/update", requireCsrf, confirmation, (req, res) => {
    const id = identifier(req.params.id);
    const entry = {
      label: text(req.body.label, 60),
      amountCents: amount(req.body.amount),
      date: date(req.body.entryDate),
      note: text(req.body.note, 120),
    };
    if (!id || !entry.label || !entry.amountCents || !entry.date || !store.updateIncome(id, entry)) {
      return res.redirect(`/cashflow?month=${returnMonth(req.body.focusMonth)}&error=1`);
    }
    return res.redirect(`/cashflow?month=${cashflowMonthOf(entry.date)}&saved=1`);
  });
  app.post("/cashflow/spending/:id/update", requireCsrf, confirmation, (req, res) => {
    const id = identifier(req.params.id);
    const entry = {
      label: text(req.body.label, 60),
      amountCents: amount(req.body.amount),
      date: date(req.body.entryDate),
      note: text(req.body.note, 120),
    };
    if (!id || !entry.label || !entry.amountCents || !entry.date || !store.updateSpending(id, entry)) {
      return res.redirect(`/cashflow?month=${returnMonth(req.body.focusMonth)}&error=1`);
    }
    return res.redirect(`/cashflow?month=${cashflowMonthOf(entry.date)}&saved=1`);
  });
  app.post("/cashflow/income/:id/delete", requireCsrf, confirmation, (req, res) => {
    const id = identifier(req.params.id);
    const focusMonth = returnMonth(req.body.focusMonth);
    if (!id || !store.deleteIncome(id)) return res.redirect(`/cashflow?month=${focusMonth}&error=1`);
    return res.redirect(`/cashflow?month=${focusMonth}&saved=1`);
  });
  // Clears every expense in one Cashflow month (or pay cycle) so it can be entered again.
  app.post("/cashflow/spending/clear", requireCsrf, confirmation, (req, res) => {
    // No fallback month here: a missing or bad month must never clear the current one.
    const focusMonth = monthKeyInput(req.body.focusMonth);
    if (!focusMonth) return res.redirect(`/cashflow?month=${returnMonth(req.body.focusMonth)}&error=1`);
    const period = cashflowPeriods().rangeOf(focusMonth);
    const cleared = store.clearSpendingBetween(period.start, period.end);
    return res.redirect(`/cashflow?month=${focusMonth}&cleared=${cleared}`);
  });
  app.post("/cashflow/spending/:id/delete", requireCsrf, confirmation, (req, res) => {
    const id = identifier(req.params.id);
    const focusMonth = returnMonth(req.body.focusMonth);
    if (!id || !store.deleteSpending(id)) return res.redirect(`/cashflow?month=${focusMonth}&error=1`);
    return res.redirect(`/cashflow?month=${focusMonth}&saved=1`);
  });

  app.get("/vehicle", asyncRoute(async (req, res) => {
    const vehicle = store.vehicle();
    const vehicleProfile = store.vehicleProfile();
    const { focusMonth } = focusContext(req);
    const now = typeof currentDate === "function" ? currentDate() : currentDate;
    const settings = store.settings();
    const vehicleSetupMissing = !settings["vehicle.payment_day"];
    const vehicleDay = Number(settings["vehicle.payment_day"] || 16);
    const vehicleDueDate = datedDay(focusMonth, Number.isInteger(vehicleDay) ? vehicleDay : 16);
    const payments = store.vehiclePaymentsForMonth(focusMonth);
    const allPayments = store.vehiclePayments();
    const vehicleBalanceTrend = monthChangeData([
      ...store.monthlyStatements().map((statement) => ({
        date: statement.vehicle_balance_as_of || `${statement.month_key}-01`,
        amount_cents: statement.vehicle_balance_cents,
      })),
      { date: vehicle.balance_as_of, amount_cents: vehicle.balance_cents },
    ], { mode: "latest", reduction: true });
    const vehiclePrompt = vehicleSetupMissing ? null : monthDuePrompt({
      dueDate: vehicleDueDate,
      currentDate: now,
      paid: payments.some((payment) => payment.status === "completed" && payment.payment_date >= vehicleDueDate),
    });
    const vehicleInsights = vehicleProfileInsights(vehicleProfile, now);
    const smartAlerts = activeSmartAlerts(store, vehicleSmartAlerts({
      vehicle,
      payments,
      focusMonth,
      currentDate: now,
      vehicleSetupMissing,
      vehicleDueDate,
      profile: vehicleProfile,
      profileInsights: vehicleInsights,
    }));
    const dailyNews = await news.forTab("vehicle", { vehicle });
    res.render("vehicle", {
      ...common("vehicle", req),
      charts: { vehicle: vehicleChart(vehicle, vehicleBalanceTrend) },
      vehicle,
      vehicleProfile,
      vehicleInsights,
      payments,
      paymentTrend: monthChangeData(allPayments, { dateKey: "payment_date", amountKey: "amount_cents" }),
      principalTrend: monthChangeData(allPayments.filter((payment) => payment.principal_cents > 0), { dateKey: "payment_date", amountKey: "principal_cents" }),
      vehicleBalanceTrend,
      vehicleSetupMissing,
      vehiclePrompt,
      smartAlerts,
      dailyNews,
      newsTitle: "Vehicle recalls, ownership, and auto-loan updates",
      csrf: issueCsrf(req, res),
      today: dateKey(now),
      message: req.query.saved === "1" ? "Vehicle loan update saved." : "",
      error: req.query.error === "1" ? "Please check the payment, payoff, or ownership details." : "",
    });
  }));

  app.post("/vehicle/profile", requireCsrf, confirmation, (req, res) => {
    const focusMonth = returnMonth(req.body.focusMonth);
    const entry = vehicleProfileEntry(req.body);
    if (!entry) return res.redirect(`/vehicle?month=${focusMonth}&error=1`);
    store.updateVehicleProfile(entry);
    store.updateVehicleLoanTerms({
      apr: entry.apr,
      monthlyPaymentCents: entry.monthlyPaymentCents,
      maturityDate: entry.maturityDate,
    });
    return res.redirect(`/vehicle?month=${focusMonth}&saved=1`);
  });

  app.post("/vehicle/mileage", requireCsrf, confirmation, (req, res) => {
    const focusMonth = returnMonth(req.body.focusMonth);
    const currentMileage = mileage(req.body.currentMileage);
    const mileageAsOf = date(req.body.mileageAsOf) || dateKey(typeof currentDate === "function" ? currentDate() : currentDate);
    if (currentMileage === null) return res.redirect(`/vehicle?month=${focusMonth}&error=1`);
    store.updateVehicleMileage({ currentMileage, mileageAsOf });
    return res.redirect(`/vehicle?month=${focusMonth}&saved=1`);
  });

  app.post("/vehicle/balance", requireCsrf, confirmation, (req, res) => {
    const balanceCents = amount(req.body.balance, { allowZero: true });
    const balanceDate = date(req.body.balanceDate);
    const focusMonth = returnMonth(req.body.focusMonth);
    if (balanceCents === null || !balanceDate) return res.redirect(`/vehicle?month=${focusMonth}&error=1`);
    store.updateVehicleBalance(balanceCents, balanceDate);
    return res.redirect(`/vehicle?month=${focusMonth}&saved=1`);
  });

  app.post("/vehicle/settings/payment", requireCsrf, (req, res) => {
    const focusMonth = returnMonth(req.body.focusMonth);
    const paymentDay = dayOfMonth(req.body.paymentDay);
    if (!paymentDay) return res.redirect(`/vehicle?month=${focusMonth}&error=1`);
    store.saveSetting("vehicle.payment_day", String(paymentDay));
    return res.redirect(`/vehicle?month=${focusMonth}&saved=1`);
  });

  app.post("/vehicle/payments/due", requireCsrf, (req, res) => {
    const focusMonth = returnMonth(req.body.focusMonth);
    const entry = {
      date: date(req.body.paymentDate),
      amountCents: amount(req.body.amount),
      principalCents: amount(req.body.principal || "0", { allowZero: true }),
      status: "completed",
      note: text(req.body.note || "Smart due-date capture", 100),
    };
    if (!entry.date || !entry.amountCents || entry.principalCents === null) {
      return res.redirect(`/vehicle?month=${focusMonth}&error=1`);
    }
    store.addVehiclePayment(entry);
    return res.redirect(`/vehicle?month=${entry.date.slice(0, 7)}&saved=1`);
  });

  app.post("/vehicle/payments", requireCsrf, confirmation, (req, res) => {
    const entry = {
      date: date(req.body.paymentDate),
      amountCents: amount(req.body.amount),
      principalCents: amount(req.body.principal || "0", { allowZero: true }),
      status: req.body.status === "completed" ? "completed" : req.body.status === "scheduled" ? "scheduled" : "",
      note: text(req.body.note, 100),
    };
    const focusMonth = returnMonth(req.body.focusMonth);
    if (!entry.date || !entry.amountCents || entry.principalCents === null || !entry.status) {
      return res.redirect(`/vehicle?month=${focusMonth}&error=1`);
    }
    store.addVehiclePayment(entry);
    return res.redirect(`/vehicle?month=${focusMonth}&saved=1`);
  });

  app.post("/vehicle/payments/:id/update", requireCsrf, confirmation, (req, res) => {
    const id = identifier(req.params.id);
    const entry = {
      date: date(req.body.paymentDate),
      amountCents: amount(req.body.amount),
      principalCents: amount(req.body.principal || "0", { allowZero: true }),
      status: req.body.status === "completed" ? "completed" : req.body.status === "scheduled" ? "scheduled" : "",
      note: text(req.body.note, 100),
    };
    const focusMonth = returnMonth(req.body.focusMonth);
    if (!id || !entry.date || !entry.amountCents || entry.principalCents === null || !entry.status || !store.updateVehiclePayment(id, entry)) {
      return res.redirect(`/vehicle?month=${focusMonth}&error=1`);
    }
    return res.redirect(`/vehicle?month=${focusMonth}&saved=1`);
  });

  app.post("/vehicle/payments/:id/delete", requireCsrf, confirmation, (req, res) => {
    const id = identifier(req.params.id);
    const focusMonth = returnMonth(req.body.focusMonth);
    if (!id || !store.deleteVehiclePayment(id)) return res.redirect(`/vehicle?month=${focusMonth}&error=1`);
    return res.redirect(`/vehicle?month=${focusMonth}&saved=1`);
  });

  app.use((req, res) => errorPage(req, res, { status: 404 }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    return errorPage(req, res, {
      status,
      title: error?.title,
      detail: error?.detail,
    });
  });
  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = createApp({
    dbPath: process.env.DB_PATH || join(here, "data", "finance.sqlite"),
    newsProvider: process.env.NEWS_DISABLED === "1" || process.env.NEWS_DISABLED === "true" ? false : undefined,
  });
  // The localhost pass is for local development only, so never expose it beyond loopback.
  const localPass = process.env.LOCAL_PASS === "true" || process.env.LOCAL_PASS === "1";
  const host = process.env.HOST || (localPass ? "127.0.0.1" : undefined);
  const server = app.listen(port, host, () => {
    console.log(`FinPath is running at http://localhost:${port}`);
  });
  globalThis.finpathServer = server;
}
