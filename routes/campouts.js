"use strict";

/**
 * Troop Tools - Campout Packet routes.
 *
 * Mounted at /api/campouts (the page itself is public/campouts.html):
 *
 *   GET  /status          settings + activity catalog + TroopWebHost connection
 *   GET  /events          the next 3 campouts from TroopWebHost
 *   GET  /events/:id      one event + its location, ready to prefill the form
 *   POST /weather         typical weather for the event dates + forecast link
 *   POST /resolve-link    a pasted Google Maps link (or "lat, lon") -> coordinates
 *   POST /drive-time      estimated drive minutes from the meeting place
 *   POST /directions      Google Maps directions link from the meeting place
 *   POST /preview         the TroopWebHost copy-paste block (HTML + text) and
 *                         the packing list for on-screen preview
 *   POST /docx            the Word document (download)
 *   POST /save            the Word document, written into the save folder
 *   GET  /save-folders    Google Drive folders found on this computer
 *   GET/PUT/DELETE /library/...   the editable packing list library
 *
 * TroopWebHost data touched here is event and location fields only - never
 * attendees, balances or medical info. See lib/campout/twh.js.
 */

const express = require("express");
const settings = require("../settings");
const twhSession = require("../twh/session");
const campout = require("../lib/campout");
const { fmtTimeOfDay } = require("../lib/campout/format");

const router = express.Router();
const venueStore = campout.venues.createStore(settings.getDataDir());
const libraryStore = campout.library.createLibraryStore(settings.getDataDir());

const cfg = () => settings.load().campout;
// The packing library: built-in defaults plus the leader's edits, read fresh
// each time so an edit applies to the very next packet.
const currentLibrary = () => campout.library.resolveLibrary(libraryStore.load());

function musterPoint() {
  const c = cfg();
  const lat = c.musterLat === "" ? NaN : Number(c.musterLat);
  const lon = c.musterLon === "" ? NaN : Number(c.musterLon);
  return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
}

function sendError(res, err) {
  const code = err && err.code;
  if (code === "NOT_LOGGED_IN") return res.status(401).json({ error: err.message, needsLogin: true });
  if (code === "LAYOUT") return res.status(502).json({ error: err.message, layoutChanged: true });
  if (code === "BAD_ID") return res.status(400).json({ error: err.message });
  const status = err && err.status ? err.status : 500;
  if (status >= 500) console.error("[campouts]", err);
  return res.status(status).json({ error: err && err.message ? err.message : "Something went wrong." });
}

function requireTwh(res) {
  if (twhSession.isActive()) return true;
  res.status(401).json({ error: "Not connected to TroopWebHost. Connect from the dashboard, or enter the event by hand.", needsLogin: true });
  return false;
}

router.get("/status", (req, res) => {
  res.json({
    twhConnected: twhSession.isActive(),
    settings: cfg(),
    activities: campout.catalog(currentLibrary()),
    hasMusterPoint: !!musterPoint(),
  });
});

router.get("/events", async (req, res) => {
  if (!requireTwh(res)) return;
  try {
    const events = await campout.twh.fetchUpcomingCampouts(twhSession.page, { limit: 3 });
    twhSession.touch();
    res.json({ events });
  } catch (err) {
    sendError(res, err);
  }
});

