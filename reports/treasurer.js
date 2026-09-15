/**
 * Treasurer Report
 *
 * Visualizes how troop money moves, from a TroopWebHost "Export All
 * Transactions to Excel" export. That export is a double-entry ledger: every
 * row debits one side and credits another, across three kinds of "account" -
 * real Troop Accounts (Chase Checking/Paypal/Cash - actual bank money),
 * Persons (per-family/member sub-account balances, e.g. "(Main)",
 * "(Summer Camp)"), and Funds (budget categories like Campouts or Summer
 * Camp), often tied to an Event. Most rows never touch the bank at all -
 * they just reallocate virtual balances between members and funds - so
 * "how is money flowing" only makes sense as two separate questions:
 *
 *   1. Real cash flow: money actually entering/leaving the troop's bank
 *      accounts (deposits in, troop-paid expenses out).
 *   2. Internal ledger: money families have been charged toward funds/events
 *      (committed but not necessarily spent yet), and money the troop owes
 *      back to members who paid for something out of pocket.
 *
 * Both are shown as a Sankey-style flow diagram (hand-rolled inline SVG -
 * no charting library in this app) plus a dashboard of bar breakdowns and
 * tables, so a treasurer can see which view is more useful.
 *
 * Primary output: a self-contained HTML report that opens in a new browser
 * tab. Optional outputs: PDF (via Playwright) and CSV (a category summary,
 * not a raw passthrough of the input - the input CSV already has that).
 */

const fs   = require("fs");
const path = require("path");
const XLSX = require("xlsx");
const { parseCSV } = require("../shared/csv-parser");
const { parseDate, todayLong } = require("../shared/dates");

function fileTimestamp() {
  const now = new Date();
  const pad = n => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
}

// ═══════════════════════════════ MANIFEST ════════════════════════════════
const manifest = {
  id: "treasurer",
  name: "Treasurer Report",
  description: "Visualizes how troop money is flowing from a full transactions export - real cash in/out of the bank, plus what's been charged to families and what the troop owes back.",
  icon: "💰",
  outputType: "html",
  inputs: [
    {
      key: "transactions",
      label: "All Transactions CSV",
      hint: "Export: TroopWebHost → Treasurer → Export All Transactions to Excel",
      required: true,
      twhReport: "transactions",
    },
    {
      key: "balances",
      label: "Account Balances XLS",
      hint: "Export: TroopWebHost → Treasurer → Account Balances - adds the Negative Account Balances section (a true current-balance snapshot, not derived from the ledger)",
      required: false,
      twhReport: "accountBalances",
      accept: ".xls",
    },
  ],
  options: [
    { key: "dateRange", label: "Time Period", type: "daterange", required: false },
    { key: "downloadPdf", label: "Also download PDF", type: "checkbox", default: false },
    { key: "downloadCsv", label: "Also download CSV (category summary)", type: "checkbox", default: false },
  ],
};

// ═══════════════════════════════ TRANSACTION CLASSIFICATION ═══════════════
// TWH's own transaction-type strings - grouped by what they mean for money
// flow, not by string similarity. Verified field-by-field against a real
// export: each group below reads/writes a consistent set of columns.
const REAL_CASH_IN  = ["Deposit To Member Account", "PayPal Deposit to Member Account"];
const REAL_CASH_OUT = ["Troop Expense Paid From Troop Account", "Troop Expense Paid From Troop Account For Event"];
// Person -> Fund/Event: a family's balance is charged toward a budget
// category (event fees, equipment purchases, forfeited deposits). Doesn't
// touch the bank - the money was already sitting in the person's balance.
const MEMBER_CHARGES = ["Charge Member Account", "Charge Troop Member Account For Event", "Transfer from Member Account to Fund"];
// Fund -> Person: a member paid for something out of pocket: the fund
// records the expense but the *credit* lands on the person, not the bank -
// this is money the troop owes back, until reimbursed from a real account.
const MEMBER_PAID_EXPENSES = ["Troop Expense Paid By Troop Member", "Troop Expense Paid By Troop Member For Event"];

// Fund names the user considers camping-related, for the "excluding
// camping" cash-flow view - an exact-match list rather than a heuristic
// (e.g. a substring match on "camp" would also catch "Camping Equipment",
// which the user did not ask to exclude).
const CAMPING_FUNDS = ["Campouts", "Summer Camp", "High Adventure"];

function parseAmount(s) {
  return parseFloat(String(s || "0").replace(/,/g, "")) || 0;
}

// Deposit rows don't have a dedicated "payment method" column - it's
// embedded in the free-text Description ("Zelle", "PayPal Deposit", "Cash",
// "CK 1127"). This is a best-effort read of that text, not a guaranteed
// field, so anything unrecognized falls into "Other" rather than being
// mis-bucketed.
function depositMethod(description) {
  const d = (description || "").toLowerCase();
  if (d.includes("paypal")) return "PayPal";
  if (d.includes("zelle")) return "Zelle";
  if (d.includes("cash")) return "Cash";
  if (/^ck\s*\d+/i.test((description || "").trim())) return "Check";
  return "Other";
}

// Native <input type="date"> always emits ISO "YYYY-MM-DD", regardless of
// locale - shared/dates.js's parseDate() expects TWH's own "MM/DD/YYYY"
// export format instead, so this is a separate, narrower parser rather than
// overloading that one. Constructed the same way (local-time midnight) so
// it compares cleanly against transaction dates from loadTransactions().
function parseISODate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || "");
  if (!m) return null;
  return new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
}

