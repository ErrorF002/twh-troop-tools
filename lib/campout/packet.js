"use strict";

const { buildPacking } = require("./packing");
const { resolveLibrary } = require("./library");
const { buildSchedule } = require("./schedule");
const {
  parseISODate, daysBetween, fmtMD, compactDate,
  parseTimeOfDay, fmtTimeOfDay, roundUpTo,
} = require("./format");

/**
 * Turns the Campout Packet form input into one structured model:
 *
 *   { meta, summary, cancellation, details, schedule, packing, warnings }
 *
 * Both renderers (the Word doc and the TroopWebHost copy-paste block) read
 * that model, so they can never disagree. Pure and deterministic - no network,
 * no clock (pass `now`).
 */

const str = (v) => (v === undefined || v === null ? "" : String(v)).trim();

function num(v) {
  if (v === undefined || v === null || String(v).trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Textarea or array -> trimmed non-empty lines. */
function lines(v) {
  const list = Array.isArray(v) ? v : String(v === undefined || v === null ? "" : v).split(/\r?\n/);
  return list.map((l) => String(l).trim()).filter(Boolean);
}

/** Textarea -> paragraphs separated by blank lines. */
function paragraphs(v) {
  if (Array.isArray(v)) return v.map(str).filter(Boolean);
  return String(v === undefined || v === null ? "" : v)
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join(" "))
    .filter(Boolean);
}

function fail(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

const dedupe = (list) => [...new Set(list)];

// ───────────────────────────── map links ─────────────────────────────────

function mapUrl({ lat, lon, address, name }) {
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    return `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`;
  }
  const q = address || name;
  return q ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}` : "";
}

/**
 * Google Maps driving directions from the meeting place to the campsite - the
 * link the leader opens to read the drive time.
 */
function directionsUrl(origin, dest) {
  const point = (p) => (p && Number.isFinite(p.lat) && Number.isFinite(p.lon)
    ? `${p.lat},${p.lon}`
    : (p && p.text ? p.text : ""));
  const from = point(origin), to = point(dest);
  if (!from || !to) return "";
  return `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(from)}&destination=${encodeURIComponent(to)}&travelmode=driving`;
}

/** { line1, line2, city, state, zip } -> "3480 Park Rd 4 W, Burnet, TX 78611" */
function formatAddress(a) {
  if (!a) return "";
  const cityLine = [a.city, [a.state, a.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return [a.line1, a.line2, cityLine].filter(Boolean).join(", ");
}

// ───────────────────────────── input ─────────────────────────────────────

function normalizeInput(raw, cfg, library) {
  const startISO = str(raw.startDate);
  const endISO = str(raw.endDate) || startISO;
  if (!str(raw.eventName)) throw fail("An event name is required.");
  if (!parseISODate(startISO)) throw fail("A valid start date is required.");
  if (!parseISODate(endISO)) throw fail("The end date isn't valid.");
  if (daysBetween(startISO, endISO) < 0) throw fail("The end date is before the start date.");

  const activityIds = (Array.isArray(raw.activities) ? raw.activities : [])
    .filter((id) => Object.prototype.hasOwnProperty.call(library.activities, id));

  const burn = str(raw.burnBan);

  return {
    eventName: str(raw.eventName),
    startISO,
    endISO,
    musterTime: str(raw.musterTime) || cfg.musterTime,
    departTime: str(raw.departTime) || cfg.departTime,
    returnTime: str(raw.returnTime),
    locationName: str(raw.locationName),
    address: str(raw.locationAddress),
    lat: num(raw.lat),
    lon: num(raw.lon),
    driveMinutes: num(raw.driveMinutes),
    etaOverride: str(raw.eta),
    campsites: str(raw.campsites),
    gateCode: str(raw.gateCode),
    food: str(raw.food),
    dressCode: str(raw.dressCode) || cfg.dressCode,
    burnBan: ["yes", "no"].includes(burn) ? burn : "unknown",
    activityIds,
    weatherText: str(raw.weatherText),
    // Only web links: this ends up as a clickable link in the doc and preview.
    forecastUrl: /^https?:\/\//i.test(str(raw.forecastUrl)) ? str(raw.forecastUrl) : "",
    weatherHighF: num(raw.weatherHighF),
    weatherLowF: num(raw.weatherLowF),
    notes: paragraphs(raw.notes),
    // undefined = "use the activities' defaults"; a string (even empty) is the user's own list.
    saturdayItems: raw.saturdayItems === undefined || raw.saturdayItems === null ? null : lines(raw.saturdayItems),
    extraOuting: lines(raw.extraOuting),
    extraPacking: lines(raw.extraPacking),
    removePacking: lines(raw.removePacking),
    venueWarnings: lines(raw.venueWarnings),
  };
}

// ───────────────────────────── builder ───────────────────────────────────

/**
 * @param {object} raw   form fields (see normalizeInput)
 * @param {object} cfg   settings.campout
 * @param {object} [opts]
 * @param {Date}   [opts.now]      stamps the "As of" date on the weather line
 * @param {object} [opts.library]  the packing library (defaults + the leader's edits)
 */
function buildPacket(raw, cfg, opts = {}) {
  const now = opts.now || new Date();
  const c = { ...cfg };
  const library = opts.library || resolveLibrary({});
  const inp = normalizeInput(raw || {}, c, library);
  const warnings = [];

  const acts = inp.activityIds.map((id) => library.activities[id]);
  const nights = daysBetween(inp.startISO, inp.endISO);
  const place = c.musterName || "meeting location";
  const chat = c.chatApp || "the troop group chat";
  if (!c.musterName) warnings.push("No meeting place is set in Campout settings, so the packet says \"meeting location\".");

  // Times ────────────────────────────────────────────────────────────────
  const departMins = parseTimeOfDay(inp.departTime);
  let eta = "TBD";
  if (inp.etaOverride) {
    eta = inp.etaOverride;
  } else if (inp.driveMinutes !== null && departMins !== null) {
    eta = fmtTimeOfDay(roundUpTo(departMins + inp.driveMinutes, 15));
  } else {
    warnings.push("No drive time entered, so the ETA shows TBD.");
  }
  const returnTime = inp.returnTime || "TBD";
  if (!inp.returnTime) warnings.push("No return time entered - it shows TBD.");

  // Location ─────────────────────────────────────────────────────────────
  const locName = inp.locationName || "TBD";
  const link = mapUrl({ lat: inp.lat, lon: inp.lon, address: inp.address, name: inp.locationName });
  if (!inp.locationName) warnings.push("No destination is entered.");
  if (!inp.campsites) warnings.push("No campsites entered - the packet says TBD.");

  // Food ─────────────────────────────────────────────────────────────────
  const food = inp.food || (acts.map((a) => a.food).find(Boolean)) || "Patrol cooking";

  // Weather ──────────────────────────────────────────────────────────────
  const asOf = fmtMD(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`);
  const weatherParts = [];
  if (inp.weatherText) weatherParts.push({ text: `As of ${asOf}: ${inp.weatherText} ` });
  else weatherParts.push({ text: `As of ${asOf}: ` });
  if (inp.forecastUrl) weatherParts.push({ text: "Click here for an updated forecast", href: inp.forecastUrl });
  if (!inp.weatherText && !inp.forecastUrl) warnings.push("No weather information was added.");

  // Summary ──────────────────────────────────────────────────────────────
  const summary = [];
  summary.push({
    label: "Departure",
    parts: [{ text: `${fmtMD(inp.startISO)} Meet ${inp.musterTime} and leave ${inp.departTime} at the ${place}.` }],
  });
  const destParts = [{ text: `ETA ${eta} ` }];
  if (link) destParts.push({ text: locName, href: link });
  else destParts.push({ text: locName });
  if (inp.address) destParts.push({ text: ` ${inp.address}` });
  summary.push({ label: "Destination", parts: destParts });
  summary.push({ label: null, parts: [{ text: `Campsites for our Troop are ${inp.campsites || "TBD"}` }] });
  if (inp.gateCode) summary.push({ label: null, parts: [{ text: `Gate Code - ${inp.gateCode}` }] });
  inp.venueWarnings.forEach((w) => summary.push({ label: null, parts: [{ text: "WARNING ", bold: true }, { text: w }] }));
  summary.push({
    label: "Return",
    parts: [{ text: `${fmtMD(inp.endISO)} ${returnTime === "TBD" ? "TBD" : `~${returnTime}`} ${place}. Keep an eye on ${chat} as return times can change.` }],
  });
  summary.push({ label: "Dress Code", parts: [{ text: inp.dressCode }] });
  summary.push({ label: "Weather", parts: weatherParts });
  summary.push({ label: "Food", parts: [{ text: food }] });

  // Details ──────────────────────────────────────────────────────────────
  const etaMins = parseTimeOfDay(eta);
  const intro = [/camp\s*-?out/i.test(inp.eventName) ? `This is the ${inp.eventName}.` : `This is the ${inp.eventName} campout.`];
  if (etaMins !== null && etaMins >= 20 * 60) {
    intro.push("Everyone should have adequate personal lighting (headlamp recommended) as we will be arriving at camp after dark.");
  }
  let activitySentences = dedupe(acts.flatMap((a) => a.details || []));
  // The boards-of-review sentence already covers "bring your books"; don't say it twice.
  if (activitySentences.some((s) => /that needs sign off/.test(s))) {
    activitySentences = activitySentences.filter((s) => s !== "Scouts should bring their scout books and merit badge material.");
  }
  activitySentences.forEach((s) => intro.push(s));
  const outing = dedupe([...acts.flatMap((a) => a.outing || []), ...inp.extraOuting]);
  const details = {
    paragraphs: [intro.join(" "), ...inp.notes],
    outing,
  };

  // Schedule ─────────────────────────────────────────────────────────────
  const activityItems = inp.saturdayItems !== null
    ? inp.saturdayItems
    : dedupe(acts.flatMap((a) => a.saturday || []));
  const schedule = buildSchedule({
    startISO: inp.startISO,
    endISO: inp.endISO,
    musterTime: inp.musterTime,
    departTime: inp.departTime,
    eta,
    returnTime,
    quietTime: c.quietTime,
    musterShort: c.musterShort,
    chatApp: c.chatApp,
    activityItems,
    burnBan: inp.burnBan,
  });

  // Packing ──────────────────────────────────────────────────────────────
  const packing = buildPacking({
    activityIds: inp.activityIds,
    nights,
    library,
    weather: { highF: inp.weatherHighF === null ? undefined : inp.weatherHighF, lowF: inp.weatherLowF === null ? undefined : inp.weatherLowF },
    extraItems: inp.extraPacking,
    removeItems: inp.removePacking,
  });

  const filenameName = inp.eventName.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
  return {
    meta: {
      title: inp.eventName,
      startISO: inp.startISO,
      endISO: inp.endISO,
      nights,
      dateRange: inp.startISO === inp.endISO ? fmtMD(inp.startISO) : `${fmtMD(inp.startISO)} - ${fmtMD(inp.endISO)}`,
      filename: `${compactDate(inp.startISO)} ${filenameName} - Packing List.docx`,
    },
    summary,
    cancellation: c.cancellationPolicy,
    details,
    schedule,
    packing,
    warnings,
  };
}

module.exports = { buildPacket, normalizeInput, mapUrl, directionsUrl, formatAddress };