router.get("/events/:id", async (req, res) => {
  if (!requireTwh(res)) return;
  try {
    const { event, location, locationError } = await campout.twh.fetchEventBundle(twhSession.page, req.params.id);
    twhSession.touch();

    const locationName = (location && location.name) || event.locationName;
    const address = location ? campout.formatAddress(location.address) : "";
    const key = campout.venues.venueKey({ twhLocationId: event.locationId, name: locationName });
    const venue = venueStore.get(key);

    const dest = location && Number.isFinite(location.lat)
      ? { lat: location.lat, lon: location.lon }
      : { text: address || locationName };
    const directionsUrl = campout.directionsUrl(musterPoint(), dest);

    // After a packet has been pasted into the TroopWebHost description, that
    // description IS the previous packet - copying it into Notes would repeat
    // the whole thing inside the next one.
    const descriptionIsPacket = event.notes.some((p) => /Tentative Schedule/i.test(p));

    res.json({
      event,
      location,
      locationError,
      directionsUrl,
      notesSkipped: descriptionIsPacket,
      prefill: {
        eventName: event.name,
        startDate: event.startISO,
        endDate: event.endISO,
        returnTime: event.endMinutes === null ? "" : fmtTimeOfDay(event.endMinutes),
        locationName,
        locationAddress: address,
        lat: location && Number.isFinite(location.lat) ? location.lat : "",
        lon: location && Number.isFinite(location.lon) ? location.lon : "",
        driveMinutes: venue.driveMinutes === null ? "" : venue.driveMinutes,
        venueWarnings: venue.warnings.join("\n"),
        notes: descriptionIsPacket ? "" : event.notes.join("\n\n"),
        activities: campout.guessActivities(event.name, currentLibrary()),
        venueKey: key || "",
      },
    });
  } catch (err) {
    sendError(res, err);
  }
});

router.post("/weather", async (req, res) => {
  const { lat, lon, startDate, endDate, place } = req.body || {};
  const la = Number(lat), lo = Number(lon);
  if (lat === "" || lon === "" || !Number.isFinite(la) || !Number.isFinite(lo)) {
    return res.status(400).json({ error: "Enter the campsite's coordinates first (latitude, longitude)." });
  }
  const forecastUrl = campout.weather.forecastUrl(la, lo);
  try {
    const w = await campout.weather.fetchTypicalWeather({ lat: la, lon: lo, startISO: startDate, endISO: endDate || startDate });
    res.json({
      ok: true,
      weather: w,
      text: campout.weather.describeWeather(w, { place: place || "", startISO: startDate, endISO: endDate || startDate }),
      forecastUrl,
    });
  } catch (err) {
    // The forecast link still works, so hand it back with the failure.
    res.json({ ok: false, error: err.message, forecastUrl });
  }
});

// Turn a pasted Google Maps link (or plain "lat, lon") into coordinates.
router.post("/resolve-link", async (req, res) => {
  try {
    const { lat, lon } = await campout.maps.resolveMapsLink((req.body || {}).text);
    res.json({ lat, lon });
  } catch (err) {
    sendError(res, err);
  }
});

// Estimated drive time from the meeting place to the campsite (free routing,
// no live traffic - see lib/campout/routing.js).
router.post("/drive-time", async (req, res) => {
  const { lat, lon } = req.body || {};
  const blank = (v) => v === undefined || v === null || v === "";
  const dest = blank(lat) || blank(lon) ? null : { lat: Number(lat), lon: Number(lon) };
  try {
    res.json(await campout.routing.estimateDriveTime(musterPoint(), dest));
  } catch (err) {
    sendError(res, err);
  }
});

router.post("/directions", (req, res) => {
  const { lat, lon, address } = req.body || {};
  const la = Number(lat), lo = Number(lon);
  const origin = musterPoint();
  if (!origin) return res.json({ url: "", reason: "Set the meeting place's coordinates in Campout settings first." });
  const dest = lat !== "" && lon !== "" && Number.isFinite(la) && Number.isFinite(lo)
    ? { lat: la, lon: lo }
    : { text: address || "" };
  res.json({ url: campout.directionsUrl(origin, dest) });
});

// Saved drive time / warnings for a park typed in by hand (no TroopWebHost id).
router.get("/venue", (req, res) => {
  const key = campout.venues.venueKey({ name: req.query.name });
  res.json({ venueKey: key || "", ...venueStore.get(key) });
});

