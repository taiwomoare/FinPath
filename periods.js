// Cashflow tracking periods. By default a month is the calendar month. With pay-cycle tracking on,
// each period runs from a start day in one month to the day before the next period starts, and is
// named after the month it ends in: with day 23, "December" is Nov 23 to Dec 22.
// Any single cycle's start can be moved (payroll comes early or late); the cycle before it then
// ends the day before, so periods never overlap or leave gaps.
import { addMonths } from "./public/payoff.js";

export const MIN_CYCLE_DAYS = 7;
export const MAX_CYCLE_DAYS = 62;

export function shiftDate(isoDate, days) {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function daysBetween(start, end) {
  return Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000);
}

function dayInMonth(monthKey, day) {
  const [year, month] = monthKey.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${monthKey}-${String(Math.min(day, lastDay)).padStart(2, "0")}`;
}

/** Reads the saved settings: cashflow.period, cashflow.cycle_day, cashflow.cycle_start.YYYY-MM. */
export function periodConfig(settings = {}) {
  const startDay = Number(settings["cashflow.cycle_day"]);
  const enabled = settings["cashflow.period"] === "cycle" && Number.isInteger(startDay) && startDay >= 2 && startDay <= 31;
  const overrides = {};
  for (const [key, value] of Object.entries(settings)) {
    const match = /^cashflow\.cycle_start\.(\d{4}-\d{2})$/.exec(key);
    if (match && /^\d{4}-\d{2}-\d{2}$/.test(value || "")) overrides[match[1]] = value;
  }
  return { enabled, startDay: enabled ? startDay : 1, overrides: enabled ? overrides : {} };
}

export function createPeriods(config) {
  const startOf = (monthKey) => {
    if (!config.enabled) return `${monthKey}-01`;
    return config.overrides[monthKey] || dayInMonth(addMonths(monthKey, -1), config.startDay);
  };
  const rangeOf = (monthKey) => {
    const start = startOf(monthKey);
    const end = shiftDate(startOf(addMonths(monthKey, 1)), -1);
    return { monthKey, start, end, adjusted: Boolean(config.enabled && config.overrides[monthKey]) };
  };
  // The period (by name) a date falls in.
  const keyOf = (isoDate) => {
    const month = String(isoDate).slice(0, 7);
    if (!config.enabled) return month;
    if (isoDate >= startOf(addMonths(month, 2))) return addMonths(month, 2);
    if (isoDate >= startOf(addMonths(month, 1))) return addMonths(month, 1);
    if (isoDate >= startOf(month)) return month;
    return addMonths(month, -1);
  };
  return { enabled: config.enabled, startDay: config.startDay, startOf, rangeOf, keyOf };
}

/**
 * Works out the settings to save when one cycle's dates are moved. Returns null when the range
 * isn't usable, otherwise { [monthKey]: startDate or "" } where "" clears an override.
 */
export function cycleOverrides(config, monthKey, start, end) {
  if (!config.enabled || !start || !end) return null;
  const length = daysBetween(start, end) + 1;
  if (length < MIN_CYCLE_DAYS || length > MAX_CYCLE_DAYS) return null;
  const nextKey = addMonths(monthKey, 1);
  const current = createPeriods(config);
  // The cycle before keeps at least a week, and so does the one after.
  if (daysBetween(current.startOf(addMonths(monthKey, -1)), start) < MIN_CYCLE_DAYS) return null;
  if (daysBetween(shiftDate(end, 1), current.startOf(addMonths(monthKey, 2))) < MIN_CYCLE_DAYS) return null;
  const usual = createPeriods({ ...config, overrides: {} });
  const nextStart = shiftDate(end, 1);
  return {
    [monthKey]: start === usual.startOf(monthKey) ? "" : start,
    [nextKey]: nextStart === usual.startOf(nextKey) ? "" : nextStart,
  };
}

const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** "Nov 23 – Dec 22" */
export function rangeLabel(range) {
  const format = (iso) => shortDate.format(new Date(`${iso}T00:00:00Z`));
  return `${format(range.start)} – ${format(range.end)}`;
}