// options.dateRange is optional - {start,end} from the "Time Period" picker,
// either half possibly blank. Blank/missing entirely means "all time",
// matching this report's behavior before the picker existed.
function filterByDateRange(transactions, range) {
  const start = range ? parseISODate(range.start) : null;
  const end = range ? parseISODate(range.end) : null;
  if (!start && !end) return transactions;
  return transactions.filter(t => {
    if (!t.date) return false;
    if (start && t.date < start) return false;
    if (end && t.date > end) return false;
    return true;
  });
}

function loadTransactions(csvPath) {
  const rows = parseCSV(fs.readFileSync(csvPath, "utf8"));
  return rows
    .map(r => ({
      type: (r["Transaction Type"] || "").trim(),
      date: parseDate(r["Date"]),
      description: (r["Description"] || "").trim(),
      amount: parseAmount(r["Amount"]),
      debitTroopAccount: (r["Debit Troop Account"] || "").trim(),
      creditTroopAccount: (r["Credit Troop Account"] || "").trim(),
      debitPerson: (r["Debit Person"] || "").trim(),
      creditPerson: (r["Credit Person"] || "").trim(),
      debitEvent: (r["Debit Event"] || "").trim(),
      creditEvent: (r["Credit Event"] || "").trim(),
      debitFund: (r["Debit Fund"] || "").trim(),
      creditFund: (r["Credit Fund"] || "").trim(),
    }))
    .filter(t => t.type && t.amount > 0);
}

// The "Account Balances" export is a genuine multi-tab .xls (legacy BIFF8
// binary, confirmed via `file` - not another CSV-with-an-.xls-name like the
// transactions export), so it needs a real parser (`xlsx`/SheetJS) rather
// than shared/csv-parser. Its per-member balance sheet is what TWH itself
// calls "Sheet 2" in the one real export this was built against - found by
// header content (`Primary Subaccounts`/`Reserve Subaccounts` columns)
// rather than hardcoding that name/position, since a tab name/order isn't
// something TWH promises to keep stable (same spirit as vehicle-occupants.js's
// DRIVER_COLS - calibrated from a real export, may need adjusting if
// TroopWebHost changes this report's layout, only verified against one
// export so far unlike DRIVER_COLS's two). This sheet is one row per
// Person's *combined* balance across all their subaccounts (a "(Main)" +
// "(Summer Camp)" pair collapses into one row here, unlike the transactions
// export's Person field) - the true current balance, unlike deriving one
// from summing whatever transactions happen to fall inside the ledger
// export's own date range (see computePersonBalances below for why that
// undercounts anyone whose balance was built up before the export starts).
function loadAccountBalances(xlsPath) {
  const workbook = XLSX.readFile(xlsPath);
  for (const sheetName of workbook.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: "" });
    const header = rows[0] || [];
    if (!header.includes("Primary Subaccounts") || !header.includes("Reserve Subaccounts")) continue;

    const nameIdx = header.indexOf("Name");
    const balanceIdx = header.indexOf("Balance");
    return rows.slice(1)
      .filter(r => r[nameIdx] && typeof r[balanceIdx] === "number")
      .map(r => ({ type: (r[0] || "").trim(), name: String(r[nameIdx]).trim(), balance: r[balanceIdx] }));
  }
  throw new Error('Could not find the per-member balance sheet in the Account Balances export (expected a tab with "Primary Subaccounts"/"Reserve Subaccounts" columns) - its layout may have changed.');
}

function groupSum(items, keyFn) {
  const out = {};
  items.forEach(item => {
    const key = keyFn(item) || "Uncategorized";
    out[key] = (out[key] || 0) + item.amount;
  });
  return out;
}

// Two-level grouping for Sankey edges (sourceKey -> targetKey -> $ total).
// Composite string keys (e.g. `${a} ${b}`) don't round-trip safely through
// split() here - several of these values ("Chase Checking") contain spaces
// of their own - so this keeps the two levels as real nested keys instead.
function groupSum2(items, keyAFn, keyBFn) {
  const out = {};
  items.forEach(item => {
    const a = keyAFn(item) || "Uncategorized";
    const b = keyBFn(item) || "Uncategorized";
    if (!out[a]) out[a] = {};
    out[a][b] = (out[a][b] || 0) + item.amount;
  });
  return out;
}

function flowsFromGroupSum2(grouped, idA, idB) {
  const flows = [];
  Object.entries(grouped).forEach(([a, byB]) => {
    Object.entries(byB).forEach(([b, value]) => {
      flows.push({ from: idA(a), to: idB(b), value });
    });
  });
  return flows;
}

function sumAmounts(items) {
  return items.reduce((s, t) => s + t.amount, 0);
}

