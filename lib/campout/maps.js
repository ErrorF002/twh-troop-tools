"use strict";

/**
 * Turns whatever a leader pastes for a place - a Google Maps link (long or the
 * short maps.app.goo.gl kind), or plain "lat, lon" - into coordinates.
 *
 * Coordinates are what the directions link and the weather lookup need.
 * Long links carry them in the URL; short links must be followed to their
 * destination first. Only Google hosts are ever fetched, so a pasted link
 * can't be used to make the server request arbitrary sites.
 */

const REQUEST_TIMEOUT_MS = 10000;
const MAX_BODY_CHARS = 2000000;

function fail(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function pair(lat, lon) {
  const la = Number(lat), lo = Number(lon);
  return la >= -90 && la <= 90 && lo >= -180 && lo <= 180 && Number.isFinite(la) && Number.isFinite(lo)
    ? { lat: la, lon: lo }
    : null;
}

function safeDecode(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

const NUM = "-?\\d{1,3}(?:\\.\\d+)?";

/**
 * Pure: coordinates found in text, or null. Handles, in priority order:
 *   "29.66, -98.63"                          plain (Maps' right-click copy)
 *   ...!3d29.66!4d-98.63...                  the place pin in a long link
 *   ...?q=29.66,-98.63 / query= / ll= / ...  explicit parameters
 *   .../@29.66,-98.63,17z                    the map view center (least exact)
 */
function parseMapsText(text) {
  const s = safeDecode(String(text || "").trim());
  if (!s) return null;

  let m = new RegExp(`^(${NUM})\\s*[, ]\\s*(${NUM})$`).exec(s);
  if (m) return pair(m[1], m[2]);

  m = new RegExp(`!3d(${NUM})!4d(${NUM})`).exec(s);
  if (m) return pair(m[1], m[2]);

  m = new RegExp(`[?&](?:q|query|ll|destination|daddr|center)=(${NUM})\\s*,\\s*(${NUM})`).exec(s);
  if (m) return pair(m[1], m[2]);

  m = new RegExp(`@(${NUM}),(${NUM})`).exec(s);
  if (m) return pair(m[1], m[2]);

  return null;
}

/** Google Maps hosts we will read from. */
function isGoogleMapsHost(hostname) {
  const h = String(hostname).toLowerCase();
  return h === "maps.app.goo.gl" || h === "goo.gl" || h === "google.com" || h.endsWith(".google.com");
}

/**
 * Resolve pasted text to { lat, lon }. Short links are followed (network);
 * everything else is parsed locally. `fetchImpl` is injectable for tests.
 */
async function resolveMapsLink(text, { fetchImpl = fetch, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  const raw = String(text || "").trim();
  if (!raw) throw fail("Paste a Google Maps link, or coordinates like 29.66, -98.63.");

  const direct = parseMapsText(raw);
  if (direct) return direct;

  let url;
  try { url = new URL(raw); } catch { url = null; }
  if (!url || !/^https?:$/.test(url.protocol)) {
    throw fail("That doesn't look like a Google Maps link. Paste the link from Google Maps' Share button, or coordinates like 29.66, -98.63.");
  }
  if (!isGoogleMapsHost(url.hostname)) {
    throw fail("Only Google Maps links are supported.");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetchImpl(url.href, {
      redirect: "follow",
      signal: controller.signal,
      headers: { "User-Agent": "Mozilla/5.0 (compatible; TroopTools)" },
    });
  } catch (err) {
    throw fail(`Couldn't reach Google Maps to read that link (${err.name === "AbortError" ? "timed out" : err.message}). Try again, or paste the coordinates instead.`, 502);
  } finally {
    clearTimeout(timer);
  }

  let finalUrl;
  try { finalUrl = new URL(res.url || url.href); } catch { finalUrl = url; }
  if (!isGoogleMapsHost(finalUrl.hostname)) {
    throw fail("That link redirected somewhere that isn't Google Maps.");
  }

  const fromUrl = parseMapsText(finalUrl.href);
  if (fromUrl) return fromUrl;

  // Some place pages only carry the coordinates in the page's preview image.
  try {
    const body = String(await res.text()).slice(0, MAX_BODY_CHARS);
    const m = new RegExp(`center=(${NUM})(?:%2C|,)(${NUM})`).exec(body);
    const fromBody = m && pair(m[1], m[2]);
    if (fromBody) return fromBody;
  } catch { /* fall through to the friendly error */ }

  throw fail("Couldn't find a location in that link. In Google Maps, right-click the exact spot and click the numbers at the top of the menu to copy them, then paste those here.");
}

module.exports = { parseMapsText, resolveMapsLink, isGoogleMapsHost };
