// FinPath charts: ApexCharts views over the JSON the server embeds in #financeCharts.
// Colors come from CSS custom properties, so the light and dark themes each use their own
// validated palette, and charts re-render when the theme toggles.

const { addMonths, comparePayoff } = await import(`./payoff.js${new URL(import.meta.url).search}`);

const dataElement = document.getElementById("financeCharts");
const data = dataElement ? JSON.parse(dataElement.textContent || "{}") : {};
const csrfToken = document.querySelector("meta[name='csrf-token']")?.content || "";
const registry = [];

const wholeDollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const compactDollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 });
const exactDollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const money = (cents) => exactDollars.format((cents || 0) / 100);
const moneyCompact = (dollars) => compactDollars.format(dollars || 0);
const monthNameFormat = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const shortMonthFormat = new Intl.DateTimeFormat("en-US", { month: "short", year: "2-digit", timeZone: "UTC" });
const monthName = (key) => (key ? monthNameFormat.format(new Date(`${key}-01T00:00:00Z`)) : "Not on this pace");
const shortMonth = (key) => shortMonthFormat.format(new Date(`${key}-01T00:00:00Z`)).replace(" ", " '");

function palette() {
  const style = getComputedStyle(document.documentElement);
  const read = (name) => style.getPropertyValue(name).trim();
  return {
    dark: document.documentElement.dataset.theme === "dark",
    font: read("--font-sans") || "system-ui, sans-serif",
    text: read("--text"),
    muted: read("--muted"),
    line: read("--line"),
    surface: read("--surface"),
    accent: read("--crimson"),
    series: [1, 2, 3, 4, 5, 6].map((slot) => read(`--series-${slot}`)),
    other: read("--series-other"),
  };
}

// A y-axis that ends just above the data on a round step, instead of ApexCharts' generous default.
function valueAxis(values) {
  const peak = Math.max(0, ...values);
  if (peak <= 0) return { min: 0, max: 100, tickAmount: 4, labels: { formatter: moneyCompact } };
  const magnitude = 10 ** Math.floor(Math.log10(peak / 4));
  const step = [1, 2, 2.5, 5, 10].map((factor) => factor * magnitude).find((candidate) => Math.ceil(peak / candidate) <= 5);
  const ticks = Math.max(Math.ceil((peak * 1.04) / step), 2);
  return { min: 0, max: ticks * step, tickAmount: ticks, labels: { formatter: moneyCompact } };
}

// About one month label per 90px of chart width, so labels never collide on a phone.
function xTicks(element, count) {
  const width = element?.clientWidth || 800;
  return Math.max(2, Math.min(8, count - 1, Math.floor(width / 90)));
}

function baseOptions(colors, type, height) {
  return {
    chart: {
      type,
      height,
      // The stylesheet is served from /vendor/apexcharts.css; an injected <style> would break the CSP.
      injectStyleSheet: false,
      fontFamily: colors.font,
      foreColor: colors.muted,
      toolbar: { show: false },
      zoom: { enabled: false },
      parentHeightOffset: 0,
      background: "transparent",
      animations: { enabled: !window.matchMedia("(prefers-reduced-motion: reduce)").matches, speed: 320 },
    },
    theme: { mode: colors.dark ? "dark" : "light" },
    dataLabels: { enabled: false },
    grid: {
      borderColor: colors.line,
      strokeDashArray: 0,
      padding: { left: 14, right: 14 },
      xaxis: { lines: { show: false } },
    },
    legend: {
      position: "top",
      horizontalAlign: "left",
      fontSize: "12px",
      labels: { colors: colors.text },
      markers: { size: 6, shape: "square", strokeWidth: 0 },
      itemMargin: { horizontal: 10, vertical: 0 },
    },
    tooltip: { theme: colors.dark ? "dark" : "light" },
    states: { hover: { filter: { type: "darken", value: 0.92 } }, active: { filter: { type: "none" } } },
  };
}