// ═══════════════════════════════ CASH FLOW (shared) ═══════════════════
// Deposit Method -> Troop Account -> Fund / Held (not yet spent). Fully
// conserved: every column sums to the same total() of cashIn, since "Held"
// absorbs whatever a given account took in that it hasn't paid back out.
// Factored out so the main report and the "excluding camping" section
// below can both run it - the only difference between the two calls is
// which rows are in cashOut.
function buildCashFlowAnalysis(cashIn, cashOut) {
  const totalIn  = sumAmounts(cashIn);
  const totalOut = sumAmounts(cashOut);

  const methodTotals  = groupSum(cashIn, t => depositMethod(t.description));
  const accountTotals = groupSum(cashIn, t => t.creditTroopAccount);
  const methodToAccount = groupSum2(cashIn, t => depositMethod(t.description), t => t.creditTroopAccount);
  const accountToFund = groupSum2(cashOut, t => t.debitTroopAccount, t => t.debitFund || "Uncategorized");
  const outByAccount = groupSum(cashOut, t => t.debitTroopAccount);
  const heldByAccount = {};
  Object.keys(accountTotals).forEach(a => {
    const held = (accountTotals[a] || 0) - (outByAccount[a] || 0);
    if (held > 0.005) heldByAccount[a] = held;
  });
  const totalHeld = Object.values(heldByAccount).reduce((s, v) => s + v, 0);

  const outByFund = groupSum(cashOut, t => t.debitFund || "Uncategorized");
  const columns = [
    { label: "Payment Method", color: "9A7E4E",
      nodes: Object.entries(methodTotals).sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ id: `m:${label}`, label, value })) },
    { label: "Troop Account", color: "3A4F2A",
      nodes: Object.entries(accountTotals).sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ id: `a:${label}`, label, value })) },
    { label: "Spent / Held", nodes: [
        ...Object.entries(outByFund).sort((a, b) => b[1] - a[1])
          .map(([label, value]) => ({ id: `f:${label}`, label, value, color: "C0392B" })),
        ...(totalHeld > 0.005 ? [{ id: "held", label: "Held / Not Yet Spent", value: totalHeld, color: "B0A88A" }] : []),
      ].sort((a, b) => b.value - a.value) },
  ];
  const flows = [
    ...flowsFromGroupSum2(methodToAccount, m => `m:${m}`, a => `a:${a}`),
    ...flowsFromGroupSum2(accountToFund, a => `a:${a}`, f => `f:${f}`),
    ...Object.entries(heldByAccount).map(([account, value]) => ({ from: `a:${account}`, to: "held", value })),
  ];

  const inByMonth = groupSum(cashIn, t => t.date ? `${t.date.getFullYear()}-${String(t.date.getMonth() + 1).padStart(2, "0")}` : "Unknown");
  const outExpenses = cashOut
    .map(t => ({ date: t.date, description: t.description, fund: t.debitFund || "-", event: t.debitEvent || "-", amount: t.amount }))
    .sort((a, b) => b.amount - a.amount);

  return { columns, flows, inByMonth, outByFund, outExpenses, totalIn, totalOut, netHeld: totalIn - totalOut };
}

// ═══════════════════════════════ ANALYSIS ══════════════════════════════
function analyze(transactions) {
  const dated = transactions.filter(t => t.date).map(t => t.date.getTime());
  const dateRange = dated.length
    ? { start: new Date(Math.min(...dated)), end: new Date(Math.max(...dated)) }
    : null;

  const cashIn  = transactions.filter(t => REAL_CASH_IN.includes(t.type));
  const cashOut = transactions.filter(t => REAL_CASH_OUT.includes(t.type));
  const charges = transactions.filter(t => MEMBER_CHARGES.includes(t.type));
  const memberPaid = transactions.filter(t => MEMBER_PAID_EXPENSES.includes(t.type));

  const totalCharged = sumAmounts(charges);
  const totalOwed = sumAmounts(memberPaid);

  const cashFlow = buildCashFlowAnalysis(cashIn, cashOut);
  // Same cash-flow analysis, but with camping-fund spending removed before
  // it runs - deposits aren't tagged to a Fund at all in this export, so
  // cashIn is intentionally left unfiltered (see the section's own footnote
  // in buildHTML for why "Held" reads differently here as a result).
  const nonCampingCashOut = cashOut.filter(t => !CAMPING_FUNDS.includes(t.debitFund));
  const cashFlowExCamping = buildCashFlowAnalysis(cashIn, nonCampingCashOut);

  // ── Money Charged to Families Sankey: Member Accounts -> Fund -> Event.
  // Also fully conserved: every column sums to totalCharged.
  const fundTotals = groupSum(charges, t => t.creditFund || "Uncategorized");
  const fundToEvent = groupSum2(charges, t => t.creditFund || "Uncategorized", t => t.creditEvent || "General / No Event");
  const eventTotals = groupSum(charges, t => t.creditEvent || "General / No Event");

  const chargeColumns = [
    { label: "Source", color: "9A7E4E", nodes: [{ id: "src", label: "Member Accounts", value: totalCharged }] },
    { label: "Fund", color: "3A4F2A",
      nodes: Object.entries(fundTotals).sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ id: `f2:${label}`, label, value })) },
    { label: "Event", color: "C7A975",
      nodes: Object.entries(eventTotals).sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ id: `e:${label}`, label, value })) },
  ];
  const chargeFlows = [
    ...Object.entries(fundTotals).map(([fund, value]) => ({ from: "src", to: `f2:${fund}`, value })),
    ...flowsFromGroupSum2(fundToEvent, f => `f2:${f}`, e => `e:${e}`),
  ];

  // ── Supporting breakdowns for the dashboard sections.
  const owedByPerson = Object.entries(groupSum(memberPaid, t => t.creditPerson))
    .sort((a, b) => b[1] - a[1]);

  return {
    dateRange,
    totalIn: cashFlow.totalIn, totalOut: cashFlow.totalOut, totalCharged, totalOwed,
    netHeld: cashFlow.netHeld,
    transactionCount: transactions.length,
    cashFlowColumns: cashFlow.columns, cashFlowFlows: cashFlow.flows,
    cashFlowExCamping,
    chargeColumns, chargeFlows,
    inByMonth: cashFlow.inByMonth,
    outByFund: cashFlow.outByFund,
    outExpenses: cashFlow.outExpenses,
    fundTotals, eventTotals,
    owedByPerson,
    memberPaidCount: memberPaid.length,
  };
}

// Top 10 most-negative current balances from the Account Balances export -
// not derived from the transactions ledger. An earlier version computed
// this by summing debit/credit Person amounts across the transactions
// export, which looked reasonable but was actually wrong: an account whose
// positive balance was built up from deposits *before* the transactions
// export's own date window (e.g. money deposited in a prior fiscal year)
// would show as falsely negative the moment any later transaction merely
// drew it down - most visibly a "Transfer from Member Account to Fund"
// forfeiture, which is TWH's own mechanism for zeroing out a departing
// member's account and so should never itself make someone look negative.
// The Account Balances export has no such blind spot - it's a point-in-time
// snapshot of TWH's own already-computed balances, not something summed
// from a possibly-partial transaction history.
function computeNegativeBalances(accountBalances) {
  if (!accountBalances) return null;
  return accountBalances
    .filter(a => a.balance < -0.005)
    .sort((a, b) => a.balance - b.balance)
    .slice(0, 10);
}