/** Save the park's drive time / warnings when the user asked us to remember them. */
function rememberVenue(body) {
  if (!body || !body.remember) return;
  const key = body.venueKey || campout.venues.venueKey({ name: body.locationName });
  if (!key) return;
  try {
    venueStore.put(key, {
      driveMinutes: body.driveMinutes === "" ? null : body.driveMinutes,
      warnings: body.venueWarnings || "",
    });
  } catch (err) {
    console.warn("[campouts] couldn't save park notes:", err.message);
  }
}

router.post("/preview", (req, res) => {
  try {
    const model = campout.buildPacket(req.body, cfg(), { library: currentLibrary() });
    rememberVenue(req.body);
    res.json({
      html: campout.renderDetailsHtml(model),
      packingHtml: campout.renderPackingHtml(model),
      text: campout.renderDetailsText(model),
      warnings: model.warnings,
      filename: model.meta.filename,
    });
  } catch (err) {
    sendError(res, err);
  }
});

// Folders that look like a mounted Google Drive, plus the one currently set.
router.get("/save-folders", (req, res) => {
  res.json({ configured: cfg().saveFolder || "", suggestions: campout.save.findDriveFolders() });
});

// Build the Word doc and write it into the save folder (normally Google Drive).
router.post("/save", async (req, res) => {
  try {
    const model = campout.buildPacket(req.body, cfg(), { library: currentLibrary() });
    const buffer = await campout.renderDocx(model);
    const saved = campout.save.saveToFolder(cfg().saveFolder, model.meta.filename, buffer);
    rememberVenue(req.body);
    res.json({ ...saved, folder: cfg().saveFolder, warnings: model.warnings });
  } catch (err) {
    sendError(res, err);
  }
});

router.post("/docx", async (req, res) => {
  try {
    const model = campout.buildPacket(req.body, cfg(), { library: currentLibrary() });
    const buffer = await campout.renderDocx(model);
    rememberVenue(req.body);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(model.meta.filename)}`);
    res.setHeader("X-Packet-Filename", encodeURIComponent(model.meta.filename));
    res.setHeader("X-Packet-Warnings", encodeURIComponent(JSON.stringify(model.warnings)));
    res.send(buffer);
  } catch (err) {
    sendError(res, err);
  }
});

// ─────────────── packing list library (the editor's API) ───────────────
// Every change returns the fresh editable view so the page can re-render.

function libraryChange(res, change) {
  try {
    libraryStore.save(change(libraryStore.load()));
    res.json({ library: campout.library.toEditable(libraryStore.load()) });
  } catch (err) {
    sendError(res, err);
  }
}

router.get("/library", (req, res) => {
  res.json({ library: campout.library.toEditable(libraryStore.load()) });
});

router.put("/library/base/:key", (req, res) =>
  libraryChange(res, (ov) => campout.library.edit.base(ov, req.params.key, (req.body || {}).text)));
router.delete("/library/base/:key", (req, res) =>
  libraryChange(res, (ov) => campout.library.edit.resetBase(ov, req.params.key)));

router.put("/library/weather", (req, res) =>
  libraryChange(res, (ov) => campout.library.edit.weather(ov, req.body || {})));
router.delete("/library/weather", (req, res) =>
  libraryChange(res, (ov) => campout.library.edit.resetWeather(ov)));

router.post("/library/activities", (req, res) => {
  try {
    const { ov, id } = campout.library.edit.addActivity(libraryStore.load(), req.body || {});
    libraryStore.save(ov);
    res.json({ library: campout.library.toEditable(libraryStore.load()), id });
  } catch (err) {
    sendError(res, err);
  }
});
router.put("/library/activities/:id", (req, res) =>
  libraryChange(res, (ov) => campout.library.edit.activity(ov, req.params.id, req.body || {})));
router.delete("/library/activities/:id", (req, res) =>
  libraryChange(res, (ov) => campout.library.edit.removeActivity(ov, req.params.id)));

module.exports = router;