function mount(element, build) {
  if (!element || typeof window.ApexCharts !== "function") return null;
  const entry = { element, build, chart: null };
  entry.chart = new window.ApexCharts(element, build(palette(), element));
  entry.chart.render();
  registry.push(entry);
  return entry;
}

function rebuildAll() {
  const colors = palette();
  for (const entry of registry) {
    entry.chart.destroy();
    entry.chart = new window.ApexCharts(entry.element, entry.build(colors, entry.element));
    entry.chart.render();
  }
}

document.addEventListener("finpath:themechange", () => window.requestAnimationFrame(rebuildAll));

/* ---------- Cash flow: income vs. spending ---------- */

function cashflowOptions(series) {
  return (colors) => ({
    ...baseOptions(colors, "bar", 300),
    series: [
      { name: "Income", data: series.incomeCents.map((cents) => cents / 100) },
      { name: "Spending", data: series.spendingCents.map((cents) => cents / 100) },
    ],
    colors: [colors.series[0], colors.series[1]],
    plotOptions: { bar: { columnWidth: "56%", borderRadius: 4, borderRadiusApplication: "end" } },
    stroke: { show: true, width: 2, colors: [colors.surface] },
    xaxis: { categories: series.labels, axisBorder: { color: colors.line }, axisTicks: { show: false }, labels: { rotate: 0, hideOverlappingLabels: true } },
    yaxis: valueAxis(series.incomeCents.concat(series.spendingCents).map((cents) => cents / 100)),
    fill: { opacity: 1 },
    tooltip: { ...baseOptions(colors).tooltip, shared: true, intersect: false, y: { formatter: (value) => wholeDollars.format(value) } },
  });
}

/* ---------- Where it goes: spending by category ---------- */

function breakdownOptions(breakdown) {
  return (colors) => ({
    ...baseOptions(colors, "donut", 300),
    series: breakdown.slices.map((slice) => slice.amountCents / 100),
    labels: breakdown.slices.map((slice) => slice.label),
    colors: breakdown.slices.map((slice, index) => (slice.other ? colors.other : colors.series[index])),
    stroke: { width: 2, colors: [colors.surface] },
    legend: { ...baseOptions(colors).legend, position: "bottom", horizontalAlign: "center" },
    plotOptions: {
      pie: {
        expandOnClick: false,
        donut: {
          size: "68%",
          labels: {
            show: true,
            name: { color: colors.muted, fontSize: "12px", offsetY: 18 },
            value: { color: colors.text, fontSize: "26px", fontFamily: colors.font, fontWeight: 600, offsetY: -14, formatter: (value) => wholeDollars.format(Number(value)) },
            total: { show: true, label: "Spent", color: colors.muted, fontSize: "12px", formatter: () => money(breakdown.totalCents) },
          },
        },
      },
    },
    tooltip: { ...baseOptions(colors).tooltip, y: { formatter: (value) => wholeDollars.format(value) } },
  });
}

/* ---------- Debt payoff: projection, controls, milestones ---------- */

const MAX_CHART_MONTHS = 120;

function payoffState(payoff) {
  return { strategy: payoff.strategy || "avalanche", extraCents: payoff.extraCents || 0 };
}

function computePayoff(payoff, state) {
  const comparison = comparePayoff(payoff.accounts, state);
  const { plan } = comparison;
  const months = plan.months.slice(0, MAX_CHART_MONTHS + 1);
  return { comparison, plan, months, labels: months.map((row) => shortMonth(addMonths(payoff.startMonth, row.month))) };
}

// Up to six accounts keep their own color; any beyond that share "Other cards".
function payoffSeries(payoff, projection) {
  const names = payoff.accounts.map((account) => account.name);
  const keep = names.slice(0, 6);
  const series = keep.map((name, index) => ({ name, data: projection.months.map((row) => row.balances[index] / 100) }));
  if (names.length > 6) {
    series.push({ name: "Other cards", data: projection.months.map((row) => row.balances.slice(6).reduce((sum, cents) => sum + cents, 0) / 100) });
  }
  return series;
}