// ═══════════════════════════════ SANKEY DIAGRAM (inline SVG) ═══════════════
// Hand-rolled - no charting library elsewhere in this app. Renders a
// left-to-right flow diagram from an ordered list of columns (each a list
// of {id, label, value}) and a flat list of flows ({from, to, value})
// between adjacent columns' node ids. Both diagrams built above are
// constructed so every column sums to the same grand total - money is
// fully conserved end to end, not three independently-scaled bar charts -
// so a single px-per-dollar scale keeps ribbon thickness consistent.
function fmtMoney(n) {
  const neg = n < 0;
  const grouped = Math.abs(n).toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (neg ? "-$" : "$") + grouped;
}

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function truncateLabel(s, maxChars) {
  if (s.length <= maxChars) return s;
  return s.slice(0, Math.max(1, maxChars - 1)).trimEnd() + "…";
}

function sankeySVG(columns, flows, opts = {}) {
  const plotW = opts.plotW || 560;
  const height = opts.height || 340;
  const leftMargin = opts.leftMargin || 190;
  const rightMargin = opts.rightMargin || 190;
  const topPad = 12, bottomPad = 12;
  const nodeW = 12;
  const nodeGap = 7;
  const minNodeH = 3; // keeps even tiny slivers visible/labeled instead of vanishing
  const nCols = columns.length;
  const colStep = nCols > 1 ? (plotW - nodeW) / (nCols - 1) : 0;
  const colX = i => leftMargin + i * colStep;

  const grandTotal = Math.max(1, ...columns.map(c => c.nodes.reduce((s, n) => s + n.value, 0)));
  // Reserve room for the gaps *before* computing the $-per-px scale - the
  // column with the most nodes also has the most gap overhead, and without
  // this the cumulative y-position of its later nodes silently overshoots
  // the declared SVG height and gets clipped by the viewport.
  const maxNodeCount = Math.max(1, ...columns.map(c => c.nodes.length));
  const reservedGapHeight = (maxNodeCount - 1) * nodeGap;
  const scale = Math.max(0, (height - topPad - bottomPad - reservedGapHeight)) / grandTotal;

  const layout = columns.map(col => {
    let y = topPad;
    return col.nodes.map(n => {
      const h = Math.max(n.value * scale, n.value > 0 ? minNodeH : 0);
      const node = { ...n, y0: y, y1: y + h };
      y = node.y1 + nodeGap;
      return node;
    });
  });
  const nodeById = {}, colIndexById = {};
  layout.forEach((col, ci) => col.forEach(n => { nodeById[n.id] = n; colIndexById[n.id] = ci; }));

  const outCursor = {}, inCursor = {};
  const ribbons = flows.filter(f => f.value > 0.005).map(f => {
    const s = nodeById[f.from], t = nodeById[f.to];
    if (!s || !t) return null;
    const sSpan = s.y1 - s.y0, tSpan = t.y1 - t.y0;
    const sTotal = Math.max(s.value, 0.01), tTotal = Math.max(t.value, 0.01);
    // Slice each node's rendered (possibly min-height-clamped) span
    // proportionally to $, rather than recomputing an independent px
    // height per ribbon - keeps every ribbon touching its node exactly,
    // even after the minimum-height clamp above stops being pure $-scale.
    const sh = (f.value / sTotal) * sSpan;
    const th = (f.value / tTotal) * tSpan;
    const sOff = outCursor[f.from] || 0;
    const tOff = inCursor[f.to] || 0;
    outCursor[f.from] = sOff + sh;
    inCursor[f.to] = tOff + th;
    const x0 = colX(colIndexById[f.from]) + nodeW;
    const x1 = colX(colIndexById[f.to]);
    const sy0 = s.y0 + sOff, sy1 = sy0 + sh;
    const ty0 = t.y0 + tOff, ty1 = ty0 + th;
    const xm = (x0 + x1) / 2;
    const d = `M${x0},${sy0} C${xm},${sy0} ${xm},${ty0} ${x1},${ty0} L${x1},${ty1} C${xm},${ty1} ${xm},${sy1} ${x0},${sy1} Z`;
    return { d, color: s.color || columns[colIndexById[f.from]].color || "3A4F2A" };
  }).filter(Boolean);

  const rects = [];
  const labels = [];
  const maxChars = { left: Math.max(8, Math.floor(leftMargin / 6.3) - 2), right: Math.max(8, Math.floor(rightMargin / 6.3) - 2) };
  layout.forEach((col, ci) => {
    col.forEach(n => {
      if (n.y1 - n.y0 < 0.4) return;
      const x = colX(ci);
      const color = n.color || columns[ci].color || "3A4F2A";
      const h = n.y1 - n.y0;
      rects.push(`<rect x="${x.toFixed(1)}" y="${n.y0.toFixed(1)}" width="${nodeW}" height="${h.toFixed(1)}" rx="2" fill="#${color}"><title>${esc(n.label)}: ${fmtMoney(n.value)}</title></rect>`);
      const midY = ((n.y0 + n.y1) / 2).toFixed(1);
      const isFirst = ci === 0;
      const textX = isFirst ? x - 8 : x + nodeW + 8;
      const anchor = isFirst ? "end" : "start";
      if (h >= 8) {
        const label = truncateLabel(n.label, isFirst ? maxChars.left : maxChars.right);
        labels.push(`<text x="${textX.toFixed(1)}" y="${midY}" text-anchor="${anchor}" dominant-baseline="middle" class="sankey-label">${esc(label)}</text>`);
        labels.push(`<text x="${textX.toFixed(1)}" y="${(Number(midY) + 12).toFixed(1)}" text-anchor="${anchor}" dominant-baseline="middle" class="sankey-value">${fmtMoney(n.value)}</text>`);
      }
    });
  });

  const contentHeight = Math.max(height, ...layout.map(col => col.length ? col[col.length - 1].y1 + bottomPad : 0));
  const svgW = leftMargin + plotW + rightMargin;
  return `<svg viewBox="0 0 ${svgW} ${contentHeight.toFixed(1)}" width="100%" style="max-width:${svgW}px" role="img" aria-label="Money flow diagram">
    <g class="sankey-ribbons">${ribbons.map(r => `<path d="${r.d}" fill="#${r.color}" fill-opacity="0.32" stroke="none" />`).join("")}</g>
    <g class="sankey-nodes">${rects.join("")}</g>
    <g class="sankey-labels">${labels.join("")}</g>
  </svg>`;
}

