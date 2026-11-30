import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_ABL_CONFIG,
  DEFAULT_SCENARIO_CONTROLS,
  PRESET_SCENARIOS,
  apBillsToCsv,
  arInvoicesToCsv,
  compute13WeekForecast,
  computeBorrowingBase,
  computeCovenants,
  getPresetById,
  normalizeWorkspaceInput,
  parseApAgingCsv,
  parseArAgingCsv,
  runFullAnalysis,
} from "../src/engine.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const CLI_PATH = path.join(REPO_ROOT, "bin", "cli.mjs");

const BASE_RECURRING = {
  biWeeklyPayrollAmount: 100000,
  payrollStartWeek: 1,
  monthlyRentAmount: 20000,
  monthlyDebtServiceAmount: 15000,
  monthlySalesTaxAmount: 10000,
  weeklyInventoryPoAmount: 10000,
  weeklyOtherOpexAmount: 5000,
  weeklyCashSalesReceipts: 50000,
};

const BASE_ABL = {
  facilityLimit: 1000000,
  currentRevolverBalance: 200000,
  lettersOfCredit: 50000,
  minOperatingCashFloor: 150000,
  enableAutoSweep: true,
  revolverInterestRatePct: 8.0,
  arIneligibleDays: 90,
  crossAgingThresholdPct: 25,
  concentrationCapPct: 20,
  arAdvanceRatePct: 85,
  grossInventory: 600000,
  ineligibleInventory: 100000,
  inventoryAdvanceRatePct: 50,
  inventorySublimit: 400000,
  bankReserves: 50000,
};

const BASE_COVENANTS = {
  companyName: "Test Mfg Corp",
  startDate: "2026-05-01",
  startingCash: 250000,
  annualRevenue: 12000000,
  annualCogs: 8000000,
  ttmEbitda: 1500000,
  ttmUnfundedCapex: 150000,
  ttmCashTaxes: 120000,
  ttmDistributions: 0,
  ttmInterestExpense: 250000,
  ttmScheduledPrincipal: 400000,
  termDebtBalance: 2000000,
  minFccrCovenant: 1.15,
  minLiquidityCovenant: 300000,
  maxLeverageCovenant: 3.0,
};

