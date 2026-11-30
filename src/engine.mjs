/**
 * CashFlow13Week Core Financial Engine (Zero-Dependency Node.js ESM)
 * Exact math parity with https://cashflow13.hanzilla.co
 *
 * - 13-Week Direct Cash Flow Rollforward in exact integer cents ($0.00 bridge drift)
 * - Commercial Bank ABL Borrowing Base Certificate (BBC):
 *     >90d past-due exclusion, >25% cross-aging full-customer taint rule,
 *     20% single-debtor concentration cap, foreign/contra/intercompany exclusions,
 *     AR & inventory advance rates, sublimit, bank reserves, facility cap, L/Cs, over-advance alert
 * - Bank Debt Covenant Compliance & Working Capital (FCCR, Min Liquidity, Peak Leverage, DSO/DIO/DPO/CCC)
 * - Browser/ERP CSV parsers & serializers for AR Aging and AP Aging
 */

export function toCents(amount) {
  if (!Number.isFinite(amount)) return 0;
  return Math.round(amount * 100);
}

export function fromCents(cents) {
  return Math.round(cents) / 100;
}

export function formatCurrency(amount, showDecimals = false) {
  const safe = Number.isFinite(amount) ? amount : 0;
  const abs = Math.abs(safe);
  const formatted = abs.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: showDecimals ? 2 : 0,
    maximumFractionDigits: showDecimals ? 2 : 0,
  });
  return safe < 0 ? `(${formatted})` : formatted;
}

export function formatCompactCurrency(amount) {
  const safe = Number.isFinite(amount) ? amount : 0;
  const sign = safe < 0 ? "-" : "";
  const abs = Math.abs(safe);
  if (abs >= 1_000_000) {
    return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  }
  if (abs >= 1_000) {
    return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  }
  return `${sign}$${abs.toFixed(0)}`;
}

export function formatPct(pct, decimals = 1) {
  if (!Number.isFinite(pct)) return "0.0%";
  return `${pct.toFixed(decimals)}%`;
}

export function formatMultiple(val) {
  if (!Number.isFinite(val)) return "N/A";
  return `${val.toFixed(2)}x`;
}

function addDaysIso(baseIsoDate, daysToAdd) {
  const parts = String(baseIsoDate || "")
    .split("-")
    .map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    const fallback = new Date(Date.UTC(2026, 4, 1 + daysToAdd));
    return fallback.toISOString().slice(0, 10);
  }
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + daysToAdd));
  return dt.toISOString().slice(0, 10);
}

export const DEFAULT_SCENARIO_CONTROLS = {
  arCollectionSlipWeeks: 0,
  arRealizationHaircutPct: 0,
  stretchP3ApWeeks: 0,
  stretchP2ApWeeks: 0,
  payrollCostReductionPct: 0,
};

export const DEFAULT_ABL_CONFIG = {
  facilityLimit: 1_500_000,
  currentRevolverBalance: 0,
  lettersOfCredit: 0,
  minOperatingCashFloor: 150_000,
  enableAutoSweep: true,
  revolverInterestRatePct: 8.25,
  arIneligibleDays: 90,
  crossAgingThresholdPct: 25,
  concentrationCapPct: 20,
  arAdvanceRatePct: 80,
  grossInventory: 0,
  ineligibleInventory: 0,
  inventoryAdvanceRatePct: 50,
  inventorySublimit: 0,
  bankReserves: 0,
};

export const DEFAULT_RECURRING_SCHEDULE = {
  biWeeklyPayrollAmount: 0,
  payrollStartWeek: 1,
  monthlyRentAmount: 0,
  monthlyDebtServiceAmount: 0,
  monthlySalesTaxAmount: 0,
  weeklyInventoryPoAmount: 0,
  weeklyOtherOpexAmount: 0,
  weeklyCashSalesReceipts: 0,
};

export const DEFAULT_COVENANT_INPUTS = {
  companyName: "Sample Operating Company",
  startDate: "2026-05-01",
  startingCash: 250_000,
  annualRevenue: 12_000_000,
  annualCogs: 8_000_000,
  ttmEbitda: 1_500_000,
  ttmUnfundedCapex: 150_000,
  ttmCashTaxes: 120_000,
  ttmDistributions: 0,
  ttmInterestExpense: 250_000,
  ttmScheduledPrincipal: 400_000,
  termDebtBalance: 2_000_000,
  minFccrCovenant: 1.15,
  minLiquidityCovenant: 300_000,
  maxLeverageCovenant: 3.0,
};

/**
 * Asset-Based Lending (ABL) Borrowing Base Certificate (BBC) Engine.
 * Enforces commercial bank non-overlapping eligibility waterfall in exact integer cents:
 *  1. Past Due > arIneligibleDays (default 90d)
 *  2. Foreign / Contra / Intercompany exclusions (non-overlapping)
 *  3. Cross-Aging Rule: if > crossAgingThresholdPct (default 25%) of a single customer's
 *     total AR exceeds arIneligibleDays, 100% of that customer's remaining AR is disqualified!
 *  4. Single-Debtor Concentration Cap (default 20% of eligible AR pool before concentration cap)
 *  5. Eligible AR * AR Advance Rate + min(Eligible Inventory * Inv Advance Rate, Inv Sublimit) - Reserves
 *  6. Capped at Facility Limit, less Current Revolver Balance & Letters of Credit = Excess Availability (or Over-Advance)
 */
