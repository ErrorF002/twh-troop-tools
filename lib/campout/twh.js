"use strict";

/**
 * Reads campout events from TroopWebHost for the Campout Packet.
 *
 * Three pages, all reachable by direct URL with the login session (like the
 * CSV recipes in twh/downloads.js):
 *   - Maintain Events list (Menu_Item_ID 45931): the upcoming events table
 *   - Event detail (Form_ID 259): name, dates, sign-up deadline, description
 *   - Location detail (Form_ID 180): address, website, map coordinates
 *
 * PRIVACY: the event detail page also lists every attendee with balances,
 * medical status and comments. This module never reads that. The extractors
 * below only look at labelled field rows that appear BEFORE the first data
 * grid on the page, so the attendee tables are excluded by construction, and
 * nothing here ever saves page HTML to disk (twh/downloads.js's diagnostics
 * helper does, and must not be used on event pages).
 *
 * The extract* functions run inside the browser (page.evaluate serializes
 * them), so each is fully self-contained. Everything else is plain Node and
 * unit-testable.
 */

const { parseTwhDateTime, toISO } = require("./format");

const BASE_URL = "https://www.troopwebhost.org";
const EVENTS_MENU_ITEM = "45931";
const EVENT_FORM_ID = "259";
const LOCATION_FORM_ID = "180";

const eventsUrl = () => `${BASE_URL}/FormList.aspx?Menu_Item_ID=${EVENTS_MENU_ITEM}&Stack=0`;

function assertNumericId(id) {
  if (!/^\d+$/.test(String(id))) throw new TwhError("BAD_ID", `Not a valid TroopWebHost id: ${id}`);
  return String(id);
}
const eventUrl = (id) =>
  `${BASE_URL}/FormDetail.aspx?Menu_Item_ID=${EVENTS_MENU_ITEM}&Form_ID=${EVENT_FORM_ID}&ID=${assertNumericId(id)}&Stack=2`;
const locationUrl = (id) =>
  `${BASE_URL}/FormDetail.aspx?Menu_Item_ID=${EVENTS_MENU_ITEM}&Form_ID=${LOCATION_FORM_ID}&ID=${assertNumericId(id)}&Stack=3`;

class TwhError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// ═══════════════════════ in-browser extractors ═══════════════════════════
// Self-contained on purpose - see the module comment.

function extractEventList() {
  const norm = (s) => (s || "").replace(/ /g, " ").replace(/\s+/g, " ").trim();
  const headerTexts = (t) => Array.from(t.querySelectorAll("thead th")).map((th) => norm(th.textContent));
  const looksRight = (t) => {
    const h = headerTexts(t);
    return h.includes("Event Type") && h.includes("Event") && h.includes("Start");
  };

  let table = document.getElementById("sortablegrid412");
  if (!table || !looksRight(table)) table = Array.from(document.querySelectorAll("table")).find(looksRight) || null;
  if (!table) return { ok: false };

  const headers = headerTexts(table);
  const col = (name) => headers.indexOf(name);
  const iType = col("Event Type"), iName = col("Event"), iLoc = col("Location");
  const iFrom = col("Departing From"), iStart = col("Start"), iEnd = col("End");

  const rows = [];
  table.querySelectorAll("tbody tr").forEach((tr) => {
    // Some rows carry stray hidden inputs; only <td>s are cells.
    const cells = Array.from(tr.children).filter((el) => el.tagName === "TD");
    if (cells.length < headers.length) return;
    const text = (i) => (i >= 0 && cells[i] ? norm(cells[i].textContent) : "");
    const link = iName >= 0 && cells[iName] ? cells[iName].querySelector("a") : null;
    const src = link ? (link.getAttribute("onclick") || link.getAttribute("href") || "") : "";
    const m = src.match(/[?&]ID=(\d+)/i);
    rows.push({
      id: m ? m[1] : null,
      type: text(iType),
      name: text(iName),
      location: text(iLoc),
      departingFrom: text(iFrom),
      start: text(iStart),
      end: text(iEnd),
    });
  });
  return { ok: true, rows };
}