// ═══════════════════════════════ BAR HELPER (matches merit-badges.js) ═════
function bar(value, max, color) {
  const pct = max > 0 ? Math.round((value / max) * 100) : 0;
  return `<div style="display:flex;align-items:center;gap:0.5rem">
    <div style="flex:1;background:#F0EBDC;border-radius:3px;height:12px;overflow:hidden">
      <div style="width:${pct}%;background:#${color};height:100%;border-radius:3px"></div>
    </div>
    <span style="font-size:0.82rem;font-weight:700;min-width:4.5rem;text-align:right">${fmtMoney(value)}</span>
  </div>`;
}

// ═══════════════════════════════ HTML GENERATION ═══════════════════════════
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Renders one "cash flow" section (Sankey + dashboard bars + expense table)
// from a buildCashFlowAnalysis() result - shared by the main Real Cash Flow
// section and the "excluding camping" one below it, so the two can never
// drift apart in layout. `showMonths` is false for the camping-excluded
// variant, since cashIn (and therefore Deposits by Month) is identical
// between the two views and repeating it would just be visual noise.
function renderCashFlowSection(cf, { title, subtitle, note, showMonths = true, emptyMsg }) {
  const monthEntries = Object.entries(cf.inByMonth).sort((a, b) => a[0].localeCompare(b[0]));
  const maxMonth = Math.max(...monthEntries.map(e => e[1]), 1);
  const monthRows = monthEntries.map(([ym, value]) => {
    const [y, m] = ym.split("-");
    const label = m ? `${MONTH_NAMES[parseInt(m, 10) - 1]} ${y}` : ym;
    return `<div class="bar-row"><span class="bar-row-label">${esc(label)}</span>${bar(value, maxMonth, "3A4F2A")}</div>`;
  }).join("");

  const fundEntries = Object.entries(cf.outByFund).sort((a, b) => b[1] - a[1]);
  const maxFund = Math.max(...fundEntries.map(e => e[1]), 1);
  const fundRows = fundEntries.map(([label, value]) =>
    `<div class="bar-row"><span class="bar-row-label">${esc(label)}</span>${bar(value, maxFund, "C0392B")}</div>`).join("");

  const expenseRows = cf.outExpenses.slice(0, 20).map(e => `
    <tr>
      <td>${e.date ? esc(e.date.toLocaleDateString("en-US")) : "-"}</td>
      <td>${esc(e.description)}</td>
      <td>${esc(e.fund)}</td>
      <td>${esc(e.event)}</td>
      <td class="num">${fmtMoney(e.amount)}</td>
    </tr>`).join("");

  const fundPanel = `
    <div>
      <h3 style="font-size:0.95rem;color:#2A3A1F;margin-bottom:0.6rem">Spending by Fund</h3>
      ${fundRows || `<p class="empty-msg">No troop-account expenses in scope.</p>`}
    </div>`;
  const monthPanel = `
    <div>
      <h3 style="font-size:0.95rem;color:#2A3A1F;margin-bottom:0.6rem">Deposits by Month</h3>
      ${monthRows || `<p class="empty-msg">No deposits.</p>`}
    </div>`;

  return `
<div class="section">
  <h2>${esc(title)}</h2>
  <div class="section-sub">${subtitle}</div>
  ${cf.totalIn > 0 || cf.totalOut > 0
    ? `<div class="diagram-wrap">${sankeySVG(cf.columns, cf.flows)}</div>`
    : `<p class="empty-msg">${esc(emptyMsg || "No transactions in scope.")}</p>`}
  ${showMonths ? `<div class="dashboard-grid">${monthPanel}${fundPanel}</div>` : fundPanel}
  ${cf.outExpenses.length > 0 ? `
  <h3 style="font-size:0.95rem;color:#2A3A1F;margin:1.25rem 0 0.6rem">Largest Expenses</h3>
  <table>
    <thead><tr><th>Date</th><th>Description</th><th>Fund</th><th>Event</th><th>Amount</th></tr></thead>
    <tbody>${expenseRows}</tbody>
  </table>` : ""}
  ${note ? `<div class="note">${note}</div>` : ""}
</div>`;
}

function formatFilterNote(range) {
  if (!range) return "";
  const start = parseISODate(range.start);
  const end = parseISODate(range.end);
  if (start && end) return `Filtered to ${start.toLocaleDateString("en-US")} – ${end.toLocaleDateString("en-US")}`;
  if (start) return `Filtered from ${start.toLocaleDateString("en-US")} onward`;
  if (end) return `Filtered through ${end.toLocaleDateString("en-US")}`;
  return "";
}

