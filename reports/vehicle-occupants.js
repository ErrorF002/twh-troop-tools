/**
 * Texas Parks Vehicle Occupant List
 *
 * Input is a TroopWebHost "Calendar" event export PDF (page 1: the driver
 * roster with vehicle info; following pages: the full attendee roster,
 * grouped Scout/Adult). Output is one vehicle-occupancy block per driver,
 * styled after the Texas Parks & Wildlife "State Park Occupant List" form,
 * with the troop's Scouts/adults distributed into open seats.
 *
 * Drivers are matched against the attendee roster by exact "Last, First"
 * string - TWH prints the same name format in both tables (confirmed
 * against real exports). A driver already occupies a seat in their own
 * vehicle, so they're excluded from the pool of people needing a ride.
 */
const fs = require("fs");
const path = require("path");
const { loadDocument, getPageItems, itemsToLines } = require("../shared/pdf-text");
const { formatDisplayName } = require("../shared/name-normalize");

function fileTimestamp() {
  const now = new Date();
  const pad = n => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
}

// ═══════════════════════════════ MANIFEST ═══════════════════════════════
const manifest = {
  id: "vehicle-occupants",
  name: "Texas Parks Vehicle Occupant List",
  description: "Fills out a Texas State Parks vehicle occupant list for park check-in from a TroopWebHost Calendar event export - lists each driver's vehicle and distributes attending Scouts/adults across open seats.",
  icon: "🚗",
  outputType: "html",
  inputs: [
    {
      key: "calendar",
      label: "Calendar Event PDF",
      hint: "TroopWebHost: open the event, export/print to PDF (driver roster + attendee list)",
      required: true,
      twhReport: null,
      accept: ".pdf",
    },
  ],
  options: [
    {
      key: "tsppNumber", label: "Texas State Parks Pass Number (TSPP#)", type: "text",
      placeholder: "e.g. 12345678",
    },
    {
      key: "siteNumbers", label: "Campsite(s)", type: "text",
      placeholder: "e.g. 12, 13, 14",
    },
    { key: "downloadPdf", label: "Also download PDF", type: "checkbox", default: false },
  ],
};

// ═══════════════════════════════ PDF PARSING ═════════════════════════════
// Column x-boundaries (PDF points) for the page-1 driver table, calibrated
// against real TroopWebHost Calendar exports. The table has no ruling
// lines, so columns can only be told apart by where each cell's text
// actually starts - body text is left-anchored well left of where its own
// header label sits, which is why these don't match the header positions.
// If TWH ever changes this export's layout, these will need recalibrating
// the same way the Menu_Item_IDs in twh/downloads.js did.
const DRIVER_COLS = [
  { key: "driver",    min: -Infinity, max: 170 },
  { key: "attending", min: 170,       max: 260 },
  { key: "syt",       min: 260,       max: 305 },
  { key: "direction", min: 305,       max: 400 },
  { key: "seats",     min: 400,       max: 424 },
  { key: "vehicle",   min: 424,       max: 550 },
  { key: "comment",   min: 550,       max: Infinity },
];
function driverColumnFor(x) {
  return DRIVER_COLS.find(c => x >= c.min && x < c.max).key;
}

async function parseEventHeader(doc) {
  const items = await getPageItems(doc, 1);
  const lines = itemsToLines(items).map(l => l.text);
  const find = re => { const m = lines.map(l => l.match(re)).find(Boolean); return m ? m[1].trim() : ""; };
  return {
    eventName: lines.find(l => l && !/^Scheduled|^Departing|^Location|^Event Leaders|^Total Attending/.test(l)) || "",
    start: find(/Scheduled Start:\s*(.+)/),
    end: find(/Scheduled End:\s*(.+)/),
    location: find(/Location:\s*(.+)/),
  };
}