function extractEventDetail() {
  const norm = (s) => (s || "").replace(/ /g, " ").replace(/\s+/g, " ").trim();
  const wanted = {
    "Event Type": "type",
    "Event Name": "name",
    "Location": "location",
    "Scheduled Start": "start",
    "Scheduled End": "end",
    "Sign-Up Deadline": "signUpDeadline",
    "Tour Permit Submitted?": "tourPermit",
    "Hiking Miles": "hikingMiles",
    "Paddling Miles": "paddlingMiles",
    "Backpacking Miles": "backpackingMiles",
  };

  // Everything after the first data grid is attendee data. Never read it.
  const firstGrid = document.querySelector("table.sortable");
  const beforeGrid = (el) => !firstGrid || !!(firstGrid.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING);

  const fields = {};
  let locationId = null;
  let descriptionHtml = null;

  document.querySelectorAll('tr[id^="DIVENTRY"]').forEach((tr) => {
    if (!beforeGrid(tr)) return;
    const label = tr.querySelector("label.control-label");

    if (!label) {
      // The event description: a label-less row whose cell spans the width.
      const cell = tr.querySelector("td[colspan]");
      const span = cell && cell.querySelector("span.text-left");
      if (span && descriptionHtml === null) descriptionHtml = span.innerHTML;
      return;
    }

    const name = norm(label.textContent.replace(/\*/g, ""));
    const key = wanted[name];
    if (!key) return;
    const span = tr.querySelector("td.text-left span.text-left");
    fields[key] = span ? norm(span.textContent) : "";

    if (key === "location") {
      const a = tr.querySelector("a");
      const src = a ? (a.getAttribute("onclick") || a.getAttribute("href") || "") : "";
      const m = src.match(/[?&]ID=(\d+)/i);
      if (m) locationId = m[1];
    }
  });

  if (!fields.name) return { ok: false };
  return { ok: true, fields, locationId, descriptionHtml };
}

function extractLocation() {
  const norm = (s) => (s || "").replace(/ /g, " ").replace(/[ \t]+/g, " ").trim();
  const fields = {};
  let last = "";

  document.querySelectorAll("tr").forEach((tr) => {
    const label = tr.querySelector("label.control-label");
    if (!label) return;
    let name = norm(label.textContent.replace(/\*/g, ""));
    if (!name) name = last ? `${last} 2` : ""; else last = name;
    if (!name) return;

    // Hidden ENTRY inputs hold the exact stored values (including newlines);
    // fall back to the displayed text.
    const hidden = Array.from(tr.querySelectorAll('input[type="hidden"][name^="ENTRY"]')).map((i) => i.value);
    const shown = Array.from(tr.querySelectorAll("span.text-left")).map((s) => s.textContent);
    fields[name] = (hidden.length ? hidden : shown).map(norm);
  });

  if (!fields["Location Name"]) return { ok: false };
  return { ok: true, fields };
}

// ═══════════════════════════ normalization ═══════════════════════════════

/** "TBD Enchanted Rock Climbing" / "Pioneering/Geology Campout." -> tidy display name. */
function cleanEventName(name) {
  return String(name || "")
    .replace(/^\s*(tbd|tba)\b[\s:-]*/i, "")
    .replace(/[.\s]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeEventRow(row) {
  const start = parseTwhDateTime(row.start);
  const end = parseTwhDateTime(row.end);
  if (!row.id || !start) return null;
  return {
    id: String(row.id),
    type: row.type,
    name: cleanEventName(row.name) || row.type,
    locationName: row.location || "",
    startISO: start.iso,
    startMinutes: start.minutes,
    endISO: (end || start).iso,
    endMinutes: end ? end.minutes : null,
  };
}

const isCampout = (event) => String(event.type).trim().toLowerCase() === "campout";

/** The next `limit` campouts that haven't ended yet, soonest first. */
function pickUpcomingCampouts(rows, { now = new Date(), limit = 3 } = {}) {
  const today = toISO({ y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() });
  return rows
    .map(normalizeEventRow)
    .filter(Boolean)
    .filter(isCampout)
    .filter((e) => e.endISO >= today)
    .sort((a, b) => (a.startISO < b.startISO ? -1 : a.startISO > b.startISO ? 1 : (a.startMinutes || 0) - (b.startMinutes || 0)))
    .slice(0, limit);
}

/** Description HTML -> plain-text paragraphs (also used to prefill the notes box). */
function htmlToParagraphs(html) {
  if (!html) return [];
  const decode = (s) => s
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));

  const text = decode(
    String(html)
      .replace(/\r/g, "")
      .replace(/<\s*br\s*\/?>/gi, "\n")
      .replace(/<\/\s*(p|div|h[1-6]|ul|ol|table|tr)\s*>/gi, "\n\n")
      .replace(/<\s*li[^>]*>/gi, "\n• ")
      .replace(/<\/\s*li\s*>/gi, "\n")
      .replace(/<[^>]+>/g, "")
  );

  return text
    .split(/\n\s*\n/)
    .map((p) => p.split("\n").map((l) => l.trim()).filter(Boolean).join("\n"))
    .filter(Boolean);
}