function buildHTML(data, troopName, dateStr, appliedRange) {
  const filterNote = formatFilterNote(appliedRange);

  if (data.transactionCount === 0) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(troopName)} Treasurer Report - ${dateStr}</title>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #FAF7F0; color: #1C2340; padding: 2rem; max-width: 900px; margin: 0 auto; }
  .report-header { background: #2A3A1F; color: #fff; padding: 1.75rem 2rem; border-radius: 10px; margin-bottom: 1.5rem; border-bottom: 4px solid #C7A975; }
  .report-header h1 { font-size: 1.6rem; font-weight: 800; letter-spacing: 0.5px; }
  .report-meta { font-size: 0.9rem; color: #E8DCC0; margin-top: 0.3rem; font-style: italic; }
  .empty-msg { padding: 2rem 1.5rem; color: #4A5568; font-style: italic; text-align: center; background: #fff; border: 1px solid #D7CDB5; border-radius: 10px; }
</style>
</head>
<body>
<div class="report-header">
  <h1>💰 ${esc(troopName)} - Treasurer Report</h1>
  <div class="report-meta">Generated ${esc(dateStr)}${filterNote ? `  •  ${esc(filterNote)}` : ""}</div>
</div>
<p class="empty-msg">No transactions matched${filterNote ? ` this time period (${esc(filterNote.toLowerCase())})` : ""}. Try widening the Time Period, or leave it blank to include everything in the file.</p>
</body>
</html>`;
  }

  const rangeStr = data.dateRange
    ? `${data.dateRange.start.toLocaleDateString("en-US")} – ${data.dateRange.end.toLocaleDateString("en-US")}`
    : "unknown range";

  const chargeFundEntries = Object.entries(data.fundTotals).sort((a, b) => b[1] - a[1]);
  const maxChargeFund = Math.max(...chargeFundEntries.map(e => e[1]), 1);
  const chargeFundRows = chargeFundEntries.map(([label, value]) =>
    `<div class="bar-row"><span class="bar-row-label">${esc(label)}</span>${bar(value, maxChargeFund, "9A7E4E")}</div>`).join("");

  const owedRows = data.owedByPerson.map(([person, amount]) => `
    <tr><td>${esc(person)}</td><td class="num">${fmtMoney(amount)}</td></tr>`).join("");

  const negativeBalanceRows = (data.negativeBalances || []).map(a => `
    <tr><td>${esc(a.name)}</td><td>${esc(a.type)}</td><td class="num" style="color:#C0392B">${fmtMoney(a.balance)}</td></tr>`).join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(troopName)} Treasurer Report - ${dateStr}</title>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: #FAF7F0; color: #1C2340; padding: 2rem; max-width: 1400px; margin: 0 auto;
  }
  .report-header {
    background: #2A3A1F; color: #fff; padding: 1.75rem 2rem; border-radius: 10px;
    margin-bottom: 1.5rem; border-bottom: 4px solid #C7A975;
  }
  .report-header h1 { font-size: 1.6rem; font-weight: 800; letter-spacing: 0.5px; }
  .report-meta { font-size: 0.9rem; color: #E8DCC0; margin-top: 0.3rem; font-style: italic; }
  .summary { display: flex; gap: 1rem; flex-wrap: wrap; margin-bottom: 1.75rem; }
  .summary-item {
    flex: 1; min-width: 190px; background: #fff; border: 1px solid #D7CDB5; border-radius: 8px;
    padding: 0.85rem 1rem; box-shadow: 0 1px 4px rgba(0,0,0,0.06);
  }
  .summary-count { font-size: 1.7rem; font-weight: 800; line-height: 1; color: #3A4F2A; }
  .summary-count.warn { color: #C0392B; }
  .summary-count.accent { color: #9A7E4E; }
  .summary-label { font-size: 0.78rem; color: #4A5568; margin-top: 0.3rem; line-height: 1.3; }
  .section {
    background: #fff; border: 1px solid #D7CDB5; border-radius: 10px; margin-bottom: 1.5rem;
    padding: 1.25rem 1.5rem 1.5rem; box-shadow: 0 1px 4px rgba(0,0,0,0.06); overflow-x: auto;
  }
  .section h2 { font-size: 1.15rem; color: #2A3A1F; margin-bottom: 0.2rem; }
  .section .section-sub { font-size: 0.85rem; color: #4A5568; margin-bottom: 1rem; font-style: italic; }
  .diagram-wrap { display: flex; justify-content: center; margin: 0.5rem 0 1rem; }
  .sankey-label { font-size: 11.5px; font-weight: 600; fill: #1C2340; paint-order: stroke; stroke: #FAF7F0; stroke-width: 4px; stroke-linejoin: round; }
  .sankey-value { font-size: 10.5px; fill: #4A5568; paint-order: stroke; stroke: #FAF7F0; stroke-width: 4px; stroke-linejoin: round; }
  .dashboard-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 1.5rem; margin-top: 0.5rem; }
  @media (max-width: 900px) { .dashboard-grid { grid-template-columns: 1fr; } }
  .bar-row { display: grid; grid-template-columns: 9rem 1fr; align-items: center; gap: 0.6rem; margin-bottom: 0.5rem; }
  .bar-row-label { font-size: 0.82rem; color: #4A5568; text-align: right; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  table { width: 100%; border-collapse: collapse; font-size: 0.86rem; }
  thead th {
    background: #F0EBDC; padding: 0.55rem 0.8rem; text-align: left; font-weight: 600; font-size: 0.78rem;
    color: #4A5568; text-transform: uppercase; letter-spacing: 0.4px; border-bottom: 1px solid #D7CDB5;
  }
  tbody tr:nth-child(even) { background: #FAF7F0; }
  tbody td { padding: 0.55rem 0.8rem; border-bottom: 1px solid #EDE8DC; vertical-align: middle; }
  tbody tr:last-child td { border-bottom: none; }
  td.num { text-align: right; font-weight: 700; font-variant-numeric: tabular-nums; }
  .missing { color: #B0A88A; font-style: italic; }
  .note { font-size: 0.8rem; color: #9A7E4E; margin-top: 0.75rem; font-style: italic; }
  .empty-msg { padding: 1rem; color: #4A5568; font-style: italic; font-size: 0.9rem; text-align: center; }
  .report-footer { text-align: center; font-size: 0.8rem; color: #9A7E4E; margin-top: 2rem; padding-top: 1rem; border-top: 1px solid #D7CDB5; }
  @media print {
    body { background: #fff; padding: 1rem; }
    .report-header, thead th { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .section { break-inside: avoid; }
  }
</style>
</head>
<body>
<div class="report-header">
  <h1>💰 ${esc(troopName)} - Treasurer Report</h1>
  <div class="report-meta">Generated ${esc(dateStr)}  •  Transactions from ${esc(rangeStr)}  •  ${data.transactionCount} rows${filterNote ? `  •  ${esc(filterNote)}` : ""}</div>
</div>

<div class="summary">
  <div class="summary-item"><div class="summary-count">${fmtMoney(data.totalIn)}</div><div class="summary-label">Deposited into troop accounts</div></div>
  <div class="summary-item"><div class="summary-count warn">${fmtMoney(data.totalOut)}</div><div class="summary-label">Spent from troop accounts</div></div>
  <div class="summary-item"><div class="summary-count">${fmtMoney(data.netHeld)}</div><div class="summary-label">Net held (deposited, not yet spent)</div></div>
  <div class="summary-item"><div class="summary-count accent">${fmtMoney(data.totalCharged)}</div><div class="summary-label">Charged to families toward funds/events</div></div>
  <div class="summary-item"><div class="summary-count warn">${fmtMoney(data.totalOwed)}</div><div class="summary-label">Owed back to ${data.owedByPerson.length} member${data.owedByPerson.length === 1 ? "" : "s"} who paid out of pocket</div></div>
</div>

${renderCashFlowSection({
  columns: data.cashFlowColumns, flows: data.cashFlowFlows,
  inByMonth: data.inByMonth, outByFund: data.outByFund, outExpenses: data.outExpenses,
  totalIn: data.totalIn, totalOut: data.totalOut,
}, {
  title: "Real Cash Flow",
  subtitle: "Money that actually entered or left the troop's bank accounts - deposit method → troop account → what it was spent on (or is still sitting there, unspent).",
  note: `"Held / Not Yet Spent" is deposits minus troop-paid expenses per account, for the transactions in this export only - it isn't a real-time bank balance and doesn't account for money carried in from before this export's date range.`,
  emptyMsg: "No deposits found in this export.",
})}