async function parseDrivers(doc) {
  const items = await getPageItems(doc, 1);

  // Row anchors: items in the Driver column that look like "Lastname,"
  const anchors = items
    .filter(it => it.x < 170 && /,$/.test(it.str.trim()))
    .map(it => it.y)
    .sort((a, b) => b - a);
  if (anchors.length === 0) return [];

  // The table has no closing rule either - stop each row's capture at the
  // "Total Seats Driving ... Event:" summary line so it doesn't bleed into
  // the last driver's row.
  const footerCandidates = items.filter(it => it.str.trim() === "Total" && it.y < anchors[anchors.length - 1]);
  const footerY = footerCandidates.length ? Math.max(...footerCandidates.map(i => i.y)) : -Infinity;

  const drivers = [];
  for (let i = 0; i < anchors.length; i++) {
    const topY = anchors[i];
    const bottomY = i + 1 < anchors.length ? anchors[i + 1] : footerY;
    const rowItems = items.filter(it => it.y <= topY + 1 && it.y > bottomY + 1);

    const byCol = {};
    for (const it of rowItems) {
      const col = driverColumnFor(it.x);
      (byCol[col] || (byCol[col] = [])).push(it);
    }
    const colLines = key => itemsToLines(byCol[key] || []).map(l => l.text);

    const vehicleLines = colLines("vehicle");
    drivers.push({
      name: colLines("driver").join(" ").replace(/\s+/g, " ").trim(),
      attending: colLines("attending").join("").trim().toUpperCase(),
      direction: colLines("direction").join(" ").trim(),
      totalSeats: parseInt(colLines("seats").join(""), 10) || 0,
      vehicleDescriptor: vehicleLines[0] || "",
      licensePlate: vehicleLines[1] || "",
    });
  }
  return drivers;
}

async function parseAttendees(doc) {
  const attendees = [];
  let section = null;
  // Name, optional age, then Permission (Yes/No). Permission often runs
  // straight into the next column's text with no space when Additional
  // Guests/Telephone is blank (e.g. "NoDiet:"), so the boundary after
  // Yes/No is "not a lowercase letter" rather than a strict word break.
  const nameRowRe = /^([A-Za-z][A-Za-z'.-]+(?:,\s*[A-Za-z][A-Za-z'.\s-]*)?)\s+(?:(\d{1,2})\s+)?(Yes|No)(?=[^a-z]|$)/;

  for (let p = 2; p <= doc.numPages; p++) {
    const items = await getPageItems(doc, p);
    const lines = itemsToLines(items).map(l => l.text).filter(Boolean);
    for (const line of lines) {
      if (line === "Scout" || line === "Adult") { section = line; continue; }
      const m = line.match(nameRowRe);
      if (m) attendees.push({ name: m[1].trim(), age: m[2] ? parseInt(m[2], 10) : null, section });
    }
  }
  return attendees;
}

async function parseCalendarPdf(pdfBuffer) {
  const doc = await loadDocument(pdfBuffer);
  const [header, drivers, attendees] = await Promise.all([
    parseEventHeader(doc),
    parseDrivers(doc),
    parseAttendees(doc),
  ]);
  if (drivers.length === 0) throw new Error("Could not find the driver table on page 1 - make sure this is a TroopWebHost Calendar event PDF export");
  if (attendees.length === 0) throw new Error("Could not find the attendee roster - make sure this is a TroopWebHost Calendar event PDF export");
  return { header, drivers, attendees };
}

// ═══════════════════════════════ SEAT ASSIGNMENT ═════════════════════════
// 13+ is the state park's own age bracket (not a BSA membership category) -
// Scouts 13 and up count as "Adults" for occupancy purposes. Everyone in
// the roster's Adult section is, by definition, well past that line even
// on rows where TWH left the age blank.
function ageBracket(person) {
  if (person.section === "Adult") return "13+";
  return (person.age != null && person.age >= 13) ? "13+" : "12-";
}

function assignSeats(drivers, attendees) {
  const attendingDrivers = drivers.filter(d => d.attending === "Y");
  const driverNames = new Set(attendingDrivers.map(d => d.name));

  const pool = attendees.filter(a => !driverNames.has(a.name));

  const vehicles = attendingDrivers.map(d => {
    const goingTo = /^(to|both)$/i.test(d.direction.trim());
    return {
      ...d,
      goingTo,
      remainingSeats: goingTo ? Math.max(0, d.totalSeats - 1) : 0,
      passengers: [],
    };
  });

  const unassigned = [];
  for (const person of pool) {
    const vehicle = vehicles.find(v => v.goingTo && v.remainingSeats > 0);
    if (!vehicle) { unassigned.push(person); continue; }
    vehicle.passengers.push(person);
    vehicle.remainingSeats--;
  }

  const entries = vehicles.map(v => {
    // +1 for the driver, who is always an adult by BSA policy.
    const adults = v.passengers.filter(p => ageBracket(p) === "13+").length + 1;
    const kids   = v.passengers.filter(p => ageBracket(p) === "12-").length;
    return {
      name: formatDisplayName(v.name),
      totalSeats: v.totalSeats,
      vehicleDescriptor: v.vehicleDescriptor,
      licensePlate: v.licensePlate,
      adults,
      kids,
      seatsUsed: adults + kids,
    };
  });

  return {
    entries,
    unassigned: unassigned.map(p => ({ name: formatDisplayName(p.name), age: p.age, bracket: ageBracket(p) })),
    totalPeople: attendees.length,
    totalVehicles: entries.length,
  };
}

