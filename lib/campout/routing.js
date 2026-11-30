"use strict";

/**
 * Estimated driving time from the meeting place to a campsite.
 *
 * Google only offers routing times through a paid, keyed API, and scraping
 * Google Maps breaks its terms and whenever the page changes. So the estimate
 * comes from the free OSRM routing service (OpenStreetMap data, no key). It is
 * a free-flow estimate: no live traffic, so a Friday-evening departure can run
 * longer. The packet always lets the leader override it, and the Google
 * directions link stays available to double-check.
 *
 * Only two public coordinates (the meeting place and the campsite) are sent.
 */

const OSRM_URL = "https://router.project-osrm.org/route/v1/driving";
const REQUEST_TIMEOUT_MS = 10000;
const METERS_PER_MILE = 1609.344;

function fail(message, status = 502) {
  const err = new Error(message);
  err.status = status;
  return err;
}

const valid = (p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lon);

/**
 * @param {{lat:number, lon:number}} origin
 * @param {{lat:number, lon:number}} dest
 * @returns {Promise<{ minutes: number, miles: number }>}  minutes rounded up to 5
 */
async function estimateDriveTime(origin, dest, { fetchImpl = fetch, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  if (!valid(origin)) throw fail("Set the meeting place's Google Maps link in Campout settings first.", 400);
  if (!valid(dest)) throw fail("The campsite's location isn't known yet.", 400);

  // OSRM takes longitude,latitude (the reverse of everything else here).
  const url = `${OSRM_URL}/${origin.lon},${origin.lat};${dest.lon},${dest.lat}?overview=false`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let body;
  try {
    const res = await fetchImpl(url, { signal: controller.signal, headers: { "User-Agent": "TroopTools (campout drive-time estimate)" } });
    if (!res.ok) throw new Error(`routing service returned ${res.status}`);
    body = await res.json();
  } catch (err) {
    throw fail(`Couldn't estimate the drive time (${err.name === "AbortError" ? "timed out" : err.message}). Use the directions link and type it in.`);
  } finally {
    clearTimeout(timer);
  }

  const route = body && body.code === "Ok" && Array.isArray(body.routes) ? body.routes[0] : null;
  if (!route || !Number.isFinite(route.duration)) {
    throw fail("No driving route was found to that location. Use the directions link and type the time in.");
  }
  return {
    minutes: Math.ceil(route.duration / 60 / 5) * 5,
    miles: Math.round(route.distance / METERS_PER_MILE),
  };
}

module.exports = { estimateDriveTime };
