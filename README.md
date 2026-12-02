# cashflow-13week-abl-bbc-cli

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 18](https://img.shields.io/badge/Node.js-%3E%3D18-339933.svg)](https://nodejs.org/)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-0-brightgreen.svg)](package.json)
[![Tests: 32 Passing](https://img.shields.io/badge/Tests-32%20passing-brightgreen.svg)](test/engine.test.mjs)

> **Try it Free in Your Browser (100% Local, Zero Upload):** Model 13-week direct cash flow rollforwards, ABL Borrowing Base Certificates, bank covenant headroom, AP stretch sliders, Excel (`.xlsx`) lender workpapers, and board PDF packets with **zero financial data uploaded** — a local-first alternative to Float, Agicap & Jirav. Launch **[CashFlow13Week (`https://cashflow13.hanzilla.co`)](https://cashflow13.hanzilla.co)** · Explore all offline finance tools at **[tools.hanzilla.co](https://tools.hanzilla.co)**

> **Need Excel/PDF workpapers for your team?** This CLI is **100% free & MIT-licensed forever**.
> For teammates wanting browser-local Excel/PDF exports (0 bytes uploaded): **[CashFlow13Week Free Demo](https://cashflow13.hanzilla.co)** · **[Free 7-Day Firm Trial (No Card)](https://cashflow13.hanzilla.co/?trial=1)** · **[One-Time Pack ($29, 25 exports, No Subscription)](https://buy.stripe.com/4gM6oJ7Q5c2F8zid4LgQE0a)** · **[Firm Annual Unlimited ($299/yr, Stripe PDF Invoice)](https://buy.stripe.com/28E00l1rHd6JeXG0hZgQE0b)** · Use code **`FIRM20`** at checkout for **20% off**.

A zero-dependency, 100% offline Node.js CLI & ESM library (`cashflow13`) for CFOs, treasury teams, PE operating partners, turnaround advisors, and commercial borrowers modeling **13-Week Direct Cash Flow Rollforwards**, **Commercial Bank ABL Borrowing Base Certificates (BBC)**, **Bank Debt Covenants**, and **Cash Conversion Cycle (DSO / DIO / DPO / CCC)** — with **zero AR/AP ledgers, customer names, or bank covenant numbers ever leaving your machine**:

1. **13-Week Direct Cash Flow Rollforward (`forecast`):** Exact integer-cent weekly rollforward (`Beginning Cash + Receipts - Disbursements + Net Revolver Financing === Ending Cash` to **`$0.00`** drift), QuickBooks/NetSuite/Xero AR & AP aging CSV parsing, bi-weekly payroll & recurring monthly schedules (rent, sales tax, term debt service), **ABL revolver auto-sweep/paydown** at your minimum operating cash floor, lowest cash trough week, unfunded zero-cash runway date, funding shortfall detection, and **P3/P2 AP vendor stretch liquidity lift**.
2. **Commercial Bank ABL Borrowing Base Certificate (`bbc`):** Enforces commercial bank non-overlapping eligibility waterfalls in integer cents (`$0.00` waterfall drift): **`>90d` past-due ineligible AR**, **`>25%` cross-aging full-customer taint rule** (if `>25%` of a debtor's total AR exceeds the aging cutoff, 100% of that debtor's remaining AR is disqualified), **`20%` single-debtor concentration cap**, foreign / contra / intercompany exclusions, configurable **AR (`80%` default / `85%`) & inventory (`50%`) advance rates**, inventory sublimits, bank reserves, facility limit cap, letters of credit, and **Over-Advance alerts** (`--fail-on-overadvance` exits with code `2`).
3. **Bank Debt Covenant Monitor (`covenants`):** Tracks **Fixed Charge Coverage Ratio (FCCR `>= 1.15x`)** with exact EBITDA cushion/shortfall dollars, **Minimum Liquidity Covenant** evaluated at the 13-week trough week, and **Peak Funded Debt / TTM EBITDA Leverage** using peak projected 13-week revolver utilization (`PASS` / `WATCH` / `BREACH`, `--fail-on-breach` exits with code `2`).
4. **Working Capital & Cash Conversion Cycle (`ccc`):** Calculates **DSO**, **DIO**, **DPO**, and **CCC (`DSO + DIO - DPO`)**, daily cash value of AR and AP days, and exact **5-day DSO / DPO working capital cash unlock**.
5. **Built-In Synthetic Presets (`sample`):** Ships 4 fictional presets (`wholesale_mfg`, `pe_turnaround`, `saas_runway`, `ecom_peak`) as JSON or ERP-ready AR/AP CSVs.

## Quickstart

Requires Node.js `>= 18.0.0` (zero runtime dependencies — no `npm install` needed).

```bash
# 1. 13-week direct cash flow rollforward ($0.00 integer-cent bridge)
node bin/cli.mjs forecast samples/wholesale-mfg-18m.json
node bin/cli.mjs forecast samples/wholesale-mfg-18m.json --stretch-p3 4 --json
node bin/cli.mjs forecast samples/wholesale-mfg-18m.json --csv -o out/13week-forecast.csv

# 2. Plug in your own ERP AR/AP Aging CSVs (QuickBooks / NetSuite / Xero)
node bin/cli.mjs forecast samples/wholesale-mfg-18m.json --ar samples/ar-aging.csv --ap samples/ap-aging.csv

# 3. Commercial Bank ABL Borrowing Base Certificate (>90d, >25% cross-aging taint, 20% cap)
node bin/cli.mjs bbc samples/wholesale-mfg-18m.json
node bin/cli.mjs bbc samples/wholesale-mfg-18m.json --ar-advance 80 --inv-advance 50 --json
node bin/cli.mjs bbc --preset pe_turnaround --fail-on-overadvance

# 4. Bank Debt Covenants (FCCR, Minimum Liquidity Trough, Peak Leverage)
node bin/cli.mjs covenants samples/wholesale-mfg-18m.json
node bin/cli.mjs covenants --preset pe_turnaround --fail-on-breach --json

# 5. Working Capital & Cash Conversion Cycle (DSO / DIO / DPO / CCC)
node bin/cli.mjs ccc samples/wholesale-mfg-18m.json
node bin/cli.mjs ccc samples/wholesale-mfg-18m.json --csv

# 6. Export starter JSON or AR/AP CSV templates
node bin/cli.mjs sample --preset wholesale_mfg > my-company.json
node bin/cli.mjs sample --preset wholesale_mfg --csv --type ar > ar-aging.csv
node bin/cli.mjs sample --preset wholesale_mfg --csv --type ap > ap-aging.csv
```

## Verified Example Output

### `forecast` (13-Week Direct Cash Flow Rollforward)

```markdown
# 13-Week Direct Cash Flow Rollforward — Midwest Precision Industrial Supply

- **Start Anchor:** `2026-05-01` | **Opening Cash:** **$340,000.00** | **Opening Revolver:** **$420,000.00**
- **Effective ABL Line Cap:** **$1,500,000.00** (L/Cs: $50,000.00 · Auto-Sweep: ON @ $150,000 floor · Rate: 8.25%)
- **13-Week Totals:** Receipts **$4,321,000.00** | Disbursements **$4,071,000.00** | Net Operating CF **$250,000.00**
- **Week 13 Ending:** Cash **$166,885.67** | Revolver **$0.00** | Total Liquidity **$1,616,885.67**
- **Trough & Peak:** Lowest Cash **$150,000.00** (W1) | Lowest Unfunded Cash **$178,333.65** (W1) | Peak Draw **$185,129.37** (W7) | Peak Revolver **$391,666.35** (W1)
- **Zero-Cash Unfunded Runway:** **>13 Weeks (No unfunded cash-out within window)** | **Funding Shortfall:** None
- **Integer-Cent Conservation Tie-Out:** Max Weekly Drift **$0.00** (VERIFIED)

| Wk | Week Ending | Beg Cash | Receipts | Disbursements | Net Op CF | Draw / (Paydown) | End Cash | End Revolver | Total Liquidity | Drift |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| W1 | 2026-05-01 | $340,000 | $300,000 | $461,000 | ($161,000) | ($28,334) | $150,000 | $391,666 | $1,208,334 | $0.00 |
| W2 | 2026-05-08 | $150,000 | $420,000 | $200,000 | $220,000 | ($219,379) | $150,000 | $172,288 | $1,427,712 | $0.00 |
| W3 | 2026-05-15 | $150,000 | $280,000 | $385,000 | ($105,000) | +$105,273 | $150,000 | $277,561 | $1,322,439 | $0.00 |
| W4 | 2026-05-22 | $150,000 | $368,000 | $188,000 | $180,000 | ($179,560) | $150,000 | $98,001 | $1,501,999 | $0.00 |
| W5 | 2026-05-29 | $150,000 | $257,000 | $401,000 | ($144,000) | +$144,155 | $150,000 | $242,157 | $1,357,843 | $0.00 |
| W6 | 2026-06-05 | $150,000 | $335,000 | $174,000 | $161,000 | ($160,616) | $150,000 | $81,541 | $1,518,459 | $0.00 |
| W7 | 2026-06-12 | $150,000 | $318,000 | $503,000 | ($185,000) | +$185,129 | $150,000 | $266,670 | $1,333,330 | $0.00 |
| W8 | 2026-06-19 | $150,000 | $542,000 | $246,000 | $296,000 | ($266,670) | $178,906 | $0 | $1,628,906 | $0.00 |
| W9 | 2026-06-26 | $178,906 | $329,000 | $371,000 | ($42,000) | +$13,094 | $150,000 | $13,094 | $1,586,906 | $0.00 |
| W10 | 2026-07-03 | $150,000 | $330,000 | $152,000 | $178,000 | ($13,094) | $314,886 | $0 | $1,764,886 | $0.00 |
| W11 | 2026-07-10 | $314,886 | $298,000 | $361,000 | ($63,000) | $0 | $251,886 | $0 | $1,701,886 | $0.00 |
| W12 | 2026-07-17 | $251,886 | $309,000 | $252,000 | $57,000 | $0 | $308,886 | $0 | $1,758,886 | $0.00 |
| W13 | 2026-07-24 | $308,886 | $235,000 | $377,000 | ($142,000) | $0 | $166,886 | $0 | $1,616,886 | $0.00 |
```

### `bbc` (Commercial Bank ABL Borrowing Base Certificate)

```markdown
# Commercial Bank ABL Borrowing Base Certificate (BBC) — Midwest Precision Industrial Supply

- **Status:** **IN-FORMULA (Excess Availability: $1,030,000.00)**
- **ABL Rules:** >90d Past-Due Cutoff | >25% Cross-Aging Full-Customer Taint | 20% Single-Debtor Cap | 85% AR / 50% Inventory Advance
- **Cross-Aging Tainted Customers (1):** Apex Fabrication LLC (33.5% >90d -> $143,000 current AR tainted)
- **Concentration-Capped Customers (1):** Heartland Retail Group (24.9% of pool -> $99,800 excess capped)
- **AR Waterfall Reconciliation Drift:** **$0.00** (VERIFIED)

| Component | Amount | Notes |
| --- | ---: | --- |
| Gross Accounts Receivable | $2,400,000.00 | 12 debtors |
| Less: Past Due >90 Days | ($94,000.00) | Direct aging exclusion |
| Less: Foreign Debtors | ($64,000.00) | Non-overlapping exclusion |
| Less: Contra Accounts | ($48,000.00) | Customer is also AP vendor |
| Less: Intercompany / Affiliates | $0.00 | Non-arm's-length receivable |
| Less: Cross-Aging Taint (>25%) | ($143,000.00) | 100% remaining customer AR disqualified |
| **Eligible AR Before Concentration Cap** | **$2,051,000.00** | Cap limit (20%): $410,200.00 |
| Less: Single-Debtor Concentration Cap | ($99,800.00) | Excess above 20% debtor ceiling |
| **Net Eligible AR** | **$1,951,200.00** | Waterfall drift: $0.00 |
| **AR Availability (@ 85%)** | **$1,658,520.00** | Net Eligible AR × 85% |
| Net Eligible Inventory | $960,000.00 | Gross $1,180,000 − Ineligible $220,000 |
| **Inventory Availability (@ 50%)** | **$480,000.00** | Raw $480,000 |
| Less: Bank Reserves | ($65,000.00) | Landlord, dilution & payroll reserves |
| **Gross Borrowing Base** | **$2,073,520.00** | AR Avail + Inv Avail − Reserves |
| **Effective Line Cap** | **$1,500,000.00** | min(Gross BB, Facility Limit $1,500,000) |
| Less: Current Revolver Balance | ($420,000.00) | Drawn ABL balance |
| Less: Outstanding Letters of Credit | ($50,000.00) | L/C reserve holdback |
| **Net Excess Availability / (Over-Advance)** | **$1,030,000.00** | Available to draw |
```

### `covenants` & `ccc`

```markdown
# Bank Debt Covenant Compliance Monitor — Midwest Precision Industrial Supply

- **Overall Covenant Status:** **PASS** | **ABL Status:** IN-FORMULA ($1,030,000 excess)

| Covenant | Actual | Requirement | Headroom / Breach | Status |
| --- | ---: | ---: | --- | --- |
| Fixed Charge Coverage Ratio (FCCR) | 1.84x | >= 1.15x | +$489.3K EBITDA cushion | **PASS** |
| Minimum Liquidity Covenant (13-Week Trough) | $1,208,334 | >= $350,000 | +$858.3K trough cushion (W1) | **PASS** |
| Funded Debt / TTM EBITDA (Peak Revolver) | 1.57x | <= 3.00x | 1.43x headroom | **PASS** |

# Working Capital & Cash Conversion Cycle (CCC) — Midwest Precision Industrial Supply

- **Cash Conversion Cycle (DSO + DIO − DPO):** **47.0 days**
- **5-Day Working Capital Unlock:** Pulling DSO in by 5 days unlocks **+$246,575** cash | Stretching DPO by 5 days unlocks **+$169,863** cash
```

## Programmatic Library API

```js
import fs from "node:fs";
import {
  compute13WeekForecast,
  computeBorrowingBase,
  computeCovenants,
  parseApAgingCsv,
  parseArAgingCsv,
  runFullAnalysis,
} from "./src/engine.mjs";

const raw = JSON.parse(fs.readFileSync("samples/wholesale-mfg-18m.json", "utf8"));
const { bbc, forecast, covenants } = runFullAnalysis(raw);

console.log({
  netEligibleAr: bbc.netEligibleAr,                  // 1951200
  crossAgingIneligible: bbc.crossAgingIneligible,    // 143000
  concentrationIneligible: bbc.concentrationIneligible, // 99800
  netExcessAvailability: bbc.netExcessAvailability,  // 1030000
  peakRevolverDrawWeek: forecast.peakRevolverDrawWeek, // 7
  maxBridgeDrift: forecast.maxBridgeDrift,           // 0
  fccr: Number(covenants.fccr.toFixed(2)),           // 1.84
  cccDays: Number(covenants.cccDays.toFixed(1)),     // 47.0
});
```

## Important Non-Financial, Non-Banking & Non-Audit Disclaimer

`cashflow-13week-abl-bbc-cli` is an **offline mathematical cash flow modeling, ABL borrowing base calculation, and covenant sensitivity utility** — it is **not** a commercial bank, asset-based lender, CPA / audit firm, financial advisor, restructuring counsel, or legal opinion.

- Actual Asset-Based Lending (ABL) credit agreements contain bespoke definitions for **Eligible Accounts** (e.g., invoice date vs. due date aging cutoffs, `25%` vs. `50%` cross-aging thresholds, customer-specific concentration sublimits, dilution reserves, rent/landlord waiver reserves, credit memo offsets, and foreign credit-insured carve-outs) and **Eligible Inventory** (NOLV appraisals, WIP/obsolete reserves, and sublimits).
- Bank debt covenants (**FCCR**, **Minimum Liquidity**, **Total/Senior Leverage**, and **Springing Cash Dominion** triggers) depend on exact credit-agreement definitions of Adjusted EBITDA, Permitted Add-Backs, Unfunded CapEx, and Scheduled Principal Amortization.
- Always reconcile CLI outputs against your signed credit agreement, lender field-exam rules, and audited financial statements before submitting a formal Borrowing Base Certificate or Compliance Certificate to a lender.
- All records in `samples/` and built-in presets are 100% synthetic fictional test data.

## Running Tests

```bash
npm test
# or
node --test
```

## Related Tools

- **[CashFlow13Week Web Workbench (`https://cashflow13.hanzilla.co`)](https://cashflow13.hanzilla.co)** — Interactive browser-local 13-week cash flow rollforward, ABL BBC waterfall, and bank covenant dashboard with Excel/PDF exports.
- **[Hanzilla Offline Finance & Dev Tools (`https://tools.hanzilla.co`)](https://tools.hanzilla.co)** — Full directory of zero-upload local financial & engineering utilities.

## License

MIT — see [LICENSE](LICENSE).