// ═══════════════════════════════ HTML GENERATION ═════════════════════════
function esc(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function blankOr(value) {
  return value ? { cls: "", html: esc(value) } : { cls: " blank", html: "" };
}

function vehicleBlock(entry, { tsppNumber, siteNumbers }) {
  const overCapacity = entry.seatsUsed > entry.totalSeats;
  const site = blankOr(siteNumbers);
  const tsppr = blankOr(tsppNumber);

  return `
  <div class="vehicle-block${overCapacity ? " over-capacity" : ""}">
    <div class="form-row">
      <div class="field field-wide">
        <span class="field-label">Occupant:</span>
        <span class="field-value">${esc(entry.name)}</span>
      </div>
      <div class="field field-narrow">
        <span class="field-label">Site#:</span>
        <span class="field-value${site.cls}">${site.html}</span>
      </div>
    </div>
    <div class="form-row">
      <div class="field field-wide">
        <span class="field-label">No. of Occupants:</span>
        <span class="field-sublabel">Adults(13+)</span>
        <span class="field-value">${entry.adults}</span>
        <span class="field-sublabel">12 &amp; Under</span>
        <span class="field-value">${entry.kids}</span>
      </div>
      <div class="field field-narrow">
        <span class="field-label">TSPP#:</span>
        <span class="field-value${tsppr.cls}">${tsppr.html}</span>
      </div>
    </div>
    <div class="form-row">
      <div class="field field-wide">
        <span class="field-label">License Plate:</span>
        <span class="field-value">${esc(entry.licensePlate)}</span>
      </div>
      <div class="field field-narrow">
        <span class="field-label">Vehicle Make / Model:</span>
        <span class="field-value">${esc(entry.vehicleDescriptor)}</span>
      </div>
    </div>
    <div class="form-row">
      <div class="field field-wide">
        <span class="field-label">Trailer Plate:</span>
        <span class="field-value blank"></span>
      </div>
      <div class="field field-narrow">
        <span class="field-label">Trailer Make / Model:</span>
        <span class="field-value blank"></span>
      </div>
    </div>
    ${overCapacity ? `<div class="warn-inline">seats used (${entry.seatsUsed}) exceed the vehicle's total seats (${entry.totalSeats}) - double check before finalizing</div>` : ""}
  </div>`;
}

function buildHTML({ header, seating, troopName, dateStr, tsppNumber, siteNumbers }) {
  const label = troopName ? `${esc(troopName)} — ` : "";
  const unassignedSection = seating.unassigned.length ? `
    <div class="section warn-section">
      <div class="section-header">⚠ Needs a Ride (${seating.unassigned.length})</div>
      <p class="section-note">These attendees didn't fit in an available seat on a vehicle going to the event. Arrange additional transportation or reassign seats before finalizing.</p>
      <ul class="unassigned-list">
        ${seating.unassigned.map(p => `<li>${esc(p.name)}${p.age != null ? ` (${p.age})` : ""} — ${p.bracket === "13+" ? "Adult (13+)" : "12 & Under"}</li>`).join("")}
      </ul>
    </div>` : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${label}Texas Parks Vehicle Occupant List — ${esc(dateStr)}</title>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: #FAF7F0;
    color: #1C2340;
    padding: 2rem;
    max-width: 900px;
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
  .report-header h1 { font-size: 1.5rem; font-weight: 800; letter-spacing: 0.5px; }
  .report-meta { font-size: 0.9rem; color: #E8DCC0; margin-top: 0.3rem; font-style: italic; }
  .event-summary {
    display: flex; flex-wrap: wrap; gap: 1.5rem;
    background: #fff; border: 1px solid #D7CDB5; border-radius: 8px;
    padding: 0.85rem 1.25rem; margin-bottom: 1.5rem; font-size: 0.9rem;
  }
  .event-summary strong { color: #2A3A1F; }
  .vehicle-block {
    background: #fff; border: 1px solid #2A3A1F; border-radius: 8px;
    padding: 1rem 1.25rem; margin-bottom: 1.25rem;
    box-shadow: 0 1px 4px rgba(0,0,0,0.06);
  }
  .vehicle-block.over-capacity { border-color: #C0392B; }
  .form-row {
    display: flex; gap: 1.5rem; padding: 0.4rem 0;
    border-bottom: 1px solid #EDE8DC;
  }
  .form-row:last-of-type { border-bottom: none; }
  .field { display: flex; align-items: baseline; gap: 0.4rem; flex-wrap: wrap; }
  .field-wide { flex: 1.4; }
  .field-narrow { flex: 1; }
  .field-label { font-weight: 700; font-size: 0.82rem; color: #2A3A1F; white-space: nowrap; }
  .field-sublabel { font-size: 0.8rem; color: #4A5568; margin-left: 0.5rem; }
  .field-value { font-size: 0.92rem; }
  .field-value.blank { display: inline-block; min-width: 6rem; border-bottom: 1px solid #C7A975; }
  .warn-inline { color: #C0392B; font-weight: 700; font-size: 0.8rem; margin-top: 0.6rem; padding-top: 0.6rem; border-top: 1px dashed #D7CDB5; }
  .section { background: #fff; border: 1px solid #D7CDB5; border-radius: 10px; margin-top: 1.5rem; overflow: hidden; }
  .warn-section { border-color: #C0392B; }
  .section-header { padding: 0.85rem 1.25rem; background: #FDECEA; color: #C0392B; font-weight: 700; border-bottom: 1px solid #E8B4AE; }
  .section-note { padding: 0.75rem 1.25rem 0; font-size: 0.85rem; color: #4A5568; font-style: italic; }
  .unassigned-list { padding: 0.5rem 1.25rem 1rem 2.5rem; font-size: 0.9rem; }
  .report-footer { text-align: center; font-size: 0.8rem; color: #9A7E4E; margin-top: 2rem; padding-top: 1rem; border-top: 1px solid #D7CDB5; }
  @media print {
    body { background: #fff; padding: 1rem; }
    .report-header { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .vehicle-block { break-inside: avoid; }
    .section-header { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
</style>
</head>
<body>
<div class="report-header">
  <h1>🚗 ${label}Texas Parks Vehicle Occupant List</h1>
  <div class="report-meta">Generated ${esc(dateStr)} • ${seating.totalVehicles} vehicles • ${seating.totalPeople} attendees</div>
</div>

<div class="event-summary">
  ${header.eventName ? `<div><strong>Event:</strong> ${esc(header.eventName)}</div>` : ""}
  ${header.location ? `<div><strong>Location:</strong> ${esc(header.location)}</div>` : ""}
  ${header.start ? `<div><strong>Start:</strong> ${esc(header.start)}</div>` : ""}
  ${header.end ? `<div><strong>End:</strong> ${esc(header.end)}</div>` : ""}
</div>

${seating.entries.map(e => vehicleBlock(e, { tsppNumber, siteNumbers })).join("")}
${unassignedSection}

<div class="report-footer">
  ${label}Texas Parks Vehicle Occupant List • ${esc(dateStr)}${(!siteNumbers || !tsppNumber) ? ` • ${[!siteNumbers && "Site#", !tsppNumber && "TSPP#"].filter(Boolean).join(" and ")} left blank for manual entry` : ""}
</div>
</body>
</html>`;
}

// ═══════════════════════════════ PDF GENERATION ══════════════════════════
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
      margin: { top: "0.75in", bottom: "0.75in", left: "0.75in", right: "0.75in" },
      printBackground: true,
    });
    return pdfPath;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

