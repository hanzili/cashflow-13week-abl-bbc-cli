#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {
  PRESET_SCENARIOS,
  apBillsToCsv,
  arInvoicesToCsv,
  getPresetById,
  normalizeWorkspaceInput,
  parseApAgingCsv,
  parseArAgingCsv,
  runFullAnalysis,
} from "../src/engine.mjs";
import {
  formatBbcCsv,
  formatBbcMarkdown,
  formatCccCsv,
  formatCccMarkdown,
  formatCovenantsCsv,
  formatCovenantsMarkdown,
  formatForecastCsv,
  formatForecastMarkdown,
} from "../src/formatters.mjs";

const VERSION = "1.0.0";

function printHelp() {
  console.log(`cashflow13 v${VERSION}
Zero-dependency, 100% offline Node.js CLI for 13-week direct cash flow
rollforwards ($0.00 integer-cent bridge), Commercial Bank ABL Borrowing Base
Certificates (>90d, >25% cross-aging taint, 20% concentration cap), Bank Debt
Covenants (FCCR, Minimum Liquidity, Peak Leverage), and Cash Conversion Cycle
(DSO / DIO / DPO / CCC).

USAGE:
  cashflow13 <command> [workspace.json] [options]

COMMANDS:
  forecast [file.json]   13-week direct cash flow rollforward with bi-weekly
                         payroll, revolver auto-sweep/paydown, trough week,
                         zero-cash runway, and AP stretch lift ($0.00 drift)
  bbc [file.json]        Commercial Bank ABL Borrowing Base Certificate (>90d,
                         >25% cross-aging full-customer taint, 20% single-debtor
                         concentration cap, foreign/contra/intercompany exclusions,
                         AR & inventory advance rates, reserves, L/Cs, over-advance)
  covenants [file.json]  Bank Debt Covenant monitor (FCCR >= 1.15x, Minimum
                         Liquidity trough, Peak Funded Debt / TTM EBITDA leverage)
  ccc [file.json]        Working Capital & Cash Conversion Cycle (DSO, DIO, DPO,
                         CCC, daily cash value, and 5-day DSO/DPO cash unlock)
  sample                 Output a built-in synthetic preset JSON (or AR/AP CSV
                         with --csv --type ar|ap) for quickstarts and testing

INPUT & PRESET OPTIONS:
  --preset <id>          Built-in synthetic preset when no file is given:
                         wholesale_mfg (default), pe_turnaround, saas_runway, ecom_peak
  --ar <ar-aging.csv>    Override AR invoices from QuickBooks/NetSuite/Xero CSV
  --ap <ap-aging.csv>    Override AP bills from ERP AP aging CSV
  --type <json|ar|ap>    For 'sample --csv', select 'ar' (default) or 'ap' CSV

OUTPUT OPTIONS:
  --json                 Output structured JSON (alias for --format json)
  --csv                  Output CSV table (alias for --format csv)
  --format <fmt>         Output format: markdown (default), json, csv
  -o, --output <path>    Write output to file instead of stdout

SCENARIO & ABL OVERRIDES:
  --ar-slip <weeks>      Delay AR collections by N weeks (e.g. 2)
  --ar-haircut <pct>     Apply AR realization haircut % (e.g. 15)
  --stretch-p3 <weeks>   Stretch P3_Deferrable AP bills by N weeks (e.g. 4)
  --stretch-p2 <weeks>   Stretch P2_Core AP bills by N weeks (e.g. 2)
  --payroll-cut <pct>    Model payroll reduction % (e.g. 10)
  --no-sweep             Disable ABL revolver auto-sweep/paydown
  --min-floor <dollars>  Override minimum operating cash floor ($)
  --ar-advance <pct>     Override AR advance rate % (e.g. 80 or 85)
  --inv-advance <pct>    Override inventory advance rate % (e.g. 50)
  --ineligible-days <d>  Override AR past-due cutoff days (default 90)
  --cross-aging <pct>    Override cross-aging taint threshold % (default 25)
  --conc-cap <pct>       Override single-debtor concentration cap % (default 20)

CI / TREASURY GUARDRAILS (exit code 2 on trigger):
  --fail-on-overadvance  Exit 2 if ABL Borrowing Base is in Over-Advance
  --fail-on-breach       Exit 2 if any Bank Debt Covenant is in BREACH
  --fail-on-shortfall    Exit 2 if 13-week forecast hits a funding shortfall

GENERAL OPTIONS:
  -h, --help             Show help
  -v, --version          Show version

EXAMPLES:
  cashflow13 forecast samples/wholesale-mfg-18m.json
  cashflow13 forecast --preset wholesale_mfg --stretch-p3 4 --json
  cashflow13 bbc samples/wholesale-mfg-18m.json --ar-advance 80
  cashflow13 bbc --preset pe_turnaround --fail-on-overadvance
  cashflow13 covenants samples/wholesale-mfg-18m.json --csv
  cashflow13 ccc samples/wholesale-mfg-18m.json --json
  cashflow13 sample --preset wholesale_mfg > my-model.json
  cashflow13 sample --preset wholesale_mfg --csv --type ar > ar.csv

Web workbench (100% browser-local): https://cashflow13.hanzilla.co`);
}