${renderCashFlowSection(data.cashFlowExCamping, {
  title: "Real Cash Flow (Excluding Camping)",
  subtitle: `Same as above, with spending tagged to ${CAMPING_FUNDS.join(", ")} removed - what's left is closer to the troop's day-to-day operating spend.`,
  note: `Deposits aren't tied to a specific Fund in this export, so every deposit still appears here the same as above - only spending tagged to ${CAMPING_FUNDS.join(", ")} is excluded from the breakdown. That means "Held / Not Yet Spent" below also includes money already spent on camping, not just money still genuinely unspent.`,
  showMonths: false,
  emptyMsg: "No non-camping expenses found in this export.",
})}

<div class="section">
  <h2>Money Charged to Families</h2>
  <div class="section-sub">Money moved out of member balances toward a fund or event - registration fees, equipment charges, forfeited deposits. This is committed money, not necessarily money the troop has spent yet.</div>
  ${data.totalCharged > 0
    ? `<div class="diagram-wrap">${sankeySVG(data.chargeColumns, data.chargeFlows, { rightMargin: 250, plotW: 520 })}</div>`
    : `<p class="empty-msg">No member charges found in this export.</p>`}
  <div class="dashboard-grid">
    <div>
      <h3 style="font-size:0.95rem;color:#2A3A1F;margin-bottom:0.6rem">Charged by Fund</h3>
      ${chargeFundRows || `<p class="empty-msg">No charges.</p>`}
    </div>
    <div>
      <h3 style="font-size:0.95rem;color:#2A3A1F;margin-bottom:0.6rem">Outstanding Reimbursements</h3>
      ${data.owedByPerson.length > 0 ? `
      <table>
        <thead><tr><th>Member</th><th>Owed</th></tr></thead>
        <tbody>${owedRows}</tbody>
      </table>` : `<p class="empty-msg">Nobody is currently owed a reimbursement.</p>`}
    </div>
  </div>
  <div class="note">Outstanding Reimbursements totals every "paid by a member out of pocket" transaction in this export - it doesn't know which of those have already been paid back in cash, since a reimbursement wouldn't necessarily reference the original expense.</div>
</div>

<div class="section">
  <h2>Negative Account Balances</h2>
  <div class="section-sub">The 10 member/family accounts furthest in the red, from TroopWebHost's own current account balances - not derived from the transactions ledger above.</div>
  ${data.balancesOutOfScope
    ? `<p class="empty-msg">Skipped: your Time Period ends before today, but Account Balances is always a right-now snapshot - showing it here would pair today's live balances with transaction data from a past window. Extend the Time Period through today (or clear it) to see this section.</p>`
    : data.negativeBalances === null
    ? `<p class="empty-msg">Upload the Account Balances export (or click Refresh Data) to see this section - it needs TroopWebHost's own current balances, which can't be reliably reconstructed from the transactions ledger alone.</p>`
    : data.negativeBalances.length > 0 ? `
  <table>
    <thead><tr><th>Account</th><th>Type</th><th>Balance</th></tr></thead>
    <tbody>${negativeBalanceRows}</tbody>
  </table>` : `<p class="empty-msg">No accounts are currently negative.</p>`}
  ${data.negativeBalances !== null && !data.balancesOutOfScope ? `<div class="note">This reflects TroopWebHost's current balances as of when the Account Balances export was pulled - it's a point-in-time snapshot, not scoped to the Time Period filter above.</div>` : ""}