// ═══════════════════════════════ MAIN ENTRY POINT ════════════════════════
async function generate(inputs, outputDir, options = {}) {
  const { calendar: pdfPath } = inputs;
  if (!pdfPath || !fs.existsSync(pdfPath)) throw new Error("Calendar event PDF not provided");

  const pdfBuffer = fs.readFileSync(pdfPath);
  const { header, drivers, attendees } = await parseCalendarPdf(pdfBuffer);
  const seating = assignSeats(drivers, attendees);

  const troopName = options.troopName || "";
  const dateStr = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
  const ts = fileTimestamp();

  if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });

  const htmlFileName = `Texas_Parks_Vehicle_Occupant_List_${ts}.html`;
  const htmlPath = path.join(outputDir, htmlFileName);
  const tsppNumber = (options.tsppNumber || "").trim();
  const siteNumbers = (options.siteNumbers || "").trim();
  fs.writeFileSync(htmlPath, buildHTML({ header, seating, troopName, dateStr, tsppNumber, siteNumbers }), "utf8");

  const output = {
    htmlFileName,
    htmlPath,
    pdfPath: null,
    stats: {
      vehicles: seating.totalVehicles,
      totalAttendees: seating.totalPeople,
      unassigned: seating.unassigned.length,
    },
  };

  if (options.downloadPdf === true || options.downloadPdf === "true") {
    output.pdfPath = await buildPDF(htmlPath);
    output.pdfFileName = path.basename(output.pdfPath);
  }

  return output;
}

module.exports = { manifest, generate };