export function computeBorrowingBase(arInvoices, config) {
  const byCustomer = new Map();

  for (const inv of arInvoices) {
    const rawName = (inv.customer || "Unknown Customer").trim();
    const key = rawName.toLowerCase();
    const existing = byCustomer.get(key);
    if (existing) {
      existing.invoices.push(inv);
    } else {
      byCustomer.set(key, { displayName: rawName, invoices: [inv] });
    }
  }

  const interim = [];
  let grossArCents = 0;
  let totalPastDueCents = 0;
  let totalCrossAgingCents = 0;
  let totalForeignCents = 0;
  let totalContraCents = 0;
  let totalIntercompanyCents = 0;
  let totalEligibleBeforeCapCents = 0;

  for (const group of byCustomer.values()) {
    let totalCents = 0;
    let rawPastDueCents = 0;

    for (const inv of group.invoices) {
      const c = Math.max(0, toCents(inv.amount));
      totalCents += c;
      if (inv.daysPastDue > config.arIneligibleDays) {
        rawPastDueCents += c;
      }
    }

    const pastDuePct =
      totalCents > 0 ? (rawPastDueCents / totalCents) * 100 : 0;
    const crossAgingTriggered =
      config.crossAgingThresholdPct > 0 &&
      pastDuePct > config.crossAgingThresholdPct;

    let pastDueCents = 0;
    let foreignCents = 0;
    let contraCents = 0;
    let intercompanyCents = 0;
    let crossAgingCents = 0;
    let eligibleBeforeCapCents = 0;

    for (const inv of group.invoices) {
      const c = Math.max(0, toCents(inv.amount));
      if (inv.daysPastDue > config.arIneligibleDays) {
        pastDueCents += c;
      } else if (inv.isForeign) {
        foreignCents += c;
      } else if (inv.isContra) {
        contraCents += c;
      } else if (inv.isIntercompany) {
        intercompanyCents += c;
      } else if (crossAgingTriggered) {
        crossAgingCents += c;
      } else {
        eligibleBeforeCapCents += c;
      }
    }

    grossArCents += totalCents;
    totalPastDueCents += pastDueCents;
    totalCrossAgingCents += crossAgingCents;
    totalForeignCents += foreignCents;
    totalContraCents += contraCents;
    totalIntercompanyCents += intercompanyCents;
    totalEligibleBeforeCapCents += eligibleBeforeCapCents;

    interim.push({
      customer: group.displayName,
      invoiceCount: group.invoices.length,
      totalArCents: totalCents,
      pastDueCents,
      pastDuePct,
      crossAgingTriggered,
      crossAgingIneligibleCents: crossAgingCents,
      foreignIneligibleCents: foreignCents,
      contraIneligibleCents: contraCents,
      intercompanyIneligibleCents: intercompanyCents,
      eligibleBeforeCapCents,
    });
  }

  // Concentration Cap per customer (% of Eligible AR Before Concentration Cap)
  const capPct = Math.max(0, Math.min(100, config.concentrationCapPct));
  const concentrationCapLimitCents =
    capPct > 0 && capPct < 100
      ? Math.round((totalEligibleBeforeCapCents * capPct) / 100)
      : totalEligibleBeforeCapCents;

  let totalConcentrationIneligibleCents = 0;
  let totalNetEligibleArCents = 0;

  const customerBreakdown = interim
    .map((c) => {
      const concentrationIneligibleCents =
        capPct > 0 &&
        capPct < 100 &&
        c.eligibleBeforeCapCents > concentrationCapLimitCents
          ? c.eligibleBeforeCapCents - concentrationCapLimitCents
          : 0;
      const netEligibleCents =
        c.eligibleBeforeCapCents - concentrationIneligibleCents;

      totalConcentrationIneligibleCents += concentrationIneligibleCents;
      totalNetEligibleArCents += netEligibleCents;

      const accountedCents =
        c.pastDueCents +
        c.crossAgingIneligibleCents +
        c.foreignIneligibleCents +
        c.contraIneligibleCents +
        c.intercompanyIneligibleCents +
        concentrationIneligibleCents +
        netEligibleCents;
      const driftCents = c.totalArCents - accountedCents;

      const concentrationPctOfPool =
        totalEligibleBeforeCapCents > 0
          ? (c.eligibleBeforeCapCents / totalEligibleBeforeCapCents) * 100
          : 0;

      return {
        customer: c.customer,
        invoiceCount: c.invoiceCount,
        totalAr: fromCents(c.totalArCents),
        pastDueOverLimit: fromCents(c.pastDueCents),
        pastDuePct: c.pastDuePct,
        crossAgingTriggered: c.crossAgingTriggered,
        crossAgingIneligible: fromCents(c.crossAgingIneligibleCents),
        foreignIneligible: fromCents(c.foreignIneligibleCents),
        contraIneligible: fromCents(c.contraIneligibleCents),
        intercompanyIneligible: fromCents(c.intercompanyIneligibleCents),
        eligibleBeforeConcentration: fromCents(c.eligibleBeforeCapCents),
        concentrationIneligible: fromCents(concentrationIneligibleCents),
        netEligibleAr: fromCents(netEligibleCents),
        concentrationPctOfPool,
        rowReconciliationDrift: fromCents(driftCents),
      };
    })
    .sort((a, b) => b.totalAr - a.totalAr);

  const arReconciliationDriftCents =
    grossArCents -
    (totalPastDueCents +
      totalCrossAgingCents +
      totalForeignCents +
      totalContraCents +
      totalIntercompanyCents +
      totalConcentrationIneligibleCents +
      totalNetEligibleArCents);

  const arAdvanceRatePct = Math.max(0, Math.min(100, config.arAdvanceRatePct));
  const arAvailabilityCents = Math.round(
    (totalNetEligibleArCents * arAdvanceRatePct) / 100
  );

  // Inventory Borrowing Base
  const grossInventoryCents = Math.max(0, toCents(config.grossInventory));
  const ineligibleInventoryCents = Math.min(
    grossInventoryCents,
    Math.max(0, toCents(config.ineligibleInventory))
  );
  const netEligibleInventoryCents =
    grossInventoryCents - ineligibleInventoryCents;
  const invAdvanceRatePct = Math.max(
    0,
    Math.min(100, config.inventoryAdvanceRatePct)
  );
  const rawInventoryAvailabilityCents = Math.round(
    (netEligibleInventoryCents * invAdvanceRatePct) / 100
  );
  const inventorySublimitCents = Math.max(0, toCents(config.inventorySublimit));
  const inventorySublimitApplied =
    inventorySublimitCents > 0 &&
    rawInventoryAvailabilityCents > inventorySublimitCents;
  const inventoryAvailabilityCents =
    inventorySublimitCents > 0
      ? Math.min(rawInventoryAvailabilityCents, inventorySublimitCents)
      : rawInventoryAvailabilityCents;

  const bankReservesCents = Math.max(0, toCents(config.bankReserves));
  const grossBorrowingBaseCents = Math.max(
    0,
    arAvailabilityCents + inventoryAvailabilityCents - bankReservesCents
  );

  const facilityLimitCents = Math.max(0, toCents(config.facilityLimit));
  const effectiveLineCapCents = Math.min(
    grossBorrowingBaseCents,
    facilityLimitCents
  );

  const currentRevolverCents = Math.max(
    0,
    toCents(config.currentRevolverBalance)
  );
  const lettersOfCreditCents = Math.max(0, toCents(config.lettersOfCredit));
  const netExcessAvailabilityCents =
    effectiveLineCapCents - currentRevolverCents - lettersOfCreditCents;
  const isOverAdvance = netExcessAvailabilityCents < 0;

  return {
    grossAr: fromCents(grossArCents),
    pastDueIneligible: fromCents(totalPastDueCents),
    crossAgingIneligible: fromCents(totalCrossAgingCents),
    foreignIneligible: fromCents(totalForeignCents),
    contraIneligible: fromCents(totalContraCents),
    intercompanyIneligible: fromCents(totalIntercompanyCents),
    eligibleArBeforeConcentration: fromCents(totalEligibleBeforeCapCents),
    concentrationCapDollarLimit: fromCents(concentrationCapLimitCents),
    concentrationIneligible: fromCents(totalConcentrationIneligibleCents),
    netEligibleAr: fromCents(totalNetEligibleArCents),
    arReconciliationDrift: fromCents(arReconciliationDriftCents),
    arAdvanceRatePct,
    arAvailability: fromCents(arAvailabilityCents),
    grossInventory: fromCents(grossInventoryCents),
    ineligibleInventory: fromCents(ineligibleInventoryCents),
    netEligibleInventory: fromCents(netEligibleInventoryCents),
    inventoryAdvanceRatePct: invAdvanceRatePct,
    rawInventoryAvailability: fromCents(rawInventoryAvailabilityCents),
    inventorySublimitApplied,
    inventoryAvailability: fromCents(inventoryAvailabilityCents),
    bankReserves: fromCents(bankReservesCents),
    grossBorrowingBase: fromCents(grossBorrowingBaseCents),
    facilityLimit: fromCents(facilityLimitCents),
    effectiveLineCap: fromCents(effectiveLineCapCents),
    currentRevolverBalance: fromCents(currentRevolverCents),
    lettersOfCredit: fromCents(lettersOfCreditCents),
    netExcessAvailability: fromCents(netExcessAvailabilityCents),
    isOverAdvance,
    overAdvanceAmount: isOverAdvance
      ? fromCents(Math.abs(netExcessAvailabilityCents))
      : 0,
    crossAgingTaintedCustomers: customerBreakdown.filter(
      (c) => c.crossAgingTriggered
    ),
    concentrationCappedCustomers: customerBreakdown.filter(
      (c) => c.concentrationIneligible > 0
    ),
    customerBreakdown,
  };
}

/**
 * Core 13-Week Direct Cash Flow Rollforward Engine (Zero-Drift Integer Cents).
 */