function payoffOptions(payoff, getProjection) {
  return (colors, element) => {
    const projection = getProjection();
    const series = payoffSeries(payoff, projection);
    return {
      ...baseOptions(colors, "area", 320),
      chart: { ...baseOptions(colors, "area", 320).chart, stacked: true },
      series,
      colors: series.map((entry, index) => (index < 6 ? colors.series[index] : colors.other)),
      stroke: { curve: "smooth", width: 1.5 },
      fill: { type: "solid", opacity: colors.dark ? 0.55 : 0.7 },
      markers: { size: 0, hover: { size: 4 } },
      xaxis: { categories: projection.labels, tickAmount: xTicks(element, projection.labels.length), axisBorder: { color: colors.line }, axisTicks: { show: false }, labels: { rotate: 0, hideOverlappingLabels: true } },
      yaxis: valueAxis(projection.months.map((row) => row.totalCents / 100)),
      tooltip: { ...baseOptions(colors).tooltip, shared: true, intersect: false, y: { formatter: (value) => wholeDollars.format(value) } },
    };
  };
}

function trailOptions(payoff, getProjection) {
  return (colors, element) => {
    const projection = getProjection();
    const { plan } = projection;
    const points = [{ x: projection.labels[0], y: projection.months[0].totalCents / 100, label: "You are here", color: colors.accent, below: false }];
    let lastLabelled = 0;
    for (const debt of plan.debts.filter((entry) => entry.payoffMonth > 0 && entry.payoffMonth <= MAX_CHART_MONTHS).sort((left, right) => left.payoffMonth - right.payoffMonth)) {
      const spaced = debt.payoffMonth - lastLabelled >= 4;
      points.push({
        x: projection.labels[debt.payoffMonth],
        y: projection.months[debt.payoffMonth].totalCents / 100,
        label: spaced ? debt.name.split(" ")[0] : "",
        color: colors.series[0],
      });
      if (spaced) lastLabelled = debt.payoffMonth;
    }
    return {
      ...baseOptions(colors, "area", 280),
      series: [{ name: "Total debt", data: projection.months.map((row) => row.totalCents / 100) }],
      colors: [colors.series[0]],
      stroke: { curve: "smooth", width: 3 },
      fill: { type: "gradient", gradient: { shadeIntensity: 0, opacityFrom: colors.dark ? 0.28 : 0.22, opacityTo: 0.02, stops: [0, 100] } },
      markers: { size: 0, hover: { size: 5 } },
      legend: { show: false },
      xaxis: { categories: projection.labels, tickAmount: xTicks(element, projection.labels.length), axisBorder: { color: colors.line }, axisTicks: { show: false }, labels: { rotate: 0, hideOverlappingLabels: true } },
      yaxis: valueAxis(projection.months.map((row) => row.totalCents / 100)),
      annotations: {
        points: points.map((point, index) => ({
          x: point.x,
          y: point.y,
          marker: { size: index === 0 ? 6 : 5, fillColor: index === 0 ? point.color : colors.surface, strokeColor: point.color, strokeWidth: 2.5 },
          label: point.label
            ? { text: point.label, borderWidth: 0, offsetY: -6, style: { background: "transparent", color: index === 0 ? point.color : colors.text, fontSize: "11px", fontWeight: 650, fontFamily: colors.font } }
            : { text: "" },
        })),
      },
      tooltip: { ...baseOptions(colors).tooltip, y: { formatter: (value) => wholeDollars.format(value) } },
    };
  };
}

