import {
  formatCompactCurrency,
  formatCurrency,
  formatMultiple,
  formatPct,
} from "./engine.mjs";

function csvEscape(val) {
  const s = String(val ?? "");
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function formatForecastMarkdown(ws, bbc, forecast) {
  const lines = [];
  const company = ws.covenants.companyName || ws.name;
  lines.push(`# 13-Week Direct Cash Flow Rollforward — ${company}`);
  lines.push("");
  lines.push(
    `- **Start Anchor:** \`${ws.covenants.startDate}\` | **Opening Cash:** **${formatCurrency(
      ws.covenants.startingCash,
      true
    )}** | **Opening Revolver:** **${formatCurrency(
      ws.abl.currentRevolverBalance,
      true
    )}**`
  );
  lines.push(
    `- **Effective ABL Line Cap:** **${formatCurrency(
      bbc.effectiveLineCap,
      true
    )}** (L/Cs: ${formatCurrency(
      ws.abl.lettersOfCredit,
      true
    )} · Auto-Sweep: ${
      ws.abl.enableAutoSweep
        ? `ON @ ${formatCurrency(ws.abl.minOperatingCashFloor)} floor`
        : "OFF"
    } · Rate: ${ws.abl.revolverInterestRatePct}%)`
  );
  lines.push(
    `- **13-Week Totals:** Receipts **${formatCurrency(
      forecast.totalReceipts13w,
      true
    )}** | Disbursements **${formatCurrency(
      forecast.totalDisbursements13w,
      true
    )}** | Net Operating CF **${formatCurrency(
      forecast.netOperatingCashFlow13w,
      true
    )}**`
  );
  lines.push(
    `- **Week 13 Ending:** Cash **${formatCurrency(
      forecast.endingCashWeek13,
      true
    )}** | Revolver **${formatCurrency(
      forecast.endingRevolverWeek13,
      true
    )}** | Total Liquidity **${formatCurrency(
      forecast.endingTotalLiquidityWeek13,
      true
    )}**`
  );
  lines.push(
    `- **Trough & Peak:** Lowest Cash **${formatCurrency(
      forecast.lowestCashAmount,
      true
    )}** (W${forecast.lowestCashWeek}) | Lowest Unfunded Cash **${formatCurrency(
      forecast.lowestUnfundedCashAmount,
      true
    )}** (W${forecast.lowestUnfundedCashWeek}) | Peak Draw **${formatCurrency(
      forecast.peakRevolverDrawAmount,
      true
    )}** (W${forecast.peakRevolverDrawWeek}) | Peak Revolver **${formatCurrency(
      forecast.peakRevolverBalanceAmount,
      true
    )}** (W${forecast.peakRevolverBalanceWeek})`
  );
  lines.push(
    `- **Zero-Cash Unfunded Runway:** ${
      forecast.zeroCashRunwayWeek !== null
        ? `**BREACHED in W${forecast.zeroCashRunwayWeek} (${forecast.zeroCashRunwayDate})**`
        : "**>13 Weeks (No unfunded cash-out within window)**"
    } | **Funding Shortfall:** ${
      forecast.hasFundingShortfall ? "**YES — LINE EXHAUSTED**" : "None"
    }`
  );
  if (
    ws.scenario.stretchP3ApWeeks > 0 ||
    ws.scenario.stretchP2ApWeeks > 0 ||
    ws.scenario.arCollectionSlipWeeks > 0 ||
    ws.scenario.arRealizationHaircutPct > 0 ||
    ws.scenario.payrollCostReductionPct > 0
  ) {
    lines.push(
      `- **Stress / Mitigation Levers:** AR Slip +${ws.scenario.arCollectionSlipWeeks}w | AR Haircut -${ws.scenario.arRealizationHaircutPct}% | P3 Stretch +${ws.scenario.stretchP3ApWeeks}w | P2 Stretch +${ws.scenario.stretchP2ApWeeks}w | Payroll Cut -${ws.scenario.payrollCostReductionPct}% | AP Stretch Peak Lift **+${formatCurrency(
        forecast.apStretchPeakCashBenefit,
        true
      )}** (Deferred >W13: ${formatCurrency(
        forecast.apDeferredBeyond13wAmount,
        true
      )})`
    );
  }
  lines.push(
    `- **Integer-Cent Conservation Tie-Out:** Max Weekly Drift **${formatCurrency(
      forecast.maxBridgeDrift,
      true
    )}** (${forecast.maxBridgeDrift === 0 ? "VERIFIED" : "DRIFT DETECTED"})`
  );
  lines.push("");
  lines.push(
    "| Wk | Week Ending | Beg Cash | Receipts | Disbursements | Net Op CF | Draw / (Paydown) | End Cash | End Revolver | Total Liquidity | Drift |"
  );
  lines.push(
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
  );

  for (const w of forecast.weeks) {
    const netSweep = w.revolverDraw - w.revolverPaydown;
    const sweepLabel =
      netSweep > 0
        ? `+${formatCurrency(netSweep)}`
        : netSweep < 0
        ? formatCurrency(netSweep)
        : "$0";
    lines.push(
      `| ${w.weekLabel} | ${w.weekEndingDate} | ${formatCurrency(
        w.beginningCash
      )} | ${formatCurrency(w.totalReceipts)} | ${formatCurrency(
        w.totalDisbursements
      )} | ${formatCurrency(w.netOperatingCashFlow)} | ${sweepLabel} | ${formatCurrency(
        w.endingCash
      )} | ${formatCurrency(w.endingRevolver)} | ${formatCurrency(
        w.totalLiquidity
      )} | ${formatCurrency(w.reconciliationDrift, true)} |`
    );
  }

  return lines.join("\n");
}

export function formatForecastCsv(forecast) {
  const header = [
    "week",
    "week_label",
    "week_ending_date",
    "beginning_cash",
    "ar_collections",
    "cash_sales_receipts",
    "total_receipts",
    "payroll_disbursement",
    "vendor_ap_disbursement",
    "rent_disbursement",
    "sales_tax_disbursement",
    "debt_service_disbursement",
    "inventory_po_disbursement",
    "other_opex_disbursement",
    "total_disbursements",
    "net_operating_cash_flow",
    "revolver_interest",
    "revolver_draw",
    "revolver_paydown",
    "net_financing_cash_flow",
    "ending_cash",
    "unfunded_ending_cash",
    "beginning_revolver",
    "ending_revolver",
    "unused_revolver_availability",
    "total_liquidity",
    "funding_shortfall",
    "reconciliation_drift",
  ].join(",");

  const rows = forecast.weeks.map((w) =>
    [
      w.week,
      w.weekLabel,
      w.weekEndingDate,
      w.beginningCash.toFixed(2),
      w.arCollections.toFixed(2),
      w.cashSalesReceipts.toFixed(2),
      w.totalReceipts.toFixed(2),
      w.payrollDisbursement.toFixed(2),
      w.vendorApDisbursement.toFixed(2),
      w.rentDisbursement.toFixed(2),
      w.salesTaxDisbursement.toFixed(2),
      w.debtServiceDisbursement.toFixed(2),
      w.inventoryPoDisbursement.toFixed(2),
      w.otherOpexDisbursement.toFixed(2),
      w.totalDisbursements.toFixed(2),
      w.netOperatingCashFlow.toFixed(2),
      w.revolverInterest.toFixed(2),
      w.revolverDraw.toFixed(2),
      w.revolverPaydown.toFixed(2),
      w.netFinancingCashFlow.toFixed(2),
      w.endingCash.toFixed(2),
      w.unfundedEndingCash.toFixed(2),
      w.beginningRevolver.toFixed(2),
      w.endingRevolver.toFixed(2),
      w.unusedRevolverAvailability.toFixed(2),
      w.totalLiquidity.toFixed(2),
      w.fundingShortfall.toFixed(2),
      w.reconciliationDrift.toFixed(2),
    ].join(",")
  );

  return [header, ...rows].join("\n");
}

export function formatBbcMarkdown(ws, bbc) {
  const lines = [];
  const company = ws.covenants.companyName || ws.name;
  lines.push(`# Commercial Bank ABL Borrowing Base Certificate (BBC) — ${company}`);
  lines.push("");
  lines.push(
    `- **Status:** ${
      bbc.isOverAdvance
        ? `**OVER-ADVANCE ALERT (${formatCurrency(bbc.overAdvanceAmount, true)} immediate cure required)**`
        : `**IN-FORMULA (Excess Availability: ${formatCurrency(
            bbc.netExcessAvailability,
            true
          )})**`
    }`
  );
  lines.push(
    `- **ABL Rules:** >${ws.abl.arIneligibleDays}d Past-Due Cutoff | >${ws.abl.crossAgingThresholdPct}% Cross-Aging Full-Customer Taint | ${ws.abl.concentrationCapPct}% Single-Debtor Cap | ${bbc.arAdvanceRatePct}% AR / ${bbc.inventoryAdvanceRatePct}% Inventory Advance`
  );
  lines.push(
    `- **Cross-Aging Tainted Customers (${bbc.crossAgingTaintedCustomers.length}):** ${
      bbc.crossAgingTaintedCustomers.length > 0
        ? bbc.crossAgingTaintedCustomers
            .map(
              (c) =>
                `${c.customer} (${formatPct(c.pastDuePct)} >${
                  ws.abl.arIneligibleDays
                }d -> ${formatCurrency(c.crossAgingIneligible)} current AR tainted)`
            )
            .join("; ")
        : "None"
    }`
  );
  lines.push(
    `- **Concentration-Capped Customers (${bbc.concentrationCappedCustomers.length}):** ${
      bbc.concentrationCappedCustomers.length > 0
        ? bbc.concentrationCappedCustomers
            .map(
              (c) =>
                `${c.customer} (${formatPct(
                  c.concentrationPctOfPool
                )} of pool -> ${formatCurrency(c.concentrationIneligible)} excess capped)`
            )
            .join("; ")
        : "None"
    }`
  );
  lines.push(
    `- **AR Waterfall Reconciliation Drift:** **${formatCurrency(
      bbc.arReconciliationDrift,
      true
    )}** (${bbc.arReconciliationDrift === 0 ? "VERIFIED" : "DRIFT DETECTED"})`
  );
  lines.push("");
  lines.push("## 1. Borrowing Base Waterfall");
  lines.push("");
  lines.push("| Component | Amount | Notes |");
  lines.push("| --- | ---: | --- |");
  lines.push(
    `| Gross Accounts Receivable | ${formatCurrency(bbc.grossAr, true)} | ${
      bbc.customerBreakdown.length
    } debtors |`
  );
  lines.push(
    `| Less: Past Due >${ws.abl.arIneligibleDays} Days | ${formatCurrency(
      -bbc.pastDueIneligible,
      true
    )} | Direct aging exclusion |`
  );
  lines.push(
    `| Less: Foreign Debtors | ${formatCurrency(
      -bbc.foreignIneligible,
      true
    )} | Non-overlapping exclusion |`
  );
  lines.push(
    `| Less: Contra Accounts | ${formatCurrency(
      -bbc.contraIneligible,
      true
    )} | Customer is also AP vendor |`
  );
  lines.push(
    `| Less: Intercompany / Affiliates | ${formatCurrency(
      -bbc.intercompanyIneligible,
      true
    )} | Non-arm's-length receivable |`
  );
  lines.push(
    `| Less: Cross-Aging Taint (>${ws.abl.crossAgingThresholdPct}%) | ${formatCurrency(
      -bbc.crossAgingIneligible,
      true
    )} | 100% remaining customer AR disqualified |`
  );
  lines.push(
    `| **Eligible AR Before Concentration Cap** | **${formatCurrency(
      bbc.eligibleArBeforeConcentration,
      true
    )}** | Cap limit (${ws.abl.concentrationCapPct}%): ${formatCurrency(
      bbc.concentrationCapDollarLimit,
      true
    )} |`
  );
  lines.push(
    `| Less: Single-Debtor Concentration Cap | ${formatCurrency(
      -bbc.concentrationIneligible,
      true
    )} | Excess above ${ws.abl.concentrationCapPct}% debtor ceiling |`
  );
  lines.push(
    `| **Net Eligible AR** | **${formatCurrency(
      bbc.netEligibleAr,
      true
    )}** | Waterfall drift: ${formatCurrency(bbc.arReconciliationDrift, true)} |`
  );
  lines.push(
    `| **AR Availability (@ ${bbc.arAdvanceRatePct}%)** | **${formatCurrency(
      bbc.arAvailability,
      true
    )}** | Net Eligible AR × ${bbc.arAdvanceRatePct}% |`
  );
  lines.push(
    `| Net Eligible Inventory | ${formatCurrency(
      bbc.netEligibleInventory,
      true
    )} | Gross ${formatCurrency(bbc.grossInventory)} − Ineligible ${formatCurrency(
      bbc.ineligibleInventory
    )} |`
  );
  lines.push(
    `| **Inventory Availability (@ ${bbc.inventoryAdvanceRatePct}%)** | **${formatCurrency(
      bbc.inventoryAvailability,
      true
    )}** | Raw ${formatCurrency(bbc.rawInventoryAvailability)}${
      bbc.inventorySublimitApplied
        ? ` (capped at ${formatCurrency(ws.abl.inventorySublimit)} sublimit)`
        : ""
    } |`
  );
  lines.push(
    `| Less: Bank Reserves | ${formatCurrency(
      -bbc.bankReserves,
      true
    )} | Landlord, dilution & payroll reserves |`
  );
  lines.push(
    `| **Gross Borrowing Base** | **${formatCurrency(
      bbc.grossBorrowingBase,
      true
    )}** | AR Avail + Inv Avail − Reserves |`
  );
  lines.push(
    `| **Effective Line Cap** | **${formatCurrency(
      bbc.effectiveLineCap,
      true
    )}** | min(Gross BB, Facility Limit ${formatCurrency(bbc.facilityLimit)}) |`
  );
  lines.push(
    `| Less: Current Revolver Balance | ${formatCurrency(
      -bbc.currentRevolverBalance,
      true
    )} | Drawn ABL balance |`
  );
  lines.push(
    `| Less: Outstanding Letters of Credit | ${formatCurrency(
      -bbc.lettersOfCredit,
      true
    )} | L/C reserve holdback |`
  );
  lines.push(
    `| **Net Excess Availability / (Over-Advance)** | **${formatCurrency(
      bbc.netExcessAvailability,
      true
    )}** | ${bbc.isOverAdvance ? "OVER-ADVANCE BREACH" : "Available to draw"} |`
  );

  if (bbc.customerBreakdown.length > 0) {
    lines.push("");
    lines.push("## 2. Customer AR Eligibility Breakdown");
    lines.push("");
    lines.push(
      "| Customer | Total AR | >90d | >90d % | Cross-Aging | Foreign/Contra/IC | Conc. Cap | Net Eligible AR |"
    );
    lines.push(
      "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
    );
    for (const c of bbc.customerBreakdown) {
      const otherInelig =
        c.foreignIneligible + c.contraIneligible + c.intercompanyIneligible;
      lines.push(
        `| ${c.customer}${c.crossAgingTriggered ? " *(TAINTED)*" : ""} | ${formatCurrency(
          c.totalAr
        )} | ${formatCurrency(c.pastDueOverLimit)} | ${formatPct(
          c.pastDuePct
        )} | ${formatCurrency(c.crossAgingIneligible)} | ${formatCurrency(
          otherInelig
        )} | ${formatCurrency(c.concentrationIneligible)} | **${formatCurrency(
          c.netEligibleAr
        )}** |`
      );
    }
  }

  return lines.join("\n");
}

export function formatBbcCsv(bbc) {
  const header = [
    "customer",
    "invoice_count",
    "total_ar",
    "past_due_over_limit",
    "past_due_pct",
    "cross_aging_triggered",
    "cross_aging_ineligible",
    "foreign_ineligible",
    "contra_ineligible",
    "intercompany_ineligible",
    "eligible_before_concentration",
    "concentration_ineligible",
    "net_eligible_ar",
    "concentration_pct_of_pool",
    "row_reconciliation_drift",
  ].join(",");

  const rows = bbc.customerBreakdown.map((c) =>
    [
      csvEscape(c.customer),
      c.invoiceCount,
      c.totalAr.toFixed(2),
      c.pastDueOverLimit.toFixed(2),
      c.pastDuePct.toFixed(2),
      c.crossAgingTriggered ? "true" : "false",
      c.crossAgingIneligible.toFixed(2),
      c.foreignIneligible.toFixed(2),
      c.contraIneligible.toFixed(2),
      c.intercompanyIneligible.toFixed(2),
      c.eligibleBeforeConcentration.toFixed(2),
      c.concentrationIneligible.toFixed(2),
      c.netEligibleAr.toFixed(2),
      c.concentrationPctOfPool.toFixed(2),
      c.rowReconciliationDrift.toFixed(2),
    ].join(",")
  );

  return [header, ...rows].join("\n");
}

export function formatCovenantsMarkdown(ws, bbc, forecast, cov) {
  const lines = [];
  const company = ws.covenants.companyName || ws.name;
  lines.push(`# Bank Debt Covenant Compliance Monitor — ${company}`);
  lines.push("");
  lines.push(
    `- **Overall Covenant Status:** **${cov.overallStatus}** | **ABL Status:** ${
      bbc.isOverAdvance
        ? `OVER-ADVANCE (${formatCurrency(bbc.overAdvanceAmount)})`
        : `IN-FORMULA (${formatCurrency(bbc.netExcessAvailability)} excess)`
    }`
  );
  lines.push(
    `- **FCCR Components:** Numerator ${formatCurrency(
      cov.fccrNumerator
    )} (EBITDA ${formatCurrency(ws.covenants.ttmEbitda)} − CapEx ${formatCurrency(
      ws.covenants.ttmUnfundedCapex
    )} − Taxes ${formatCurrency(
      ws.covenants.ttmCashTaxes
    )} − Dist ${formatCurrency(
      ws.covenants.ttmDistributions
    )}) / Fixed Charges ${formatCurrency(cov.fccrDenominator)}`
  );
  lines.push(
    `- **Liquidity & Funded Debt:** Current Liquidity ${formatCurrency(
      cov.currentTotalLiquidity
    )} | 13W Trough Liquidity ${formatCurrency(
      cov.min13wTotalLiquidity
    )} (W${forecast.lowestLiquidityWeek}) | Current Debt ${formatCurrency(
      cov.totalFundedDebtCurrent
    )} (${formatMultiple(cov.currentLeverage)}) | Peak Debt ${formatCurrency(
      cov.totalFundedDebtPeak
    )} (${formatMultiple(cov.peakLeverage)})`
  );
  lines.push("");
  lines.push("| Covenant | Actual | Requirement | Headroom / Breach | Status |");
  lines.push("| --- | ---: | ---: | --- | --- |");
  for (const ch of cov.checks) {
    lines.push(
      `| ${ch.name} | ${ch.actualFormatted} | ${ch.covenantFormatted} | ${ch.headroomLabel} | **${ch.status}** |`
    );
  }
  return lines.join("\n");
}

export function formatCovenantsCsv(cov) {
  const header =
    "id,name,actual_value,covenant_value,actual_formatted,covenant_formatted,headroom_label,status";
  const rows = cov.checks.map((ch) =>
    [
      csvEscape(ch.id),
      csvEscape(ch.name),
      Number(ch.actualValue).toFixed(4),
      Number(ch.covenantValue).toFixed(4),
      csvEscape(ch.actualFormatted),
      csvEscape(ch.covenantFormatted),
      csvEscape(ch.headroomLabel),
      ch.status,
    ].join(",")
  );
  return [header, ...rows].join("\n");
}

export function formatCccMarkdown(ws, cov) {
  const lines = [];
  const company = ws.covenants.companyName || ws.name;
  lines.push(`# Working Capital & Cash Conversion Cycle (CCC) — ${company}`);
  lines.push("");
  lines.push(
    `- **Annual Revenue:** ${formatCurrency(
      ws.covenants.annualRevenue
    )} (${formatCompactCurrency(cov.cashPerDsoDay)}/day) | **Annual COGS:** ${formatCurrency(
      ws.covenants.annualCogs
    )} (${formatCompactCurrency(cov.cashPerDpoDay)}/day)`
  );
  lines.push(
    `- **Cash Conversion Cycle (DSO + DIO − DPO):** **${cov.cccDays.toFixed(
      1
    )} days**`
  );
  lines.push(
    `- **5-Day Working Capital Unlock:** Pulling DSO in by 5 days unlocks **+${formatCurrency(
      cov.fiveDayDsoCashUnlock
    )}** cash | Stretching DPO by 5 days unlocks **+${formatCurrency(
      cov.fiveDayDpoCashUnlock
    )}** cash`
  );
  lines.push("");
  lines.push("| Metric | Balance | Days | Formula |");
  lines.push("| --- | ---: | ---: | --- |");
  lines.push(
    `| DSO (Days Sales Outstanding) | ${formatCurrency(
      cov.totalAr
    )} | ${cov.dsoDays.toFixed(1)} d | (Total AR / Annual Revenue) × 365 |`
  );
  lines.push(
    `| DIO (Days Inventory Outstanding) | ${formatCurrency(
      cov.grossInventory
    )} | ${cov.dioDays.toFixed(1)} d | (Gross Inventory / Annual COGS) × 365 |`
  );
  lines.push(
    `| DPO (Days Payable Outstanding) | ${formatCurrency(
      cov.totalAp
    )} | ${cov.dpoDays.toFixed(1)} d | (Total AP / Annual COGS) × 365 |`
  );
  lines.push(
    `| **CCC (Cash Conversion Cycle)** | — | **${cov.cccDays.toFixed(
      1
    )} d** | **DSO + DIO − DPO** |`
  );
  return lines.join("\n");
}

export function formatCccCsv(ws, cov) {
  const header = "metric,balance,days,cash_per_day,five_day_cash_unlock";
  const rows = [
    `DSO,${cov.totalAr.toFixed(2)},${cov.dsoDays.toFixed(2)},${cov.cashPerDsoDay.toFixed(2)},${cov.fiveDayDsoCashUnlock.toFixed(2)}`,
    `DIO,${cov.grossInventory.toFixed(2)},${cov.dioDays.toFixed(2)},${cov.cashPerDpoDay.toFixed(2)},${cov.fiveDayDpoCashUnlock.toFixed(2)}`,
    `DPO,${cov.totalAp.toFixed(2)},${cov.dpoDays.toFixed(2)},${cov.cashPerDpoDay.toFixed(2)},${cov.fiveDayDpoCashUnlock.toFixed(2)}`,
    `CCC,0.00,${cov.cccDays.toFixed(2)},0.00,0.00`,
  ];
  return [header, ...rows].join("\n");
}