function runSingle13WeekPass(
  arInvoices,
  apBills,
  recurring,
  abl,
  bbc,
  startingCash,
  startDate,
  scenario
) {
  const arByWeek = new Array(14).fill(0);
  const realizationFactor =
    Math.max(0, Math.min(100, 100 - scenario.arRealizationHaircutPct)) / 100;
  const arSlip = Math.max(0, Math.round(scenario.arCollectionSlipWeeks));

  for (const inv of arInvoices) {
    if (inv.expectedWeek < 1 || inv.expectedWeek > 13) continue;
    const shiftedWeek = inv.expectedWeek + arSlip;
    if (shiftedWeek >= 1 && shiftedWeek <= 13) {
      const amtCents = Math.round(
        Math.max(0, toCents(inv.amount)) * realizationFactor
      );
      arByWeek[shiftedWeek] += amtCents;
    }
  }

  const apByWeek = new Array(14).fill(0);
  let apDeferredBeyond13wCents = 0;
  const p3Stretch = Math.max(0, Math.round(scenario.stretchP3ApWeeks));
  const p2Stretch = Math.max(0, Math.round(scenario.stretchP2ApWeeks));

  for (const bill of apBills) {
    if (bill.dueWeek < 1 || bill.dueWeek > 13) continue;
    let delay = 0;
    if (bill.priorityTier === "P3_Deferrable") delay = p3Stretch;
    else if (bill.priorityTier === "P2_Core") delay = p2Stretch;

    const shiftedWeek = bill.dueWeek + delay;
    const billCents = Math.max(0, toCents(bill.amount));
    if (shiftedWeek >= 1 && shiftedWeek <= 13) {
      apByWeek[shiftedWeek] += billCents;
    } else if (shiftedWeek > 13) {
      apDeferredBeyond13wCents += billCents;
    }
  }

  const payrollFactor =
    Math.max(0, Math.min(100, 100 - scenario.payrollCostReductionPct)) / 100;
  const basePayrollCents = Math.round(
    Math.max(0, toCents(recurring.biWeeklyPayrollAmount)) * payrollFactor
  );
  const rentCents = Math.max(0, toCents(recurring.monthlyRentAmount));
  const debtServiceCents = Math.max(
    0,
    toCents(recurring.monthlyDebtServiceAmount)
  );
  const salesTaxCents = Math.max(0, toCents(recurring.monthlySalesTaxAmount));
  const weeklyPoCents = Math.max(
    0,
    toCents(recurring.weeklyInventoryPoAmount)
  );
  const weeklyOtherOpexCents = Math.max(
    0,
    toCents(recurring.weeklyOtherOpexAmount)
  );
  const weeklyCashSalesCents = Math.round(
    Math.max(0, toCents(recurring.weeklyCashSalesReceipts)) * realizationFactor
  );

  const effectiveLineCapCents = toCents(bbc.effectiveLineCap);
  const lcCents = Math.max(0, toCents(abl.lettersOfCredit));
  const minFloorCents = Math.max(0, toCents(abl.minOperatingCashFloor));
  const annualRate = Math.max(0, abl.revolverInterestRatePct) / 100;

  let runningCashCents = toCents(startingCash);
  let runningUnfundedCashCents = toCents(startingCash);
  let runningRevolverCents = Math.max(0, toCents(abl.currentRevolverBalance));

  const weeks = [];

  for (let w = 1; w <= 13; w++) {
    const beginningCashCents = runningCashCents;
    const beginningRevolverCents = runningRevolverCents;

    const arCollectionsCents = arByWeek[w];
    const cashSalesCents = weeklyCashSalesCents;
    const totalReceiptsCents = arCollectionsCents + cashSalesCents;

    const isPayrollWeek =
      recurring.payrollStartWeek === 1 ? w % 2 === 1 : w % 2 === 0;
    const payrollDisbCents = isPayrollWeek ? basePayrollCents : 0;
    const vendorApDisbCents = apByWeek[w];
    const rentDisbCents = w % 4 === 1 ? rentCents : 0; // W1, W5, W9, W13
    const salesTaxDisbCents = w % 4 === 3 ? salesTaxCents : 0; // W3, W7, W11
    const debtServiceDisbCents = w % 4 === 0 ? debtServiceCents : 0; // W4, W8, W12
    const inventoryPoDisbCents = weeklyPoCents;
    const otherOpexDisbCents = weeklyOtherOpexCents;

    const totalDisbursementsCents =
      payrollDisbCents +
      vendorApDisbCents +
      rentDisbCents +
      salesTaxDisbCents +
      debtServiceDisbCents +
      inventoryPoDisbCents +
      otherOpexDisbCents;

    const netOperatingCashFlowCents =
      totalReceiptsCents - totalDisbursementsCents;

    // Weekly revolver interest (exact integer cents)
    const revolverInterestCents =
      beginningRevolverCents > 0
        ? Math.round((beginningRevolverCents * annualRate) / 52)
        : 0;

    // Unfunded cash curve (ignores revolver auto-sweep draws/paydowns)
    runningUnfundedCashCents +=
      netOperatingCashFlowCents - revolverInterestCents;

    const preSweepCashCents =
      beginningCashCents + netOperatingCashFlowCents - revolverInterestCents;
    const belowFloorWithoutDraw = preSweepCashCents < minFloorCents;

    let revolverDrawCents = 0;
    let revolverPaydownCents = 0;
    let fundingShortfallCents = 0;

    if (abl.enableAutoSweep) {
      if (preSweepCashCents < minFloorCents) {
        const neededDrawCents = minFloorCents - preSweepCashCents;
        const maxAvailableDrawCents = Math.max(
          0,
          effectiveLineCapCents - beginningRevolverCents - lcCents
        );
        revolverDrawCents = Math.min(neededDrawCents, maxAvailableDrawCents);
        if (neededDrawCents > maxAvailableDrawCents) {
          fundingShortfallCents = neededDrawCents - maxAvailableDrawCents;
        }
      } else if (
        preSweepCashCents > minFloorCents &&
        beginningRevolverCents > 0
      ) {
        const excessCashCents = preSweepCashCents - minFloorCents;
        revolverPaydownCents = Math.min(
          excessCashCents,
          beginningRevolverCents
        );
      }
    }

    const netFinancingCashFlowCents =
      revolverDrawCents - revolverPaydownCents - revolverInterestCents;
    const endingCashCents =
      beginningCashCents +
      netOperatingCashFlowCents +
      netFinancingCashFlowCents;
    const endingRevolverCents =
      beginningRevolverCents + revolverDrawCents - revolverPaydownCents;

    const unusedAvailabilityCents =
      effectiveLineCapCents - endingRevolverCents - lcCents;
    const totalLiquidityCents =
      endingCashCents + Math.max(0, unusedAvailabilityCents);

    const driftCents =
      endingCashCents -
      (beginningCashCents +
        totalReceiptsCents -
        totalDisbursementsCents +
        revolverDrawCents -
        revolverPaydownCents -
        revolverInterestCents);

    runningCashCents = endingCashCents;
    runningRevolverCents = endingRevolverCents;

    weeks.push({
      week: w,
      weekLabel: `W${w}`,
      weekEndingDate: addDaysIso(startDate, (w - 1) * 7),
      beginningCash: fromCents(beginningCashCents),
      arCollections: fromCents(arCollectionsCents),
      cashSalesReceipts: fromCents(cashSalesCents),
      totalReceipts: fromCents(totalReceiptsCents),
      payrollDisbursement: fromCents(payrollDisbCents),
      vendorApDisbursement: fromCents(vendorApDisbCents),
      rentDisbursement: fromCents(rentDisbCents),
      salesTaxDisbursement: fromCents(salesTaxDisbCents),
      debtServiceDisbursement: fromCents(debtServiceDisbCents),
      inventoryPoDisbursement: fromCents(inventoryPoDisbCents),
      otherOpexDisbursement: fromCents(otherOpexDisbCents),
      totalDisbursements: fromCents(totalDisbursementsCents),
      netOperatingCashFlow: fromCents(netOperatingCashFlowCents),
      revolverInterest: fromCents(revolverInterestCents),
      revolverDraw: fromCents(revolverDrawCents),
      revolverPaydown: fromCents(revolverPaydownCents),
      netFinancingCashFlow: fromCents(netFinancingCashFlowCents),
      endingCash: fromCents(endingCashCents),
      unfundedEndingCash: fromCents(runningUnfundedCashCents),
      beginningRevolver: fromCents(beginningRevolverCents),
      endingRevolver: fromCents(endingRevolverCents),
      unusedRevolverAvailability: fromCents(unusedAvailabilityCents),
      totalLiquidity: fromCents(totalLiquidityCents),
      fundingShortfall: fromCents(fundingShortfallCents),
      belowFloorWithoutDraw,
      reconciliationDrift: fromCents(driftCents),
    });
  }

  return { weeks, apDeferredBeyond13wCents };
}