function renderPayoffText(root, payoff, projection) {
  const { comparison, plan } = projection;
  const set = (name, value) => root.querySelectorAll(`[data-payoff-stat="${name}"]`).forEach((element) => { element.textContent = value; });
  const debtFreeKey = plan.debtFreeMonth === null ? null : addMonths(payoff.startMonth, plan.debtFreeMonth);
  set("debtFree", debtFreeKey ? monthName(debtFreeKey) : "Not on this pace");
  set("months", plan.debtFreeMonth === null ? "Payments do not cover interest yet" : plan.debtFreeMonth === 0 ? "Already debt-free" : `${plan.debtFreeMonth} ${plan.debtFreeMonth === 1 ? "month" : "months"} from now`);
  set("interest", money(plan.totalInterestCents));
  set("saved", comparison.interestSavedCents === null ? "Not available" : money(comparison.interestSavedCents));
  set("sooner", comparison.monthsSooner ? `${comparison.monthsSooner} months sooner than minimums only` : "Same pace as minimums only");
  set("strategy", plan.strategy === "snowball" ? "Snowball" : "Avalanche");
  set("extra", plan.extraCents ? `${money(plan.extraCents)} extra a month` : "minimums only, no extra");

  root.querySelectorAll("[data-payoff-milestones]").forEach((list) => {
    const rows = plan.debts
      .map((debt, index) => ({ ...debt, balanceCents: payoff.accounts[index].balance_cents }))
      .sort((left, right) => (left.payoffMonth ?? Infinity) - (right.payoffMonth ?? Infinity) || left.name.localeCompare(right.name));
    const limit = Number(list.dataset.limit || rows.length);
    const horizon = Math.max(plan.debtFreeMonth || 1, 1);
    list.querySelectorAll("[data-milestone]").forEach((element) => element.remove());
    for (const debt of rows.slice(0, limit)) {
      const item = document.createElement(list.tagName === "TBODY" ? "tr" : "li");
      item.dataset.milestone = "";
      const when = debt.payoffMonth === null ? "Not on this pace" : monthName(addMonths(payoff.startMonth, debt.payoffMonth));
      if (list.tagName === "TBODY") {
        for (const value of [debt.name, `${debt.apr.toFixed(2)}%`, money(debt.balanceCents), money(debt.interestCents), when]) {
          const cell = document.createElement("td");
          cell.textContent = value;
          item.append(cell);
        }
      } else {
        const meter = document.createElement("progress");
        meter.max = 100;
        meter.value = debt.payoffMonth === null ? 0 : Math.max(4, Math.round((1 - debt.payoffMonth / (horizon + 1)) * 100));
        meter.setAttribute("aria-hidden", "true");
        const name = document.createElement("strong");
        name.textContent = debt.name;
        const detail = document.createElement("small");
        detail.textContent = debt.payoffMonth === null ? when : `Paid off ${when}`;
        item.append(meter, name, detail);
      }
      list.append(item);
    }
  });
}

let saveTimer = 0;
function savePreferences(state) {
  if (!csrfToken) return;
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    const body = new URLSearchParams({ _csrf: csrfToken, strategy: state.strategy, extra: (state.extraCents / 100).toFixed(2) });
    window.fetch("/settings/payoff", {
      method: "POST",
      credentials: "same-origin",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: body.toString(),
    }).catch(() => {});
  }, 500);
}

