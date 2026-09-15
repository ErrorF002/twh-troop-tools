/**
 * OA Eligible Scouts Report
 *
 * Lists active Scouts who are First Class or higher and are not already an
 * "OA Member" per the TroopWebHost roster - i.e. Scouts eligible to be
 * considered for Order of the Arrow election/nomination who haven't been
 * inducted yet.
 *
 * Primary output: a self-contained HTML report that opens in a new browser
 * tab. Optional outputs: PDF (a dense table mirroring the OALM template's
 * column layout, not the on-screen HTML view) and an OALM Import .xlsx -
 * the user's official "OA_Election_Eligible_Youth_Import_Template.xlsx",
 * with Scout data filled into its Data sheet and every header/format left
 * exactly as provided. Neither output guesses at that template's structure -
 * both are driven by whatever the uploaded template file actually contains.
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
  id: "oa-eligible",
  name: "OA Eligible Scouts",
  description: "Active Scouts First Class or higher who aren't yet an Order of the Arrow member - with an OALM Import (.xlsx) built from your own official import template, and a PDF that mirrors it.",
  icon: "🏹",
  outputType: "html",
  inputs: [
    {
      key: "roster",
      label: "Active Roster CSV",
      hint: "Export: Menu → Membership → Export Membership Data → Export Active Roster to Excel",
      required: true,
      twhReport: "roster",
    },
    {
      key: "template",
      label: "OALM Import Template (.xlsx)",
      hint: "The official OA_Election_Eligible_Youth_Import_Template.xlsx from your lodge/council OALMS - used as-is, never modified. Upload it once here and it's cached, so it doesn't need re-uploading every time. Required for OALM Import; the HTML view and PDF both mirror its real columns if it's been provided, or a built-in fallback if not.",
      required: false,
      twhReport: null,
      cacheKey: "oalmTemplate", // no TWH auto-download exists for this source - manual upload (once) is its only refresh path
      globalUpload: false, // scoped to this report's own card, not the dashboard-wide manual-sources panel - only oa-eligible.js uses it
      accept: ".xlsx",
    },
  ],
  options: [
    { key: "downloadPdf", label: "Also download PDF (mirrors the OALM template's columns)", type: "checkbox", default: false },
    { key: "downloadOalm", label: "Also download OALM Import (.xlsx)", type: "checkbox", default: false },
  ],
};

// ═══════════════════════════════ RANK FILTERING ═══════════════════════════
// Anything not below First Class counts as "First Class or higher" - this
// deliberately doesn't enumerate Star/Life/Eagle/Palm variants one by one,
// since it only takes one new rank string TWH doesn't spell the way we
// expect to silently exclude someone who should be on this list.
const BELOW_FIRST_CLASS = new Set(["", "Scout", "Tenderfoot", "Second Class"]);
function isFirstClassOrHigher(rank) {
  return !BELOW_FIRST_CLASS.has((rank || "").trim());
}

// Priority for sorting (higher rank first) - a scout further along is the
// more time-sensitive OA conversation to have. Palm ranks (post-Eagle) sort
// alongside Eagle since they're already Eagle-or-better.
const RANK_PRIORITY = { "First Class": 1, "Star": 2, "Life": 3, "Eagle": 4 };
function rankPriority(rank) {
  if (/palm/i.test(rank)) return 4;
  return RANK_PRIORITY[rank] || 0;
}

// The OALM template's "Rank / Award" field only accepts a fixed list of
// values (First Class/Star/Life/Eagle plus Venturing/Sea Scout awards this
// troop-scoped tool never produces) - "Eagle Palm" etc. aren't among them,
// so a Palm rank is reported as plain "Eagle" for template purposes, same
// as this report already treats Palms as Eagle-equivalent for sorting.
function templateRank(rank) {
  const r = (rank || "").trim();
  return /palm/i.test(r) ? "Eagle" : r;
}

function firstNonEmpty(values) {
  for (const v of values) {
    const s = (v || "").trim();
    if (s) return s;
  }
  return "";
}

// TWH stores phone numbers inconsistently - plain 10-digit, dashed, or
// occasionally 11-digit with a leading country code "1". The template
// accepts either "0000000000" or "000-000-0000"; this normalizes to the
// plain 10-digit form so a stray leading "1" doesn't get rejected on import.
function normalizePhone(raw) {
  const digits = (raw || "").replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) return digits.slice(1);
  return digits;
}

// ═══════════════════════════════ DATA LOADING ═════════════════════════════
function loadEligibleScouts(rosterPath) {
  const rows = parseCSV(fs.readFileSync(rosterPath, "utf8"));
  const scouts = [];

  rows.forEach(r => {
    if (r.Adult !== "N") return;

    const patrol = (r.Patrol || "").trim().replace(/\s*\([MFA]\)\s*$/, "").trim();
    if (!patrol) return; // alumni
    if (patrol.toLowerCase().startsWith("zinactive")) return; // inactive

    const rank = (r.Rank || "").trim();
    if (!isFirstClassOrHigher(rank)) return;

    // Exclude anyone already in the Order. TWH's own export normally uses
    // a bare "Y"/"N" here, but this checks with startsWith("Y") rather than
    // an exact match in case a different export configuration produces
    // "Yes" instead - and also cross-checks "OA Active" (a scout can't be
    // OA-active without being a member, so treat either flag as
    // disqualifying rather than risk listing an actual member because of
    // a mismatch between the two TWH doesn't otherwise guarantee against).
    const oaMember = (r["OA Member"] || "").trim().toUpperCase();
    const oaActive = (r["OA Active"] || "").trim().toUpperCase();
    if (oaMember.startsWith("Y") || oaActive.startsWith("Y")) return;

    const firstName = (r["FIrst Name"] || r["First Name"] || "").trim();
    const lastName  = (r["Last Name"] || "").trim();
    const fullName  = `${firstName} ${lastName}`.trim() || (r.Name || "").trim();

    // The Active Roster export has no dedicated "parent" field - for youth,
    // Email/Email #2 and the Emergency Contact phones are how TWH actually
    // carries parent contact info in practice, so take whichever is filled
    // in rather than requiring one specific column. This same assumption
    // extends to the OALM template mapping below: "Scout Email Address" is
    // deliberately left blank rather than guessing which of Email/Email #2
    // belongs to the Scout vs. a parent - TWH doesn't distinguish the two,
    // and getting it wrong on an official OA import is worse than a blank.
    const parentPhone = normalizePhone(firstNonEmpty([
      r["Emergency Contact 1 Phone"], r["Emergency Contact 2 Phone"],
      r["Cell Phone"], r["Home Phone"],
    ]));
    const parentEmail = firstNonEmpty([r["Email"], r["Email #2"]]);

    scouts.push({
      bsaId: (r["BSA ID"] || "").trim(),
      firstName, lastName, fullName,
      middleName: (r["Middle Name"] || "").trim(),
      suffix: (r["Suffix"] || "").trim(),
      nickname: (r["Preferred Name"] || "").trim(),
      gender: (r["Registered Gender"] || "").trim(),
      dob: parseDate(r["Born"]),
      rank,
      age: (r.Age || "").trim(),
      addr1: (r["Mailing Address Line 1"] || "").trim(),
      addr2: (r["Mailing Address Line 2"] || "").trim(),
      city: (r["City"] || "").trim(),
      state: (r["State"] || "").trim(),
      zip: (r["Zip Code"] || "").trim(),
      homePhone: normalizePhone(r["Home Phone"]),
      scoutMobile: normalizePhone(r["Cell Phone"]),
      parentPhone,
      parentEmail,
    });
  });

  scouts.sort((a, b) =>
    rankPriority(b.rank) - rankPriority(a.rank) ||
    a.lastName.localeCompare(b.lastName) ||
    a.fullName.localeCompare(b.fullName)
  );

  return scouts;
}

// ═══════════════════════════════ OALM TEMPLATE MAPPING ═════════════════════
// Keyed by the template's own header text, so both the .xlsx writer (which
// reads headers straight off the uploaded file) and the mimic-PDF (which
// hardcodes this same header list, since it never touches the real file)
// stay in lockstep with a single source of truth for field mapping.
const TEMPLATE_HEADERS = [
  "First Name", "Middle Name", "Last Name", "Suffix", "Nickname",
  "Scouting Member ID", "Gender", "Date Of Birth", "Rank / Award",
  "Street 1", "Street 2", "City", "State / Province", "Zip / Postal Code",
  "Country", "Scout Email Address", "Parent Email Address",
  "Home Phone Number", "Scout Mobile Phone Number", "Parent Phone Number",
];
const TEMPLATE_NUMBER_FIELDS = new Set(["Scouting Member ID"]);
const TEMPLATE_DATE_FIELDS = new Set(["Date Of Birth"]);

function scoutTemplateFields(s) {
  return {
    "First Name": s.firstName,
    "Middle Name": s.middleName,
    "Last Name": s.lastName,
    "Suffix": s.suffix,
    "Nickname": s.nickname,
    "Scouting Member ID": s.bsaId,
    "Gender": s.gender,
    "Date Of Birth": s.dob,
    "Rank / Award": templateRank(s.rank),
    "Street 1": s.addr1,
    "Street 2": s.addr2,
    "City": s.city,
    "State / Province": s.state,
    "Zip / Postal Code": s.zip,
    "Country": "United States",
    "Scout Email Address": "",
    "Parent Email Address": s.parentEmail,
    "Home Phone Number": s.homePhone,
    "Scout Mobile Phone Number": s.scoutMobile,
    "Parent Phone Number": s.parentPhone,
  };
}

// Fills the uploaded template's own "Data" sheet in place - never rebuilds
// the workbook from scratch, so every header, column width, and the
// "Field Descriptions" reference sheet all pass through completely
// untouched. Only verified against one real export of this template so
// far; if a lodge/council ever revises its layout, this reads the actual
// header row off the uploaded file rather than hardcoding one, so new
// columns just come through blank instead of breaking - but a renamed
// existing column would need TEMPLATE_HEADERS/scoutTemplateFields updated
// to match.
function readTemplateDataSheet(templatePath) {
  const workbook = XLSX.readFile(templatePath);
  if (!workbook.SheetNames.includes("Data")) {
    throw new Error('The uploaded template is missing the expected "Data" sheet - make sure this is the official OA_Election_Eligible_Youth_Import_Template.xlsx, unmodified.');
  }
  const sheet = workbook.Sheets["Data"];
  const headerRow = (XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" })[0] || [])
    .map(h => String(h).trim());
  if (!headerRow.length) throw new Error("Could not read the template's header row.");
  return { workbook, sheet, headerRow };
}

// Reads just the header row - used to make the mimic-PDF match the actual
// uploaded template's real columns (not only the hardcoded TEMPLATE_HEADERS
// fallback) whenever a template file is available.
function readTemplateHeaders(templatePath) {
  return readTemplateDataSheet(templatePath).headerRow;
}

function buildOALMWorkbook(templatePath, scouts, outputPath) {
  const { workbook, sheet, headerRow } = readTemplateDataSheet(templatePath);

  // Wipe every existing data row (including the template's own "Example -
  // Remove Before Importing" row) - never touches row 1 (the headers).
  Object.keys(sheet).forEach(addr => {
    if (addr.startsWith("!")) return;
    if (XLSX.utils.decode_cell(addr).r >= 1) delete sheet[addr];
  });

  scouts.forEach((s, i) => {
    const rowIdx = i + 1; // 0-indexed; row 0 is the header
    const fields = scoutTemplateFields(s);
    headerRow.forEach((header, colIdx) => {
      const value = fields[header];
      if (value === undefined || value === null || value === "") return;
      const addr = XLSX.utils.encode_cell({ r: rowIdx, c: colIdx });
      if (TEMPLATE_NUMBER_FIELDS.has(header)) {
        const n = parseInt(String(value).replace(/\D/g, ""), 10);
        if (!isNaN(n)) sheet[addr] = { t: "n", v: n };
      } else if (TEMPLATE_DATE_FIELDS.has(header) && value instanceof Date) {
        sheet[addr] = { t: "d", v: value, z: "m/d/yy" };
      } else {
        sheet[addr] = { t: "s", v: String(value) };
      }
    });
  });

  sheet["!ref"] = XLSX.utils.encode_range({
    s: { r: 0, c: 0 },
    e: { r: scouts.length, c: headerRow.length - 1 },
  });

  XLSX.writeFile(workbook, outputPath);
  return outputPath;
}

// ═══════════════════════════════ HTML GENERATION ═══════════════════════════
function esc(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildHTML(scouts, troopName, dateStr, headers) {
  const rankCounts = {};
  scouts.forEach(s => { rankCounts[s.rank] = (rankCounts[s.rank] || 0) + 1; });
  const rankSummary = Object.keys(rankCounts)
    .sort((a, b) => rankPriority(b) - rankPriority(a))
    .map(r => `${r}: ${rankCounts[r]}`)
    .join("  •  ");

  const headerCells = headers.map(h => `<th>${esc(h)}</th>`).join("");
  const rows = scouts.map(s => {
    const fields = scoutTemplateFields(s);
    const cells = headers.map(h => {
      let v = fields[h];
      if (v instanceof Date) v = v.toLocaleDateString("en-US");
      return `<td>${esc(v) || "<span class=\"missing\">-</span>"}</td>`;
    }).join("");
    return `<tr>${cells}</tr>`;
  }).join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(troopName)} OA Eligible Scouts - ${dateStr}</title>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: #FAF7F0;
    color: #1C2340;
    padding: 2rem;
    max-width: 1400px;
    margin: 0 auto;
  }
  .report-header {
    background: #2A3A1F;
    color: #fff;
    padding: 1.75rem 2rem;
    border-radius: 10px;
    margin-bottom: 1.5rem;
    border-bottom: 4px solid #C7A975;
  }
  .report-header h1 {
    font-size: 1.6rem;
    font-weight: 800;
    letter-spacing: 0.5px;
  }
  .report-meta {
    font-size: 0.9rem;
    color: #E8DCC0;
    margin-top: 0.3rem;
    font-style: italic;
  }
  .summary {
    display: flex;
    gap: 1rem;
    flex-wrap: wrap;
    margin-bottom: 1.75rem;
  }
  .summary-item {
    flex: 1;
    min-width: 220px;
    background: #fff;
    border: 1px solid #D7CDB5;
    border-radius: 8px;
    padding: 0.85rem 1rem;
    display: flex;
    align-items: center;
    gap: 0.75rem;
    box-shadow: 0 1px 4px rgba(0,0,0,0.06);
  }
  .summary-count {
    font-size: 2rem;
    font-weight: 800;
    line-height: 1;
    color: #9A7E4E;
  }
  .summary-label {
    font-size: 0.82rem;
    color: #4A5568;
    line-height: 1.35;
  }
  .section {
    background: #fff;
    border: 1px solid #D7CDB5;
    border-radius: 10px;
    margin-bottom: 1.5rem;
    overflow: hidden;
    box-shadow: 0 1px 4px rgba(0,0,0,0.06);
  }
  .table-scroll {
    overflow-x: auto;
  }
  .empty-msg {
    padding: 1.5rem 1.25rem;
    color: #4A5568;
    font-style: italic;
    font-size: 0.9rem;
    text-align: center;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.82rem;
  }
  thead th {
    background: #F0EBDC;
    padding: 0.55rem 0.7rem;
    text-align: left;
    font-weight: 600;
    font-size: 0.72rem;
    color: #4A5568;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    border-bottom: 1px solid #D7CDB5;
    white-space: nowrap;
  }
  tbody tr:nth-child(even) { background: #FAF7F0; }
  tbody tr:hover { background: #F0EBDC; }
  tbody td {
    padding: 0.5rem 0.7rem;
    border-bottom: 1px solid #EDE8DC;
    vertical-align: middle;
    white-space: nowrap;
  }
  tbody tr:last-child td { border-bottom: none; }
  .missing { color: #B0A88A; font-style: italic; }
  .report-footer {
    text-align: center;
    font-size: 0.8rem;
    color: #9A7E4E;
    margin-top: 2rem;
    padding-top: 1rem;
    border-top: 1px solid #D7CDB5;
  }
  @media print {
    body { background: #fff; padding: 1rem; }
    .report-header { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    thead th { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .section { break-inside: avoid; }
  }
</style>
</head>
<body>
<div class="report-header">
  <h1>🏹 ${esc(troopName)} - OA Eligible Scouts</h1>
  <div class="report-meta">Generated ${dateStr}  •  First Class or higher, not yet an OA member</div>
</div>

<div class="summary">
  <div class="summary-item">
    <div class="summary-count">${scouts.length}</div>
    <div class="summary-label">Scout${scouts.length !== 1 ? "s" : ""} eligible<br>${rankSummary ? esc(rankSummary) : ""}</div>
  </div>
</div>

<div class="section">
  ${scouts.length === 0
    ? `<p class="empty-msg">No active Scouts First Class or higher are currently missing OA membership.</p>`
    : `<div class="table-scroll"><table>
        <thead><tr>${headerCells}</tr></thead>
        <tbody>${rows}</tbody>
      </table></div>`}
</div>

<div class="report-footer">
  ${esc(troopName)} OA Eligible Scouts  •  ${dateStr}
</div>
</body>
</html>`;
}

// ═══════════════════════════════ PDF GENERATION ════════════════════════════
// A dense table mirroring the OALM template's own 20-column layout, not the
// on-screen HTML report above - deliberately its own standalone document
// (built from an HTML string via page.setContent(), no temp file) rather
// than a PDF render of buildHTML()'s page, since the two now show different
// column sets on purpose. Rendered on a landscape Tabloid-size page
// (17in x 11in, wider than Letter) since 20 columns need the extra room -
// most people will only ever view this on screen, where page "size" just
// becomes more legible pixels, not something they need to fit on a single
// sheet of paper.
async function buildTemplatePDF(scouts, outputPath, troopName, dateStr, headers) {
  const { chromium } = require("playwright");

  const headerCells = headers.map(h => `<th>${esc(h)}</th>`).join("");
  const rows = scouts.map(s => {
    const fields = scoutTemplateFields(s);
    const cells = headers.map(h => {
      let v = fields[h];
      if (v instanceof Date) v = v.toLocaleDateString("en-US");
      return `<td>${esc(v || "")}</td>`;
    }).join("");
    return `<tr>${cells}</tr>`;
  }).join("");

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: Arial, Helvetica, sans-serif; color: #1C2340; padding: 0.3in; }
  h1 { font-size: 13px; font-weight: 800; margin-bottom: 2px; }
  .meta { font-size: 8px; color: #4A5568; margin-bottom: 8px; font-style: italic; }
  table { width: 100%; table-layout: fixed; border-collapse: collapse; }
  th, td {
    border: 1px solid #D7CDB5; padding: 2px 3px; font-size: 6.2px; text-align: left;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  th { background: #F0EBDC; font-weight: 700; text-transform: uppercase; }
  tbody tr:nth-child(even) { background: #FAF7F0; }
  .empty-msg { padding: 1rem; font-style: italic; font-size: 10px; text-align: center; color: #4A5568; }
</style>
</head>
<body>
  <h1>${esc(troopName)} - OA Election Eligible Youth</h1>
  <div class="meta">Generated ${esc(dateStr)}  •  ${scouts.length} Scout${scouts.length === 1 ? "" : "s"}  •  Column layout mirrors OA_Election_Eligible_Youth_Import_Template.xlsx</div>
  ${scouts.length === 0
    ? `<p class="empty-msg">No active Scouts First Class or higher are currently missing OA membership.</p>`
    : `<table><thead><tr>${headerCells}</tr></thead><tbody>${rows}</tbody></table>`}
</body>
</html>`;

  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: "domcontentloaded" });
    await page.pdf({
      path: outputPath,
      width: "17in",
      height: "11in",
      margin: { top: "0.3in", bottom: "0.3in", left: "0.3in", right: "0.3in" },
      printBackground: true,
    });
    return outputPath;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

// ═══════════════════════════════ MAIN ENTRY POINT ══════════════════════════
async function generate(inputs, outputDir, options = {}) {
  const { roster: rosterPath, template: templatePath } = inputs;
  if (!rosterPath || !fs.existsSync(rosterPath)) throw new Error("Roster CSV not provided");

  const wantsOalm = options.downloadOalm === true || options.downloadOalm === "true";
  const wantsPdf  = options.downloadPdf === true || options.downloadPdf === "true";
  if (wantsOalm && (!templatePath || !fs.existsSync(templatePath))) {
    throw new Error("OALM Import requires the OALM Import Template (.xlsx) - upload the official OA_Election_Eligible_Youth_Import_Template.xlsx from your lodge/council.");
  }

  const scouts   = loadEligibleScouts(rosterPath);
  const troopName = options.troopName || "BSA Troop";
  const dateStr   = todayLong();
  const ts        = fileTimestamp();

  // Both the HTML view and the PDF mirror the OALM template's own columns
  // when one's available (reading its real header row), falling back to
  // the known-good column list otherwise - so this report still works
  // fully (just without exact template fidelity) when no template has
  // ever been uploaded.
  const templateHeaders = (templatePath && fs.existsSync(templatePath))
    ? readTemplateHeaders(templatePath)
    : TEMPLATE_HEADERS;

  if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });

  const htmlFileName = `OA_Eligible_Scouts_${ts}.html`;
  const htmlPath      = path.join(outputDir, htmlFileName);
  fs.writeFileSync(htmlPath, buildHTML(scouts, troopName, dateStr, templateHeaders), "utf8");

  const output = {
    htmlFileName,
    htmlPath,
    pdfPath: null,
    csvPath: null,
    oalmPath: null,
    stats: { eligibleScouts: scouts.length },
  };

  if (wantsPdf) {
    const pdfFileName = `OA_Eligible_Scouts_${ts}.pdf`;
    output.pdfPath = path.join(outputDir, pdfFileName);
    output.pdfFileName = pdfFileName;
    await buildTemplatePDF(scouts, output.pdfPath, troopName, dateStr, templateHeaders);
  }

  if (wantsOalm) {
    const oalmFileName = `OA_Election_Eligible_Youth_Import_${ts}.xlsx`;
    output.oalmPath = path.join(outputDir, oalmFileName);
    output.oalmFileName = oalmFileName;
    buildOALMWorkbook(templatePath, scouts, output.oalmPath);
  }

  return output;
}

module.exports = { manifest, generate };