export function compute13WeekForecast(
  arInvoices,
  apBills,
  recurring,
  abl,
  bbc,
  covenants,
  scenario = DEFAULT_SCENARIO_CONTROLS
) {
  const { weeks, apDeferredBeyond13wCents } = runSingle13WeekPass(
    arInvoices,
    apBills,
    recurring,
    abl,
    bbc,
    covenants.startingCash,
    covenants.startDate,
    scenario
  );

  // Also compute baseline without AP stretch to measure exact AP deferral peak liquidity lift
  let apStretchPeakCashBenefit = 0;
  if (scenario.stretchP3ApWeeks > 0 || scenario.stretchP2ApWeeks > 0) {
    const noStretchPass = runSingle13WeekPass(
      arInvoices,
      apBills,
      recurring,
      abl,
      bbc,
      covenants.startingCash,
      covenants.startDate,
      { ...scenario, stretchP3ApWeeks: 0, stretchP2ApWeeks: 0 }
    );
    let maxGain = 0;
    for (let i = 0; i < 13; i++) {
      const gain =
        weeks[i].totalLiquidity - noStretchPass.weeks[i].totalLiquidity;
      if (gain > maxGain) maxGain = gain;
    }
    apStretchPeakCashBenefit = Math.round(maxGain * 100) / 100;
  }

  let totalReceiptsCents = 0;
  let totalDisbCents = 0;
  let totalDrawsCents = 0;
  let totalPaydownsCents = 0;
  let totalInterestCents = 0;
  let maxBridgeDrift = 0;
  let hasFundingShortfall = false;

  let lowestCashWeek = 1;
  let lowestCashAmount = weeks[0]?.endingCash ?? 0;
  let lowestUnfundedCashWeek = 1;
  let lowestUnfundedCashAmount = weeks[0]?.unfundedEndingCash ?? 0;
  let peakRevolverDrawWeek = 1;
  let peakRevolverDrawAmount = 0;
  let peakRevolverBalanceWeek = 1;
  let peakRevolverBalanceAmount = weeks[0]?.endingRevolver ?? 0;
  let lowestLiquidityWeek = 1;
  let lowestLiquidityAmount = weeks[0]?.totalLiquidity ?? 0;
  let zeroCashRunwayWeek = null;
  let zeroCashRunwayDate = null;

  for (const w of weeks) {
    totalReceiptsCents += toCents(w.totalReceipts);
    totalDisbCents += toCents(w.totalDisbursements);
    totalDrawsCents += toCents(w.revolverDraw);
    totalPaydownsCents += toCents(w.revolverPaydown);
    totalInterestCents += toCents(w.revolverInterest);

    if (Math.abs(w.reconciliationDrift) > maxBridgeDrift) {
      maxBridgeDrift = Math.abs(w.reconciliationDrift);
    }
    if (w.fundingShortfall > 0) {
      hasFundingShortfall = true;
    }
    if (w.endingCash < lowestCashAmount) {
      lowestCashAmount = w.endingCash;
      lowestCashWeek = w.week;
    }
    if (w.unfundedEndingCash < lowestUnfundedCashAmount) {
      lowestUnfundedCashAmount = w.unfundedEndingCash;
      lowestUnfundedCashWeek = w.week;
    }
    if (w.revolverDraw > peakRevolverDrawAmount) {
      peakRevolverDrawAmount = w.revolverDraw;
      peakRevolverDrawWeek = w.week;
    }
    if (w.endingRevolver > peakRevolverBalanceAmount) {
      peakRevolverBalanceAmount = w.endingRevolver;
      peakRevolverBalanceWeek = w.week;
    }
    if (w.totalLiquidity < lowestLiquidityAmount) {
      lowestLiquidityAmount = w.totalLiquidity;
      lowestLiquidityWeek = w.week;
    }
    if (zeroCashRunwayWeek === null && w.unfundedEndingCash <= 0) {
      zeroCashRunwayWeek = w.week;
      zeroCashRunwayDate = w.weekEndingDate;
    }
  }

  const last = weeks[weeks.length - 1];

  return {
    weeks,
    totalReceipts13w: fromCents(totalReceiptsCents),
    totalDisbursements13w: fromCents(totalDisbCents),
    netOperatingCashFlow13w: fromCents(totalReceiptsCents - totalDisbCents),
    totalRevolverDraws13w: fromCents(totalDrawsCents),
    totalRevolverPaydowns13w: fromCents(totalPaydownsCents),
    totalRevolverInterest13w: fromCents(totalInterestCents),
    endingCashWeek13: last ? last.endingCash : covenants.startingCash,
    endingRevolverWeek13: last
      ? last.endingRevolver
      : abl.currentRevolverBalance,
    endingTotalLiquidityWeek13: last ? last.totalLiquidity : 0,
    lowestCashWeek,
    lowestCashAmount,
    lowestUnfundedCashWeek,
    lowestUnfundedCashAmount,
    peakRevolverDrawWeek,
    peakRevolverDrawAmount,
    peakRevolverBalanceWeek,
    peakRevolverBalanceAmount,
    lowestLiquidityWeek,
    lowestLiquidityAmount,
    zeroCashRunwayWeek,
    zeroCashRunwayDate,
    apDeferredBeyond13wAmount: fromCents(apDeferredBeyond13wCents),
    apStretchPeakCashBenefit,
    maxBridgeDrift,
    hasFundingShortfall,
  };
}

/**
 * Bank Debt Covenant Compliance & Working Capital (DSO / DIO / DPO / CCC) Engine.
 */
export function computeCovenants(
  arInvoices,
  apBills,
  abl,
  bbc,
  forecast,
  inputs
) {
  const fccrNumerator =
    inputs.ttmEbitda -
    inputs.ttmUnfundedCapex -
    inputs.ttmCashTaxes -
    inputs.ttmDistributions;
  const fccrDenominator =
    inputs.ttmInterestExpense + inputs.ttmScheduledPrincipal;
  const fccr = fccrDenominator > 0 ? fccrNumerator / fccrDenominator : 99.99;
  const requiredNumerator = inputs.minFccrCovenant * fccrDenominator;
  const fccrHeadroomDollars = fccrNumerator - requiredNumerator;

  const currentTotalLiquidity =
    inputs.startingCash + Math.max(0, bbc.netExcessAvailability);
  const min13wTotalLiquidity = forecast.lowestLiquidityAmount;

  const totalFundedDebtCurrent =
    inputs.termDebtBalance + abl.currentRevolverBalance;
  const totalFundedDebtPeak =
    inputs.termDebtBalance + forecast.peakRevolverBalanceAmount;
  const currentLeverage =
    inputs.ttmEbitda > 0 ? totalFundedDebtCurrent / inputs.ttmEbitda : 99.99;
  const peakLeverage =
    inputs.ttmEbitda > 0 ? totalFundedDebtPeak / inputs.ttmEbitda : 99.99;

  // Working Capital & Cash Conversion Cycle
  const totalAr = arInvoices.reduce((s, r) => s + Math.max(0, r.amount), 0);
  const totalAp = apBills.reduce((s, r) => s + Math.max(0, r.amount), 0);
  const dsoDays =
    inputs.annualRevenue > 0 ? (totalAr / inputs.annualRevenue) * 365 : 0;
  const dioDays =
    inputs.annualCogs > 0 ? (abl.grossInventory / inputs.annualCogs) * 365 : 0;
  const dpoDays =
    inputs.annualCogs > 0 ? (totalAp / inputs.annualCogs) * 365 : 0;
  const cccDays = dsoDays + dioDays - dpoDays;

  const cashPerDsoDay = inputs.annualRevenue / 365;
  const cashPerDpoDay = inputs.annualCogs / 365;

  const fccrStatus =
    fccr < inputs.minFccrCovenant
      ? "BREACH"
      : fccr < inputs.minFccrCovenant + 0.15
      ? "WATCH"
      : "PASS";

  const liqStatus =
    min13wTotalLiquidity < inputs.minLiquidityCovenant || bbc.isOverAdvance
      ? "BREACH"
      : min13wTotalLiquidity < inputs.minLiquidityCovenant * 1.2
      ? "WATCH"
      : "PASS";

  const levStatus =
    peakLeverage > inputs.maxLeverageCovenant
      ? "BREACH"
      : peakLeverage > inputs.maxLeverageCovenant - 0.25
      ? "WATCH"
      : "PASS";

  const checks = [
    {
      id: "fccr",
      name: "Fixed Charge Coverage Ratio (FCCR)",
      formula:
        "(TTM EBITDA - Unfunded CapEx - Cash Taxes - Dist.) / (Interest + Principal)",
      actualFormatted: formatMultiple(fccr),
      covenantFormatted: `>= ${formatMultiple(inputs.minFccrCovenant)}`,
      actualValue: fccr,
      covenantValue: inputs.minFccrCovenant,
      headroomLabel:
        fccrHeadroomDollars >= 0
          ? `+${formatCompactCurrency(fccrHeadroomDollars)} EBITDA cushion`
          : `${formatCompactCurrency(fccrHeadroomDollars)} EBITDA shortfall`,
      status: fccrStatus,
    },
    {
      id: "min_liquidity",
      name: "Minimum Liquidity Covenant (13-Week Trough)",
      formula:
        "Ending Cash + Unused ABL Borrowing Base Availability (Trough Week)",
      actualFormatted: formatCurrency(min13wTotalLiquidity),
      covenantFormatted: `>= ${formatCurrency(inputs.minLiquidityCovenant)}`,
      actualValue: min13wTotalLiquidity,
      covenantValue: inputs.minLiquidityCovenant,
      headroomLabel:
        min13wTotalLiquidity >= inputs.minLiquidityCovenant
          ? `+${formatCompactCurrency(
              min13wTotalLiquidity - inputs.minLiquidityCovenant
            )} trough cushion (W${forecast.lowestLiquidityWeek})`
          : `${formatCompactCurrency(
              min13wTotalLiquidity - inputs.minLiquidityCovenant
            )} breach in W${forecast.lowestLiquidityWeek}`,
      status: liqStatus,
    },
    {
      id: "leverage",
      name: "Funded Debt / TTM EBITDA (Peak Revolver)",
      formula: "(Term Debt + Peak 13-Week Revolver Balance) / TTM EBITDA",
      actualFormatted: formatMultiple(peakLeverage),
      covenantFormatted: `<= ${formatMultiple(inputs.maxLeverageCovenant)}`,
      actualValue: peakLeverage,
      covenantValue: inputs.maxLeverageCovenant,
      headroomLabel:
        peakLeverage <= inputs.maxLeverageCovenant
          ? `${(inputs.maxLeverageCovenant - peakLeverage).toFixed(2)}x headroom`
          : `+${(peakLeverage - inputs.maxLeverageCovenant).toFixed(2)}x over max`,
      status: levStatus,
    },
  ];

  const overallStatus = checks.some((c) => c.status === "BREACH")
    ? "BREACH"
    : checks.some((c) => c.status === "WATCH")
    ? "WATCH"
    : "PASS";

  return {
    fccr,
    fccrNumerator,
    fccrDenominator,
    fccrHeadroomDollars,
    currentTotalLiquidity,
    min13wTotalLiquidity,
    currentLeverage,
    peakLeverage,
    totalFundedDebtCurrent,
    totalFundedDebtPeak,
    totalAr,
    totalAp,
    grossInventory: abl.grossInventory,
    dsoDays,
    dioDays,
    dpoDays,
    cccDays,
    cashPerDsoDay,
    cashPerDpoDay,
    fiveDayDsoCashUnlock: cashPerDsoDay * 5,
    fiveDayDpoCashUnlock: cashPerDpoDay * 5,
    checks,
    overallStatus,
  };
}