</div>

<div class="report-footer">
  ${esc(troopName)} Treasurer Report  •  ${esc(dateStr)}
</div>
</body>
</html>`;
}

// ═══════════════════════════════ CSV GENERATION ════════════════════════════
// A category summary, not a raw passthrough - the source CSV already has
// the line-item detail; this is the breakdown the HTML report visualizes.
function buildCSV(data) {
  const escape = v => {
    const s = String(v == null ? "" : v);
    return s.includes(",") || s.includes('"') || s.includes("\n") ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [["Section", "Category", "Amount"].join(",")];
  const row = (section, category, amount) => lines.push([section, category, amount.toFixed(2)].map(escape).join(","));

  row("Summary", "Total Deposited", data.totalIn);
  row("Summary", "Total Spent (Real)", data.totalOut);
  row("Summary", "Net Held (Not Yet Spent)", data.netHeld);
  row("Summary", "Total Spent Excluding Camping", data.cashFlowExCamping.totalOut);
  row("Summary", "Total Charged to Families", data.totalCharged);
  row("Summary", "Total Owed to Members", data.totalOwed);
  Object.entries(data.inByMonth).forEach(([ym, v]) => row("Deposits by Month", ym, v));
  Object.entries(data.outByFund).forEach(([f, v]) => row("Spending by Fund", f, v));
  Object.entries(data.cashFlowExCamping.outByFund).forEach(([f, v]) => row("Spending by Fund (Excluding Camping)", f, v));
  Object.entries(data.fundTotals).forEach(([f, v]) => row("Charged by Fund", f, v));
  Object.entries(data.eventTotals).forEach(([e, v]) => row("Charged by Event", e, v));
  data.owedByPerson.forEach(([p, v]) => row("Owed to Member", p, v));
  (data.negativeBalances || []).forEach(a => row("Negative Balance", `${a.name} (${a.type})`, a.balance));

  return lines.join("\r\n");
}

// ═══════════════════════════════ PDF GENERATION ════════════════════════════
async function buildPDF(htmlPath) {
  const { chromium } = require("playwright");
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.goto(`file://${htmlPath}`, { waitUntil: "domcontentloaded" });
    const pdfPath = htmlPath.replace(/\.html$/, ".pdf");
    await page.pdf({
      path: pdfPath,
      format: "Letter",
      landscape: true,
      margin: { top: "0.6in", bottom: "0.6in", left: "0.6in", right: "0.6in" },
      printBackground: true,
    });
    return pdfPath;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

// ═══════════════════════════════ MAIN ENTRY POINT ══════════════════════════
async function generate(inputs, outputDir, options = {}) {
  const { transactions: transactionsPath, balances: balancesPath } = inputs;
  if (!transactionsPath || !fs.existsSync(transactionsPath)) throw new Error("Transactions CSV not provided");

  const allTransactions = loadTransactions(transactionsPath);
  const transactions = filterByDateRange(allTransactions, options.dateRange);
  const data = analyze(transactions);
  const appliedRange = options.dateRange && (options.dateRange.start || options.dateRange.end) ? options.dateRange : null;

  // The Account Balances export is always "as of right now" - TWH has no
  // way to ask it for a historical snapshot. Pairing it with a Time Period
  // whose end is in the past would silently show today's live balances
  // next to transaction data from a bygone window, which is worse than
  // just not showing it - so this section is gated on the filter's end
  // date (if any) actually reaching today, not merely on whether a
  // balances file was uploaded.
  const filterEndsInPast = (() => {
    if (!appliedRange || !appliedRange.end) return false;
    const end = parseISODate(appliedRange.end);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return !!end && end < today;
  })();
  data.balancesOutOfScope = filterEndsInPast;
  data.negativeBalances = filterEndsInPast ? null : computeNegativeBalances(
    balancesPath && fs.existsSync(balancesPath) ? loadAccountBalances(balancesPath) : null
  );
  const troopName = options.troopName || "BSA Troop";
  const dateStr = todayLong();
  const ts = fileTimestamp();

  if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });

  const htmlFileName = `Treasurer_Report_${ts}.html`;
  const htmlPath = path.join(outputDir, htmlFileName);
  fs.writeFileSync(htmlPath, buildHTML(data, troopName, dateStr, appliedRange), "utf8");

  const output = {
    htmlFileName,
    htmlPath,
    pdfPath: null,
    csvPath: null,
    stats: {
      transactionsAnalyzed: data.transactionCount,
      transactionsInFile: allTransactions.length,
      totalIn: Math.round(data.totalIn),
      totalOut: Math.round(data.totalOut),
    },
  };

  if (options.downloadPdf === true || options.downloadPdf === "true") {
    output.pdfPath = await buildPDF(htmlPath);
    output.pdfFileName = path.basename(output.pdfPath);
  }

  if (options.downloadCsv === true || options.downloadCsv === "true") {
    const csvFileName = `Treasurer_Report_${ts}.csv`;
    output.csvPath = path.join(outputDir, csvFileName);
    output.csvFileName = csvFileName;
    fs.writeFileSync(output.csvPath, buildCSV(data), "utf8");
  }

  return output;
}

module.exports = { manifest, generate };
