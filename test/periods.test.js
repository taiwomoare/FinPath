import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createPeriods, cycleOverrides, periodConfig, rangeLabel } from "../periods.js";

describe("cashflow tracking periods", () => {
  it("uses calendar months unless pay-cycle tracking is on", () => {
    const calendar = createPeriods(periodConfig({}));
    assert.deepEqual(calendar.rangeOf("2026-02"), { monthKey: "2026-02", start: "2026-02-01", end: "2026-02-28", adjusted: false });
    assert.equal(calendar.keyOf("2026-02-28"), "2026-02");
    assert.equal(createPeriods(periodConfig({ "cashflow.period": "cycle", "cashflow.cycle_day": "1" })).enabled, false);
  });

  it("names a cycle after the month it ends in", () => {
    const cycle = createPeriods(periodConfig({ "cashflow.period": "cycle", "cashflow.cycle_day": "23" }));
    assert.deepEqual(cycle.rangeOf("2026-12"), { monthKey: "2026-12", start: "2026-11-23", end: "2026-12-22", adjusted: false });
    assert.equal(rangeLabel(cycle.rangeOf("2026-12")), "Nov 23 – Dec 22");
    assert.equal(cycle.keyOf("2026-11-22"), "2026-11");
    assert.equal(cycle.keyOf("2026-11-23"), "2026-12");
    assert.equal(cycle.keyOf("2026-12-23"), "2027-01");
    const late = createPeriods(periodConfig({ "cashflow.period": "cycle", "cashflow.cycle_day": "31" }));
    assert.deepEqual([late.rangeOf("2026-03").start, late.rangeOf("2026-03").end], ["2026-02-28", "2026-03-30"], "day 31 uses each month's last day");
  });

  it("moves one cycle without gaps or overlaps", () => {
    const config = periodConfig({ "cashflow.period": "cycle", "cashflow.cycle_day": "23" });
    const changes = cycleOverrides(config, "2026-12", "2026-11-21", "2026-12-20");
    assert.deepEqual(changes, { "2026-12": "2026-11-21", "2027-01": "2026-12-21" });
    const settings = { "cashflow.period": "cycle", "cashflow.cycle_day": "23" };
    for (const [month, start] of Object.entries(changes)) settings[`cashflow.cycle_start.${month}`] = start;
    const moved = createPeriods(periodConfig(settings));
    assert.equal(moved.rangeOf("2026-11").end, "2026-11-20");
    assert.equal(moved.rangeOf("2026-12").adjusted, true);
    assert.equal(moved.rangeOf("2027-01").start, "2026-12-21");
    assert.equal(moved.keyOf("2026-11-21"), "2026-12");
    // Typing the usual dates back clears the adjustments.
    assert.deepEqual(cycleOverrides(periodConfig(settings), "2026-12", "2026-11-23", "2026-12-22"), { "2026-12": "", "2027-01": "" });
  });

  it("refuses cycles that are too short, too long, or squeeze a neighbour", () => {
    const config = periodConfig({ "cashflow.period": "cycle", "cashflow.cycle_day": "23" });
    assert.equal(cycleOverrides(config, "2026-12", "2026-12-10", "2026-12-12"), null);
    assert.equal(cycleOverrides(config, "2026-12", "2026-10-01", "2026-12-22"), null);
    assert.equal(cycleOverrides(config, "2026-12", "2026-10-26", "2026-12-22"), null, "October 23 cycle would be 3 days");
    assert.equal(cycleOverrides(config, "2026-12", "2026-11-23", "2027-01-19"), null, "January cycle would be 3 days");
    assert.equal(cycleOverrides(periodConfig({}), "2026-12", "2026-11-23", "2026-12-22"), null);
  });
});
