"use strict";

const { parseISODate, addDays, daysBetween, fmtMD } = require("./format");

/**
 * Typical weather for a campout.
 *
 * Campout packets go out weeks ahead, when no real forecast exists. So instead
 * of a forecast we report what these dates have typically been at that spot -
 * the average high/low and how often it rained over the last several years -
 * and link to the live forecast for anyone who wants to check closer to the day.
 *
 * Data: Open-Meteo's free historical archive (https://open-meteo.com, CC BY
 * 4.0 - hence the attribution in describeWeather). No API key needed. If the
 * lookup fails the packet simply says to use the forecast link.
 */

const ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive";
const YEARS = 10;
const RAIN_DAY_INCHES = 0.05;
const REQUEST_TIMEOUT_MS = 12000;

/** "MM-DD" keys for every date from start to end (so the year can vary). */
function monthDayWindow(startISO, endISO) {
  const keys = new Set();
  const span = daysBetween(startISO, endISO);
  for (let i = 0; i <= span; i += 1) keys.add(addDays(startISO, i).slice(5));
  return keys;
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

/**
 * Pure aggregation over Open-Meteo's `daily` block, restricted to days whose
 * month/day fall inside the event window.
 *
 * @returns {{ highF, lowF, rainPct, days }|null}   null when no matching days
 */
function summarizeDaily(daily, startISO, endISO) {
  if (!daily || !Array.isArray(daily.time)) return null;
  const window = monthDayWindow(startISO, endISO);
  const highs = [], lows = [], wet = [];
  daily.time.forEach((t, i) => {
    if (!window.has(String(t).slice(5))) return;
    const hi = daily.temperature_2m_max ? daily.temperature_2m_max[i] : null;
    const lo = daily.temperature_2m_min ? daily.temperature_2m_min[i] : null;
    const rain = daily.precipitation_sum ? daily.precipitation_sum[i] : null;
    if (Number.isFinite(hi)) highs.push(hi);
    if (Number.isFinite(lo)) lows.push(lo);
    if (Number.isFinite(rain)) wet.push(rain >= RAIN_DAY_INCHES ? 1 : 0);
  });
  if (!highs.length || !lows.length) return null;
  return {
    highF: Math.round(mean(highs)),
    lowF: Math.round(mean(lows)),
    rainPct: wet.length ? Math.round((mean(wet) * 100) / 5) * 5 : null,
    days: highs.length,
  };
}

/**
 * Fetch the last YEARS full calendar years for one point and summarize the
 * event dates. `fetchImpl` is injectable for tests.
 */
async function fetchTypicalWeather({ lat, lon, startISO, endISO, now = new Date(), fetchImpl = fetch }) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error("Weather needs the location's latitude and longitude.");
  if (!parseISODate(startISO) || !parseISODate(endISO)) throw new Error("Weather needs valid event dates.");

  const thisYear = now.getFullYear();
  const params = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    start_date: `${thisYear - YEARS}-01-01`,
    end_date: `${thisYear - 1}-12-31`,
    daily: "temperature_2m_max,temperature_2m_min,precipitation_sum",
    temperature_unit: "fahrenheit",
    precipitation_unit: "inch",
    timezone: "auto",
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let body;
  try {
    const res = await fetchImpl(`${ARCHIVE_URL}?${params}`, { signal: controller.signal });
    if (!res.ok) throw new Error(`weather service returned ${res.status}`);
    body = await res.json();
  } catch (err) {
    throw new Error(`Couldn't get typical weather (${err.name === "AbortError" ? "timed out" : err.message}).`);
  } finally {
    clearTimeout(timer);
  }

  const summary = summarizeDaily(body && body.daily, startISO, endISO);
  if (!summary) throw new Error("The weather service had no data for those dates.");
  return { ...summary, years: YEARS };
}

/** Plain-English summary for the Weather line. */
function describeWeather(w, { place = "", startISO, endISO } = {}) {
  const feel =
    w.highF >= 95 ? "very hot" :
    w.highF >= 85 ? "warm" :
    w.highF >= 70 ? "mild" :
    w.highF >= 55 ? "cool" : "cold";
  const dates = startISO && endISO
    ? (startISO === endISO ? fmtMD(startISO) : `${fmtMD(startISO)}-${fmtMD(endISO)}`)
    : "these dates";
  const where = place ? ` near ${place}` : "";
  let text = `Typical weather${where} for ${dates} is ${feel}, with highs around ${w.highF}°F and lows near ${w.lowF}°F.`;
  if (Number.isFinite(w.rainPct) && w.rainPct >= 15) {
    text += ` It rained on about ${w.rainPct}% of these dates over the last ${w.years || YEARS} years, so pack rain gear.`;
  }
  text += " (Averages from Open-Meteo.com historical data.)";
  return text;
}

/** National Weather Service point forecast for the campsite. */
function forecastUrl(lat, lon) {
  return `https://forecast.weather.gov/MapClick.php?lat=${Number(lat).toFixed(4)}&lon=${Number(lon).toFixed(4)}`;
}

module.exports = { fetchTypicalWeather, summarizeDaily, describeWeather, forecastUrl, monthDayWindow, YEARS };