function setupPayoff(payoff) {
  const roots = document.querySelectorAll("[data-payoff-root]");
  if (!roots.length || !payoff.accounts) return;
  const state = payoffState(payoff);
  let projection = computePayoff(payoff, state);
  const getProjection = () => projection;
  const charts = [];
  roots.forEach((root) => {
    const payoffChart = root.querySelector("[data-chart='payoff']");
    const trailChart = root.querySelector("[data-chart='trail']");
    if (payoff.accounts.length) {
      if (payoffChart) charts.push(mount(payoffChart, payoffOptions(payoff, getProjection)));
      if (trailChart) charts.push(mount(trailChart, trailOptions(payoff, getProjection)));
    }
    renderPayoffText(root, payoff, projection);
  });

  const update = () => {
    projection = computePayoff(payoff, state);
    const colors = palette();
    for (const entry of charts.filter(Boolean)) entry.chart.updateOptions(entry.build(colors, entry.element), true, false);
    roots.forEach((root) => renderPayoffText(root, payoff, projection));
    document.querySelectorAll("[data-payoff-strategy]").forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.payoffStrategy === state.strategy)));
    savePreferences(state);
  };

  document.querySelectorAll("[data-payoff-strategy]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.payoffStrategy === state.strategy));
    button.addEventListener("click", () => {
      if (state.strategy === button.dataset.payoffStrategy) return;
      state.strategy = button.dataset.payoffStrategy === "snowball" ? "snowball" : "avalanche";
      update();
    });
  });
  document.querySelectorAll("[data-payoff-extra]").forEach((input) => {
    input.addEventListener("input", () => {
      const dollars = Number.parseFloat(input.value);
      const cents = Number.isFinite(dollars) && dollars > 0 ? Math.min(Math.round(dollars * 100), 100000000) : 0;
      if (cents === state.extraCents) return;
      state.extraCents = cents;
      update();
    });
  });
}

/* ---------- Vehicle loan path ---------- */

function vehicleOptions(vehicle) {
  return (colors, element) => {
    const rows = vehicle.recorded.concat(vehicle.projected);
    const labels = rows.map((row) => shortMonth(row.month));
    const todayIndex = vehicle.recorded.length;
    return {
      ...baseOptions(colors, "area", 280),
      series: [{ name: "Loan balance", data: rows.map((row) => row.balanceCents / 100) }],
      colors: [colors.series[2]],
      stroke: { curve: "smooth", width: 2.5 },
      fill: { type: "gradient", gradient: { shadeIntensity: 0, opacityFrom: colors.dark ? 0.3 : 0.22, opacityTo: 0.02, stops: [0, 100] } },
      markers: { size: 0, hover: { size: 5 } },
      legend: { show: false },
      xaxis: { categories: labels, tickAmount: xTicks(element, labels.length), axisBorder: { color: colors.line }, axisTicks: { show: false }, labels: { rotate: 0, hideOverlappingLabels: true } },
      yaxis: valueAxis(rows.map((row) => row.balanceCents / 100)),
      annotations: {
        points: [
          { x: labels[todayIndex], y: rows[todayIndex]?.balanceCents / 100, marker: { size: 6, fillColor: colors.accent, strokeColor: colors.surface, strokeWidth: 2 }, label: { text: "Today", borderWidth: 0, offsetY: -6, style: { background: "transparent", color: colors.accent, fontSize: "11px", fontWeight: 650, fontFamily: colors.font } } },
          ...(vehicle.payoffMonth ? [{ x: labels.at(-1), y: 0, marker: { size: 5, fillColor: colors.surface, strokeColor: colors.series[0], strokeWidth: 2.5 }, label: { text: "Paid off", borderWidth: 0, offsetY: -6, textAnchor: "end", style: { background: "transparent", color: colors.text, fontSize: "11px", fontWeight: 650, fontFamily: colors.font } } }] : []),
        ],
      },
      tooltip: { ...baseOptions(colors).tooltip, y: { formatter: (value) => wholeDollars.format(value) } },
    };
  };
}

/* ---------- Boot ---------- */

if (data.cashflow) {
  document.querySelectorAll("[data-chart='cashflow']").forEach((element) => mount(element, cashflowOptions(data.cashflow)));
}
if (data.breakdown && data.breakdown.slices.length) {
  document.querySelectorAll("[data-chart='breakdown']").forEach((element) => mount(element, breakdownOptions(data.breakdown)));
}
if (data.payoff) setupPayoff(data.payoff);
if (data.vehicle && data.vehicle.projected.length > 1) {
  document.querySelectorAll("[data-chart='vehicle']").forEach((element) => mount(element, vehicleOptions(data.vehicle)));
}
document.documentElement.classList.add("charts-ready");