// ============================================================================
// CSV Parsing & Serialization Helpers (QuickBooks / NetSuite / Xero / Custom)
// ============================================================================

function splitCsvLine(line) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseNumberCell(raw) {
  if (!raw) return 0;
  const cleaned = String(raw).trim();
  const isParenNeg = cleaned.startsWith("(") && cleaned.endsWith(")");
  const stripped = cleaned.replace(/[$,()\s]/g, "");
  const val = Number(stripped);
  if (!Number.isFinite(val)) return 0;
  return isParenNeg ? -val : val;
}

function parseBoolCell(raw) {
  if (!raw) return false;
  const s = String(raw).trim().toLowerCase();
  return s === "true" || s === "yes" || s === "1" || s === "y";
}

function findHeaderIndex(headers, candidates) {
  const norm = headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ""));
  for (const cand of candidates) {
    const idx = norm.indexOf(cand);
    if (idx !== -1) return idx;
  }
  for (const cand of candidates) {
    const idx = norm.findIndex((h) => h.includes(cand));
    if (idx !== -1) return idx;
  }
  return -1;
}

export function parseArAgingCsv(csvText) {
  const lines = String(csvText || "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 2) {
    return {
      rows: [],
      totalAmount: 0,
      skippedRows: 0,
      warnings: [
        "CSV must contain a header row and at least one AR invoice row.",
      ],
    };
  }

  const headers = splitCsvLine(lines[0]);
  const customerIdx = findHeaderIndex(headers, [
    "customer",
    "customername",
    "debtor",
    "account",
    "client",
    "name",
  ]);
  const invIdx = findHeaderIndex(headers, [
    "invoiceno",
    "invoice",
    "invno",
    "docno",
    "num",
    "id",
  ]);
  const amountIdx = findHeaderIndex(headers, [
    "amount",
    "openbalance",
    "balance",
    "aramount",
    "total",
  ]);
  const daysIdx = findHeaderIndex(headers, [
    "dayspastdue",
    "pastdue",
    "agingdays",
    "days",
    "age",
  ]);
  const weekIdx = findHeaderIndex(headers, [
    "expectedweek",
    "collectionweek",
    "week",
    "dueweek",
  ]);
  const foreignIdx = findHeaderIndex(headers, ["isforeign", "foreign"]);
  const contraIdx = findHeaderIndex(headers, ["iscontra", "contra"]);
  const icIdx = findHeaderIndex(headers, [
    "isintercompany",
    "intercompany",
    "affiliate",
  ]);

  const rows = [];
  const warnings = [];
  let skippedRows = 0;
  let totalCents = 0;

  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    const customer = (customerIdx >= 0 ? cols[customerIdx] : cols[0]) || "";
    const invoiceNo =
      (invIdx >= 0 ? cols[invIdx] : cols[1]) || `INV-${1000 + i}`;
    const rawAmount = parseNumberCell(
      amountIdx >= 0 ? cols[amountIdx] : cols[2]
    );
    const daysPastDue = Math.max(
      0,
      Math.round(parseNumberCell(daysIdx >= 0 ? cols[daysIdx] : cols[3]))
    );
    const rawWeek = Math.round(
      parseNumberCell(weekIdx >= 0 ? cols[weekIdx] : cols[4])
    );

    if (!customer || rawAmount <= 0) {
      skippedRows++;
      continue;
    }

    const expectedWeek =
      rawWeek >= 1 && rawWeek <= 13
        ? rawWeek
        : daysPastDue > 90
        ? 0
        : Math.min(13, Math.max(1, Math.ceil((45 - daysPastDue) / 7) + 1));

    const inv = {
      id: `ar-csv-${i}`,
      customer: customer.trim(),
      invoiceNo: invoiceNo.trim(),
      amount: Math.round(rawAmount * 100) / 100,
      daysPastDue,
      expectedWeek,
      isForeign: foreignIdx >= 0 ? parseBoolCell(cols[foreignIdx]) : false,
      isContra: contraIdx >= 0 ? parseBoolCell(cols[contraIdx]) : false,
      isIntercompany: icIdx >= 0 ? parseBoolCell(cols[icIdx]) : false,
    };
    rows.push(inv);
    totalCents += toCents(inv.amount);
  }

  if (rows.length === 0) {
    warnings.push("No valid positive AR invoice rows found in CSV.");
  }

  return {
    rows,
    totalAmount: fromCents(totalCents),
    skippedRows,
    warnings,
  };
}

function normalizePriorityTier(raw) {
  const s = (raw || "").toLowerCase();
  if (s.includes("p1") || s.includes("crit") || s.includes("tier1")) {
    return "P1_Critical";
  }
  if (s.includes("p3") || s.includes("defer") || s.includes("tier3")) {
    return "P3_Deferrable";
  }
  return "P2_Core";
}

function normalizeApCategory(raw) {
  const s = (raw || "").toLowerCase();
  if (s.includes("inv") || s.includes("cogs") || s.includes("mat")) {
    return "Inventory_COGS";
  }
  if (s.includes("freight") || s.includes("ship") || s.includes("log")) {
    return "Freight_Logistics";
  }
  if (s.includes("soft") || s.includes("saas") || s.includes("serv")) {
    return "Software_Services";
  }
  if (s.includes("mkt") || s.includes("mark") || s.includes("sga")) {
    return "Marketing_SG&A";
  }
  if (s.includes("capex") || s.includes("equip")) {
    return "CapEx";
  }
  return "Other";
}

export function parseApAgingCsv(csvText) {
  const lines = String(csvText || "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 2) {
    return {
      rows: [],
      totalAmount: 0,
      skippedRows: 0,
      warnings: ["CSV must contain a header row and at least one AP bill row."],
    };
  }

  const headers = splitCsvLine(lines[0]);
  const vendorIdx = findHeaderIndex(headers, [
    "vendor",
    "vendorname",
    "supplier",
    "payee",
    "name",
  ]);
  const billIdx = findHeaderIndex(headers, [
    "billno",
    "bill",
    "invoiceno",
    "docno",
    "num",
    "id",
  ]);
  const amountIdx = findHeaderIndex(headers, [
    "amount",
    "openbalance",
    "balance",
    "total",
  ]);
  const weekIdx = findHeaderIndex(headers, ["dueweek", "payweek", "week"]);
  const tierIdx = findHeaderIndex(headers, [
    "prioritytier",
    "priority",
    "tier",
    "criticality",
  ]);
  const catIdx = findHeaderIndex(headers, ["category", "type", "gl"]);

  const rows = [];
  const warnings = [];
  let skippedRows = 0;
  let totalCents = 0;

  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]);
    const vendor = (vendorIdx >= 0 ? cols[vendorIdx] : cols[0]) || "";
    const billNo =
      (billIdx >= 0 ? cols[billIdx] : cols[1]) || `BILL-${2000 + i}`;
    const rawAmount = parseNumberCell(
      amountIdx >= 0 ? cols[amountIdx] : cols[2]
    );
    const rawWeek = Math.round(
      parseNumberCell(weekIdx >= 0 ? cols[weekIdx] : cols[3])
    );
    const tierRaw = tierIdx >= 0 ? cols[tierIdx] : cols[4];
    const catRaw = catIdx >= 0 ? cols[catIdx] : cols[5];

    if (!vendor || rawAmount <= 0) {
      skippedRows++;
      continue;
    }

    const bill = {
      id: `ap-csv-${i}`,
      vendor: vendor.trim(),
      billNo: billNo.trim(),
      amount: Math.round(rawAmount * 100) / 100,
      dueWeek: Math.min(13, Math.max(1, rawWeek || 1)),
      priorityTier: normalizePriorityTier(tierRaw),
      category: normalizeApCategory(catRaw),
    };
    rows.push(bill);
    totalCents += toCents(bill.amount);
  }

  if (rows.length === 0) {
    warnings.push("No valid positive AP bill rows found in CSV.");
  }

  return {
    rows,
    totalAmount: fromCents(totalCents),
    skippedRows,
    warnings,
  };
}

export function arInvoicesToCsv(invoices) {
  const header =
    "customer,invoice_no,amount,days_past_due,expected_week,is_foreign,is_contra,is_intercompany";
  const rows = invoices.map((r) =>
    [
      `"${String(r.customer || "").replace(/"/g, '""')}"`,
      r.invoiceNo,
      Number(r.amount).toFixed(2),
      r.daysPastDue,
      r.expectedWeek,
      r.isForeign ? "true" : "false",
      r.isContra ? "true" : "false",
      r.isIntercompany ? "true" : "false",
    ].join(",")
  );
  return [header, ...rows].join("\n");
}