function parseFlags(argv) {
  const flags = {};
  const positionals = [];
  const booleanKeys = new Set([
    "help",
    "version",
    "json",
    "csv",
    "no-sweep",
    "fail-on-overadvance",
    "fail-on-breach",
    "fail-on-shortfall",
  ]);

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "-h" || token === "--help") {
      flags.help = true;
    } else if (token === "-v" || token === "--version") {
      flags.version = true;
    } else if (token === "-o" || token === "--output") {
      flags.output = argv[++i];
    } else if (token === "-i" || token === "--input") {
      flags.input = argv[++i];
    } else if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx !== -1) {
        const key = token.slice(2, eqIdx);
        const rawVal = token.slice(eqIdx + 1);
        flags[key] = booleanKeys.has(key)
          ? ["true", "1", "yes"].includes(rawVal.toLowerCase())
          : rawVal;
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (booleanKeys.has(key)) {
          if (
            next !== undefined &&
            ["true", "false", "1", "0", "yes", "no"].includes(
              next.toLowerCase()
            )
          ) {
            flags[key] = ["true", "1", "yes"].includes(next.toLowerCase());
            i += 1;
          } else {
            flags[key] = true;
          }
        } else if (next === undefined || next.startsWith("-")) {
          flags[key] = true;
        } else {
          flags[key] = next;
          i += 1;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { flags, positionals };
}

function resolveFormat(flags) {
  if (flags.json) return "json";
  if (flags.csv) return "csv";
  const fmt = String(flags.format || "markdown").toLowerCase();
  if (fmt === "md") return "markdown";
  if (!["markdown", "json", "csv"].includes(fmt)) {
    throw new Error(
      `Unsupported --format "${flags.format}". Expected markdown, json, or csv.`
    );
  }
  return fmt;
}

function parseFiniteFlag(flags, key) {
  if (flags[key] === undefined) return undefined;
  const n = Number(flags[key]);
  if (!Number.isFinite(n)) {
    throw new Error(`Invalid numeric value for --${key}: "${flags[key]}"`);
  }
  return n;
}

function loadWorkspace(filePath, flags) {
  let raw;
  const resolvedInput = filePath || flags.input;
  if (resolvedInput) {
    const abs = path.resolve(process.cwd(), resolvedInput);
    if (!fs.existsSync(abs)) {
      throw new Error(`Input file not found: ${abs}`);
    }
    raw = JSON.parse(fs.readFileSync(abs, "utf8"));
  } else {
    const presetId = flags.preset || "wholesale_mfg";
    const validIds = PRESET_SCENARIOS.map((p) => p.id);
    if (flags.preset && !validIds.includes(flags.preset)) {
      throw new Error(
        `Unknown --preset "${flags.preset}". Valid presets: ${validIds.join(", ")}`
      );
    }
    raw = getPresetById(presetId);
  }

  const ws = normalizeWorkspaceInput(raw);

  if (flags.ar) {
    const arPath = path.resolve(process.cwd(), flags.ar);
    if (!fs.existsSync(arPath)) {
      throw new Error(`AR CSV file not found: ${arPath}`);
    }
    const parsed = parseArAgingCsv(fs.readFileSync(arPath, "utf8"));
    ws.arInvoices = parsed.rows;
  }

  if (flags.ap) {
    const apPath = path.resolve(process.cwd(), flags.ap);
    if (!fs.existsSync(apPath)) {
      throw new Error(`AP CSV file not found: ${apPath}`);
    }
    const parsed = parseApAgingCsv(fs.readFileSync(apPath, "utf8"));
    ws.apBills = parsed.rows;
  }

  // Apply scenario overrides
  const arSlip = parseFiniteFlag(flags, "ar-slip");
  if (arSlip !== undefined) ws.scenario.arCollectionSlipWeeks = arSlip;
  const arHaircut = parseFiniteFlag(flags, "ar-haircut");
  if (arHaircut !== undefined) ws.scenario.arRealizationHaircutPct = arHaircut;
  const stretchP3 = parseFiniteFlag(flags, "stretch-p3");
  if (stretchP3 !== undefined) ws.scenario.stretchP3ApWeeks = stretchP3;
  const stretchP2 = parseFiniteFlag(flags, "stretch-p2");
  if (stretchP2 !== undefined) ws.scenario.stretchP2ApWeeks = stretchP2;
  const payrollCut = parseFiniteFlag(flags, "payroll-cut");
  if (payrollCut !== undefined) ws.scenario.payrollCostReductionPct = payrollCut;

  // Apply ABL overrides
  if (flags["no-sweep"]) ws.abl.enableAutoSweep = false;
  const minFloor = parseFiniteFlag(flags, "min-floor");
  if (minFloor !== undefined) ws.abl.minOperatingCashFloor = minFloor;
  const arAdvance = parseFiniteFlag(flags, "ar-advance");
  if (arAdvance !== undefined) ws.abl.arAdvanceRatePct = arAdvance;
  const invAdvance = parseFiniteFlag(flags, "inv-advance");
  if (invAdvance !== undefined) ws.abl.inventoryAdvanceRatePct = invAdvance;
  const ineligDays = parseFiniteFlag(flags, "ineligible-days");
  if (ineligDays !== undefined) ws.abl.arIneligibleDays = ineligDays;
  const crossAging = parseFiniteFlag(flags, "cross-aging");
  if (crossAging !== undefined) ws.abl.crossAgingThresholdPct = crossAging;
  const concCap = parseFiniteFlag(flags, "conc-cap");
  if (concCap !== undefined) ws.abl.concentrationCapPct = concCap;

  return ws;
}

function emitOutput(content, outputPath) {
  if (outputPath) {
    const abs = path.resolve(process.cwd(), outputPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content.endsWith("\n") ? content : `${content}\n`, "utf8");
    console.error(`Wrote output to ${abs}`);
  } else {
    process.stdout.write(content.endsWith("\n") ? content : `${content}\n`);
  }
}

function main() {
  const { flags, positionals } = parseFlags(process.argv.slice(2));

  if (flags.version) {
    console.log(VERSION);
    return;
  }

  if (flags.help || positionals.length === 0) {
    printHelp();
    return;
  }

  const command = positionals[0].toLowerCase();
  const fileArg = positionals[1];

  if (command === "sample") {
    const presetId = flags.preset || "wholesale_mfg";
    const validIds = PRESET_SCENARIOS.map((p) => p.id);
    if (flags.preset && !validIds.includes(flags.preset)) {
      throw new Error(
        `Unknown --preset "${flags.preset}". Valid presets: ${validIds.join(", ")}`
      );
    }
    const preset = getPresetById(presetId);
    const fmt = flags.csv ? "csv" : flags.json ? "json" : (flags.format || "json").toLowerCase();
    if (fmt === "csv") {
      const csvType = String(flags.type || "ar").toLowerCase();
      const csvContent =
        csvType === "ap"
          ? apBillsToCsv(preset.apBills)
          : arInvoicesToCsv(preset.arInvoices);
      emitOutput(csvContent, flags.output);
    } else {
      emitOutput(JSON.stringify(preset, null, 2), flags.output);
    }
    return;
  }

  if (!["forecast", "bbc", "covenants", "ccc"].includes(command)) {
    throw new Error(
      `Unknown command "${command}". Run "cashflow13 --help" for usage.`
    );
  }

  const format = resolveFormat(flags);
  const ws = loadWorkspace(fileArg, flags);
  const { bbc, forecast, covenants } = runFullAnalysis(ws);

  let output = "";

  if (command === "forecast") {
    if (format === "json") {
      output = JSON.stringify(
        {
          company: ws.covenants.companyName,
          startDate: ws.covenants.startDate,
          startingCash: ws.covenants.startingCash,
          effectiveLineCap: bbc.effectiveLineCap,
          scenario: ws.scenario,
          forecast,
        },
        null,
        2
      );
    } else if (format === "csv") {
      output = formatForecastCsv(forecast);
    } else {
      output = formatForecastMarkdown(ws, bbc, forecast);
    }
  } else if (command === "bbc") {
    if (format === "json") {
      output = JSON.stringify(
        {
          company: ws.covenants.companyName,
          ablRules: {
            arIneligibleDays: ws.abl.arIneligibleDays,
            crossAgingThresholdPct: ws.abl.crossAgingThresholdPct,
            concentrationCapPct: ws.abl.concentrationCapPct,
            arAdvanceRatePct: bbc.arAdvanceRatePct,
            inventoryAdvanceRatePct: bbc.inventoryAdvanceRatePct,
          },
          bbc,
        },
        null,
        2
      );
    } else if (format === "csv") {
      output = formatBbcCsv(bbc);
    } else {
      output = formatBbcMarkdown(ws, bbc);
    }
  } else if (command === "covenants") {
    if (format === "json") {
      output = JSON.stringify(
        {
          company: ws.covenants.companyName,
          overallStatus: covenants.overallStatus,
          isOverAdvance: bbc.isOverAdvance,
          covenants,
        },
        null,
        2
      );
    } else if (format === "csv") {
      output = formatCovenantsCsv(covenants);
    } else {
      output = formatCovenantsMarkdown(ws, bbc, forecast, covenants);
    }
  } else if (command === "ccc") {
    const cccPayload = {
      company: ws.covenants.companyName,
      annualRevenue: ws.covenants.annualRevenue,
      annualCogs: ws.covenants.annualCogs,
      totalAr: covenants.totalAr,
      grossInventory: covenants.grossInventory,
      totalAp: covenants.totalAp,
      dsoDays: covenants.dsoDays,
      dioDays: covenants.dioDays,
      dpoDays: covenants.dpoDays,
      cccDays: covenants.cccDays,
      cashPerDsoDay: covenants.cashPerDsoDay,
      cashPerDpoDay: covenants.cashPerDpoDay,
      fiveDayDsoCashUnlock: covenants.fiveDayDsoCashUnlock,
      fiveDayDpoCashUnlock: covenants.fiveDayDpoCashUnlock,
    };
    if (format === "json") {
      output = JSON.stringify(cccPayload, null, 2);
    } else if (format === "csv") {
      output = formatCccCsv(ws, covenants);
    } else {
      output = formatCccMarkdown(ws, covenants);
    }
  }

  emitOutput(output, flags.output);

  // CI / Treasury Guardrails
  if (flags["fail-on-overadvance"] && bbc.isOverAdvance) {
    process.exitCode = 2;
  } else if (flags["fail-on-breach"] && covenants.overallStatus === "BREACH") {
    process.exitCode = 2;
  } else if (flags["fail-on-shortfall"] && forecast.hasFundingShortfall) {
    process.exitCode = 2;
  }
}

try {
  main();
} catch (err) {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