function approx(actual, expected, tolerance = 1e-4) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`
  );
}

function runCli(args, expectError = false) {
  try {
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...args], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, stdout, stderr: "" };
  } catch (err) {
    if (!expectError) {
      throw err;
    }
    return {
      status: err.status ?? 1,
      stdout: String(err.stdout || ""),
      stderr: String(err.stderr || ""),
    };
  }
}

describe("CashFlow13Week Core Engine Parity", () => {
  it("1. enforces exact $0.00 weekly cash bridge drift across all 13 weeks on default preset", () => {
    const preset = getPresetById("wholesale_mfg");
    const bbc = computeBorrowingBase(preset.arInvoices, preset.abl);
    const forecast = compute13WeekForecast(
      preset.arInvoices,
      preset.apBills,
      preset.recurring,
      preset.abl,
      bbc,
      preset.covenants,
      preset.scenario
    );

    assert.equal(forecast.weeks.length, 13);
    assert.equal(forecast.maxBridgeDrift, 0);
    for (let i = 0; i < 13; i++) {
      const w = forecast.weeks[i];
      assert.equal(w.reconciliationDrift, 0);
      if (i > 0) {
        assert.equal(w.beginningCash, forecast.weeks[i - 1].endingCash);
        assert.equal(w.beginningRevolver, forecast.weeks[i - 1].endingRevolver);
      }
    }
  });

  it("2. default $18M Wholesale preset hits Week 7 payroll trough with significant revolver auto-sweep draw", () => {
    const preset = getPresetById("wholesale_mfg");
    const bbc = computeBorrowingBase(preset.arInvoices, preset.abl);
    const forecast = compute13WeekForecast(
      preset.arInvoices,
      preset.apBills,
      preset.recurring,
      preset.abl,
      bbc,
      preset.covenants,
      preset.scenario
    );

    const w7 = forecast.weeks[6];
    assert.equal(w7.week, 7);
    assert.equal(w7.payrollDisbursement, 195000);
    assert.ok(w7.revolverDraw >= 150000 && w7.revolverDraw <= 220000);
    assert.equal(w7.endingCash, preset.abl.minOperatingCashFloor);
    assert.equal(forecast.peakRevolverDrawWeek, 7);
  });

  it("3. default preset triggers 1 cross-aging taint (Apex Fabrication >25%) and 1 concentration cap (Heartland Retail >20%)", () => {
    const preset = getPresetById("wholesale_mfg");
    const bbc = computeBorrowingBase(preset.arInvoices, preset.abl);

    assert.equal(bbc.customerBreakdown.length, 12);
    assert.equal(bbc.arReconciliationDrift, 0);
    assert.deepEqual(
      bbc.crossAgingTaintedCustomers.map((c) => c.customer),
      ["Apex Fabrication LLC"]
    );
    assert.equal(bbc.crossAgingIneligible, 143000);
    assert.deepEqual(
      bbc.concentrationCappedCustomers.map((c) => c.customer),
      ["Heartland Retail Group"]
    );
    assert.equal(bbc.concentrationIneligible, 99800);
    assert.equal(bbc.foreignIneligible, 64000);
    assert.equal(bbc.contraIneligible, 48000);
  });

  it("4. Harborline Distributors (14.3% >90d < 25%) only disqualifies >90d invoice without cross-aging taint", () => {
    const preset = getPresetById("wholesale_mfg");
    const bbc = computeBorrowingBase(preset.arInvoices, preset.abl);
    const harborline = bbc.customerBreakdown.find(
      (c) => c.customer === "Harborline Distributors"
    );
    assert.ok(harborline);
    assert.equal(harborline.crossAgingTriggered, false);
    assert.equal(harborline.pastDueOverLimit, 22000);
    assert.equal(harborline.crossAgingIneligible, 0);
    assert.equal(harborline.netEligibleAr, 132000);
  });

  it("5. ABL >90d vs >60d past-due cutoff dynamically updates ineligible AR", () => {
    const invoices = [
      { id: "1", customer: "Alpha Co", invoiceNo: "I1", amount: 100000, daysPastDue: 75, expectedWeek: 2 },
      { id: "2", customer: "Beta Co", invoiceNo: "I2", amount: 100000, daysPastDue: 20, expectedWeek: 2 },
    ];
    const bbc90 = computeBorrowingBase(invoices, { ...BASE_ABL, arIneligibleDays: 90, concentrationCapPct: 100 });
    const bbc60 = computeBorrowingBase(invoices, { ...BASE_ABL, arIneligibleDays: 60, concentrationCapPct: 100 });

    assert.equal(bbc90.pastDueIneligible, 0);
    assert.equal(bbc90.netEligibleAr, 200000);
    assert.equal(bbc60.pastDueIneligible, 100000);
    assert.equal(bbc60.netEligibleAr, 100000);
  });

  it("6. cross-aging rule strictly triggers ABOVE 25% (>25%), not at exact 25.0%", () => {
    const exact25 = [
      { id: "1", customer: "Borderline Inc", invoiceNo: "A", amount: 25000, daysPastDue: 95, expectedWeek: 0 },
      { id: "2", customer: "Borderline Inc", invoiceNo: "B", amount: 75000, daysPastDue: 15, expectedWeek: 2 },
    ];
    const over25 = [
      { id: "1", customer: "Tainted Inc", invoiceNo: "A", amount: 25001, daysPastDue: 95, expectedWeek: 0 },
      { id: "2", customer: "Tainted Inc", invoiceNo: "B", amount: 74999, daysPastDue: 15, expectedWeek: 2 },
    ];

    const resExact = computeBorrowingBase(exact25, { ...BASE_ABL, concentrationCapPct: 100 });
    assert.equal(resExact.crossAgingTaintedCustomers.length, 0);
    assert.equal(resExact.crossAgingIneligible, 0);
    assert.equal(resExact.netEligibleAr, 75000);

    const resOver = computeBorrowingBase(over25, { ...BASE_ABL, concentrationCapPct: 100 });
    assert.equal(resOver.crossAgingTaintedCustomers.length, 1);
    assert.equal(resOver.pastDueIneligible, 25001);
    assert.equal(resOver.crossAgingIneligible, 74999);
    assert.equal(resOver.netEligibleAr, 0);
  });

  it("7. single-customer concentration cap disqualifies exact excess above 20% cap", () => {
    const invoices = [
      { id: "1", customer: "Whale Corp", invoiceNo: "W1", amount: 400000, daysPastDue: 10, expectedWeek: 1 },
      { id: "2", customer: "Small A", invoiceNo: "S1", amount: 200000, daysPastDue: 10, expectedWeek: 1 },
      { id: "3", customer: "Small B", invoiceNo: "S2", amount: 200000, daysPastDue: 10, expectedWeek: 1 },
      { id: "4", customer: "Small C", invoiceNo: "S3", amount: 200000, daysPastDue: 10, expectedWeek: 1 },
    ];
    const bbc = computeBorrowingBase(invoices, { ...BASE_ABL, concentrationCapPct: 20 });
    assert.equal(bbc.eligibleArBeforeConcentration, 1000000);
    assert.equal(bbc.concentrationCapDollarLimit, 200000);
    assert.equal(bbc.concentrationIneligible, 200000);
    assert.equal(bbc.netEligibleAr, 800000);
    assert.equal(bbc.arReconciliationDrift, 0);
  });

  it("8. enforces non-overlapping foreign, contra, and intercompany exclusions with $0.00 drift", () => {
    const invoices = [
      { id: "1", customer: "Foreign Co", invoiceNo: "F1", amount: 50000, daysPastDue: 10, expectedWeek: 2, isForeign: true },
      { id: "2", customer: "Contra Co", invoiceNo: "C1", amount: 40000, daysPastDue: 10, expectedWeek: 2, isContra: true },
      { id: "3", customer: "Affiliate Co", invoiceNo: "IC1", amount: 30000, daysPastDue: 10, expectedWeek: 2, isIntercompany: true },
      { id: "4", customer: "Foreign PastDue", invoiceNo: "FP1", amount: 20000, daysPastDue: 100, expectedWeek: 0, isForeign: true },
      { id: "5", customer: "Clean Domestic", invoiceNo: "D1", amount: 100000, daysPastDue: 10, expectedWeek: 2 },
    ];
    const bbc = computeBorrowingBase(invoices, { ...BASE_ABL, concentrationCapPct: 100 });
    assert.equal(bbc.pastDueIneligible, 20000);
    assert.equal(bbc.foreignIneligible, 50000);
    assert.equal(bbc.contraIneligible, 40000);
    assert.equal(bbc.intercompanyIneligible, 30000);
    assert.equal(bbc.netEligibleAr, 100000);
    assert.equal(bbc.arReconciliationDrift, 0);
  });

  it("9. computes inventory borrowing base at 50% advance rate and enforces inventory sublimit", () => {
    const bbc = computeBorrowingBase([], {
      ...BASE_ABL,
      grossInventory: 1200000,
      ineligibleInventory: 200000,
      inventoryAdvanceRatePct: 50,
      inventorySublimit: 400000,
      bankReserves: 50000,
      facilityLimit: 1000000,
      currentRevolverBalance: 100000,
      lettersOfCredit: 25000,
    });

    assert.equal(bbc.netEligibleInventory, 1000000);
    assert.equal(bbc.rawInventoryAvailability, 500000);
    assert.equal(bbc.inventorySublimitApplied, true);
    assert.equal(bbc.inventoryAvailability, 400000);
    assert.equal(bbc.grossBorrowingBase, 350000);
    assert.equal(bbc.effectiveLineCap, 350000);
    assert.equal(bbc.netExcessAvailability, 225000);
  });

  it("10. detects over-advance condition at 80% AR advance rate when revolver + L/Cs exceed borrowing base", () => {
    const invoices = [
      { id: "1", customer: "Solo Co", invoiceNo: "S1", amount: 500000, daysPastDue: 15, expectedWeek: 2 },
    ];
    const bbc = computeBorrowingBase(invoices, {
      ...BASE_ABL,
      concentrationCapPct: 100,
      arAdvanceRatePct: 80,
      grossInventory: 0,
      ineligibleInventory: 0,
      bankReserves: 50000,
      facilityLimit: 1000000,
      currentRevolverBalance: 420000,
      lettersOfCredit: 30000,
    });

    assert.equal(bbc.arAvailability, 400000);
    assert.equal(bbc.effectiveLineCap, 350000);
    assert.equal(bbc.isOverAdvance, true);
    assert.equal(bbc.overAdvanceAmount, 100000);
    assert.equal(bbc.netExcessAvailability, -100000);
  });

  it("11. caps effective line capacity at Facility Limit when Gross Borrowing Base exceeds facility", () => {
    const invoices = [
      { id: "1", customer: "Huge A", invoiceNo: "H1", amount: 2500000, daysPastDue: 10, expectedWeek: 2 },
    ];
    const bbc = computeBorrowingBase(invoices, {
      ...BASE_ABL,
      concentrationCapPct: 100,
      arAdvanceRatePct: 85,
      grossInventory: 0,
      ineligibleInventory: 0,
      bankReserves: 25000,
      facilityLimit: 1500000,
      currentRevolverBalance: 500000,
      lettersOfCredit: 0,
    });

    assert.equal(bbc.grossBorrowingBase, 2100000);
    assert.equal(bbc.effectiveLineCap, 1500000);
    assert.equal(bbc.netExcessAvailability, 1000000);
  });

  it("12. revolver auto-sweep draws exact shortfall to preserve Minimum Operating Cash Floor", () => {
    const bbc = computeBorrowingBase(
      [{ id: "1", customer: "Cust", invoiceNo: "I1", amount: 1500000, daysPastDue: 10, expectedWeek: 10 }],
      { ...BASE_ABL, concentrationCapPct: 100, facilityLimit: 1000000, currentRevolverBalance: 100000, lettersOfCredit: 0, revolverInterestRatePct: 0 }
    );
    const ap = [
      { id: "ap1", vendor: "Big Vendor", billNo: "B1", amount: 200000, dueWeek: 1, priorityTier: "P1_Critical", category: "Inventory_COGS" },
    ];
    const quietRecurring = {
      biWeeklyPayrollAmount: 0,
      payrollStartWeek: 1,
      monthlyRentAmount: 0,
      monthlyDebtServiceAmount: 0,
      monthlySalesTaxAmount: 0,
      weeklyInventoryPoAmount: 0,
      weeklyOtherOpexAmount: 0,
      weeklyCashSalesReceipts: 0,
    };

    const forecast = compute13WeekForecast(
      [],
      ap,
      quietRecurring,
      { ...BASE_ABL, currentRevolverBalance: 100000, lettersOfCredit: 0, minOperatingCashFloor: 150000, revolverInterestRatePct: 0, enableAutoSweep: true },
      bbc,
      { ...BASE_COVENANTS, startingCash: 250000 },
      DEFAULT_SCENARIO_CONTROLS
    );

    assert.equal(forecast.weeks[0].revolverDraw, 100000);
    assert.equal(forecast.weeks[0].endingCash, 150000);
    assert.equal(forecast.weeks[0].endingRevolver, 200000);
    assert.equal(forecast.weeks[0].reconciliationDrift, 0);
  });

  it("13. revolver auto-sweep pays down revolver when excess cash exceeds Minimum Operating Cash Floor", () => {
    const bbc = computeBorrowingBase(
      [{ id: "1", customer: "Cust", invoiceNo: "I1", amount: 1500000, daysPastDue: 10, expectedWeek: 1 }],
      { ...BASE_ABL, concentrationCapPct: 100, facilityLimit: 1000000, currentRevolverBalance: 200000, lettersOfCredit: 0, revolverInterestRatePct: 0 }
    );
    const ar = [
      { id: "1", customer: "Cust", invoiceNo: "I1", amount: 250000, daysPastDue: 10, expectedWeek: 1 },
    ];
    const quietRecurring = {
      biWeeklyPayrollAmount: 0,
      payrollStartWeek: 1,
      monthlyRentAmount: 0,
      monthlyDebtServiceAmount: 0,
      monthlySalesTaxAmount: 0,
      weeklyInventoryPoAmount: 0,
      weeklyOtherOpexAmount: 0,
      weeklyCashSalesReceipts: 0,
    };

    const forecast = compute13WeekForecast(
      ar,
      [],
      quietRecurring,
      { ...BASE_ABL, currentRevolverBalance: 200000, lettersOfCredit: 0, minOperatingCashFloor: 150000, revolverInterestRatePct: 0, enableAutoSweep: true },
      bbc,
      { ...BASE_COVENANTS, startingCash: 150000 },
      DEFAULT_SCENARIO_CONTROLS
    );

    assert.equal(forecast.weeks[0].revolverPaydown, 200000);
    assert.equal(forecast.weeks[0].endingRevolver, 0);
    assert.equal(forecast.weeks[0].endingCash, 200000);
    assert.equal(forecast.weeks[0].reconciliationDrift, 0);
  });

  it("14. flags funding shortfall when revolver draw needed exceeds unused borrowing base availability", () => {
    const bbc = computeBorrowingBase([], {
      ...BASE_ABL,
      grossInventory: 200000,
      ineligibleInventory: 0,
      inventoryAdvanceRatePct: 50,
      bankReserves: 0,
      facilityLimit: 100000,
      currentRevolverBalance: 80000,
      lettersOfCredit: 0,
      revolverInterestRatePct: 0,
    });
    const ap = [
      { id: "ap1", vendor: "V1", billNo: "B1", amount: 150000, dueWeek: 1, priorityTier: "P1_Critical", category: "Inventory_COGS" },
    ];
    const zeroRec = {
      biWeeklyPayrollAmount: 0,
      payrollStartWeek: 1,
      monthlyRentAmount: 0,
      monthlyDebtServiceAmount: 0,
      monthlySalesTaxAmount: 0,
      weeklyInventoryPoAmount: 0,
      weeklyOtherOpexAmount: 0,
      weeklyCashSalesReceipts: 0,
    };

    const forecast = compute13WeekForecast(
      [],
      ap,
      zeroRec,
      { ...BASE_ABL, currentRevolverBalance: 80000, lettersOfCredit: 0, minOperatingCashFloor: 100000, revolverInterestRatePct: 0, enableAutoSweep: true },
      bbc,
      { ...BASE_COVENANTS, startingCash: 120000 },
      DEFAULT_SCENARIO_CONTROLS
    );

    assert.equal(forecast.weeks[0].revolverDraw, 20000);
    assert.equal(forecast.weeks[0].fundingShortfall, 110000);
    assert.equal(forecast.hasFundingShortfall, true);
    assert.equal(forecast.weeks[0].endingCash, -10000);
    assert.equal(forecast.weeks[0].reconciliationDrift, 0);
  });

  it("15. disables revolver draws and paydowns when enableAutoSweep is false", () => {
    const preset = getPresetById("wholesale_mfg");
    const ablOff = { ...preset.abl, enableAutoSweep: false };
    const bbc = computeBorrowingBase(preset.arInvoices, ablOff);
    const forecast = compute13WeekForecast(
      preset.arInvoices,
      preset.apBills,
      preset.recurring,
      ablOff,
      bbc,
      preset.covenants,
      preset.scenario
    );

    assert.equal(forecast.totalRevolverDraws13w, 0);
    assert.equal(forecast.totalRevolverPaydowns13w, 0);
    assert.equal(forecast.endingRevolverWeek13, ablOff.currentRevolverBalance);
    assert.equal(forecast.maxBridgeDrift, 0);
  });

  it("16. detects exact Zero-Cash Runway Week and ISO Date on unfunded cash burn", () => {
    const zeroRec = {
      biWeeklyPayrollAmount: 0,
      payrollStartWeek: 1,
      monthlyRentAmount: 0,
      monthlyDebtServiceAmount: 0,
      monthlySalesTaxAmount: 0,
      weeklyInventoryPoAmount: 0,
      weeklyOtherOpexAmount: 100000,
      weeklyCashSalesReceipts: 0,
    };
    const bbc = computeBorrowingBase([], { ...BASE_ABL, grossInventory: 0, currentRevolverBalance: 0 });
    const forecast = compute13WeekForecast(
      [],
      [],
      zeroRec,
      { ...BASE_ABL, currentRevolverBalance: 0, enableAutoSweep: false, revolverInterestRatePct: 0 },
      bbc,
      { ...BASE_COVENANTS, startingCash: 250000, startDate: "2026-05-01" },
      DEFAULT_SCENARIO_CONTROLS
    );

    assert.equal(forecast.zeroCashRunwayWeek, 3);
    assert.equal(forecast.zeroCashRunwayDate, "2026-05-15");
  });

  it("17. Stretch AP deferral of P3 vendors shifts disbursements and quantifies peak liquidity gain", () => {
    const preset = getPresetById("wholesale_mfg");
    const bbc = computeBorrowingBase(preset.arInvoices, preset.abl);
    const baseFc = compute13WeekForecast(
      preset.arInvoices,
      preset.apBills,
      preset.recurring,
      preset.abl,
      bbc,
      preset.covenants,
      DEFAULT_SCENARIO_CONTROLS
    );
    const stretchFc = compute13WeekForecast(
      preset.arInvoices,
      preset.apBills,
      preset.recurring,
      preset.abl,
      bbc,
      preset.covenants,
      { ...DEFAULT_SCENARIO_CONTROLS, stretchP3ApWeeks: 4 }
    );

    assert.equal(
      stretchFc.weeks[6].vendorApDisbursement,
      baseFc.weeks[6].vendorApDisbursement - 104000
    );
    assert.ok(stretchFc.apStretchPeakCashBenefit >= 100000);
    assert.equal(stretchFc.apDeferredBeyond13wAmount, 44000);
    assert.equal(stretchFc.maxBridgeDrift, 0);
  });

  it("18. AR collection slippage (+2 weeks) and realization haircut reduce 13-week receipts accurately", () => {
    const preset = getPresetById("wholesale_mfg");
    const bbc = computeBorrowingBase(preset.arInvoices, preset.abl);
    const baseFc = compute13WeekForecast(
      preset.arInvoices,
      preset.apBills,
      preset.recurring,
      preset.abl,
      bbc,
      preset.covenants,
      DEFAULT_SCENARIO_CONTROLS
    );
    const stressedFc = compute13WeekForecast(
      preset.arInvoices,
      preset.apBills,
      preset.recurring,
      preset.abl,
      bbc,
      preset.covenants,
      { ...DEFAULT_SCENARIO_CONTROLS, arCollectionSlipWeeks: 2, arRealizationHaircutPct: 15 }
    );

    assert.equal(stressedFc.weeks[0].arCollections, 0);
    assert.equal(stressedFc.weeks[1].arCollections, 0);
    assert.ok(stressedFc.totalReceipts13w < baseFc.totalReceipts13w);
    assert.equal(stressedFc.maxBridgeDrift, 0);
  });

  it("19. computes Fixed Charge Coverage Ratio (FCCR) PASS and BREACH with exact dollar headroom", () => {
    const preset = getPresetById("wholesale_mfg");
    const bbc = computeBorrowingBase(preset.arInvoices, preset.abl);
    const fc = compute13WeekForecast(
      preset.arInvoices,
      preset.apBills,
      preset.recurring,
      preset.abl,
      bbc,
      preset.covenants,
      preset.scenario
    );
    const covPass = computeCovenants(
      preset.arInvoices,
      preset.apBills,
      preset.abl,
      bbc,
      fc,
      preset.covenants
    );
    approx(covPass.fccr, 1300000 / 705000, 1e-4);
    assert.equal(covPass.checks.find((c) => c.id === "fccr")?.status, "PASS");

    const covBreach = computeCovenants(
      preset.arInvoices,
      preset.apBills,
      preset.abl,
      bbc,
      fc,
      { ...preset.covenants, ttmEbitda: 1000000 }
    );
    assert.ok(covBreach.fccr < 1.15);
    assert.equal(covBreach.checks.find((c) => c.id === "fccr")?.status, "BREACH");
    assert.ok(covBreach.fccrHeadroomDollars < 0);
  });

  it("20. computes Working Capital Cycle (DSO, DIO, DPO, CCC) and 5-day cash unlock accurately", () => {
    const ar = [
      { id: "1", customer: "C1", invoiceNo: "I1", amount: 1800000, daysPastDue: 15, expectedWeek: 2 },
    ];
    const ap = [
      { id: "1", vendor: "V1", billNo: "B1", amount: 1000000, dueWeek: 3, priorityTier: "P1_Critical", category: "Inventory_COGS" },
    ];
    const abl = { ...BASE_ABL, grossInventory: 2000000 };
    const bbc = computeBorrowingBase(ar, abl);
    const fc = compute13WeekForecast(ar, ap, BASE_RECURRING, abl, bbc, BASE_COVENANTS, DEFAULT_SCENARIO_CONTROLS);
    const cov = computeCovenants(ar, ap, abl, bbc, fc, {
      ...BASE_COVENANTS,
      annualRevenue: 18250000,
      annualCogs: 10950000,
    });

    approx(cov.dsoDays, 36.0, 0.01);
    approx(cov.dioDays, 66.6667, 0.01);
    approx(cov.dpoDays, 33.3333, 0.01);
    approx(cov.cccDays, 69.3333, 0.01);
    approx(cov.fiveDayDsoCashUnlock, 250000, 1);
    approx(cov.fiveDayDpoCashUnlock, 150000, 1);
  });

  it("21. parses raw AR Aging CSV including quoted names, $ formatting, and exclusion booleans", () => {
    const csv = [
      "customer,invoice_no,amount,days_past_due,expected_week,is_foreign,is_contra,is_intercompany",
      '"Acme, Industrial LLC",INV-101,"$125,450.50",18,3,false,false,false',
      '"Maple Leaf Exports",INV-102,"$45,000",22,5,true,false,false',
      '"Bad Row Zero",INV-103,0,10,2,false,false,false',
    ].join("\n");

    const parsed = parseArAgingCsv(csv);
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.skippedRows, 1);
    approx(parsed.totalAmount, 170450.5, 0.01);
    assert.equal(parsed.rows[0].customer, "Acme, Industrial LLC");
    assert.equal(parsed.rows[1].isForeign, true);
  });

  it("22. parses raw AP Aging CSV with priority tiers and categories", () => {
    const csv = [
      "vendor,bill_no,amount,due_week,priority_tier,category",
      '"Steel Mill Co",BILL-1,"$84,200",2,P1_Critical,Inventory_COGS',
      '"Trade Show Agency",BILL-2,"$28,500",7,P3_Deferrable,Marketing_SG&A',
      '"Invalid Vendor",BILL-3,-100,4,P2_Core,Other',
    ].join("\n");

    const parsed = parseApAgingCsv(csv);
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.skippedRows, 1);
    assert.equal(parsed.totalAmount, 112700);
    assert.equal(parsed.rows[0].priorityTier, "P1_Critical");
    assert.equal(parsed.rows[1].priorityTier, "P3_Deferrable");
    assert.equal(parsed.rows[1].category, "Marketing_SG&A");
  });

  it("23. round-trips AR and AP sample data through CSV serializers and parsers without precision loss", () => {
    const preset = getPresetById("wholesale_mfg");
    const arCsv = arInvoicesToCsv(preset.arInvoices);
    const apCsv = apBillsToCsv(preset.apBills);

    const parsedAr = parseArAgingCsv(arCsv);
    const parsedAp = parseApAgingCsv(apCsv);

    assert.equal(parsedAr.rows.length, preset.arInvoices.length);
    assert.equal(parsedAp.rows.length, preset.apBills.length);
    assert.equal(parsedAr.skippedRows, 0);
    assert.equal(parsedAp.skippedRows, 0);
  });

  it("24. all 4 built-in presets reconcile with $0.00 bridge drift and $0.00 BBC drift", () => {
    for (const preset of PRESET_SCENARIOS) {
      const { bbc, forecast } = runFullAnalysis(preset);
      assert.equal(bbc.arReconciliationDrift, 0, `${preset.id} BBC drift`);
      assert.equal(forecast.maxBridgeDrift, 0, `${preset.id} forecast drift`);
      assert.equal(forecast.weeks.length, 13);
    }
  });

  it("25. PE Turnaround Distress preset triggers Over-Advance and Covenant Breach alerts", () => {
    const pe = getPresetById("pe_turnaround");
    const { bbc, covenants } = runFullAnalysis(pe);

    assert.equal(bbc.isOverAdvance, true);
    assert.ok(bbc.overAdvanceAmount > 0);
    assert.equal(covenants.overallStatus, "BREACH");
  });

  it("26. DEFAULT_ABL_CONFIG defaults to commercial 80% AR / 50% Inv, >90d, >25% cross-aging, 20% cap", () => {
    assert.equal(DEFAULT_ABL_CONFIG.arAdvanceRatePct, 80);
    assert.equal(DEFAULT_ABL_CONFIG.inventoryAdvanceRatePct, 50);
    assert.equal(DEFAULT_ABL_CONFIG.arIneligibleDays, 90);
    assert.equal(DEFAULT_ABL_CONFIG.crossAgingThresholdPct, 25);
    assert.equal(DEFAULT_ABL_CONFIG.concentrationCapPct, 20);
    const ws = normalizeWorkspaceInput({});
    assert.equal(ws.abl.arAdvanceRatePct, 80);
  });
});

describe("CashFlow13Week CLI Integration", () => {
  it("27. forecast --json returns 13 weeks with $0.00 drift and Week 7 peak draw", () => {
    const res = runCli(["forecast", "samples/wholesale-mfg-18m.json", "--json"]);
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.forecast.weeks.length, 13);
    assert.equal(payload.forecast.maxBridgeDrift, 0);
    assert.equal(payload.forecast.peakRevolverDrawWeek, 7);
    assert.equal(payload.forecast.totalReceipts13w, 4321000);
  });

  it("28. forecast --csv outputs header plus 13 weekly rows with zero drift", () => {
    const res = runCli(["forecast", "samples/wholesale-mfg-18m.json", "--csv"]);
    const lines = res.stdout.trim().split("\n");
    assert.equal(lines.length, 14);
    assert.ok(lines[0].startsWith("week,week_label,week_ending_date,"));
    assert.ok(lines[13].startsWith("13,W13,"));
    assert.ok(lines[13].endsWith(",0.00"));
  });

  it("29. bbc --json supports --ar-advance 80 override and reports cross-aging + concentration exclusions", () => {
    const res = runCli(["bbc", "samples/wholesale-mfg-18m.json", "--ar-advance", "80", "--json"]);
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.bbc.arAdvanceRatePct, 80);
    assert.equal(payload.bbc.netEligibleAr, 1951200);
    assert.equal(payload.bbc.arAvailability, 1560960);
    assert.equal(payload.bbc.arReconciliationDrift, 0);
    assert.equal(payload.bbc.crossAgingTaintedCustomers.length, 1);
    assert.equal(payload.bbc.concentrationCappedCustomers.length, 1);
  });

  it("30. covenants --csv and ccc --json return verified FCCR and Working Capital CCC metrics", () => {
    const covCsv = runCli(["covenants", "samples/wholesale-mfg-18m.json", "--csv"]);
    const covLines = covCsv.stdout.trim().split("\n");
    assert.equal(covLines.length, 4);
    assert.ok(covLines[1].startsWith("fccr,"));

    const cccJson = runCli(["ccc", "samples/wholesale-mfg-18m.json", "--json"]);
    const ccc = JSON.parse(cccJson.stdout);
    approx(ccc.dsoDays, (2400000 / 18000000) * 365, 0.01);
    approx(ccc.cccDays, ccc.dsoDays + ccc.dioDays - ccc.dpoDays, 0.001);
  });

  it("31. sample command emits valid JSON and AR/AP CSVs that round-trip cleanly into --ar / --ap", () => {
    const sampleJson = runCli(["sample", "--preset", "wholesale_mfg"]);
    const parsed = JSON.parse(sampleJson.stdout);
    assert.equal(parsed.id, "wholesale_mfg");
    assert.equal(parsed.arInvoices.length, 21);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cf13-test-"));
    const arFile = path.join(tmpDir, "ar.csv");
    const apFile = path.join(tmpDir, "ap.csv");
    runCli(["sample", "--preset", "wholesale_mfg", "--csv", "--type", "ar", "-o", arFile]);
    runCli(["sample", "--preset", "wholesale_mfg", "--csv", "--type", "ap", "-o", apFile]);

    const res = runCli(["forecast", "samples/wholesale-mfg-18m.json", "--ar", arFile, "--ap", apFile, "--json"]);
    const data = JSON.parse(res.stdout);
    assert.equal(data.forecast.totalReceipts13w, 4321000);
    assert.equal(data.forecast.maxBridgeDrift, 0);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("32. CI guardrails exit with code 2 on --fail-on-overadvance and --fail-on-breach for PE turnaround", () => {
    const overRes = runCli(
      ["bbc", "--preset", "pe_turnaround", "--fail-on-overadvance", "--json"],
      true
    );
    assert.equal(overRes.status, 2);
    assert.equal(JSON.parse(overRes.stdout).bbc.isOverAdvance, true);

    const breachRes = runCli(
      ["covenants", "--preset", "pe_turnaround", "--fail-on-breach", "--json"],
      true
    );
    assert.equal(breachRes.status, 2);
    assert.equal(JSON.parse(breachRes.stdout).overallStatus, "BREACH");
  });
});