export function apBillsToCsv(bills) {
  const header = "vendor,bill_no,amount,due_week,priority_tier,category";
  const rows = bills.map((b) =>
    [
      `"${String(b.vendor || "").replace(/"/g, '""')}"`,
      b.billNo,
      Number(b.amount).toFixed(2),
      b.dueWeek,
      b.priorityTier,
      b.category,
    ].join(",")
  );
  return [header, ...rows].join("\n");
}

// ============================================================================
// Built-In Synthetic Preset Scenarios (100% Fictional Test Data)
// ============================================================================

const WHOLESALE_MFG_PRESET = {
  id: "wholesale_mfg",
  name: "$18M Wholesale / Manufacturing SMB",
  tagline:
    "Week 7 bi-weekly payroll trough (~$185K ABL auto-sweep), 12 AR customers (1 cross-aging taint + 1 concentration cap)",
  badge: "Default ABL",
  arInvoices: [
    { id: "ar-1a", customer: "Heartland Retail Group", invoiceNo: "INV-8401", amount: 265000, daysPastDue: 14, expectedWeek: 2 },
    { id: "ar-1b", customer: "Heartland Retail Group", invoiceNo: "INV-8442", amount: 245000, daysPastDue: 28, expectedWeek: 8 },
    { id: "ar-2a", customer: "Summit Builders Supply", invoiceNo: "INV-8404", amount: 145000, daysPastDue: 18, expectedWeek: 1 },
    { id: "ar-2b", customer: "Summit Builders Supply", invoiceNo: "INV-8460", amount: 110000, daysPastDue: 5, expectedWeek: 9 },
    { id: "ar-3a", customer: "Great Plains Industrial", invoiceNo: "INV-8409", amount: 125000, daysPastDue: 22, expectedWeek: 3 },
    { id: "ar-3b", customer: "Great Plains Industrial", invoiceNo: "INV-8471", amount: 105000, daysPastDue: 9, expectedWeek: 10 },
    { id: "ar-4a", customer: "Apex Fabrication LLC", invoiceNo: "INV-8112", amount: 72000, daysPastDue: 98, expectedWeek: 0 },
    { id: "ar-4b", customer: "Apex Fabrication LLC", invoiceNo: "INV-8425", amount: 143000, daysPastDue: 34, expectedWeek: 11 },
    { id: "ar-5a", customer: "Cascade Mechanical Corp", invoiceNo: "INV-8415", amount: 115000, daysPastDue: 19, expectedWeek: 4 },
    { id: "ar-5b", customer: "Cascade Mechanical Corp", invoiceNo: "INV-8484", amount: 80000, daysPastDue: 7, expectedWeek: 12 },
    { id: "ar-6a", customer: "Red River Logistics", invoiceNo: "INV-8418", amount: 102000, daysPastDue: 26, expectedWeek: 5 },
    { id: "ar-6b", customer: "Red River Logistics", invoiceNo: "INV-8490", amount: 80000, daysPastDue: 11, expectedWeek: 13 },
    { id: "ar-7a", customer: "BlueRidge Equipment Co", invoiceNo: "INV-8421", amount: 98000, daysPastDue: 12, expectedWeek: 4 },
    { id: "ar-7b", customer: "BlueRidge Equipment Co", invoiceNo: "INV-8495", amount: 70000, daysPastDue: 4, expectedWeek: 10 },
    { id: "ar-8a", customer: "Harborline Distributors", invoiceNo: "INV-8138", amount: 22000, daysPastDue: 94, expectedWeek: 0 },
    { id: "ar-8b", customer: "Harborline Distributors", invoiceNo: "INV-8430", amount: 132000, daysPastDue: 21, expectedWeek: 6 },
    { id: "ar-9a", customer: "Prairie State Hardware", invoiceNo: "INV-8433", amount: 142000, daysPastDue: 16, expectedWeek: 8 },
    { id: "ar-10a", customer: "Tri-County HVAC Wholesale", invoiceNo: "INV-8439", amount: 163000, daysPastDue: 31, expectedWeek: 7 },
    { id: "ar-10b", customer: "Tri-County HVAC Wholesale", invoiceNo: "INV-8502", amount: 74000, daysPastDue: 8, expectedWeek: 12 },
    { id: "ar-11a", customer: "NorthStar Canada Distribution", invoiceNo: "INV-8448", amount: 64000, daysPastDue: 15, expectedWeek: 9, isForeign: true },
    { id: "ar-12a", customer: "Great Lakes Packaging Co", invoiceNo: "INV-8451", amount: 48000, daysPastDue: 20, expectedWeek: 6, isContra: true },
  ],
  apBills: [
    { id: "ap-1", vendor: "Mid-America Steel Mill", billNo: "AP-3101", amount: 148000, dueWeek: 1, priorityTier: "P1_Critical", category: "Inventory_COGS" },
    { id: "ap-2", vendor: "Pacific Fastener Imports", billNo: "AP-3108", amount: 124000, dueWeek: 2, priorityTier: "P1_Critical", category: "Inventory_COGS" },
    { id: "ap-3", vendor: "Great Lakes Packaging Co", billNo: "AP-3114", amount: 68000, dueWeek: 3, priorityTier: "P2_Core", category: "Inventory_COGS" },
    { id: "ap-4", vendor: "Heartland Freight & LTL", billNo: "AP-3120", amount: 54000, dueWeek: 4, priorityTier: "P1_Critical", category: "Freight_Logistics" },
    { id: "ap-5", vendor: "Precision CNC Tooling", billNo: "AP-3126", amount: 88000, dueWeek: 5, priorityTier: "P2_Core", category: "Inventory_COGS" },
    { id: "ap-6", vendor: "CloudERP & EDI Systems", billNo: "AP-3131", amount: 98000, dueWeek: 6, priorityTier: "P2_Core", category: "Software_Services" },
    { id: "ap-7", vendor: "Mid-America Steel Mill", billNo: "AP-3139", amount: 82000, dueWeek: 7, priorityTier: "P1_Critical", category: "Inventory_COGS" },
    { id: "ap-8", vendor: "Apex Trade Show & Marketing", billNo: "AP-3144", amount: 58000, dueWeek: 7, priorityTier: "P3_Deferrable", category: "Marketing_SG&A" },
    { id: "ap-9", vendor: "Warehouse Forklift Upgrade", billNo: "AP-3148", amount: 46000, dueWeek: 7, priorityTier: "P3_Deferrable", category: "CapEx" },
    { id: "ap-10", vendor: "Pacific Fastener Imports", billNo: "AP-3155", amount: 112000, dueWeek: 8, priorityTier: "P1_Critical", category: "Inventory_COGS" },
    { id: "ap-11", vendor: "Heartland Freight & LTL", billNo: "AP-3162", amount: 58000, dueWeek: 9, priorityTier: "P1_Critical", category: "Freight_Logistics" },
    { id: "ap-12", vendor: "Industrial Coatings Supply", billNo: "AP-3169", amount: 76000, dueWeek: 10, priorityTier: "P2_Core", category: "Inventory_COGS" },
    { id: "ap-13", vendor: "Regional Consulting Group", billNo: "AP-3174", amount: 44000, dueWeek: 11, priorityTier: "P3_Deferrable", category: "Software_Services" },
    { id: "ap-14", vendor: "Mid-America Steel Mill", billNo: "AP-3181", amount: 118000, dueWeek: 12, priorityTier: "P1_Critical", category: "Inventory_COGS" },
    { id: "ap-15", vendor: "Great Lakes Packaging Co", billNo: "AP-3188", amount: 64000, dueWeek: 13, priorityTier: "P2_Core", category: "Inventory_COGS" },
  ],
  recurring: {
    biWeeklyPayrollAmount: 195000,
    payrollStartWeek: 1,
    monthlyRentAmount: 42000,
    monthlyDebtServiceAmount: 58000,
    monthlySalesTaxAmount: 46000,
    weeklyInventoryPoAmount: 52000,
    weeklyOtherOpexAmount: 24000,
    weeklyCashSalesReceipts: 155000,
  },
  abl: {
    facilityLimit: 1500000,
    currentRevolverBalance: 420000,
    lettersOfCredit: 50000,
    minOperatingCashFloor: 150000,
    enableAutoSweep: true,
    revolverInterestRatePct: 8.25,
    arIneligibleDays: 90,
    crossAgingThresholdPct: 25,
    concentrationCapPct: 20,
    arAdvanceRatePct: 85,
    grossInventory: 1180000,
    ineligibleInventory: 220000,
    inventoryAdvanceRatePct: 50,
    inventorySublimit: 600000,
    bankReserves: 65000,
  },
  covenants: {
    companyName: "Midwest Precision Industrial Supply",
    startDate: "2026-05-01",
    startingCash: 340000,
    annualRevenue: 18000000,
    annualCogs: 12400000,
    ttmEbitda: 1620000,
    ttmUnfundedCapex: 180000,
    ttmCashTaxes: 140000,
    ttmDistributions: 0,
    ttmInterestExpense: 285000,
    ttmScheduledPrincipal: 420000,
    termDebtBalance: 2150000,
    minFccrCovenant: 1.15,
    minLiquidityCovenant: 350000,
    maxLeverageCovenant: 3.0,
  },
  scenario: { ...DEFAULT_SCENARIO_CONTROLS },
};