function normalizeEventDetail(raw) {
  const f = raw.fields || {};
  const start = parseTwhDateTime(f.start);
  const end = parseTwhDateTime(f.end);
  const deadline = parseTwhDateTime(f.signUpDeadline);
  return {
    name: cleanEventName(f.name),
    rawName: f.name || "",
    type: f.type || "",
    locationName: f.location || "",
    locationId: raw.locationId || null,
    startISO: start ? start.iso : null,
    startMinutes: start ? start.minutes : null,
    endISO: end ? end.iso : (start ? start.iso : null),
    endMinutes: end ? end.minutes : null,
    signUpDeadlineISO: deadline ? deadline.iso : null,
    tourPermitSubmitted: /^y/i.test(f.tourPermit || ""),
    notes: htmlToParagraphs(raw.descriptionHtml),
  };
}

/** "30.06, -99.42" -> { lat, lon } or null. */
function parseCoordinates(text) {
  const m = /(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)/.exec(String(text || ""));
  if (!m) return null;
  const lat = Number(m[1]), lon = Number(m[2]);
  if (!(lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180)) return null;
  return { lat, lon };
}

function normalizeLocation(raw) {
  const f = raw.fields || {};
  const first = (k) => (f[k] && f[k][0] ? f[k][0] : "");
  const csz = f["City, State - Zip"] || [];
  const coords = parseCoordinates(first("Map"));
  return {
    name: first("Location Name"),
    description: first("Description"),
    website: first("Web Site"),
    phone: first("Telephone Number"),
    address: {
      line1: first("Address"),
      line2: first("Address 2"),
      city: csz[0] || "",
      state: csz[1] || "",
      zip: csz[2] || "",
    },
    lat: coords ? coords.lat : null,
    lon: coords ? coords.lon : null,
  };
}

// ═════════════════════════════ fetching ══════════════════════════════════

// TroopWebHost is driven through one shared browser page, so concurrent
// requests (or a Refresh Data pull) must not interleave navigations.
let chain = Promise.resolve();
function withLock(fn) {
  const run = chain.then(() => fn());
  chain = run.catch(() => {});
  return run;
}

async function open(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
}

/** Called when an extractor found nothing: was it the login, or did the layout change? */
async function explainFailure(page, what) {
  let signedIn = false;
  try {
    for (const frame of page.frames()) {
      if (await frame.locator('a[href*="logoff" i], a:has-text("Log Off")').count() > 0) { signedIn = true; break; }
    }
  } catch { /* fall through */ }
  if (!signedIn) {
    return new TwhError("NOT_LOGGED_IN", "Not signed in to TroopWebHost. Connect from the dashboard and try again.");
  }
  return new TwhError("LAYOUT", `Couldn't read the ${what} from TroopWebHost - its page layout may have changed. You can still enter the details by hand.`);
}

function fetchUpcomingCampouts(page, { limit = 3, now = new Date() } = {}) {
  return withLock(async () => {
    await open(page, eventsUrl());
    const raw = await page.evaluate(extractEventList);
    if (!raw || !raw.ok) throw await explainFailure(page, "event list");
    return pickUpcomingCampouts(raw.rows, { now, limit });
  });
}

/** Event + its location, as one bundle. The location is best-effort. */
function fetchEventBundle(page, eventId) {
  return withLock(async () => {
    await open(page, eventUrl(eventId));
    const rawEvent = await page.evaluate(extractEventDetail);
    if (!rawEvent || !rawEvent.ok) throw await explainFailure(page, "event");
    const event = normalizeEventDetail(rawEvent);

    let location = null;
    let locationError = null;
    if (event.locationId) {
      try {
        await open(page, locationUrl(event.locationId));
        const rawLoc = await page.evaluate(extractLocation);
        if (rawLoc && rawLoc.ok) location = normalizeLocation(rawLoc);
        else locationError = "Couldn't read the location page.";
      } catch (err) {
        locationError = err.message;
      }
    }
    return { event: { id: String(eventId), ...event }, location, locationError };
  });
}

module.exports = {
  TwhError,
  eventsUrl, eventUrl, locationUrl,
  extractEventList, extractEventDetail, extractLocation,
  cleanEventName, normalizeEventRow, pickUpcomingCampouts, isCampout,
  htmlToParagraphs, normalizeEventDetail, normalizeLocation, parseCoordinates,
  fetchUpcomingCampouts, fetchEventBundle,
};