const PE_TURNAROUND_PRESET = {
  id: "pe_turnaround",
  name: "PE Turnaround Distress",
  tagline:
    "Tight $95K cash, ABL over-advance alert, FCCR breach watch & aggressive P3 vendor stretch",
  badge: "Restructuring",
  arInvoices: [
    { id: "pe-1", customer: "National Auto Tier-1", invoiceNo: "INV-901", amount: 440000, daysPastDue: 38, expectedWeek: 3 },
    { id: "pe-2", customer: "Midwest Stamping Co", invoiceNo: "INV-902", amount: 160000, daysPastDue: 105, expectedWeek: 0 },
    { id: "pe-3", customer: "Midwest Stamping Co", invoiceNo: "INV-918", amount: 240000, daysPastDue: 42, expectedWeek: 6 },
    { id: "pe-4", customer: "Vanguard Heavy Rail", invoiceNo: "INV-909", amount: 195000, daysPastDue: 27, expectedWeek: 2 },
    { id: "pe-5", customer: "Keystone Hydraulics", invoiceNo: "INV-914", amount: 175000, daysPastDue: 19, expectedWeek: 5 },
    { id: "pe-6", customer: "EuroGear GmbH", invoiceNo: "INV-920", amount: 115000, daysPastDue: 25, expectedWeek: 8, isForeign: true },
    { id: "pe-7", customer: "Delta Fabrication", invoiceNo: "INV-925", amount: 148000, daysPastDue: 15, expectedWeek: 9 },
    { id: "pe-8", customer: "Summit Machinery", invoiceNo: "INV-931", amount: 132000, daysPastDue: 11, expectedWeek: 11 },
  ],
  apBills: [
    { id: "pe-ap1", vendor: "Critical Raw Alloy Co", billNo: "B-401", amount: 165000, dueWeek: 1, priorityTier: "P1_Critical", category: "Inventory_COGS" },
    { id: "pe-ap2", vendor: "Plant Utilities & Power", billNo: "B-402", amount: 52000, dueWeek: 2, priorityTier: "P1_Critical", category: "Other" },
    { id: "pe-ap3", vendor: "Legacy IT Consultants", billNo: "B-403", amount: 74000, dueWeek: 3, priorityTier: "P3_Deferrable", category: "Software_Services" },
    { id: "pe-ap4", vendor: "Critical Raw Alloy Co", billNo: "B-404", amount: 152000, dueWeek: 4, priorityTier: "P1_Critical", category: "Inventory_COGS" },
    { id: "pe-ap5", vendor: "Regional Ad Agency", billNo: "B-405", amount: 65000, dueWeek: 5, priorityTier: "P3_Deferrable", category: "Marketing_SG&A" },
    { id: "pe-ap6", vendor: "Machining Tooling Ltd", billNo: "B-406", amount: 88000, dueWeek: 6, priorityTier: "P2_Core", category: "Inventory_COGS" },
    { id: "pe-ap7", vendor: "Critical Raw Alloy Co", billNo: "B-407", amount: 145000, dueWeek: 8, priorityTier: "P1_Critical", category: "Inventory_COGS" },
    { id: "pe-ap8", vendor: "Non-Essential CapEx Retrofit", billNo: "B-408", amount: 82000, dueWeek: 9, priorityTier: "P3_Deferrable", category: "CapEx" },
    { id: "pe-ap9", vendor: "Logistics Carrier Group", billNo: "B-409", amount: 68000, dueWeek: 11, priorityTier: "P2_Core", category: "Freight_Logistics" },
  ],
  recurring: {
    biWeeklyPayrollAmount: 210000,
    payrollStartWeek: 1,
    monthlyRentAmount: 55000,
    monthlyDebtServiceAmount: 78000,
    monthlySalesTaxAmount: 32000,
    weeklyInventoryPoAmount: 45000,
    weeklyOtherOpexAmount: 28000,
    weeklyCashSalesReceipts: 165000,
  },
  abl: {
    facilityLimit: 1200000,
    currentRevolverBalance: 985000,
    lettersOfCredit: 75000,
    minOperatingCashFloor: 100000,
    enableAutoSweep: true,
    revolverInterestRatePct: 10.5,
    arIneligibleDays: 90,
    crossAgingThresholdPct: 25,
    concentrationCapPct: 20,
    arAdvanceRatePct: 80,
    grossInventory: 820000,
    ineligibleInventory: 310000,
    inventoryAdvanceRatePct: 50,
    inventorySublimit: 400000,
    bankReserves: 95000,
  },
  covenants: {
    companyName: "Vanguard Precision Stamping (PE PortCo)",
    startDate: "2026-05-01",
    startingCash: 95000,
    annualRevenue: 14200000,
    annualCogs: 10600000,
    ttmEbitda: 1050000,
    ttmUnfundedCapex: 160000,
    ttmCashTaxes: 45000,
    ttmDistributions: 0,
    ttmInterestExpense: 410000,
    ttmScheduledPrincipal: 510000,
    termDebtBalance: 2850000,
    minFccrCovenant: 1.15,
    minLiquidityCovenant: 250000,
    maxLeverageCovenant: 3.25,
  },
  scenario: { ...DEFAULT_SCENARIO_CONTROLS },
};

const SAAS_RUNWAY_PRESET = {
  id: "saas_runway",
  name: "High-Growth B2B SaaS Runway",
  tagline:
    "$1.15M cash, bi-weekly R&D payroll burn, lumpy enterprise annual renewals & zero inventory",
  badge: "Venture Runway",
  arInvoices: [
    { id: "ss-1", customer: "Meridian Health Systems", invoiceNo: "SUB-410", amount: 185000, daysPastDue: 12, expectedWeek: 2 },
    { id: "ss-2", customer: "FinCore Global Bank", invoiceNo: "SUB-412", amount: 240000, daysPastDue: 8, expectedWeek: 5 },
    { id: "ss-3", customer: "Atlas Logistics Cloud", invoiceNo: "SUB-415", amount: 145000, daysPastDue: 22, expectedWeek: 4 },
    { id: "ss-4", customer: "NorthBridge Insurance", invoiceNo: "SUB-419", amount: 160000, daysPastDue: 15, expectedWeek: 8 },
    { id: "ss-5", customer: "Velocity Retail Corp", invoiceNo: "SUB-424", amount: 118000, daysPastDue: 34, expectedWeek: 10 },
    { id: "ss-6", customer: "Apex Biotech Group", invoiceNo: "SUB-428", amount: 195000, daysPastDue: 6, expectedWeek: 12 },
  ],
  apBills: [
    { id: "ss-ap1", vendor: "AWS Cloud Infrastructure", billNo: "AWS-05", amount: 74000, dueWeek: 1, priorityTier: "P1_Critical", category: "Software_Services" },
    { id: "ss-ap2", vendor: "Snowflake & Datadog", billNo: "DAT-05", amount: 36000, dueWeek: 3, priorityTier: "P1_Critical", category: "Software_Services" },
    { id: "ss-ap3", vendor: "Paid Search & Demand Gen", billNo: "MKT-05", amount: 68000, dueWeek: 4, priorityTier: "P3_Deferrable", category: "Marketing_SG&A" },
    { id: "ss-ap4", vendor: "AWS Cloud Infrastructure", billNo: "AWS-06", amount: 78000, dueWeek: 5, priorityTier: "P1_Critical", category: "Software_Services" },
    { id: "ss-ap5", vendor: "SOC2 & Legal Retainer", billNo: "LEG-06", amount: 42000, dueWeek: 6, priorityTier: "P2_Core", category: "Software_Services" },
    { id: "ss-ap6", vendor: "Paid Search & Demand Gen", billNo: "MKT-06", amount: 72000, dueWeek: 8, priorityTier: "P3_Deferrable", category: "Marketing_SG&A" },
    { id: "ss-ap7", vendor: "AWS Cloud Infrastructure", billNo: "AWS-07", amount: 81000, dueWeek: 9, priorityTier: "P1_Critical", category: "Software_Services" },
    { id: "ss-ap8", vendor: "Annual Conference Booth", billNo: "EVT-07", amount: 55000, dueWeek: 11, priorityTier: "P3_Deferrable", category: "Marketing_SG&A" },
    { id: "ss-ap9", vendor: "AWS Cloud Infrastructure", billNo: "AWS-08", amount: 84000, dueWeek: 13, priorityTier: "P1_Critical", category: "Software_Services" },
  ],
  recurring: {
    biWeeklyPayrollAmount: 285000,
    payrollStartWeek: 2,
    monthlyRentAmount: 28000,
    monthlyDebtServiceAmount: 24000,
    monthlySalesTaxAmount: 14000,
    weeklyInventoryPoAmount: 0,
    weeklyOtherOpexAmount: 18000,
    weeklyCashSalesReceipts: 95000,
  },
  abl: {
    facilityLimit: 750000,
    currentRevolverBalance: 0,
    lettersOfCredit: 25000,
    minOperatingCashFloor: 250000,
    enableAutoSweep: true,
    revolverInterestRatePct: 9.0,
    arIneligibleDays: 90,
    crossAgingThresholdPct: 25,
    concentrationCapPct: 25,
    arAdvanceRatePct: 80,
    grossInventory: 0,
    ineligibleInventory: 0,
    inventoryAdvanceRatePct: 0,
    inventorySublimit: 0,
    bankReserves: 25000,
  },
  covenants: {
    companyName: "PulseGrid Cloud Systems (Series A SaaS)",
    startDate: "2026-05-01",
    startingCash: 1150000,
    annualRevenue: 9800000,
    annualCogs: 1960000,
    ttmEbitda: -920000,
    ttmUnfundedCapex: 45000,
    ttmCashTaxes: 12000,
    ttmDistributions: 0,
    ttmInterestExpense: 68000,
    ttmScheduledPrincipal: 180000,
    termDebtBalance: 850000,
    minFccrCovenant: 1.0,
    minLiquidityCovenant: 500000,
    maxLeverageCovenant: 3.0,
  },
  scenario: { ...DEFAULT_SCENARIO_CONTROLS },
};

const ECOM_PEAK_PRESET = {
  id: "ecom_peak",
  name: "Seasonal E-Commerce Inventory Peak",
  tagline:
    "Front-loaded Weeks 2–5 inventory POs financed by 50% NOLV inventory ABL line before Q4 cash surge",
  badge: "Inventory Peak",
  arInvoices: [
    { id: "ec-1", customer: "Amazon Seller Central Payouts", invoiceNo: "AMZ-W1", amount: 180000, daysPastDue: 4, expectedWeek: 1 },
    { id: "ec-2", customer: "Target Wholesale PO", invoiceNo: "TGT-204", amount: 260000, daysPastDue: 18, expectedWeek: 4 },
    { id: "ec-3", customer: "REI Specialty Channels", invoiceNo: "REI-311", amount: 175000, daysPastDue: 12, expectedWeek: 6 },
    { id: "ec-4", customer: "Target Wholesale PO", invoiceNo: "TGT-240", amount: 310000, daysPastDue: 5, expectedWeek: 10 },
    { id: "ec-5", customer: "Nordstrom Rack Replenish", invoiceNo: "NRD-118", amount: 190000, daysPastDue: 16, expectedWeek: 9 },
    { id: "ec-6", customer: "Amazon Seller Central Payouts", invoiceNo: "AMZ-W11", amount: 285000, daysPastDue: 2, expectedWeek: 11 },
    { id: "ec-7", customer: "Dick's Sporting Goods", invoiceNo: "DSG-510", amount: 245000, daysPastDue: 9, expectedWeek: 13 },
  ],
  apBills: [
    { id: "ec-ap1", vendor: "Shenzhen Factory Deposit (30%)", billNo: "PO-701", amount: 215000, dueWeek: 2, priorityTier: "P1_Critical", category: "Inventory_COGS" },
    { id: "ec-ap2", vendor: "Ocean Container Freight & Duty", billNo: "FRT-702", amount: 94000, dueWeek: 3, priorityTier: "P1_Critical", category: "Freight_Logistics" },
    { id: "ec-ap3", vendor: "Shenzhen Factory Balance (70%)", billNo: "PO-703", amount: 265000, dueWeek: 5, priorityTier: "P1_Critical", category: "Inventory_COGS" },
    { id: "ec-ap4", vendor: "Meta & Google Q4 Ad Spend", billNo: "ADS-704", amount: 88000, dueWeek: 6, priorityTier: "P2_Core", category: "Marketing_SG&A" },
    { id: "ec-ap5", vendor: "3PL Fulfillment & Pick/Pack", billNo: "3PL-705", amount: 72000, dueWeek: 8, priorityTier: "P1_Critical", category: "Freight_Logistics" },
    { id: "ec-ap6", vendor: "Influencer & Creative Agency", billNo: "CRV-706", amount: 54000, dueWeek: 7, priorityTier: "P3_Deferrable", category: "Marketing_SG&A" },
    { id: "ec-ap7", vendor: "Meta & Google Q4 Ad Spend", billNo: "ADS-707", amount: 96000, dueWeek: 10, priorityTier: "P2_Core", category: "Marketing_SG&A" },
    { id: "ec-ap8", vendor: "3PL Fulfillment & Pick/Pack", billNo: "3PL-708", amount: 84000, dueWeek: 12, priorityTier: "P1_Critical", category: "Freight_Logistics" },
  ],
  recurring: {
    biWeeklyPayrollAmount: 112000,
    payrollStartWeek: 1,
    monthlyRentAmount: 24000,
    monthlyDebtServiceAmount: 36000,
    monthlySalesTaxAmount: 38000,
    weeklyInventoryPoAmount: 22000,
    weeklyOtherOpexAmount: 19000,
    weeklyCashSalesReceipts: 175000,
  },
  abl: {
    facilityLimit: 1800000,
    currentRevolverBalance: 310000,
    lettersOfCredit: 120000,
    minOperatingCashFloor: 175000,
    enableAutoSweep: true,
    revolverInterestRatePct: 8.75,
    arIneligibleDays: 90,
    crossAgingThresholdPct: 25,
    concentrationCapPct: 25,
    arAdvanceRatePct: 85,
    grossInventory: 2150000,
    ineligibleInventory: 290000,
    inventoryAdvanceRatePct: 50,
    inventorySublimit: 950000,
    bankReserves: 75000,
  },
  covenants: {
    companyName: "TrailPeak Outdoor Commerce",
    startDate: "2026-08-07",
    startingCash: 410000,
    annualRevenue: 21500000,
    annualCogs: 11200000,
    ttmEbitda: 2180000,
    ttmUnfundedCapex: 120000,
    ttmCashTaxes: 260000,
    ttmDistributions: 150000,
    ttmInterestExpense: 210000,
    ttmScheduledPrincipal: 340000,
    termDebtBalance: 1450000,
    minFccrCovenant: 1.2,
    minLiquidityCovenant: 400000,
    maxLeverageCovenant: 2.75,
  },
  scenario: { ...DEFAULT_SCENARIO_CONTROLS },
};

export const PRESET_SCENARIOS = [
  WHOLESALE_MFG_PRESET,
  PE_TURNAROUND_PRESET,
  SAAS_RUNWAY_PRESET,
  ECOM_PEAK_PRESET,
];

export function getPresetById(id) {
  const found =
    PRESET_SCENARIOS.find((p) => p.id === id) || WHOLESALE_MFG_PRESET;
  return structuredClone(found);
}

/**
 * Normalizes partial or full JSON workspace input against clean commercial ABL defaults.
 */
export function normalizeWorkspaceInput(raw = {}) {
  const arInvoices = Array.isArray(raw.arInvoices) ? raw.arInvoices : [];
  const apBills = Array.isArray(raw.apBills) ? raw.apBills : [];
  return {
    id: raw.id || "custom",
    name: raw.name || raw.covenants?.companyName || "Custom Treasury Model",
    arInvoices,
    apBills,
    recurring: {
      ...DEFAULT_RECURRING_SCHEDULE,
      ...(raw.recurring || {}),
    },
    abl: {
      ...DEFAULT_ABL_CONFIG,
      ...(raw.abl || {}),
    },
    covenants: {
      ...DEFAULT_COVENANT_INPUTS,
      ...(raw.covenants || {}),
    },
    scenario: {
      ...DEFAULT_SCENARIO_CONTROLS,
      ...(raw.scenario || {}),
    },
  };
}

/**
 * Convenience end-to-end runner returning BBC + 13-Week Forecast + Bank Covenants/CCC.
 */
export function runFullAnalysis(workspaceInput) {
  const ws = normalizeWorkspaceInput(workspaceInput);
  const bbc = computeBorrowingBase(ws.arInvoices, ws.abl);
  const forecast = compute13WeekForecast(
    ws.arInvoices,
    ws.apBills,
    ws.recurring,
    ws.abl,
    bbc,
    ws.covenants,
    ws.scenario
  );
  const covenants = computeCovenants(
    ws.arInvoices,
    ws.apBills,
    ws.abl,
    bbc,
    forecast,
    ws.covenants
  );
  return { workspace: ws, bbc, forecast, covenants };
}
